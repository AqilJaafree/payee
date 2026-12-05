// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {WebAuthn} from "solady/utils/WebAuthn.sol";

/// @title PayeeAccount
/// @notice A smart wallet owned by a passkey (WebAuthn, P-256), behind the name `<label>.wallet.payee.eth`.
/// The passkey signs; anyone (a relayer, the user, a friend) can submit, so the user never needs ETH for gas.
/// Guardians can rotate the passkey if access is lost. Up to `MAX_GUARDIANS` of them, and a recovery starts
/// only once `threshold` guardians approve the same new passkey; it then takes effect after `recoveryDelay`,
/// during which the current passkey can cancel and any guardian can withdraw their approval. Guardians can
/// never spend. Deployed as a minimal clone by `PayeeAccountFactory`. No admin, no upgrades.
contract PayeeAccount {
    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    struct Recovery {
        bytes32 x;
        bytes32 y;
        uint64 executeAfter; // 0 when no recovery is pending
        bytes credentialId;
    }

    bytes32 internal constant _EXECUTE_TYPEHASH = keccak256("PayeeAccount.execute");
    bytes32 internal constant _ERC1271_TYPEHASH = keccak256("PayeeAccount.isValidSignature");
    bytes4 internal constant _ERC1271_MAGIC = 0x1626ba7e;
    /// @notice Most guardians a wallet can have.
    uint256 public constant MAX_GUARDIANS = 7;

    /// @notice The factory that deployed and initialised this account.
    address public immutable factory;
    /// @notice Seconds between a recovery reaching its threshold and it taking effect.
    uint256 public immutable recoveryDelay;

    /// @notice Label of `<label>.wallet.payee.eth`; fixed at creation.
    string public label;
    /// @notice The passkey's P-256 public key.
    bytes32 public keyX;
    bytes32 public keyY;
    /// @notice The passkey's WebAuthn credential ID, so any device can ask for the right passkey.
    bytes public credentialId;
    /// @notice Guardians approving the same new passkey this many times start a recovery. 0 when there are none.
    uint8 public threshold;
    /// @notice Bumped whenever approvals must stop counting: the guardians change, or a recovery is cancelled
    /// or finished. Only approvals from the current round count.
    uint64 public approvalRound;
    /// @notice Increments with every `execute`; part of what the passkey signs.
    uint256 public nonce;

    Recovery internal _recovery;
    address[] internal _guardians;
    /// guardian => the key hash they approve (`recoveryKeyHash`) and the round they approved it in.
    mapping(address => bytes32) internal _approvalOf;
    mapping(address => uint64) internal _approvalRound;

    error AlreadyInitialized();
    error NotFactory();
    error NotSelf();
    error NotGuardian();
    error InvalidKey();
    error InvalidGuardian(address guardian);
    error InvalidThreshold();
    error TooManyGuardians();
    error NoApproval();
    error Expired();
    error BadSignature();
    error NoRecovery();
    error RecoveryNotReady(uint64 executeAfter);
    error CallFailed(uint256 index, bytes reason);

    event Executed(uint256 indexed nonce, bytes32 digest, uint256 calls);
    event KeySet(bytes32 x, bytes32 y, bytes credentialId);
    event GuardiansSet(address[] guardians, uint8 threshold);
    event RecoveryApproved(address indexed guardian, bytes32 indexed keyHash, bytes32 x, bytes32 y, uint256 approvals);
    event ApprovalRevoked(address indexed guardian, bytes32 indexed keyHash);
    event RecoveryStarted(bytes32 indexed keyHash, bytes32 x, bytes32 y, uint64 executeAfter);
    event RecoveryCancelled(address indexed by);
    event Recovered(bytes32 x, bytes32 y);

    modifier onlySelf() {
        if (msg.sender != address(this)) revert NotSelf();
        _;
    }

    constructor(uint256 recoveryDelay_) {
        factory = msg.sender;
        recoveryDelay = recoveryDelay_;
        keyX = bytes32(uint256(1)); // lock the implementation itself
    }

    receive() external payable {}

    /// @notice Called once by the factory right after cloning.
    function initialize(
        string calldata label_,
        bytes32 x,
        bytes32 y,
        bytes calldata credentialId_,
        address[] calldata guardians_,
        uint8 threshold_
    ) external {
        if (msg.sender != factory) revert NotFactory();
        if (keyX != 0) revert AlreadyInitialized();
        if (x == 0 || y == 0) revert InvalidKey();
        label = label_;
        _setKey(x, y, credentialId_);
        if (guardians_.length != 0) _setGuardians(guardians_, threshold_);
        else if (threshold_ != 0) revert InvalidThreshold();
    }

    // ------------------------------------------------------------------ execute

    /// @notice Runs `calls` if the passkey signed them. Anyone can submit.
    /// @param deadline Last timestamp the signature is valid for.
    /// @param signature `abi.encode(WebAuthn.WebAuthnAuth)` over `executeDigest(calls, nonce, deadline)`.
    function execute(Call[] calldata calls, uint256 deadline, bytes calldata signature) external payable {
        if (block.timestamp > deadline) revert Expired();
        uint256 n = nonce;
        bytes32 digest = executeDigest(calls, n, deadline);
        if (!_verify(digest, signature)) revert BadSignature();
        unchecked {
            nonce = n + 1;
        }
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory ret) = calls[i].target.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed(i, ret);
        }
        emit Executed(n, digest, calls.length);
    }

    /// @notice What the passkey signs for `execute`. Bound to this chain and this account.
    function executeDigest(Call[] calldata calls, uint256 nonce_, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(_EXECUTE_TYPEHASH, block.chainid, address(this), nonce_, deadline, calls));
    }

    // ------------------------------------------------------------------ ERC-1271

    /// @notice ERC-1271. The passkey must have signed `replaySafeHash(hash)`, so one signature
    /// can't be replayed on another account that shares the passkey.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _verify(replaySafeHash(hash), signature) ? _ERC1271_MAGIC : bytes4(0xffffffff);
    }

    function replaySafeHash(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode(_ERC1271_TYPEHASH, block.chainid, address(this), hash));
    }

    // ------------------------------------------------------------------ guardians and recovery

    /// @notice Replaces the guardians and the threshold; an empty list turns recovery off. Passkey only,
    /// through `execute`. Clears every approval and cancels a pending recovery, so a guardian who was
    /// just removed can't help finish one.
    function setGuardians(address[] calldata guardians_, uint8 threshold_) external onlySelf {
        _cancel();
        delete _guardians;
        if (guardians_.length != 0) {
            _setGuardians(guardians_, threshold_);
        } else {
            if (threshold_ != 0) revert InvalidThreshold();
            threshold = 0;
            emit GuardiansSet(guardians_, 0);
        }
    }

    /// @notice A guardian approves moving the wallet to passkey (x, y). Approving another key replaces the
    /// guardian's earlier approval. Once `threshold` guardians approve the same key, the recovery starts
    /// and takes effect after `recoveryDelay`. A recovery already pending for another key is replaced
    /// (and its clock restarts) only if the new key also reaches the threshold.
    function approveRecovery(bytes32 x, bytes32 y, bytes calldata credentialId_) external {
        if (!isGuardian(msg.sender)) revert NotGuardian();
        if (x == 0 || y == 0) revert InvalidKey();
        bytes32 h = recoveryKeyHash(x, y, credentialId_);
        _approvalOf[msg.sender] = h;
        _approvalRound[msg.sender] = approvalRound;
        uint256 count = approvals(h);
        emit RecoveryApproved(msg.sender, h, x, y, count);
        // Moving an approval away from a pending recovery's key counts as withdrawing it there.
        _stopIfShort();
        Recovery storage r = _recovery;
        bool pendingForThisKey = r.executeAfter != 0 && recoveryKeyHash(r.x, r.y, r.credentialId) == h;
        if (count >= threshold && !pendingForThisKey) {
            uint64 executeAfter = uint64(block.timestamp + recoveryDelay);
            _recovery = Recovery(x, y, executeAfter, credentialId_);
            emit RecoveryStarted(h, x, y, executeAfter);
        }
    }

    /// @notice A guardian withdraws their approval. If that leaves a pending recovery short of the
    /// threshold, the recovery stops.
    function revokeApproval() external {
        if (!isGuardian(msg.sender)) revert NotGuardian();
        bytes32 h = _approvalOf[msg.sender];
        if (h == 0 || _approvalRound[msg.sender] != approvalRound) revert NoApproval();
        delete _approvalOf[msg.sender];
        emit ApprovalRevoked(msg.sender, h);
        _stopIfShort();
    }

    /// @notice The current passkey (through `execute`) cancels a pending recovery and clears every approval.
    function cancelRecovery() external onlySelf {
        if (_recovery.executeAfter == 0) revert NoRecovery();
        _cancel();
    }

    /// @notice Anyone completes a recovery once its delay has passed.
    function finishRecovery() external {
        Recovery memory r = _recovery;
        if (r.executeAfter == 0) revert NoRecovery();
        if (block.timestamp < r.executeAfter) revert RecoveryNotReady(r.executeAfter);
        delete _recovery;
        unchecked {
            ++approvalRound;
        }
        _setKey(r.x, r.y, r.credentialId);
        emit Recovered(r.x, r.y);
    }

    function pendingRecovery() external view returns (Recovery memory) {
        return _recovery;
    }

    function guardians() external view returns (address[] memory) {
        return _guardians;
    }

    function isGuardian(address a) public view returns (bool) {
        if (a == address(0)) return false;
        for (uint256 i; i < _guardians.length; ++i) {
            if (_guardians[i] == a) return true;
        }
        return false;
    }

    /// @notice How many current guardians approve the key with hash `keyHash` this round.
    function approvals(bytes32 keyHash) public view returns (uint256 count) {
        uint64 round = approvalRound;
        for (uint256 i; i < _guardians.length; ++i) {
            address g = _guardians[i];
            if (_approvalOf[g] == keyHash && _approvalRound[g] == round) ++count;
        }
    }

    /// @notice The key a guardian approves this round, or zero.
    function approvalOf(address guardian_) external view returns (bytes32) {
        return _approvalRound[guardian_] == approvalRound ? _approvalOf[guardian_] : bytes32(0);
    }

    function recoveryKeyHash(bytes32 x, bytes32 y, bytes memory credentialId_) public pure returns (bytes32) {
        return keccak256(abi.encode(x, y, keccak256(credentialId_)));
    }

    // ------------------------------------------------------------------ internal

    /// Validates and stores a non-empty guardian list. Callers clear the old list first.
    function _setGuardians(address[] calldata guardians_, uint8 threshold_) internal {
        uint256 n = guardians_.length;
        if (n > MAX_GUARDIANS) revert TooManyGuardians();
        if (threshold_ == 0 || threshold_ > n) revert InvalidThreshold();
        for (uint256 i; i < n; ++i) {
            address g = guardians_[i];
            if (g == address(0) || g == address(this)) revert InvalidGuardian(g);
            for (uint256 j; j < i; ++j) {
                if (guardians_[j] == g) revert InvalidGuardian(g);
            }
            _guardians.push(g);
        }
        threshold = threshold_;
        emit GuardiansSet(guardians_, threshold_);
    }

    /// Stops a pending recovery whose key no longer has `threshold` approvals. Approvals stay as they are.
    function _stopIfShort() internal {
        Recovery storage r = _recovery;
        if (r.executeAfter != 0 && approvals(recoveryKeyHash(r.x, r.y, r.credentialId)) < threshold) {
            delete _recovery;
            emit RecoveryCancelled(msg.sender);
        }
    }

    /// Stops a pending recovery (if any) and makes every approval so far stop counting.
    function _cancel() internal {
        unchecked {
            ++approvalRound;
        }
        if (_recovery.executeAfter != 0) {
            delete _recovery;
            emit RecoveryCancelled(msg.sender);
        }
    }

    function _setKey(bytes32 x, bytes32 y, bytes memory credentialId_) internal {
        keyX = x;
        keyY = y;
        credentialId = credentialId_;
        emit KeySet(x, y, credentialId_);
    }

    function _verify(bytes32 digest, bytes calldata signature) internal view returns (bool) {
        WebAuthn.WebAuthnAuth memory auth = WebAuthn.tryDecodeAuth(signature);
        return WebAuthn.verify(abi.encode(digest), true, auth, keyX, keyY);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {WebAuthn} from "solady/utils/WebAuthn.sol";

/// @title PayeeAccount
/// @notice A smart wallet owned by a passkey (WebAuthn, P-256), behind the name `<label>.wallet.payee.eth`.
/// The passkey signs; anyone (a relayer, the user, a friend) can submit, so the user never needs ETH for gas.
/// A guardian can rotate the passkey if access is lost, but only after `recoveryDelay`, during which the
/// current passkey can cancel. Deployed as a minimal clone by `PayeeAccountFactory`. No admin, no upgrades.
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

    /// @notice The factory that deployed and initialised this account.
    address public immutable factory;
    /// @notice Seconds between a guardian starting a recovery and it taking effect.
    uint256 public immutable recoveryDelay;

    /// @notice Label of `<label>.wallet.payee.eth`; fixed at creation.
    string public label;
    /// @notice The passkey's P-256 public key.
    bytes32 public keyX;
    bytes32 public keyY;
    /// @notice The passkey's WebAuthn credential ID, so any device can ask for the right passkey.
    bytes public credentialId;
    /// @notice Can start a recovery. Zero means recovery is off.
    address public guardian;
    /// @notice Increments with every `execute`; part of what the passkey signs.
    uint256 public nonce;

    Recovery internal _recovery;

    error AlreadyInitialized();
    error NotFactory();
    error NotSelf();
    error NotGuardian();
    error NotGuardianOrSelf();
    error InvalidKey();
    error InvalidGuardian();
    error Expired();
    error BadSignature();
    error NoRecovery();
    error RecoveryNotReady(uint64 executeAfter);
    error CallFailed(uint256 index, bytes reason);

    event Executed(uint256 indexed nonce, bytes32 digest, uint256 calls);
    event KeySet(bytes32 x, bytes32 y, bytes credentialId);
    event GuardianSet(address indexed previous, address indexed guardian);
    event RecoveryStarted(address indexed guardian, bytes32 x, bytes32 y, uint64 executeAfter);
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
        address guardian_
    ) external {
        if (msg.sender != factory) revert NotFactory();
        if (keyX != 0) revert AlreadyInitialized();
        if (x == 0 || y == 0) revert InvalidKey();
        if (guardian_ == address(this)) revert InvalidGuardian();
        label = label_;
        _setKey(x, y, credentialId_);
        if (guardian_ != address(0)) {
            guardian = guardian_;
            emit GuardianSet(address(0), guardian_);
        }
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

    // ------------------------------------------------------------------ guardian and recovery

    /// @notice Sets or clears (zero) the guardian. Passkey only, through `execute`.
    function setGuardian(address guardian_) external onlySelf {
        if (guardian_ == address(this)) revert InvalidGuardian();
        emit GuardianSet(guardian, guardian_);
        guardian = guardian_;
    }

    /// @notice Guardian proposes a new passkey. Takes effect after `recoveryDelay` unless cancelled.
    /// A new call replaces a pending recovery and restarts the clock.
    function startRecovery(bytes32 x, bytes32 y, bytes calldata credentialId_) external {
        if (msg.sender != guardian || msg.sender == address(0)) revert NotGuardian();
        if (x == 0 || y == 0) revert InvalidKey();
        uint64 executeAfter = uint64(block.timestamp + recoveryDelay);
        _recovery = Recovery(x, y, executeAfter, credentialId_);
        emit RecoveryStarted(msg.sender, x, y, executeAfter);
    }

    /// @notice The current passkey (through `execute`) or the guardian cancels a pending recovery.
    function cancelRecovery() external {
        if (msg.sender != address(this) && msg.sender != guardian) revert NotGuardianOrSelf();
        if (_recovery.executeAfter == 0) revert NoRecovery();
        delete _recovery;
        emit RecoveryCancelled(msg.sender);
    }

    /// @notice Anyone completes a recovery once its delay has passed.
    function finishRecovery() external {
        Recovery memory r = _recovery;
        if (r.executeAfter == 0) revert NoRecovery();
        if (block.timestamp < r.executeAfter) revert RecoveryNotReady(r.executeAfter);
        delete _recovery;
        _setKey(r.x, r.y, r.credentialId);
        emit Recovered(r.x, r.y);
    }

    function pendingRecovery() external view returns (Recovery memory) {
        return _recovery;
    }

    // ------------------------------------------------------------------ internal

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

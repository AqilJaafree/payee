// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

/// @notice The part of `PayeeFactory` a vault reads, live, on every call.
interface IPayeeOwnership {
    function ownerOf(bytes32 hostHash) external view returns (address);
    function guardianOf(bytes32 hostHash) external view returns (address);
    function ownerEpoch(bytes32 hostHash) external view returns (uint64);
}

/// @notice The part of an ERC-8004 Identity Registry a vault reads.
interface IAgentRegistry {
    function ownerOf(uint256 agentId) external view returns (address);
}

/// @title PayeeVault
/// @notice The payment address of one host: `CREATE2(factory, hostHash, clone of this)`. It receives
/// ETH and tokens before and after it is deployed (VLT-1). Only the host's current owner, as recorded by
/// the factory, can request a withdrawal; it executes after `withdrawDelay`, and the owner or the guardian
/// can cancel it until then (VLT-2, VLT-3). When ownership changes, every pending withdrawal of the old
/// owner stops being executable (FAC-8). No admin; nothing else moves funds (VLT-6).
///
/// Anyone can send anything to any vault. Funds in a vault whose host is never claimed stay there; nobody
/// can move them. Unwanted or tainted funds sent to a vault stay until its owner chooses to withdraw them
/// (VLT-7).
///
/// ERC-1271 is restricted (VLT-4): the vault vouches only for ERC-8004 `AgentWalletSet` digests that its
/// owner asked it to compute, never for arbitrary hashes, so a stolen owner key can't sign a token permit or
/// any other message in the vault's name.
contract PayeeVault {
    struct Withdrawal {
        address token; // zero for ETH
        address to;
        uint256 amount;
        uint64 executeAt;
        uint64 epoch; // owner epoch at request time
        bool done; // executed or cancelled
    }

    address public immutable factory;
    uint256 public immutable withdrawDelay;

    bytes32 public hostHash;
    uint256 public withdrawalCount;
    mapping(uint256 => Withdrawal) public withdrawals;
    // VLT-5. Text records per owner epoch, so a new owner starts with none of the old owner's records.
    mapping(uint64 => mapping(string => string)) internal _texts;
    // VLT-4. Digests the vault will sign for, each valid until its deadline and only for the owner epoch that
    // approved it.
    mapping(bytes32 => AgentApproval) public agentApprovals;

    struct AgentApproval {
        uint64 deadline;
        uint64 epoch;
    }

    /// ERC-8004 `IdentityRegistry.setAgentWallet` accepts deadlines at most this far ahead.
    uint256 public constant AGENT_LINK_MAX_DELAY = 5 minutes;
    bytes32 internal constant AGENT_WALLET_SET_TYPEHASH =
        keccak256("AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)");
    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;

    error AlreadyInitialized();
    error NotFactory();
    error NotOwner();
    error NotOwnerOrGuardian();
    error UnknownWithdrawal();
    error AlreadyDone();
    error TooEarly(uint64 executeAt);
    error OwnerChanged();
    error BadDeadline();

    event WithdrawRequested(
        uint256 indexed id, address indexed token, address indexed to, uint256 amount, uint64 executeAt
    );
    event WithdrawCancelled(uint256 indexed id, address indexed by);
    event WithdrawExecuted(uint256 indexed id);
    event TextChanged(string indexed indexedKey, string key, string value);
    event AgentWalletApproved(address indexed registry, uint256 indexed agentId, bytes32 digest, uint256 deadline);

    constructor(uint256 withdrawDelay_) {
        factory = msg.sender;
        withdrawDelay = withdrawDelay_;
        hostHash = bytes32(uint256(1)); // lock the implementation
    }

    receive() external payable {}

    function initialize(bytes32 hostHash_) external {
        if (msg.sender != factory) revert NotFactory();
        if (hostHash != 0) revert AlreadyInitialized();
        hostHash = hostHash_;
    }

    function owner() public view returns (address) {
        return IPayeeOwnership(factory).ownerOf(hostHash);
    }

    function guardian() public view returns (address) {
        return IPayeeOwnership(factory).guardianOf(hostHash);
    }

    /// @notice VLT-2. Owner only (read live from the factory). Executable after `withdrawDelay`.
    function requestWithdraw(address token, address to, uint256 amount) external returns (uint256 id) {
        address o = owner();
        if (msg.sender != o || o == address(0)) revert NotOwner();
        uint64 executeAt = uint64(block.timestamp + withdrawDelay);
        id = withdrawalCount++;
        withdrawals[id] =
            Withdrawal(token, to, amount, executeAt, IPayeeOwnership(factory).ownerEpoch(hostHash), false);
        emit WithdrawRequested(id, token, to, amount, executeAt);
    }

    /// @notice VLT-3. The owner or the guardian cancels a pending withdrawal.
    function cancelWithdraw(uint256 id) external {
        if (msg.sender != owner() && msg.sender != guardian()) revert NotOwnerOrGuardian();
        Withdrawal storage w = _pending(id);
        w.done = true;
        emit WithdrawCancelled(id, msg.sender);
    }

    /// @notice VLT-3. Anyone executes a withdrawal once its delay has passed, if ownership hasn't changed.
    function executeWithdraw(uint256 id) external {
        Withdrawal storage w = _pending(id);
        if (block.timestamp < w.executeAt) revert TooEarly(w.executeAt);
        if (w.epoch != IPayeeOwnership(factory).ownerEpoch(hostHash)) revert OwnerChanged();
        w.done = true;
        if (w.token == address(0)) SafeTransferLib.safeTransferETH(w.to, w.amount);
        else SafeTransferLib.safeTransfer(w.token, w.to, w.amount);
        emit WithdrawExecuted(id);
    }

    /// @notice VLT-5. The owner publishes a text record for the resolver (ENSIP-25 agent link, `avatar`, …).
    /// Not time-locked: records don't move funds.
    function setText(string calldata key, string calldata value) external {
        address o = owner();
        if (msg.sender != o || o == address(0)) revert NotOwner();
        _texts[IPayeeOwnership(factory).ownerEpoch(hostHash)][key] = value;
        emit TextChanged(key, key, value);
    }

    /// @notice The current owner's text record `key` ("" if unset).
    function text(string calldata key) external view returns (string memory) {
        return _texts[IPayeeOwnership(factory).ownerEpoch(hostHash)][key];
    }

    /// @notice VLT-4. Owner only. Lets `registry.setAgentWallet(agentId, this vault, deadline, "")` succeed
    /// until `deadline` (at most 5 minutes ahead): computes the ERC-8004 `AgentWalletSet` digest with the
    /// registry's EIP-712 domain ("ERC8004IdentityRegistry", "1") and the agent's current NFT owner, and
    /// stores it. The agent NFT's owner then calls `setAgentWallet` with an empty signature.
    function approveAgentWallet(address registry, uint256 agentId, uint256 deadline)
        external
        returns (bytes32 digest)
    {
        address o = owner();
        if (msg.sender != o || o == address(0)) revert NotOwner();
        if (deadline < block.timestamp || deadline > block.timestamp + AGENT_LINK_MAX_DELAY) revert BadDeadline();
        digest = agentWalletDigest(registry, agentId, IAgentRegistry(registry).ownerOf(agentId), deadline);
        agentApprovals[digest] = AgentApproval(uint64(deadline), IPayeeOwnership(factory).ownerEpoch(hostHash));
        emit AgentWalletApproved(registry, agentId, digest, deadline);
    }

    /// @notice The EIP-712 digest ERC-8004's `setAgentWallet` checks for `newWallet = this vault`.
    function agentWalletDigest(address registry, uint256 agentId, address agentOwner, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        bytes32 domain = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                keccak256("ERC8004IdentityRegistry"),
                keccak256("1"),
                block.chainid,
                registry
            )
        );
        bytes32 structHash =
            keccak256(abi.encode(AGENT_WALLET_SET_TYPEHASH, agentId, address(this), agentOwner, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    /// @notice VLT-4. ERC-1271 for stored digests only: magic until the digest's deadline, and only while the
    /// owner who approved it still owns the host. `signature` is ignored. Every other hash is refused.
    function isValidSignature(bytes32 digest, bytes calldata) external view returns (bytes4) {
        AgentApproval memory a = agentApprovals[digest];
        if (
            a.deadline != 0 && block.timestamp <= a.deadline
                && a.epoch == IPayeeOwnership(factory).ownerEpoch(hostHash)
        ) return ERC1271_MAGIC;
        return 0xffffffff;
    }

    function _pending(uint256 id) internal view returns (Withdrawal storage w) {
        if (id >= withdrawalCount) revert UnknownWithdrawal();
        w = withdrawals[id];
        if (w.done) revert AlreadyDone();
    }
}

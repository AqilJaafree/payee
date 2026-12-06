// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

/// @notice What the router reads from `PayeeFactory`.
interface IPayeeAddressOf {
    function addressOf(string calldata host) external view returns (address);
    function isValidHost(string calldata host) external view returns (bool);
    function ownerOf(bytes32 hostHash) external view returns (address);
}

/// @title PayeeRouter
/// @notice The Payee rule as a contract any account can call (RTR-1 … RTR-5): a payment for `host` goes only
/// to `PayeeFactory.addressOf(host)`, the host's vault. A governed account (Bloxchain) allowlists this router
/// and nothing that moves tokens directly, so whoever signs for the account can pay a host's vault and
/// nobody else. The account's allowance to the router is its total budget; `routineLimit` caps each
/// `payHost`; larger payments go through `payHostHeld`, which the account allows only on its time-locked
/// path.
/// A routine payment also needs the host to have an owner: someone proved control of its DNS (DNSSEC) and claimed
/// it. A host nobody has claimed can still be paid (its vault keeps the money until a claim), but only through
/// `payHostHeld`, after the account's owner reviews it. So an agent can pay real, claimed businesses on its
/// own, in small amounts, and nothing else.
/// No owner, no admin, no proxy, no pause; holds no funds. State is per-payer limits and used request ids.
contract PayeeRouter {
    IPayeeAddressOf public immutable factory;

    /// payer → token → largest amount one `payHost` may move (RTR-3). Zero until the payer sets it.
    mapping(address => mapping(address => uint256)) public routineLimit;
    /// payer → request id → used (RTR-4).
    mapping(address => mapping(bytes32 => bool)) public requestUsed;

    event Paid(
        address indexed payer,
        bytes32 indexed requestId,
        string host,
        address indexed vault,
        address token,
        uint256 amount,
        bool held
    );
    event RoutineLimitSet(address indexed payer, address indexed token, uint256 limit);

    error PayToMismatch(string host, address expected, address payTo);
    error OverRoutineLimit(uint256 amount, uint256 limit);
    error RequestReplayed(bytes32 requestId);
    error ZeroAmount();
    error InvalidHost(string host);
    error HostUnclaimed(string host);

    constructor(IPayeeAddressOf factory_) {
        factory = factory_;
    }

    /// @notice RTR-1. Routine payment: `payTo` must be the host's vault, the host must have an owner (claimed
    /// through DNSSEC), and `amount` must be within the caller's routine limit for `token`. Pulls `amount` from
    /// the caller with `transferFrom`.
    function payHost(string calldata host, address payTo, address token, uint256 amount, bytes32 requestId)
        external
        returns (address vault)
    {
        uint256 limit = routineLimit[msg.sender][token];
        if (amount > limit) revert OverRoutineLimit(amount, limit);
        // A malformed host is left to _pay, which reports InvalidHost.
        if (factory.isValidHost(host) && factory.ownerOf(keccak256(bytes(host))) == address(0)) {
            revert HostUnclaimed(host);
        }
        vault = _pay(host, payTo, token, amount, requestId, false);
    }

    /// @notice RTR-2. Same rule with no routine limit and no claim needed, for payments a human reviewed: the
    /// account allows it only on its time-locked path, so it runs after the owner approves.
    function payHostHeld(
        string calldata host,
        address payTo,
        address token,
        uint256 amount,
        bytes32 requestId
    ) external returns (address vault) {
        vault = _pay(host, payTo, token, amount, requestId, true);
    }

    /// @notice RTR-3. The caller's own routine limit for `token`. A governed account allows this only to its
    /// owner, on its time-locked path.
    function setRoutineLimit(address token, uint256 limit) external {
        routineLimit[msg.sender][token] = limit;
        emit RoutineLimitSet(msg.sender, token, limit);
    }

    /// @notice The vault a payment for `host` must go to (`PayeeFactory.addressOf`).
    function vaultOf(string calldata host) external view returns (address) {
        if (!factory.isValidHost(host)) revert InvalidHost(host);
        return factory.addressOf(host);
    }

    function _pay(
        string calldata host,
        address payTo,
        address token,
        uint256 amount,
        bytes32 requestId,
        bool held
    ) internal returns (address vault) {
        // A host the factory can never claim (uppercase, a URL, …) would strand the money: refuse it.
        if (!factory.isValidHost(host)) revert InvalidHost(host);
        vault = factory.addressOf(host);
        if (payTo != vault) revert PayToMismatch(host, vault, payTo);
        if (amount == 0) revert ZeroAmount();
        if (requestUsed[msg.sender][requestId]) revert RequestReplayed(requestId);
        requestUsed[msg.sender][requestId] = true;
        // Reverts on a failed transfer, including a token that returns false.
        SafeTransferLib.safeTransferFrom(token, msg.sender, vault, amount);
        emit Paid(msg.sender, requestId, host, vault, token, amount, held);
    }
}

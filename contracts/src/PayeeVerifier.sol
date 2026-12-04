// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice What the verifier reads from `PayeeFactory`.
interface IPayeeFactoryView {
    function isValidHost(string calldata host) external view returns (bool);
    function addressOf(string calldata host) external view returns (address);
    function status(bytes32 hostHash) external view returns (uint8 status, address challenger, uint64 end);
}

/// @notice What the verifier reads from an ERC-8004 Identity Registry.
interface IAgentWallets {
    function getAgentWallet(uint256 agentId) external view returns (address);
}

/// @title PayeeVerifier
/// @notice The Payee rule for contracts (VER-1, VER-2): a payment to `host` may go only to the host's vault.
/// Takes the host as given; normalising a URL to a host (lowercase, punycode, no port) is the caller's job,
/// as in the spec. Stateless and ownerless; reads `PayeeFactory` live.
contract PayeeVerifier {
    /// Reason codes, as in the spec. `INVALID_HOST`: not a host the factory accepts.
    uint8 public constant OK = 0;
    uint8 public constant PAYTO_MISMATCH = 1;
    uint8 public constant NOT_ADOPTED = 2;
    uint8 public constant AGENT_WALLET_MISMATCH = 3;
    uint8 public constant INVALID_HOST = 4;

    // PayeeFactory.Status
    uint8 internal constant CLAIMED = 2;
    uint8 internal constant CHANGE_PENDING = 3;

    IPayeeFactoryView public immutable factory;

    constructor(IPayeeFactoryView factory_) {
        factory = factory_;
    }

    /// @notice VER-1. `OK` when `payTo` is the host's vault. Otherwise `PAYTO_MISMATCH` if the host has an
    /// owner (it uses Payee, and this isn't its vault) or `NOT_ADOPTED` if it doesn't (nothing to check).
    function check(string calldata host, address payTo) public view returns (bool ok, uint8 reason) {
        if (!factory.isValidHost(host)) return (false, INVALID_HOST);
        if (payTo == factory.addressOf(host)) return (true, OK);
        (uint8 s,,) = factory.status(keccak256(bytes(host)));
        return (false, s == CLAIMED || s == CHANGE_PENDING ? PAYTO_MISMATCH : NOT_ADOPTED);
    }

    /// @notice VER-2. As `check`, and the ERC-8004 agent's registered wallet must also be the host's vault.
    function checkAgent(address identityRegistry, uint256 agentId, string calldata host, address payTo)
        external
        view
        returns (bool ok, uint8 reason)
    {
        (ok, reason) = check(host, payTo);
        if (!ok) return (ok, reason);
        if (IAgentWallets(identityRegistry).getAgentWallet(agentId) != payTo) return (false, AGENT_WALLET_MISMATCH);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {LibClone} from "solady/utils/LibClone.sol";
import {PayeeVault} from "./PayeeVault.sol";
import {DnssecProof, IDNSSEC} from "./dnssec/DnssecProof.sol";

/// @title PayeeFactory
/// @notice Every host (`example.com`) has a vault address from day one: `CREATE2(this, keccak256(host),
/// clone of the vault)` (FAC-1). Anyone can deploy it (FAC-2). Who may withdraw is decided by DNSSEC: a
/// claimant proves `_payee.<host> TXT "payee=<their address>"` through ENS's oracle (FAC-4), then waits out a
/// challenge window in which anyone can defend the current owner with a fresher proof (FAC-6, FAC-7). After
/// the window the claimant finalises with a proof signed after `end − V` (FAC-8). A claim nobody finalises
/// within another `WINDOW` after `end` lapses, so an abandoned claim can't block the host forever.
///
/// Freshness (FAC-5) is the inception of the top-level domain's signature on the host's DS record. A domain
/// holder controls their own zone's signatures, but not the TLD's: whoever holds the domain *now* is the only
/// one who can get a TXT record under a DS record signed *now*.
///
/// No owner, no admin, no upgrade. `WINDOW` and the vault's withdraw delay are fixed at deployment.
/// The DNSSEC oracle is picked by chain id, so the factory's init code, and therefore its address from a
/// keyless deterministic deployer, is the same on every chain (FAC-3). Claims are per chain.
contract PayeeFactory {
    enum Status {
        Unclaimed,
        ClaimPending, // no owner yet; a claim is in its window
        Claimed,
        ChangePending // has an owner; someone else's claim is in its window
    }

    struct Host {
        address owner;
        address guardian;
        uint64 epoch; // +1 on every change of owner; pending vault withdrawals from an older epoch are void
        uint64 freshness; // packed freshness of the proof that last confirmed the owner
    }

    struct Challenge {
        address challenger;
        address guardian; // the challenger's guardian, applied on finalisation
        uint64 startFreshness;
        uint64 end;
    }

    // ENS DNSSECImpl. Mainnet is added when Payee leaves testnet.
    address internal constant ORACLE_SEPOLIA = 0xE634932Ea96ee07a3461C6C78968928A56bD39ec;
    /// @notice Where local chains (anvil, forge) expect a DNSSEC oracle; tests and the local deploy put one here.
    address public constant ORACLE_LOCAL = address(uint160(uint256(keccak256("payee.local-dnssec-oracle"))));

    /// @notice Clone source for every vault.
    address public immutable vaultImplementation;
    /// @notice FAC-6. How long a claim stays open to defence.
    uint256 public immutable WINDOW;

    mapping(bytes32 => Host) internal _hosts;
    mapping(bytes32 => Challenge) internal _challenges;

    error UnsupportedChain(uint256 chainId);
    error InvalidHost();
    error NotNamedInProof(address named);
    error AlreadyOwner();
    error ChallengeOpen(uint64 end);
    error NoChallenge();
    error WindowClosed();
    error WindowOpen(uint64 end);
    error ClaimExpired(uint64 lapsedAt);
    error NotFresher(uint64 freshness, uint64 required);
    error ProofTooOld(uint32 dsInception, uint256 required);

    event VaultDeployed(bytes32 indexed hostHash, address vault);
    event ClaimLapsed(bytes32 indexed hostHash, address indexed challenger, uint64 end);
    event ClaimOpened(
        bytes32 indexed hostHash,
        string host,
        address indexed challenger,
        address guardian,
        address indexed currentOwner,
        uint64 freshness,
        uint64 end
    );
    event ClaimDefended(
        bytes32 indexed hostHash, address indexed challenger, address indexed owner, uint64 freshness
    );
    event ClaimFinalized(
        bytes32 indexed hostHash,
        string host,
        address indexed previousOwner,
        address indexed owner,
        address guardian,
        uint64 epoch,
        address vault
    );

    constructor(uint256 window, uint256 withdrawDelay) {
        oracle(); // reverts on chains without a known oracle
        WINDOW = window;
        vaultImplementation = address(new PayeeVault(withdrawDelay));
    }

    // ------------------------------------------------------------------ addresses (FAC-1, FAC-2)

    /// @notice FAC-1. The vault address of `host` (lowercase, no scheme, no trailing dot).
    function addressOf(string calldata host) external view returns (address) {
        return addressOfHash(keccak256(bytes(host)));
    }

    /// @notice VFY-1. With the factory address, this is all an off-chain client needs to derive any vault
    /// address without a chain read: `CREATE2(factory, hostHash, vaultInitCodeHash)`.
    function vaultInitCodeHash() external view returns (bytes32) {
        return LibClone.initCodeHash(vaultImplementation);
    }

    function addressOfHash(bytes32 hostHash) public view returns (address) {
        return LibClone.predictDeterministicAddress(vaultImplementation, hostHash, address(this));
    }

    /// @notice FAC-2. Deploys and initialises the vault. Anyone may call; a no-op if it already exists.
    function deploy(bytes32 hostHash) public returns (address vault) {
        vault = addressOfHash(hostHash);
        if (vault.code.length != 0) return vault;
        LibClone.cloneDeterministic(vaultImplementation, hostHash);
        PayeeVault(payable(vault)).initialize(hostHash);
        emit VaultDeployed(hostHash, vault);
    }

    // ------------------------------------------------------------------ claims (FAC-4 … FAC-8)

    /// @notice FAC-4. Opens a claim on `host` for the caller, who must be the address in the proven
    /// `_payee.<host>` TXT record. The claim becomes final through `finalizeClaim` after `WINDOW`.
    function claim(string calldata host, IDNSSEC.RRSetWithSignature[] calldata proof, address guardian)
        external
        returns (uint64 end)
    {
        bytes32 h = _hostHash(host);
        Host storage s = _hosts[h];
        Challenge storage c = _challenges[h];
        if (c.challenger != address(0)) {
            if (block.timestamp < _lapsesAt(c.end)) revert ChallengeOpen(c.end);
            emit ClaimLapsed(h, c.challenger, c.end); // replaced below
        }
        if (s.owner == msg.sender) revert AlreadyOwner();

        (address named, uint64 f) = _prove(host, proof);
        if (named != msg.sender) revert NotNamedInProof(named);
        if (f <= s.freshness) revert NotFresher(f, s.freshness + 1);

        end = uint64(block.timestamp + WINDOW);
        _challenges[h] = Challenge(msg.sender, guardian, f, end);
        emit ClaimOpened(h, host, msg.sender, guardian, s.owner, f, end);
    }

    /// @notice FAC-7. Anyone cancels an open claim by showing a proof that still names the current owner
    /// and is fresher than the claim's.
    function defend(string calldata host, IDNSSEC.RRSetWithSignature[] calldata proof) external {
        bytes32 h = _hostHash(host);
        Host storage s = _hosts[h];
        Challenge memory c = _challenges[h];
        if (c.challenger == address(0) || s.owner == address(0)) revert NoChallenge();
        if (block.timestamp >= c.end) revert WindowClosed();

        (address named, uint64 f) = _prove(host, proof);
        if (named != s.owner) revert NotNamedInProof(named);
        if (f <= c.startFreshness) revert NotFresher(f, c.startFreshness + 1);

        s.freshness = f;
        delete _challenges[h];
        emit ClaimDefended(h, c.challenger, s.owner, f);
    }

    /// @notice FAC-8. After the window, anyone finalises the claim with a second proof that names the
    /// challenger and whose DS signature was made after `end − V`: the TLD vouched for the domain's keys
    /// at a time when the claim had already gone undefended for (almost) the whole window.
    /// Records the owner and guardian, voids the old owner's pending withdrawals, deploys the vault.
    function finalizeClaim(string calldata host, IDNSSEC.RRSetWithSignature[] calldata proof)
        external
        returns (address vault)
    {
        bytes32 h = _hostHash(host);
        Challenge memory c = _challenges[h];
        if (c.challenger == address(0)) revert NoChallenge();
        if (block.timestamp < c.end) revert WindowOpen(c.end);
        if (block.timestamp >= _lapsesAt(c.end)) revert ClaimExpired(_lapsesAt(c.end));

        (address named, DnssecProof.Freshness memory fr) = _proveRaw(host, proof);
        if (named != c.challenger) revert NotNamedInProof(named);
        // With an oracle that rejects expired signatures this always holds (an unexpired DS signature
        // satisfies inception ≥ now − V ≥ end − V); it is kept so the rule doesn't depend on the oracle.
        if (uint256(fr.dsInception) + fr.dsValidity < c.end) {
            revert ProofTooOld(fr.dsInception, uint256(c.end) - fr.dsValidity);
        }

        Host storage s = _hosts[h];
        address previous = s.owner;
        s.owner = c.challenger;
        s.guardian = c.guardian;
        s.freshness = DnssecProof.packed(fr);
        uint64 epoch = ++s.epoch;
        delete _challenges[h];

        vault = deploy(h);
        emit ClaimFinalized(h, host, previous, c.challenger, c.guardian, epoch, vault);
    }

    // ------------------------------------------------------------------ views (FAC-10)

    function ownerOf(bytes32 hostHash) external view returns (address) {
        return _hosts[hostHash].owner;
    }

    function guardianOf(bytes32 hostHash) external view returns (address) {
        return _hosts[hostHash].guardian;
    }

    function ownerEpoch(bytes32 hostHash) external view returns (uint64) {
        return _hosts[hostHash].epoch;
    }

    function freshnessOf(bytes32 hostHash) external view returns (uint64) {
        return _hosts[hostHash].freshness;
    }

    /// @notice FAC-10. `challenger` and `end` are zero unless a claim is open. A claim stays pending after
    /// `end` until it is finalised or lapses at `end + WINDOW`; a lapsed claim no longer shows.
    function status(bytes32 hostHash) external view returns (Status s, address challenger, uint64 end) {
        Challenge memory c = _challenges[hostHash];
        bool owned = _hosts[hostHash].owner != address(0);
        if (c.challenger == address(0) || block.timestamp >= _lapsesAt(c.end)) {
            return (owned ? Status.Claimed : Status.Unclaimed, address(0), 0);
        }
        return (owned ? Status.ChangePending : Status.ClaimPending, c.challenger, c.end);
    }

    function challengeOf(bytes32 hostHash) external view returns (Challenge memory) {
        return _challenges[hostHash];
    }

    /// @notice The ENS DNSSEC oracle on this chain.
    function oracle() public view returns (IDNSSEC) {
        if (block.chainid == 11155111) return IDNSSEC(ORACLE_SEPOLIA);
        if (block.chainid == 31337) return IDNSSEC(ORACLE_LOCAL);
        revert UnsupportedChain(block.chainid);
    }

    /// @notice A host Payee accepts: lowercase letters, digits and hyphens in at least two dot-separated
    /// labels of 1–63 characters, at most 253 characters, no leading or trailing dot.
    function isValidHost(string calldata host) public pure returns (bool) {
        bytes calldata b = bytes(host);
        if (b.length == 0 || b.length > 253) return false;
        uint256 labelLen;
        uint256 labels = 1;
        for (uint256 i; i < b.length; ++i) {
            bytes1 ch = b[i];
            if (ch == ".") {
                if (labelLen == 0) return false;
                labelLen = 0;
                ++labels;
            } else if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch == "-") {
                if (++labelLen > 63) return false;
            } else {
                return false;
            }
        }
        return labelLen != 0 && labels >= 2;
    }

    // ------------------------------------------------------------------ internals

    function _lapsesAt(uint64 end) internal view returns (uint64) {
        return uint64(end + WINDOW);
    }

    function _hostHash(string calldata host) internal pure returns (bytes32) {
        if (!isValidHost(host)) revert InvalidHost();
        return keccak256(bytes(host));
    }

    function _prove(string calldata host, IDNSSEC.RRSetWithSignature[] calldata proof)
        internal
        view
        returns (address named, uint64 packedFreshness)
    {
        DnssecProof.Freshness memory f;
        (named, f) = _proveRaw(host, proof);
        packedFreshness = DnssecProof.packed(f);
    }

    function _proveRaw(string calldata host, IDNSSEC.RRSetWithSignature[] calldata proof)
        internal
        view
        returns (address named, DnssecProof.Freshness memory f)
    {
        (bytes memory rrs,) = oracle().verifyRRSet(proof);
        named = DnssecProof.payeeFromTxt(rrs, DnssecProof.payeeRecordName(bytes(host)));
        f = DnssecProof.freshness(proof);
    }
}

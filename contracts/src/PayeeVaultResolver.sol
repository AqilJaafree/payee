// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The parts of `PayeeFactory` and `PayeeVault` this resolver reads.
interface IPayeeHosts {
    function addressOfHash(bytes32 hostHash) external view returns (address);
    function status(bytes32 hostHash) external view returns (uint8 status, address challenger, uint64 end);
    function isValidHost(string calldata host) external view returns (bool);
}

interface IVaultText {
    function text(string calldata key) external view returns (string memory);
}

/// @title PayeeVaultResolver
/// @notice ENSIP-10 wildcard resolver for `vault.payee.eth` (RES-1). `<host>.vault.payee.eth` resolves to
/// the vault of `<host>`, `PayeeFactory.addressOf(host)`, for every host, registered or not, deployed or not
/// (RES-2). Computed on-chain on every lookup: no storage, no owner, no CCIP-Read.
///
/// ENS only helps people find and pay the address. Payee's check never reads ENS (RES-6).
contract PayeeVaultResolver {
    IPayeeHosts public immutable factory;
    /// @notice keccak256 of the DNS-encoded parent name (e.g. `\x05vault\x05payee\x03eth\x00`).
    bytes32 public immutable parentHash;

    uint256 internal immutable _chainCoinType;

    bytes4 internal constant _ADDR = 0x3b3b57de; // addr(bytes32)
    bytes4 internal constant _ADDR_COIN = 0xf1cb7e06; // addr(bytes32,uint256)
    bytes4 internal constant _TEXT = 0x59d1d43c; // text(bytes32,string)

    // PayeeFactory.Status
    uint8 internal constant _CLAIMED = 2;
    uint8 internal constant _CHANGE_PENDING = 3;

    error UnsupportedName();
    error UnsupportedRecord(bytes4 selector);

    constructor(IPayeeHosts factory_, bytes memory dnsEncodedParent) {
        factory = factory_;
        parentHash = keccak256(dnsEncodedParent);
        _chainCoinType = 0x80000000 | block.chainid;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 // ERC-165
            || id == 0x9061b923; // ENSIP-10 IExtendedResolver
    }

    /// @notice ENSIP-10. `name` is DNS-encoded; `data` is an encoded resolver call (addr or text).
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory) {
        string memory host = hostOf(name);
        bool ok = bytes(host).length != 0;
        bytes32 hostHash = keccak256(bytes(host));
        bytes4 selector = bytes4(data[:4]);

        if (selector == _ADDR) return abi.encode(ok ? factory.addressOfHash(hostHash) : address(0));
        if (selector == _ADDR_COIN) {
            (, uint256 coinType) = abi.decode(data[4:], (bytes32, uint256));
            bool evm = coinType == 60 || coinType == _chainCoinType;
            return abi.encode(evm && ok ? abi.encodePacked(factory.addressOfHash(hostHash)) : bytes(""));
        }
        if (selector == _TEXT) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            return abi.encode(ok ? _text(host, hostHash, key) : "");
        }
        revert UnsupportedRecord(selector);
    }

    /// @notice The host a name under the parent stands for, e.g. `example.com` for
    /// `example.com.vault.payee.eth`; "" for the parent itself and for hosts Payee doesn't accept (RES-4:
    /// lowercase ASCII labels only, international names in punycode). Reverts for names outside the parent.
    function hostOf(bytes calldata name) public view returns (string memory host) {
        uint256 o;
        while (true) {
            if (o >= name.length) revert UnsupportedName();
            if (keccak256(name[o:]) == parentHash) break;
            uint256 len = uint8(name[o]);
            if (len == 0) revert UnsupportedName();
            o += len + 1;
        }
        if (o == 0) return "";
        // name[0:o] is <len><label><len><label>…: turn the length bytes after the first into dots.
        bytes memory h = name[1:o];
        uint256 i = uint8(name[0]);
        while (i < h.length) {
            uint256 next = uint8(h[i]);
            h[i] = ".";
            i += next + 1;
        }
        host = string(h);
        if (!factory.isValidHost(host)) return "";
    }

    function _text(string memory host, bytes32 hostHash, string memory key)
        internal
        view
        returns (string memory)
    {
        bytes32 k = keccak256(bytes(key));
        (uint8 st,,) = factory.status(hostHash);
        if (k == keccak256("payee.status")) return _statusName(st);
        if (k == keccak256("url")) return string.concat("https://", host);
        if (k == keccak256("description")) return string.concat("Payee vault for ", host);
        if (st != _CLAIMED && st != _CHANGE_PENDING) return "";
        // RES-3: anything else comes from the owner's records on the vault (VLT-5), e.g. the ENSIP-25 link.
        address vault = factory.addressOfHash(hostHash);
        if (vault.code.length == 0) return "";
        return IVaultText(vault).text(key);
    }

    function _statusName(uint8 st) internal pure returns (string memory) {
        if (st == 0) return "unclaimed";
        if (st == 1) return "claimPending";
        if (st == 2) return "claimed";
        return "changePending";
    }
}

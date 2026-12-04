// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The part of `PayeeAccountFactory` this resolver reads.
interface IAccountDirectory {
    function accountOf(string calldata label) external view returns (address);
}

/// @title PayeeWalletResolver
/// @notice ENSIP-10 wildcard resolver for `wallet.payee.eth`: `<label>.wallet.payee.eth` resolves to the
/// passkey wallet `PayeeAccountFactory.accountOf(label)`. Computed on-chain on every lookup; nothing is
/// stored here, no CCIP-Read, no owner. Unregistered names resolve to nothing.
contract PayeeWalletResolver {
    /// @notice Factory whose wallets this resolver names.
    IAccountDirectory public immutable factory;
    /// @notice keccak256 of the DNS-encoded parent name (e.g. `\x06wallet\x05payee\x03eth\x00`).
    bytes32 public immutable parentHash;

    // ENSIP-11 coin type for the EVM chain this resolver is deployed on; wallets exist on this chain only.
    uint256 internal immutable _chainCoinType;

    bytes4 internal constant _ADDR = 0x3b3b57de; // addr(bytes32)
    bytes4 internal constant _ADDR_COIN = 0xf1cb7e06; // addr(bytes32,uint256)
    bytes4 internal constant _TEXT = 0x59d1d43c; // text(bytes32,string)

    error UnsupportedName();
    error UnsupportedRecord(bytes4 selector);

    constructor(IAccountDirectory factory_, bytes memory dnsEncodedParent) {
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
        string memory label = _label(name);
        address account = bytes(label).length == 0 ? address(0) : factory.accountOf(label);
        bytes4 selector = bytes4(data[:4]);

        if (selector == _ADDR) return abi.encode(account);
        if (selector == _ADDR_COIN) {
            (, uint256 coinType) = abi.decode(data[4:], (bytes32, uint256));
            bool evm = coinType == 60 || coinType == _chainCoinType;
            return abi.encode(evm && account != address(0) ? abi.encodePacked(account) : bytes(""));
        }
        if (selector == _TEXT) {
            (, string memory key) = abi.decode(data[4:], (bytes32, string));
            if (account != address(0) && keccak256(bytes(key)) == keccak256("description")) {
                return abi.encode("Payee passkey wallet");
            }
            return abi.encode("");
        }
        revert UnsupportedRecord(selector);
    }

    /// @dev Returns the single label in front of the parent, or "" for the parent itself.
    /// Reverts for any other name, including deeper names (wallet labels never contain dots).
    function _label(bytes calldata name) internal view returns (string memory) {
        if (keccak256(name) == parentHash) return "";
        uint256 len = uint8(name[0]);
        if (len == 0 || name.length <= len + 1 || keccak256(name[len + 1:]) != parentHash) {
            revert UnsupportedName();
        }
        return string(name[1:len + 1]);
    }
}

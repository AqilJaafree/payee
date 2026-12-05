// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {LibClone} from "solady/utils/LibClone.sol";
import {PayeeAccount} from "./PayeeAccount.sol";

/// @title PayeeAccountFactory
/// @notice Creates passkey wallets and is the on-chain source of truth for `<label>.wallet.payee.eth`.
/// The address is computed from the name and the passkey: CREATE2 with salt
/// `keccak256(abi.encode(keccak256(label), x, y))`, so it is known before deployment and only that
/// passkey can ever control it. Labels are unique, first come, first served (WAL-1 to WAL-3).
/// No owner, no admin, no upgrades.
contract PayeeAccountFactory {
    /// @notice The `PayeeAccount` implementation every wallet clones.
    address public immutable implementation;
    /// @notice Number of wallets created.
    uint256 public accountCount;
    /// @notice `keccak256(label)` => wallet.
    mapping(bytes32 => address) public accountOfHash;

    error LabelUnavailable(string label);

    event AccountCreated(
        bytes32 indexed labelHash,
        string label,
        address indexed account,
        bytes32 x,
        bytes32 y,
        address[] guardians,
        uint8 threshold
    );

    constructor(uint256 recoveryDelay) {
        implementation = address(new PayeeAccount(recoveryDelay));
    }

    /// @notice Creates `<label>.wallet.payee.eth` for the passkey (x, y), with up to 7 guardians of whom
    /// `threshold` must agree to recover it (an empty list and 0 for none). Anyone can submit (e.g. a relayer):
    /// the result is the same whoever sends it, and only the passkey controls the wallet.
    function createAccount(
        string calldata label,
        bytes32 x,
        bytes32 y,
        bytes calldata credentialId,
        address[] calldata guardians,
        uint8 threshold
    ) external returns (address account) {
        if (!available(label)) revert LabelUnavailable(label);
        account = LibClone.cloneDeterministic(implementation, salt(label, x, y));
        PayeeAccount(payable(account)).initialize(label, x, y, credentialId, guardians, threshold);
        accountOfHash[keccak256(bytes(label))] = account;
        unchecked {
            ++accountCount;
        }
        emit AccountCreated(keccak256(bytes(label)), label, account, x, y, guardians, threshold);
    }

    function salt(string calldata label, bytes32 x, bytes32 y) public pure returns (bytes32) {
        return keccak256(abi.encode(keccak256(bytes(label)), x, y));
    }

    /// @notice The wallet address for `label` and passkey (x, y), deployed or not.
    function addressOf(string calldata label, bytes32 x, bytes32 y) external view returns (address) {
        return LibClone.predictDeterministicAddress(implementation, salt(label, x, y), address(this));
    }

    /// @notice The wallet registered under `label`, or zero.
    function accountOf(string calldata label) external view returns (address) {
        return accountOfHash[keccak256(bytes(label))];
    }

    /// @notice True if `label` is well formed, not reserved and not taken.
    function available(string calldata label) public view returns (bool) {
        return
            isValidLabel(label) && !isReserved(label) && accountOfHash[keccak256(bytes(label))] == address(0);
    }

    /// @notice WAL-2: lowercase a-z, 0-9 and '-', 3 to 32 characters, no leading or trailing hyphen, no dots.
    function isValidLabel(string calldata label) public pure returns (bool) {
        bytes calldata b = bytes(label);
        if (b.length < 3 || b.length > 32) return false;
        if (b[0] == "-" || b[b.length - 1] == "-") return false;
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-")) return false;
        }
        return true;
    }

    /// @notice WAL-3: names no one can register, so no one can pose as Payee. Fixed at deployment.
    function isReserved(string calldata label) public pure returns (bool) {
        bytes32 h = keccak256(bytes(label));
        return h == keccak256("admin") || h == keccak256("api") || h == keccak256("app")
            || h == keccak256("docs") || h == keccak256("help") || h == keccak256("payee")
            || h == keccak256("root") || h == keccak256("security") || h == keccak256("support")
            || h == keccak256("system") || h == keccak256("vault") || h == keccak256("wallet")
            || h == keccak256("www");
    }
}

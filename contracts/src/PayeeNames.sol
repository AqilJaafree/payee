// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The parts of ENSv2's `UserRegistry` (contracts-v2, Sepolia) that Payee uses.
interface IUserRegistry {
    function register(
        string calldata label,
        address owner,
        address registry,
        address resolver,
        uint256 roleBitmap,
        uint64 expiry
    ) external returns (uint256 tokenId);
    function setSubregistry(uint256 anyId, address registry) external;
    function setParent(address parent, string calldata label) external;
    function getSubregistry(string calldata label) external view returns (address);
    function getResolver(string calldata label) external view returns (address);
}

/// @notice ENS's `VerifiableFactory`: CREATE2 proxies at `keccak256(abi.encode(msg.sender, salt))`.
interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
}

interface IPayeeHostRules {
    function isValidHost(string calldata host) external view returns (bool);
}

interface IPayeeAccounts {
    function accountOf(string calldata label) external view returns (address);
}

/// @title PayeeNames
/// @notice Real ENSv2 subnames for Payee wallets and vaults, so they show in the ENS app.
///
/// Wildcard resolution already makes every `<label>.wallet.payee.eth` and `<host>.vault.payee.eth` resolve.
/// This contract also writes the names into ENSv2 registries, one `UserRegistry` per level, deployed through
/// ENS's own `VerifiableFactory`:
///
///   - `publishWallet(label)`: registers `<label>.wallet.payee.eth` once the wallet exists.
///   - `publishHost(host)`: registers `<host>.vault.payee.eth`, creating the levels in between
///     (`xyz.vault.payee.eth`, `weather.xyz.vault.payee.eth`, …) as needed.
///
/// Anyone can publish; the result is the same whoever sends it. Each name's resolver is Payee's resolver, so
/// it keeps answering with the address computed from the name. This contract holds every name it registers
/// and is the only registrar of the registries it creates. It has no owner and no admin, nobody holds
/// `ROLE_UPGRADE` on those registries, and no name can be unregistered, repointed or transferred.
contract PayeeNames {
    /// ENSv2 `RegistryRolesLib`.
    uint256 internal constant ROLE_REGISTRAR = 1 << 0;
    uint256 internal constant ROLE_SET_PARENT = 1 << 8;
    uint256 internal constant ROLE_SET_SUBREGISTRY = 1 << 20;
    /// `UserRegistry.initialize((address account, uint256 roleBitmap)[] grants)`.
    bytes4 internal constant INITIALIZE = 0x37cb53a8;
    uint64 internal constant NEVER = type(uint64).max;

    IPayeeHostRules public immutable vaultFactory;
    IPayeeAccounts public immutable accountFactory;
    address public immutable vaultResolver;
    address public immutable walletResolver;
    IVerifiableFactory public immutable verifiableFactory;
    address public immutable registryImplementation;
    /// The registry for `vault.payee.eth`'s children and for `wallet.payee.eth`'s children. The owner of
    /// `payee.eth` sets them as the subregistries of `vault` and `wallet`.
    IUserRegistry public immutable vaultRegistry;
    IUserRegistry public immutable walletRegistry;

    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    error InvalidHost();
    error NoSuchWallet();
    error AlreadyPublished();

    event WalletPublished(string label, address account);
    event HostPublished(string host);
    event RegistryCreated(string name, address registry);

    constructor(
        IPayeeHostRules vaultFactory_,
        IPayeeAccounts accountFactory_,
        address vaultResolver_,
        address walletResolver_,
        IVerifiableFactory verifiableFactory_,
        address registryImplementation_,
        address parentRegistry
    ) {
        vaultFactory = vaultFactory_;
        accountFactory = accountFactory_;
        vaultResolver = vaultResolver_;
        walletResolver = walletResolver_;
        verifiableFactory = verifiableFactory_;
        registryImplementation = registryImplementation_;
        vaultRegistry = _newRegistry("root:vault", parentRegistry, "vault");
        walletRegistry = _newRegistry("root:wallet", parentRegistry, "wallet");
    }

    /// @notice Registers `<label>.wallet.payee.eth` for an existing Payee wallet.
    function publishWallet(string calldata label) external {
        address account = accountFactory.accountOf(label);
        if (account == address(0)) revert NoSuchWallet();
        if (walletRegistry.getResolver(label) != address(0)) revert AlreadyPublished();
        walletRegistry.register(label, address(this), address(0), walletResolver, 0, NEVER);
        emit WalletPublished(label, account);
    }

    /// @notice Registers `<host>.vault.payee.eth` and any missing level above it.
    function publishHost(string calldata host) external {
        if (!vaultFactory.isValidHost(host)) revert InvalidHost();
        bytes calldata b = bytes(host);
        IUserRegistry registry = vaultRegistry;
        uint256 end = b.length;
        while (true) {
            uint256 start = end;
            while (start > 0 && b[start - 1] != ".") --start;
            string memory label = string(b[start:end]);
            bool leaf = start == 0;
            if (registry.getResolver(label) == address(0)) {
                address sub = leaf ? address(0) : address(_newRegistry(string.concat("host:", string(b[start:])), address(registry), label));
                registry.register(label, address(this), sub, vaultResolver, ROLE_SET_SUBREGISTRY, NEVER);
                if (leaf) break;
                registry = IUserRegistry(sub);
            } else {
                if (leaf) revert AlreadyPublished();
                address sub = registry.getSubregistry(label);
                if (sub == address(0)) {
                    // Published earlier as a host of its own; give it a level below now.
                    sub = address(_newRegistry(string.concat("host:", string(b[start:])), address(registry), label));
                    registry.setSubregistry(uint256(keccak256(bytes(label))), sub);
                }
                registry = IUserRegistry(sub);
            }
            end = start - 1;
        }
        emit HostPublished(host);
    }

    /// @notice True if `<host>.vault.payee.eth` is registered.
    function isHostPublished(string calldata host) external view returns (bool) {
        bytes calldata b = bytes(host);
        IUserRegistry registry = vaultRegistry;
        uint256 end = b.length;
        while (true) {
            uint256 start = end;
            while (start > 0 && b[start - 1] != ".") --start;
            string memory label = string(b[start:end]);
            if (start == 0) return registry.getResolver(label) != address(0);
            registry = IUserRegistry(registry.getSubregistry(label));
            if (address(registry) == address(0)) return false;
            end = start - 1;
        }
        return false;
    }

    /// @notice True if `<label>.wallet.payee.eth` is registered.
    function isWalletPublished(string calldata label) external view returns (bool) {
        return walletRegistry.getResolver(label) != address(0);
    }

    /// @dev A `UserRegistry` proxy where only this contract can register names and nobody can upgrade it.
    function _newRegistry(string memory name, address parent, string memory label)
        internal
        returns (IUserRegistry registry)
    {
        Grant[] memory grants = new Grant[](1);
        grants[0] = Grant(address(this), ROLE_REGISTRAR | ROLE_SET_PARENT);
        registry = IUserRegistry(
            verifiableFactory.deployProxy(
                registryImplementation,
                uint256(keccak256(abi.encodePacked("payee.names:", name))),
                abi.encodeWithSelector(INITIALIZE, grants)
            )
        );
        registry.setParent(parent, label);
        emit RegistryCreated(name, address(registry));
    }

    /// The registries mint each name's token to this contract.
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == 0x4e2312e0; // ERC-165, ERC-1155 receiver
    }
}

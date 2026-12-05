// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeNames, IUserRegistry, IVerifiableFactory, IPayeeHostRules, IPayeeAccounts} from "../src/PayeeNames.sol";

interface IParentRegistry {
    function setSubregistry(uint256 anyId, address registry) external;
    function setResolver(uint256 anyId, address resolver) external;
    function getSubregistry(string calldata label) external view returns (address);
}

interface IUniversalResolverV2 {
    function findResolver(bytes calldata name) external view returns (address, bytes32, uint256);
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory, address);
}

interface IAccountFactory {
    function createAccount(string calldata, bytes32, bytes32, bytes calldata, address[] calldata, uint8) external returns (address);
}

interface IFactoryAddress {
    function addressOf(string calldata host) external view returns (address);
}

interface IUserRegistryFull is IUserRegistry {
    function latestOwnerOf(uint256 tokenId) external view returns (address);
    function getTokenId(uint256 anyId) external view returns (uint256);
    function getParent() external view returns (address, string memory);
    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool);
    function unregister(uint256 anyId) external;
    function setResolver(uint256 anyId, address resolver) external;
    function upgradeToAndCall(address impl, bytes calldata data) external payable;
}

/// Runs only on a Sepolia fork (needs ENSv2 and the deployed Payee contracts):
///   forge test --match-contract PayeeNamesForkTest --fork-url $SEPOLIA_RPC
contract PayeeNamesForkTest is Test {
    address constant PAYEE_ETH_OWNER = 0x377a3ec069CFc69780A6a02D3A3aDE83377DB6FF;
    IParentRegistry constant PAYEE_REGISTRY = IParentRegistry(0x1B6DB94573A7A5CF8D7c90D6130eD72a2444A0eE);
    IVerifiableFactory constant VERIFIABLE_FACTORY = IVerifiableFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant USER_REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;
    IUniversalResolverV2 constant UR = IUniversalResolverV2(0x24E1D8e068620B647CA097f961A61055f4f42D72);

    address constant VAULT_FACTORY = 0xec9E37B1Fc22C3472593d443141621B6343Fb4e7;
    address constant VAULT_RESOLVER = 0x67EFa24f121c94Be71B6ea31e4eafeB5Bf71420e;
    address constant ACCOUNT_FACTORY = 0xc2CE56601a7C1c8CFFD83e29F6AAADCeA63C571c;
    address constant WALLET_RESOLVER = 0x9a8ee5Fe9388132c75d1CaE62bf86Bf7dd03de52;

    PayeeNames names;

    function setUp() public {
        if (block.chainid != 11155111 || USER_REGISTRY_IMPL.code.length == 0 || VAULT_FACTORY.code.length == 0) {
            vm.skip(true);
        }
        names = new PayeeNames(
            IPayeeHostRules(VAULT_FACTORY),
            IPayeeAccounts(ACCOUNT_FACTORY),
            VAULT_RESOLVER,
            WALLET_RESOLVER,
            VERIFIABLE_FACTORY,
            USER_REGISTRY_IMPL,
            address(PAYEE_REGISTRY)
        );
        // What the payee.eth owner does once from /admin.
        vm.startPrank(PAYEE_ETH_OWNER);
        PAYEE_REGISTRY.setSubregistry(_id("vault"), address(names.vaultRegistry()));
        PAYEE_REGISTRY.setResolver(_id("vault"), VAULT_RESOLVER);
        PAYEE_REGISTRY.setSubregistry(_id("wallet"), address(names.walletRegistry()));
        PAYEE_REGISTRY.setResolver(_id("wallet"), WALLET_RESOLVER);
        vm.stopPrank();
    }

    function test_hostBecomesARealSubname() public {
        names.publishHost("api.weather.xyz");
        assertTrue(names.isHostPublished("api.weather.xyz"));
        assertTrue(names.isHostPublished("weather.xyz")); // levels above are real names too
        assertFalse(names.isHostPublished("shop.weather.xyz"));

        // Each level is a registry with a canonical parent, so the ENS app can name it.
        IUserRegistryFull xyz = IUserRegistryFull(names.vaultRegistry().getSubregistry("xyz"));
        IUserRegistryFull weather = IUserRegistryFull(xyz.getSubregistry("weather"));
        (address parent, string memory label) = weather.getParent();
        assertEq(parent, address(xyz));
        assertEq(label, "weather");
        assertEq(weather.getResolver("api"), VAULT_RESOLVER);
        assertEq(weather.latestOwnerOf(weather.getTokenId(_id("api"))), address(names));

        // Exact match now (offset 0), and it still resolves to the computed vault.
        bytes memory dns = _dns("api.weather.xyz.vault.payee.eth");
        (address resolver,, uint256 offset) = UR.findResolver(dns);
        assertEq(resolver, VAULT_RESOLVER);
        assertEq(offset, 0);
        assertEq(_addr(dns), IFactoryAddress(VAULT_FACTORY).addressOf("api.weather.xyz"));
    }

    function test_unpublishedHostsStillResolveByWildcard() public {
        names.publishHost("api.weather.xyz");
        bytes memory dns = _dns("shop.weather.xyz.vault.payee.eth");
        assertEq(_addr(dns), IFactoryAddress(VAULT_FACTORY).addressOf("shop.weather.xyz"));
        dns = _dns("example.com.vault.payee.eth");
        assertEq(_addr(dns), IFactoryAddress(VAULT_FACTORY).addressOf("example.com"));
    }

    function test_levelsAreShared() public {
        names.publishHost("api.weather.xyz");
        address xyz = names.vaultRegistry().getSubregistry("xyz");
        names.publishHost("shop.weather.xyz");
        assertEq(names.vaultRegistry().getSubregistry("xyz"), xyz);
        assertTrue(names.isHostPublished("shop.weather.xyz"));
        vm.expectRevert(PayeeNames.AlreadyPublished.selector); // already there as the level above
        names.publishHost("weather.xyz");
    }

    function test_hostThenSubdomain() public {
        names.publishHost("weather.xyz");
        names.publishHost("api.weather.xyz");
        assertTrue(names.isHostPublished("api.weather.xyz"));
        assertEq(
            _addr(_dns("api.weather.xyz.vault.payee.eth")), IFactoryAddress(VAULT_FACTORY).addressOf("api.weather.xyz")
        );
        assertEq(_addr(_dns("weather.xyz.vault.payee.eth")), IFactoryAddress(VAULT_FACTORY).addressOf("weather.xyz"));
    }

    function test_publishOnce() public {
        names.publishHost("api.weather.xyz");
        vm.expectRevert(PayeeNames.AlreadyPublished.selector);
        names.publishHost("api.weather.xyz");
    }

    function test_invalidHostRejected() public {
        vm.expectRevert(PayeeNames.InvalidHost.selector);
        names.publishHost("Not A Host");
    }

    function test_walletBecomesARealSubname() public {
        vm.expectRevert(PayeeNames.NoSuchWallet.selector);
        names.publishWallet("payee-names-test");

        address account = IAccountFactory(ACCOUNT_FACTORY)
            .createAccount("payee-names-test", bytes32(uint256(1)), bytes32(uint256(2)), hex"01", new address[](0), 0);
        names.publishWallet("payee-names-test");
        assertTrue(names.isWalletPublished("payee-names-test"));
        bytes memory dns = _dns("payee-names-test.wallet.payee.eth");
        (address resolver,, uint256 offset) = UR.findResolver(dns);
        assertEq(resolver, WALLET_RESOLVER);
        assertEq(offset, 0);
        assertEq(_addr(dns), account);

        vm.expectRevert(PayeeNames.AlreadyPublished.selector);
        names.publishWallet("payee-names-test");
    }

    function test_nobodyCanChangeTheNames() public {
        names.publishHost("api.weather.xyz");
        IUserRegistryFull root = IUserRegistryFull(address(names.vaultRegistry()));
        // Only PayeeNames is a registrar; nobody holds the upgrade role.
        assertTrue(root.hasRootRoles(1 << 0, address(names)));
        assertFalse(root.hasRootRoles(1 << 124, address(names)));
        assertFalse(root.hasRootRoles(1 << 124, PAYEE_ETH_OWNER));
        assertFalse(root.hasRootRoles(1 << 0, PAYEE_ETH_OWNER));

        vm.startPrank(PAYEE_ETH_OWNER);
        vm.expectRevert();
        root.register("evil", PAYEE_ETH_OWNER, address(0), address(0), 0, type(uint64).max);
        vm.expectRevert();
        root.setResolver(_id("xyz"), address(0xbad));
        vm.expectRevert();
        root.unregister(_id("xyz"));
        vm.expectRevert();
        root.upgradeToAndCall(address(0xbad), "");
        vm.stopPrank();
    }

    function _id(string memory label) internal pure returns (uint256) {
        return uint256(keccak256(bytes(label)));
    }

    function _addr(bytes memory dns) internal view returns (address) {
        bytes32 node = _namehash(dns, 0);
        (bytes memory result,) = UR.resolve(dns, abi.encodeWithSelector(0x3b3b57de, node));
        return abi.decode(result, (address));
    }

    function _namehash(bytes memory dns, uint256 i) internal pure returns (bytes32) {
        uint256 len = uint8(dns[i]);
        if (len == 0) return bytes32(0);
        bytes memory label = new bytes(len);
        for (uint256 j; j < len; ++j) label[j] = dns[i + 1 + j];
        return keccak256(abi.encodePacked(_namehash(dns, i + 1 + len), keccak256(label)));
    }

    function _dns(string memory name) internal pure returns (bytes memory out) {
        bytes memory b = bytes(name);
        out = new bytes(b.length + 2);
        uint256 mark;
        for (uint256 i; i <= b.length; ++i) {
            if (i == b.length || b[i] == ".") {
                out[mark] = bytes1(uint8(i - mark));
                for (uint256 j = mark; j < i; ++j) out[j + 1] = b[j];
                mark = i + 1;
            }
        }
    }
}

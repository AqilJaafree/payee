// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {PayeeVault} from "../src/PayeeVault.sol";
import {PayeeVaultResolver, IPayeeHosts} from "../src/PayeeVaultResolver.sol";
import {IDNSSEC} from "../src/dnssec/DnssecProof.sol";
import {MockDNSSEC, DnssecTestKit as Kit} from "./utils/DnssecTestKit.sol";

contract PayeeVaultResolverTest is Test {
    PayeeFactory factory;
    PayeeVaultResolver resolver;
    bytes constant PARENT = hex"057661756c740570617965650365746800"; // \x05vault\x05payee\x03eth\x00
    uint256 constant WINDOW = 1 hours;
    address alice = makeAddr("alice");

    function setUp() public {
        vm.warp(1_800_000_000);
        // Mock oracle at ORACLE_LOCAL, also when the suite runs on a Sepolia fork.
        vm.chainId(31337);
        vm.etch(factoryOracle(), address(new MockDNSSEC()).code);
        factory = new PayeeFactory(WINDOW, 60);
        resolver = new PayeeVaultResolver(IPayeeHosts(address(factory)), PARENT);
    }

    function factoryOracle() internal pure returns (address) {
        return address(uint160(uint256(keccak256("payee.local-dnssec-oracle"))));
    }

    function _name(string memory host) internal pure returns (bytes memory n) {
        n = Kit.dnsName(host);
        assembly { mstore(n, sub(mload(n), 1)) } // drop the root byte
        n = abi.encodePacked(n, PARENT);
    }

    function _addr(string memory host) internal view returns (address) {
        return
            abi.decode(
                resolver.resolve(_name(host), abi.encodeWithSelector(0x3b3b57de, bytes32(0))), (address)
            );
    }

    function _text(string memory host, string memory key) internal view returns (string memory) {
        return abi.decode(
            resolver.resolve(_name(host), abi.encodeWithSelector(0x59d1d43c, bytes32(0), key)), (string)
        );
    }

    function _claim(string memory host, address who) internal {
        uint32 t = uint32(block.timestamp);
        IDNSSEC.RRSetWithSignature[] memory p = Kit.proof(host, who, t - 1 hours, 7 days, t - 60);
        vm.prank(who);
        factory.claim(host, p, address(0));
        vm.warp(block.timestamp + WINDOW);
        t = uint32(block.timestamp);
        factory.finalizeClaim(host, Kit.proof(host, who, t - 1 hours, 7 days, t - 60));
    }

    // RES-1, RES-2: every host resolves, registered or not, deployed or not.
    function test_anyHostResolvesToItsVault() public view {
        assertEq(_addr("example.com"), factory.addressOf("example.com"));
        assertEq(_addr("api.weather.xyz"), factory.addressOf("api.weather.xyz"));
        assertTrue(_addr("api.weather.xyz") != _addr("weather.xyz")); // subdomains are distinct
        assertEq(resolver.hostOf(_name("api.weather.xyz")), "api.weather.xyz");
        assertEq(factory.addressOf("example.com").code.length, 0);
    }

    function test_coinTypes() public view {
        bytes memory n = _name("example.com");
        bytes memory want = abi.encodePacked(factory.addressOf("example.com"));
        bytes memory eth = resolver.resolve(n, abi.encodeWithSelector(0xf1cb7e06, bytes32(0), uint256(60)));
        assertEq(abi.decode(eth, (bytes)), want);
        bytes memory chain =
            resolver.resolve(n, abi.encodeWithSelector(0xf1cb7e06, bytes32(0), 0x80000000 | block.chainid));
        assertEq(abi.decode(chain, (bytes)), want);
        bytes memory btc = resolver.resolve(n, abi.encodeWithSelector(0xf1cb7e06, bytes32(0), uint256(0)));
        assertEq(abi.decode(btc, (bytes)).length, 0);
    }

    // RES-4
    function test_onlyAsciiHostsResolve() public view {
        assertEq(_addr("xn--bcher-kva.de"), factory.addressOf("xn--bcher-kva.de")); // bücher.de in punycode
        assertEq(_addr(unicode"bücher.de"), address(0));
        assertEq(_addr("Example.com"), address(0));
        assertEq(_addr("localhost"), address(0)); // a single label isn't a host
        assertEq(_text(unicode"bücher.de", "url"), "");
    }

    function test_parentResolvesToNothing() public view {
        bytes memory r = resolver.resolve(PARENT, abi.encodeWithSelector(0x3b3b57de, bytes32(0)));
        assertEq(abi.decode(r, (address)), address(0));
    }

    function test_rejectsNamesOutsideParent() public {
        vm.expectRevert(PayeeVaultResolver.UnsupportedName.selector);
        resolver.resolve(
            hex"05616c6963650677616c6c65740570617965650365746800",
            abi.encodeWithSelector(0x3b3b57de, bytes32(0))
        ); // alice.wallet.payee.eth
        vm.expectRevert(PayeeVaultResolver.UnsupportedName.selector);
        resolver.resolve(hex"076578616d706c6503636f6d00", abi.encodeWithSelector(0x3b3b57de, bytes32(0)));
    }

    function test_unsupportedRecordReverts() public {
        vm.expectRevert(
            abi.encodeWithSelector(PayeeVaultResolver.UnsupportedRecord.selector, bytes4(0xbc1c58d1))
        );
        resolver.resolve(_name("example.com"), abi.encodeWithSelector(0xbc1c58d1, bytes32(0)));
    }

    // RES-3
    function test_textRecords() public {
        assertEq(_text("example.com", "payee.status"), "unclaimed");
        assertEq(_text("example.com", "url"), "https://example.com");
        assertEq(_text("example.com", "description"), "Payee vault for example.com");
        assertEq(_text("example.com", "avatar"), "");

        _claim("example.com", alice);
        assertEq(_text("example.com", "payee.status"), "claimed");

        string memory key = "agent-registration[0x000000000000000000000000000000000000dead][42]";
        PayeeVault vault = PayeeVault(payable(factory.addressOf("example.com")));
        vm.prank(alice);
        vault.setText(key, "1");
        assertEq(_text("example.com", key), "1");

        vm.expectRevert(PayeeVault.NotOwner.selector);
        vault.setText("avatar", "x");

        // A new owner starts with no records.
        address bob = makeAddr("bob");
        vm.warp(block.timestamp + 1 days);
        _claim("example.com", bob);
        assertEq(_text("example.com", key), "");
    }

    function test_statusDuringClaim() public {
        uint32 t = uint32(block.timestamp);
        vm.prank(alice);
        factory.claim("example.com", Kit.proof("example.com", alice, t - 1 hours, 7 days, t - 60), address(0));
        assertEq(_text("example.com", "payee.status"), "claimPending");
    }

    function test_supportsEnsip10() public view {
        assertTrue(resolver.supportsInterface(0x9061b923));
        assertTrue(resolver.supportsInterface(0x01ffc9a7));
    }
}

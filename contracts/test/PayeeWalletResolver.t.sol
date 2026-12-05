// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeAccountFactory} from "../src/PayeeAccountFactory.sol";
import {PayeeWalletResolver, IAccountDirectory} from "../src/PayeeWalletResolver.sol";

contract PayeeWalletResolverTest is Test {
    PayeeAccountFactory factory;
    PayeeWalletResolver resolver;
    bytes constant PARENT = hex"0677616c6c65740570617965650365746800"; // \x06wallet\x05payee\x03eth\x00
    address alice;

    function _dns(string memory label) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(bytes(label).length), label, PARENT);
    }

    function setUp() public {
        factory = new PayeeAccountFactory(2 days);
        resolver = new PayeeWalletResolver(IAccountDirectory(address(factory)), PARENT);
        (uint256 x, uint256 y) = vm.publicKeyP256(0xA11CE);
        alice = factory.createAccount("alice", bytes32(x), bytes32(y), hex"01", new address[](0), 0);
    }

    function test_resolvesRegisteredName() public view {
        bytes memory r = resolver.resolve(_dns("alice"), abi.encodeWithSelector(0x3b3b57de, bytes32(0)));
        assertEq(abi.decode(r, (address)), alice);
    }

    function test_coinTypes() public view {
        bytes memory eth =
            resolver.resolve(_dns("alice"), abi.encodeWithSelector(0xf1cb7e06, bytes32(0), uint256(60)));
        assertEq(abi.decode(eth, (bytes)), abi.encodePacked(alice));
        bytes memory chain = resolver.resolve(
            _dns("alice"), abi.encodeWithSelector(0xf1cb7e06, bytes32(0), 0x80000000 | block.chainid)
        );
        assertEq(abi.decode(chain, (bytes)), abi.encodePacked(alice));
        bytes memory btc =
            resolver.resolve(_dns("alice"), abi.encodeWithSelector(0xf1cb7e06, bytes32(0), uint256(0)));
        assertEq(abi.decode(btc, (bytes)).length, 0);
    }

    function test_unregisteredResolvesToNothing() public view {
        bytes memory r = resolver.resolve(_dns("nobody"), abi.encodeWithSelector(0x3b3b57de, bytes32(0)));
        assertEq(abi.decode(r, (address)), address(0));
    }

    function test_parentResolvesToNothing() public view {
        bytes memory r = resolver.resolve(PARENT, abi.encodeWithSelector(0x3b3b57de, bytes32(0)));
        assertEq(abi.decode(r, (address)), address(0));
    }

    function test_rejectsOtherNames() public {
        bytes memory deep = abi.encodePacked(hex"0161", _dns("alice")); // a.alice.wallet.payee.eth
        vm.expectRevert(PayeeWalletResolver.UnsupportedName.selector);
        resolver.resolve(deep, abi.encodeWithSelector(0x3b3b57de, bytes32(0)));
        vm.expectRevert(PayeeWalletResolver.UnsupportedName.selector);
        resolver.resolve(
            hex"05616c696365057661756c740570617965650365746800",
            abi.encodeWithSelector(0x3b3b57de, bytes32(0))
        ); // alice.vault.payee.eth
    }

    function test_supportsEnsip10() public view {
        assertTrue(resolver.supportsInterface(0x9061b923));
        assertTrue(resolver.supportsInterface(0x01ffc9a7));
    }
}

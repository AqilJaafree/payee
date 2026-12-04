// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";

/// The shared vectors the verify library is tested against must still match these contracts. If this fails
/// after a contract change, regenerate them: `forge script script/Vectors.s.sol`.
contract VectorsTest is Test {
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    function test_sharedVectorsMatchContracts() public {
        vm.chainId(31337);
        string memory json = vm.readFile("../packages/verify/test/vectors.json");
        (bool ok, bytes memory ret) = CREATE2_DEPLOYER.call(
            abi.encodePacked(
                bytes32(0), type(PayeeFactory).creationCode, abi.encode(uint256(900), uint256(60))
            )
        );
        assertTrue(ok);
        PayeeFactory factory = PayeeFactory(address(bytes20(ret)));
        assertEq(address(factory), vm.parseJsonAddress(json, ".factory"), "factory moved: regenerate vectors");
        assertEq(factory.vaultInitCodeHash(), vm.parseJsonBytes32(json, ".vaultInitCodeHash"));

        uint256 n;
        for (; vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(n), "]")); ++n) {
            string memory k = string.concat(".vectors[", vm.toString(n), "]");
            string memory host = vm.parseJsonString(json, string.concat(k, ".host"));
            assertEq(keccak256(bytes(host)), vm.parseJsonBytes32(json, string.concat(k, ".hostHash")));
            assertEq(factory.isValidHost(host), vm.parseJsonBool(json, string.concat(k, ".valid")), host);
            assertEq(factory.addressOf(host), vm.parseJsonAddress(json, string.concat(k, ".address")), host);
        }
        assertGt(n, 10);
    }
}

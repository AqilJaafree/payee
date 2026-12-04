// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {PayeeAccountFactory} from "../src/PayeeAccountFactory.sol";
import {PayeeWalletResolver, IAccountDirectory} from "../src/PayeeWalletResolver.sol";

/// Deploys PayeeAccountFactory and PayeeWalletResolver through the deterministic CREATE2 deployer,
/// so the addresses depend only on the bytecode and arguments, not on who deploys.
///   RECOVERY_DELAY  seconds (default 2 days; use a few minutes for the demo, and say so)
///   WALLET_PARENT   DNS-encoded parent name (default wallet.payee.eth)
/// After deploying, the owner of payee.eth points wallet.payee.eth at the resolver (app: /admin → ENS setup).
contract DeployAccounts is Script {
    function run() external returns (PayeeAccountFactory factory, PayeeWalletResolver resolver) {
        uint256 delay = vm.envOr("RECOVERY_DELAY", uint256(2 days));
        bytes memory parent = vm.envOr("WALLET_PARENT", bytes(hex"0677616c6c65740570617965650365746800"));
        vm.startBroadcast();
        factory = new PayeeAccountFactory{salt: bytes32(0)}(delay);
        resolver = new PayeeWalletResolver{salt: bytes32(0)}(IAccountDirectory(address(factory)), parent);
        vm.stopBroadcast();
        console.log("PayeeAccountFactory  ", address(factory));
        console.log("implementation       ", factory.implementation());
        console.log("PayeeWalletResolver  ", address(resolver));
        console.log("recovery delay (s)   ", delay);
        console.log("deploy block         ", block.number);
    }
}

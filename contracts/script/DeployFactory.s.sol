// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {PayeeVaultResolver, IPayeeHosts} from "../src/PayeeVaultResolver.sol";
import {PayeeVerifier, IPayeeFactoryView} from "../src/PayeeVerifier.sol";

/// Deploys PayeeFactory (and, from its constructor, the vault implementation), PayeeVaultResolver and
/// PayeeVerifier
/// through the keyless deterministic CREATE2 deployer (FAC-3). The address depends only on the bytecode,
/// WINDOW and WITHDRAW_DELAY, so the same settings give the same factory on every supported chain.
///   WINDOW          claim challenge window, seconds (default 15 minutes: demo; say so on stage)
///   WITHDRAW_DELAY  vault withdraw delay, seconds (default 60: demo; production 24 hours)
///   VAULT_PARENT    DNS-encoded parent name (default vault.payee.eth)
/// After deploying, the owner of payee.eth points vault.payee.eth at the resolver (app: /admin → ENS setup).
contract DeployFactory is Script {
    function run() external returns (PayeeFactory factory, PayeeVaultResolver resolver, PayeeVerifier verifier) {
        uint256 window = vm.envOr("WINDOW", uint256(15 minutes));
        uint256 withdrawDelay = vm.envOr("WITHDRAW_DELAY", uint256(60));
        bytes memory parent = vm.envOr("VAULT_PARENT", bytes(hex"057661756c740570617965650365746800"));
        vm.startBroadcast();
        factory = new PayeeFactory{salt: bytes32(0)}(window, withdrawDelay);
        resolver = new PayeeVaultResolver{salt: bytes32(0)}(IPayeeHosts(address(factory)), parent);
        verifier = new PayeeVerifier{salt: bytes32(0)}(IPayeeFactoryView(address(factory)));
        vm.stopBroadcast();
        console.log("PayeeFactory         ", address(factory));
        console.log("vault implementation ", factory.vaultImplementation());
        console.log("PayeeVaultResolver   ", address(resolver));
        console.log("PayeeVerifier        ", address(verifier));
        console.log("vault init code hash ", vm.toString(factory.vaultInitCodeHash()));
        console.log("DNSSEC oracle        ", address(factory.oracle()));
        console.log("window (s)           ", window);
        console.log("withdraw delay (s)   ", withdrawDelay);
        console.log("deploy block         ", block.number);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {PayeeRouter, IPayeeAddressOf} from "../src/PayeeRouter.sol";

/// [Bloxchain] Deploys PayeeRouter (RTR-1 … RTR-5) through the keyless deterministic CREATE2 deployer, so its
/// address depends only on the bytecode and the factory it reads.
///   PAYEE_FACTORY  the PayeeFactory to read (default: the Sepolia deployment)
/// Sepolia now prices new code far above what forge's local EVM estimates (the deploy took 4.55M gas), so a
/// broadcast with forge's estimate runs out of gas. Pass --gas-estimate-multiplier 300, or send the same
/// calldata to the CREATE2 deployer with `cast send --gas-limit 7000000`.
contract DeployRouter is Script {
    function run() external returns (PayeeRouter router) {
        address factory = vm.envOr("PAYEE_FACTORY", address(0xec9E37B1Fc22C3472593d443141621B6343Fb4e7));
        vm.startBroadcast();
        router = new PayeeRouter{salt: bytes32(0)}(IPayeeAddressOf(factory));
        vm.stopBroadcast();
        console.log("PayeeRouter  ", address(router));
        console.log("PayeeFactory ", factory);
        console.log("deploy block ", block.number);
    }
}

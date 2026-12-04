// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {DnssecTestKit} from "../test/utils/DnssecTestKit.sol";

/// LOCAL REHEARSAL ONLY. Claims a host with a synthetic DNSSEC proof, for a chain whose oracle has been
/// replaced by `MockDNSSEC` (anvil, or an anvil fork after `anvil_setCode` on the oracle address). On a
/// real chain the oracle checks signatures and these proofs are rejected.
///   FACTORY  PayeeFactory address
///   HOST     host to claim
///   PHASE    claim | finalize
///   GUARDIAN optional guardian for the claim
/// Run `claim`, move time past the window (`cast rpc evm_increaseTime <WINDOW>`), then `finalize`.
/// Broadcast with the key of the address that the proof names (the new owner).
contract LocalClaim is Script {
    function run() external {
        PayeeFactory factory = PayeeFactory(vm.envAddress("FACTORY"));
        string memory host = vm.envString("HOST");
        bytes32 phase = keccak256(bytes(vm.envString("PHASE")));
        vm.startBroadcast();
        (, address owner,) = vm.readCallers();
        uint32 t = uint32(block.timestamp - 1 hours);
        if (phase == keccak256("claim")) {
            uint64 end = factory.claim(
                host, DnssecTestKit.proof(host, owner, t, 7 days, t), vm.envOr("GUARDIAN", address(0))
            );
            console.log("claim opened for", owner, "window ends", end);
        } else if (phase == keccak256("finalize")) {
            address vault = factory.finalizeClaim(host, DnssecTestKit.proof(host, owner, t, 7 days, t));
            console.log("claim final; vault", vault);
        } else {
            revert("PHASE must be claim or finalize");
        }
        vm.stopBroadcast();
    }
}

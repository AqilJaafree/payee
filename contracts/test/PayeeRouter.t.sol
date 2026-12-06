// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {PayeeRouter, IPayeeAddressOf} from "../src/PayeeRouter.sol";
import {MockERC20} from "solady-test/utils/mocks/MockERC20.sol";
import {MockDNSSEC} from "./utils/DnssecTestKit.sol";

/// A token that returns false instead of reverting.
contract FalseToken {
    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }
}

/// RTR-1 … RTR-5 and RTR-7 (the fork test with a real Bloxchain account is services/scripts/blox-*.ts).
contract PayeeRouterTest is Test {
    PayeeFactory factory;
    PayeeRouter router;
    MockERC20 usdc;

    string constant HOST = "api.weather.xyz";
    address payer = makeAddr("payer");
    address attacker = makeAddr("attacker");
    address vault;

    event Paid(
        address indexed payer,
        bytes32 indexed requestId,
        string host,
        address indexed vault,
        address token,
        uint256 amount,
        bool held
    );

    function setUp() public {
        vm.chainId(31337);
        vm.etch(
            address(uint160(uint256(keccak256("payee.local-dnssec-oracle")))), address(new MockDNSSEC()).code
        );
        factory = new PayeeFactory(1 days, 60);
        router = new PayeeRouter(IPayeeAddressOf(address(factory)));
        usdc = new MockERC20("USDC", "USDC", 6);
        vault = factory.addressOf(HOST);
        _claimed(HOST, makeAddr("seller"));
        usdc.mint(payer, 100e6);
        vm.startPrank(payer);
        usdc.approve(address(router), 50e6);
        router.setRoutineLimit(address(usdc), 1e6);
        vm.stopPrank();
    }

    /// Marks `host` as owned in the factory (a DNSSEC claim is covered by the factory's own tests).
    function _claimed(string memory host, address owner) internal {
        vm.mockCall(
            address(factory),
            abi.encodeCall(PayeeFactory.ownerOf, (keccak256(bytes(host)))),
            abi.encode(owner)
        );
    }

    function test_RTR6_routinePaymentNeedsAClaimedHost() public {
        string memory fresh = "fresh.weather.xyz";
        address freshVault = factory.addressOf(fresh);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.HostUnclaimed.selector, fresh));
        router.payHost(fresh, freshVault, address(usdc), 0.01e6, "u1");
        assertEq(usdc.balanceOf(freshVault), 0);
    }

    function test_RTR6_unclaimedHostCanBePaidOnTheHeldPath() public {
        string memory fresh = "fresh.weather.xyz";
        address freshVault = factory.addressOf(fresh);
        vm.prank(payer);
        assertEq(router.payHostHeld(fresh, freshVault, address(usdc), 2e6, "u1"), freshVault);
        assertEq(usdc.balanceOf(freshVault), 2e6);
    }

    function test_RTR6_claimedHostIsPaidOnceClaimed() public {
        string memory fresh = "fresh.weather.xyz";
        address freshVault = factory.addressOf(fresh);
        _claimed(fresh, makeAddr("fresh owner"));
        vm.prank(payer);
        assertEq(router.payHost(fresh, freshVault, address(usdc), 0.01e6, "u1"), freshVault);
    }

    function test_RTR6_malformedHostStillReportsInvalidHost() public {
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.InvalidHost.selector, "Bad.Host"));
        router.payHost("Bad.Host", vault, address(usdc), 0.01e6, "u1");
    }

    function test_RTR1_paysTheHostsVault() public {
        vm.expectEmit(address(router));
        emit Paid(payer, "r1", HOST, vault, address(usdc), 0.01e6, false);
        vm.prank(payer);
        assertEq(router.payHost(HOST, vault, address(usdc), 0.01e6, "r1"), vault);
        assertEq(usdc.balanceOf(vault), 0.01e6);
        assertEq(vault.code.length, 0, "vault need not be deployed");
    }

    function test_RTR1_refusesAnyOtherPayTo() public {
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.PayToMismatch.selector, HOST, vault, attacker));
        router.payHost(HOST, attacker, address(usdc), 0.01e6, "r1");
        assertEq(usdc.balanceOf(attacker), 0);
    }

    function test_RTR1_refusesOverTheRoutineLimit() public {
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.OverRoutineLimit.selector, 5e6, 1e6));
        router.payHost(HOST, vault, address(usdc), 5e6, "r1");
    }

    function test_RTR1_noLimitSetMeansNothingRoutine() public {
        usdc.mint(attacker, 1e6);
        vm.startPrank(attacker);
        usdc.approve(address(router), 1e6);
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.OverRoutineLimit.selector, 1, 0));
        router.payHost(HOST, vault, address(usdc), 1, "r1");
        vm.stopPrank();
    }

    function test_RTR2_heldPaymentHasNoLimitButSameRule() public {
        vm.startPrank(payer);
        vm.expectEmit(address(router));
        emit Paid(payer, "h1", HOST, vault, address(usdc), 5e6, true);
        router.payHostHeld(HOST, vault, address(usdc), 5e6, "h1");
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.PayToMismatch.selector, HOST, vault, attacker));
        router.payHostHeld(HOST, attacker, address(usdc), 5e6, "h2");
        vm.stopPrank();
        assertEq(usdc.balanceOf(vault), 5e6);
    }

    function test_RTR3_limitIsPerCallerAndToken() public {
        vm.prank(attacker);
        router.setRoutineLimit(address(usdc), 1000e6);
        assertEq(router.routineLimit(payer, address(usdc)), 1e6, "someone else's limit doesn't change mine");
        assertEq(router.routineLimit(attacker, address(usdc)), 1000e6);
    }

    function test_RTR4_requestIdIsSingleUsePerPayer() public {
        vm.startPrank(payer);
        router.payHost(HOST, vault, address(usdc), 1, "r1");
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.RequestReplayed.selector, bytes32("r1")));
        router.payHost(HOST, vault, address(usdc), 1, "r1");
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.RequestReplayed.selector, bytes32("r1")));
        router.payHostHeld(HOST, vault, address(usdc), 1, "r1");
        vm.stopPrank();
    }

    function test_RTR5_insufficientAllowanceReverts() public {
        vm.startPrank(payer);
        usdc.approve(address(router), 0.5e6);
        vm.expectRevert(TransferFromFailed.selector);
        router.payHost(HOST, vault, address(usdc), 1e6, "r1");
        vm.stopPrank();
    }

    function test_RTR5_tokenReturningFalseReverts() public {
        FalseToken bad = new FalseToken();
        vm.startPrank(payer);
        router.setRoutineLimit(address(bad), 1e6);
        vm.expectRevert(TransferFromFailed.selector);
        router.payHost(HOST, vault, address(bad), 1, "r1");
        vm.stopPrank();
    }

    function test_RTR5_holdsNothingAndHasNoAdmin() public {
        vm.prank(payer);
        router.payHost(HOST, vault, address(usdc), 1e6, "r1");
        assertEq(usdc.balanceOf(address(router)), 0);
        (bool ok,) = address(router).call(abi.encodeWithSignature("owner()"));
        assertFalse(ok, "no owner()");
    }

    function test_zeroAmountAndBadHostRevert() public {
        vm.startPrank(payer);
        vm.expectRevert(PayeeRouter.ZeroAmount.selector);
        router.payHost(HOST, vault, address(usdc), 0, "r1");
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.InvalidHost.selector, "https://x"));
        router.payHost("https://x", vault, address(usdc), 1, "r2");
        vm.stopPrank();
    }

    function testFuzz_onlyTheVaultIsPayable(address payTo) public {
        vm.assume(payTo != vault);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(PayeeRouter.PayToMismatch.selector, HOST, vault, payTo));
        router.payHost(HOST, payTo, address(usdc), 1, "r1");
    }

    error TransferFromFailed();
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, Vm} from "forge-std/Test.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {PayeeVault} from "../src/PayeeVault.sol";
import {IDNSSEC} from "../src/dnssec/DnssecProof.sol";
import {MockERC20} from "solady-test/utils/mocks/MockERC20.sol";
import {MockDNSSEC, DnssecTestKit as Kit} from "./utils/DnssecTestKit.sol";

/// Tests named after the PRD section 7 requirement IDs that the other suites cover only in passing.
/// The full ID → test map is in contracts/README.md ("Requirement coverage").
contract RequirementsTest is Test {
    PayeeFactory factory;

    string constant HOST = "example.com";
    bytes32 hostHash = keccak256(bytes(HOST));
    uint256 constant WINDOW = 3 days;
    uint256 constant WITHDRAW_DELAY = 1 days;
    uint32 constant V = 7 days;

    /// The keyless deterministic CREATE2 deployer (same address on every chain).
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    bytes constant CREATE2_DEPLOYER_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    address alice = makeAddr("alice");
    address mallory = makeAddr("mallory");
    address guardian = makeAddr("guardian");
    address stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.chainId(31337);
        vm.etch(factoryOracle(), address(new MockDNSSEC()).code);
        factory = new PayeeFactory(WINDOW, WITHDRAW_DELAY);
    }

    function factoryOracle() internal pure returns (address) {
        return address(uint160(uint256(keccak256("payee.local-dnssec-oracle"))));
    }

    function _proof(address who, uint32 dsAgo) internal view returns (IDNSSEC.RRSetWithSignature[] memory) {
        uint32 now_ = uint32(block.timestamp);
        return Kit.proof(HOST, who, now_ - dsAgo, V, now_ - 60);
    }

    function _claimAndFinalize(address who, address g) internal returns (PayeeVault) {
        vm.prank(who);
        factory.claim(HOST, _proof(who, 1 hours), g);
        vm.warp(block.timestamp + WINDOW);
        return PayeeVault(payable(factory.finalizeClaim(HOST, _proof(who, 1 hours))));
    }

    function _status() internal view returns (PayeeFactory.Status s, address c, uint64 end) {
        return factory.status(hostHash);
    }

    // ------------------------------------------------------------------ FAC-3

    /// Through the keyless deployer, the factory address depends only on its bytecode and settings, so it is
    /// the same on every supported chain, and every vault address with it. The Sepolia deployment is this one.
    function test_FAC3_sameFactoryOnEveryChainThroughTheKeylessDeployer() public {
        bytes memory initCode = abi.encodePacked(type(PayeeFactory).creationCode, abi.encode(uint256(900), uint256(60)));
        if (CREATE2_DEPLOYER.code.length == 0) vm.etch(CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE);

        uint256 snap = vm.snapshotState();
        address onLocal = _deployThroughKeyless(initCode);
        string memory localVault = vm.toString(PayeeFactory(onLocal).addressOf(HOST));
        vm.revertToState(snap);

        vm.chainId(11155111);
        address onSepolia = _deployThroughKeyless(initCode);
        assertEq(onSepolia, onLocal, "factory address differs between chains");
        assertEq(vm.toString(PayeeFactory(onSepolia).addressOf(HOST)), localVault, "vault address differs");
        assertEq(onSepolia, vm.computeCreate2Address(bytes32(0), keccak256(initCode), CREATE2_DEPLOYER));
        assertEq(onSepolia, 0xec9E37B1Fc22C3472593d443141621B6343Fb4e7, "not the Sepolia deployment");
    }

    function _deployThroughKeyless(bytes memory initCode) internal returns (address a) {
        (bool ok, bytes memory out) = CREATE2_DEPLOYER.call(abi.encodePacked(bytes32(0), initCode));
        require(ok && out.length == 20, "keyless deploy failed");
        a = address(bytes20(out));
    }

    // ------------------------------------------------------------------ FAC-10

    function test_FAC10_viewsThroughEveryStatus() public {
        (PayeeFactory.Status s, address c, uint64 end) = _status();
        assertEq(uint8(s), uint8(PayeeFactory.Status.Unclaimed));
        assertEq(c, address(0));
        assertEq(end, 0);
        assertEq(factory.ownerOf(hostHash), address(0));
        assertEq(factory.guardianOf(hostHash), address(0));

        vm.prank(alice);
        uint64 e1 = factory.claim(HOST, _proof(alice, 1 hours), guardian);
        (s, c, end) = _status();
        assertEq(uint8(s), uint8(PayeeFactory.Status.ClaimPending));
        assertEq(c, alice);
        assertEq(end, e1);
        assertEq(factory.ownerOf(hostHash), address(0), "no owner until finalised");

        vm.warp(e1);
        factory.finalizeClaim(HOST, _proof(alice, 1 hours));
        (s, c, end) = _status();
        assertEq(uint8(s), uint8(PayeeFactory.Status.Claimed));
        assertEq(c, address(0));
        assertEq(factory.ownerOf(hostHash), alice);
        assertEq(factory.guardianOf(hostHash), guardian);
        assertEq(factory.ownerEpoch(hostHash), 1);
        assertGt(factory.freshnessOf(hostHash), 0);

        vm.warp(block.timestamp + 10 days);
        vm.prank(mallory);
        uint64 e2 = factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        (s, c, end) = _status();
        assertEq(uint8(s), uint8(PayeeFactory.Status.ChangePending));
        assertEq(c, mallory);
        assertEq(end, e2);
        assertEq(factory.ownerOf(hostHash), alice, "owner unchanged while pending");
    }

    // ------------------------------------------------------------------ FAC-11

    function test_FAC11_eventsForEveryClaimStep() public {
        address vault = factory.addressOf(HOST);

        vm.expectEmit(true, true, true, true, address(factory));
        emit PayeeFactory.ClaimOpened(
            hostHash, HOST, alice, guardian, address(0), _freshness(1 hours), uint64(block.timestamp + WINDOW)
        );
        vm.prank(alice);
        factory.claim(HOST, _proof(alice, 1 hours), guardian);

        vm.warp(block.timestamp + WINDOW);
        vm.expectEmit(true, true, true, true, address(factory));
        emit PayeeFactory.VaultDeployed(hostHash, vault);
        vm.expectEmit(true, true, true, true, address(factory));
        emit PayeeFactory.ClaimFinalized(hostHash, HOST, address(0), alice, guardian, 1, vault);
        factory.finalizeClaim(HOST, _proof(alice, 1 hours));

        vm.warp(block.timestamp + 10 days);
        vm.prank(mallory);
        factory.claim(HOST, _proof(mallory, 2 hours), address(0));
        vm.warp(block.timestamp + 1 hours);
        vm.expectEmit(true, true, true, true, address(factory));
        emit PayeeFactory.ClaimDefended(hostHash, mallory, alice, _freshness(1 hours));
        factory.defend(HOST, _proof(alice, 1 hours));
    }

    function test_FAC11_abandonedClaimLapsesWithAnEvent() public {
        vm.prank(mallory);
        uint64 end = factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        vm.warp(end + WINDOW); // never finalised: lapses at end + WINDOW

        vm.recordLogs();
        vm.prank(alice);
        factory.claim(HOST, _proof(alice, 1 hours), guardian);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs[0].topics[0], PayeeFactory.ClaimLapsed.selector);
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(mallory))));
        assertEq(logs[1].topics[0], PayeeFactory.ClaimOpened.selector);
    }

    /// Freshness the factory records for `_proof(_, dsAgo)`: DS inception in the high bits, TXT as tie-break.
    function _freshness(uint32 dsAgo) internal view returns (uint64) {
        return (uint64(uint32(block.timestamp) - dsAgo) << 32) | uint64(uint32(block.timestamp) - 60);
    }

    // ------------------------------------------------------------------ VLT-1

    function test_VLT1_receivesEthAndTokensBeforeAndAfterDeployment() public {
        MockERC20 usdc = new MockERC20("USD Coin", "USDC", 6);
        address vault = factory.addressOf(HOST);

        vm.deal(stranger, 2 ether);
        vm.prank(stranger);
        (bool ok,) = vault.call{value: 1 ether}("");
        assertTrue(ok);
        usdc.mint(vault, 5e6);

        factory.deploy(hostHash);
        vm.prank(stranger);
        (ok,) = vault.call{value: 1 ether}("");
        assertTrue(ok, "deployed vault accepts ETH");
        usdc.mint(vault, 7e6);

        assertEq(vault.balance, 2 ether);
        assertEq(usdc.balanceOf(vault), 12e6);
    }

    // ------------------------------------------------------------------ VLT-2

    function test_VLT2_onlyTheLiveOwnerRequestsAndTheDelayIsFixed() public {
        PayeeVault v = _claimAndFinalize(alice, guardian);
        vm.deal(address(v), 1 ether);

        vm.prank(guardian);
        vm.expectRevert(PayeeVault.NotOwner.selector);
        v.requestWithdraw(address(0), guardian, 1 ether);

        vm.expectEmit(true, true, true, true, address(v));
        emit PayeeVault.WithdrawRequested(0, address(0), alice, 1 ether, uint64(block.timestamp + WITHDRAW_DELAY));
        vm.prank(alice);
        uint256 id = v.requestWithdraw(address(0), alice, 1 ether);
        (,,, uint64 executeAt,,) = v.withdrawals(id);
        assertEq(executeAt, block.timestamp + WITHDRAW_DELAY);
        assertEq(v.withdrawDelay(), WITHDRAW_DELAY);

        // Ownership is read live from the factory: once Mallory takes over, Alice can't request.
        vm.warp(block.timestamp + 10 days);
        vm.prank(mallory);
        factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        vm.warp(block.timestamp + WINDOW);
        factory.finalizeClaim(HOST, _proof(mallory, 1 hours));
        vm.prank(alice);
        vm.expectRevert(PayeeVault.NotOwner.selector);
        v.requestWithdraw(address(0), alice, 1 ether);
    }

    // ------------------------------------------------------------------ VLT-3

    function test_VLT3_anyoneExecutesAfterTheDelayOwnerOrGuardianCancels() public {
        PayeeVault v = _claimAndFinalize(alice, guardian);
        vm.deal(address(v), 3 ether);

        vm.startPrank(alice);
        uint256 a = v.requestWithdraw(address(0), alice, 1 ether);
        uint256 b = v.requestWithdraw(address(0), alice, 1 ether);
        vm.stopPrank();

        vm.expectEmit(true, true, true, true, address(v));
        emit PayeeVault.WithdrawCancelled(a, alice);
        vm.prank(alice);
        v.cancelWithdraw(a); // the owner can cancel its own request

        vm.warp(block.timestamp + WITHDRAW_DELAY - 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PayeeVault.TooEarly.selector, uint64(block.timestamp + 1)));
        v.executeWithdraw(b);

        vm.warp(block.timestamp + 1);
        vm.expectEmit(true, true, true, true, address(v));
        emit PayeeVault.WithdrawExecuted(b);
        vm.prank(stranger); // anyone, e.g. a keeper, executes; funds still go to `to`
        v.executeWithdraw(b);
        assertEq(alice.balance, 1 ether);
        assertEq(stranger.balance, 0);

        vm.expectRevert(PayeeVault.UnknownWithdrawal.selector);
        v.executeWithdraw(99);
    }

    function test_VLT3_changeOfOwnerVoidsPendingWithdrawals() public {
        PayeeVault v = _claimAndFinalize(alice, guardian);
        vm.deal(address(v), 1 ether);
        vm.prank(alice);
        uint256 id = v.requestWithdraw(address(0), alice, 1 ether);

        vm.warp(block.timestamp + 10 days);
        vm.prank(mallory);
        factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        vm.warp(block.timestamp + WINDOW);
        factory.finalizeClaim(HOST, _proof(mallory, 1 hours));

        vm.expectRevert(PayeeVault.OwnerChanged.selector);
        v.executeWithdraw(id);
        assertEq(address(v).balance, 1 ether);
    }

    // ------------------------------------------------------------------ VLT-5

    function test_VLT5_ownerSetsTextRecordsWithoutDelay() public {
        PayeeVault v = _claimAndFinalize(alice, guardian);

        vm.prank(guardian);
        vm.expectRevert(PayeeVault.NotOwner.selector);
        v.setText("url", "https://evil.example");

        vm.expectEmit(true, true, true, true, address(v));
        emit PayeeVault.TextChanged("avatar", "avatar", "https://example.com/a.png");
        vm.prank(alice);
        v.setText("avatar", "https://example.com/a.png");
        assertEq(v.text("avatar"), "https://example.com/a.png"); // no delay

        // Records belong to the owner who set them: a new owner starts with none.
        vm.warp(block.timestamp + 10 days);
        vm.prank(mallory);
        factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        vm.warp(block.timestamp + WINDOW);
        factory.finalizeClaim(HOST, _proof(mallory, 1 hours));
        assertEq(v.text("avatar"), "");
    }

    function test_VLT5_noTextBeforeAClaim() public {
        PayeeVault v = PayeeVault(payable(factory.deploy(hostHash)));
        vm.prank(address(0));
        vm.expectRevert(PayeeVault.NotOwner.selector);
        v.setText("url", "x");
    }

    // ------------------------------------------------------------------ VLT-6

    /// Whatever a stranger calls on a funded, claimed vault, no ETH or tokens leave it.
    function testFuzz_VLT6_noOtherFunctionMovesFunds(bytes calldata data, uint96 value) public {
        PayeeVault v = _claimAndFinalize(alice, guardian);
        MockERC20 usdc = new MockERC20("USD Coin", "USDC", 6);
        vm.deal(address(v), 5 ether);
        usdc.mint(address(v), 5e6);

        bytes4 sel = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        vm.assume(sel != PayeeVault.executeWithdraw.selector); // the one exit, covered by VLT-3

        vm.deal(stranger, value);
        vm.prank(stranger);
        (bool ok,) = address(v).call{value: value}(data);
        ok;
        assertGe(address(v).balance, 5 ether);
        assertEq(usdc.balanceOf(address(v)), 5e6);
    }

    // ------------------------------------------------------------------ VLT-7

    /// Funds in a vault whose host is never claimed stay there: no one, not even address(0), can request.
    function test_VLT7_fundsOfAnUnclaimedHostStay() public {
        address vault = factory.addressOf(HOST);
        vm.deal(vault, 1 ether);
        PayeeVault v = PayeeVault(payable(factory.deploy(hostHash)));
        assertEq(v.owner(), address(0));

        address[3] memory who = [stranger, guardian, address(0)];
        for (uint256 i; i < who.length; i++) {
            vm.prank(who[i]);
            vm.expectRevert(PayeeVault.NotOwner.selector);
            v.requestWithdraw(address(0), who[i], 1 ether);
        }
        vm.prank(address(0));
        vm.expectRevert(PayeeVault.NotOwner.selector);
        v.approveAgentWallet(address(1), 1, block.timestamp);
        assertEq(vault.balance, 1 ether);
    }
}

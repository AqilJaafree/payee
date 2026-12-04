// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {PayeeVault} from "../src/PayeeVault.sol";
import {DnssecProof, IDNSSEC} from "../src/dnssec/DnssecProof.sol";
import {MockERC20} from "solady-test/utils/mocks/MockERC20.sol";
import {MockDNSSEC, DnssecProofHarness, DnssecTestKit as Kit} from "./utils/DnssecTestKit.sol";

contract PayeeFactoryTest is Test {
    PayeeFactory factory;
    DnssecProofHarness lib;

    string constant HOST = "example.com";
    bytes32 hostHash = keccak256(bytes(HOST));
    uint256 constant WINDOW = 3 days;
    uint256 constant WITHDRAW_DELAY = 1 days;
    uint32 constant V = 7 days; // validity of com's DS signatures
    uint32 T0 = 1_800_000_000;

    address alice = makeAddr("alice"); // the domain's owner
    address mallory = makeAddr("mallory"); // briefly hijacks the domain's DNS
    address guardian = makeAddr("guardian");

    bool onSepoliaFork;

    function setUp() public {
        onSepoliaFork = block.chainid == 11155111;
        vm.warp(T0);
        // Mock oracle at ORACLE_LOCAL, also when the suite runs on a Sepolia fork.
        vm.chainId(31337);
        vm.etch(
            address(uint160(uint256(keccak256("payee.local-dnssec-oracle")))), address(new MockDNSSEC()).code
        );
        factory = new PayeeFactory(WINDOW, WITHDRAW_DELAY);
        lib = new DnssecProofHarness();
    }

    /// A proof naming `who`, with com's DS signature made `dsAgo` seconds before now.
    function _proof(address who, uint32 dsAgo) internal view returns (IDNSSEC.RRSetWithSignature[] memory) {
        uint32 now_ = uint32(block.timestamp);
        return Kit.proof(HOST, who, now_ - dsAgo, V, now_ - 60);
    }

    function _claimAndFinalize(address who, address g) internal returns (address vault) {
        vm.prank(who);
        factory.claim(HOST, _proof(who, 1 hours), g);
        vm.warp(block.timestamp + WINDOW);
        vault = factory.finalizeClaim(HOST, _proof(who, 1 hours));
    }

    function _status() internal view returns (PayeeFactory.Status s) {
        (s,,) = factory.status(hostHash);
    }

    // ------------------------------------------------------------------ FAC-1, FAC-2

    function test_addressIsCounterfactualAndDeployIsIdempotent() public {
        address predicted = factory.addressOf(HOST);
        assertEq(predicted, factory.addressOfHash(hostHash));
        assertEq(predicted.code.length, 0);

        vm.deal(address(this), 1 ether);
        payable(predicted).transfer(1 ether); // funds arrive before anything is deployed

        assertEq(factory.deploy(hostHash), predicted);
        assertGt(predicted.code.length, 0);
        assertEq(PayeeVault(payable(predicted)).hostHash(), hostHash);
        assertEq(predicted.balance, 1 ether);
        assertEq(factory.deploy(hostHash), predicted); // second call is a no-op
    }

    function test_differentFactoriesGiveDifferentAddresses() public {
        PayeeFactory other = new PayeeFactory(WINDOW, WITHDRAW_DELAY);
        assertTrue(other.addressOf(HOST) != factory.addressOf(HOST));
    }

    function test_vaultCannotBeReinitialised() public {
        PayeeVault v = PayeeVault(payable(factory.deploy(hostHash)));
        vm.prank(address(factory));
        vm.expectRevert(PayeeVault.AlreadyInitialized.selector);
        v.initialize(bytes32(uint256(7)));
        vm.expectRevert(PayeeVault.NotFactory.selector);
        v.initialize(bytes32(uint256(7)));
    }

    function test_hostValidation() public view {
        assertTrue(factory.isValidHost("example.com"));
        assertTrue(factory.isValidHost("a-b.shop.example.co"));
        assertFalse(factory.isValidHost("Example.com"));
        assertFalse(factory.isValidHost("localhost"));
        assertFalse(factory.isValidHost(".example.com"));
        assertFalse(factory.isValidHost("example.com."));
        assertFalse(factory.isValidHost("a..com"));
        assertFalse(factory.isValidHost("https://example.com"));
        assertFalse(factory.isValidHost(""));
        assertFalse(factory.isValidHost(string.concat(_repeat("a", 64), ".com")));
        assertTrue(factory.isValidHost(string.concat(_repeat("a", 63), ".com")));
    }

    function test_unsupportedChainReverts() public {
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.UnsupportedChain.selector, 1));
        new PayeeFactory(WINDOW, WITHDRAW_DELAY);
    }

    // ------------------------------------------------------------------ FAC-4, FAC-8: first claim

    function test_firstClaimThroughWindow() public {
        assertEq(uint8(_status()), uint8(PayeeFactory.Status.Unclaimed));

        vm.prank(alice);
        uint64 end = factory.claim(HOST, _proof(alice, 1 hours), guardian);
        assertEq(end, block.timestamp + WINDOW);
        (PayeeFactory.Status s, address challenger, uint64 e) = factory.status(hostHash);
        assertEq(uint8(s), uint8(PayeeFactory.Status.ClaimPending));
        assertEq(challenger, alice);
        assertEq(e, end);

        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.WindowOpen.selector, end));
        factory.finalizeClaim(HOST, _proof(alice, 1 hours));

        vm.warp(end);
        address vault = factory.finalizeClaim(HOST, _proof(alice, 1 hours));
        assertEq(vault, factory.addressOf(HOST));
        assertGt(vault.code.length, 0);
        assertEq(factory.ownerOf(hostHash), alice);
        assertEq(factory.guardianOf(hostHash), guardian);
        assertEq(factory.ownerEpoch(hostHash), 1);
        assertEq(uint8(_status()), uint8(PayeeFactory.Status.Claimed));
        assertEq(PayeeVault(payable(vault)).owner(), alice);
    }

    function test_claimRequiresCallerNamedInProof() public {
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.NotNamedInProof.selector, alice));
        factory.claim(HOST, _proof(alice, 1 hours), address(0));
    }

    function test_claimRejectsInvalidHost() public {
        vm.prank(alice);
        vm.expectRevert(PayeeFactory.InvalidHost.selector);
        factory.claim("Example.com", _proof(alice, 1 hours), address(0));
    }

    function test_proofForAnotherHostFails() public {
        IDNSSEC.RRSetWithSignature[] memory p = Kit.proof("other.com", alice, T0 - 1 hours, V, T0 - 60);
        vm.prank(alice);
        vm.expectRevert(DnssecProof.WrongName.selector);
        factory.claim(HOST, p, address(0));
    }

    function test_oneChallengeAtATime() public {
        vm.prank(alice);
        uint64 end = factory.claim(HOST, _proof(alice, 1 hours), address(0));
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.ChallengeOpen.selector, end));
        factory.claim(HOST, _proof(mallory, 30 minutes), address(0));
    }

    function test_finalizeNeedsProofSignedAfterEndMinusV() public {
        vm.prank(alice);
        uint32 end = uint32(factory.claim(HOST, _proof(alice, 1 hours), address(0)));
        vm.warp(end);
        // A DS signature made before `end − V` has expired by now, so the oracle refuses it.
        IDNSSEC.RRSetWithSignature[] memory stale = Kit.proof(HOST, alice, end - V - 1, V, end - 60);
        vm.expectRevert(MockDNSSEC.SignatureExpired.selector);
        factory.finalizeClaim(HOST, stale);

        // Signed exactly at `end − V` is accepted.
        factory.finalizeClaim(HOST, Kit.proof(HOST, alice, end - V, V, end - 60));
        assertEq(factory.ownerOf(hostHash), alice);
    }

    function test_abandonedClaimLapses() public {
        vm.prank(mallory);
        uint64 end = factory.claim(HOST, _proof(mallory, 1 hours), address(0));

        // After the window, still pending until it lapses at end + WINDOW.
        vm.warp(end + WINDOW - 1);
        assertEq(uint8(_status()), uint8(PayeeFactory.Status.ClaimPending));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.ChallengeOpen.selector, end));
        factory.claim(HOST, _proof(alice, 1 hours), guardian);

        // Lapsed: it can't be finalised, it doesn't show, and a new claim replaces it.
        vm.warp(end + WINDOW);
        assertEq(uint8(_status()), uint8(PayeeFactory.Status.Unclaimed));
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.ClaimExpired.selector, end + WINDOW));
        factory.finalizeClaim(HOST, _proof(mallory, 1 hours));

        vm.expectEmit(true, true, false, true, address(factory));
        emit PayeeFactory.ClaimLapsed(hostHash, mallory, end);
        vm.prank(alice);
        factory.claim(HOST, _proof(alice, 1 hours), guardian);
        (PayeeFactory.Status st, address challenger,) = factory.status(hostHash);
        assertEq(uint8(st), uint8(PayeeFactory.Status.ClaimPending));
        assertEq(challenger, alice);
    }

    function test_finalizeMustNameChallenger() public {
        vm.prank(alice);
        factory.claim(HOST, _proof(alice, 1 hours), address(0));
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.NotNamedInProof.selector, mallory));
        factory.finalizeClaim(HOST, _proof(mallory, 1 hours));
    }

    function test_ownerCannotReclaim() public {
        _claimAndFinalize(alice, guardian);
        vm.prank(alice);
        vm.expectRevert(PayeeFactory.AlreadyOwner.selector);
        factory.claim(HOST, _proof(alice, 10 minutes), address(0));
    }

    function test_claimMustBeFresherThanOwnersProof() public {
        _claimAndFinalize(alice, guardian);
        // Mallory replays a proof from before Alice's last confirmation.
        vm.prank(mallory);
        vm.expectPartialRevert(PayeeFactory.NotFresher.selector);
        factory.claim(HOST, _proof(mallory, 2 hours), address(0));
    }

    // ------------------------------------------------------------------ FAC-6, FAC-7: challenge and defence

    function test_hijackIsDefendedWithFresherProof() public {
        _claimAndFinalize(alice, guardian);
        vm.warp(block.timestamp + 10 days);

        // Mallory briefly controls the DNS and gets a fresh DS + TXT naming her.
        vm.prank(mallory);
        factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        assertEq(uint8(_status()), uint8(PayeeFactory.Status.ChangePending));

        // A proof for Alice older than Mallory's doesn't cancel it.
        vm.expectPartialRevert(PayeeFactory.NotFresher.selector);
        factory.defend(HOST, _proof(alice, 2 hours));

        // A proof for someone other than the owner doesn't either.
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(PayeeFactory.NotNamedInProof.selector, mallory));
        factory.defend(HOST, _proof(mallory, 1 hours));

        // Alice regains the DNS; anyone (here, a watcher) submits her fresh proof.
        vm.prank(makeAddr("watcher"));
        factory.defend(HOST, _proof(alice, 1 hours));
        assertEq(uint8(_status()), uint8(PayeeFactory.Status.Claimed));
        assertEq(factory.ownerOf(hostHash), alice);
        assertEq(factory.ownerEpoch(hostHash), 1);

        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(PayeeFactory.NoChallenge.selector);
        factory.finalizeClaim(HOST, _proof(mallory, 1 hours));
    }

    function test_defenceClosesWithWindow() public {
        _claimAndFinalize(alice, guardian);
        vm.warp(block.timestamp + 1 days);
        vm.prank(mallory);
        factory.claim(HOST, _proof(mallory, 1 hours), address(0));
        vm.warp(block.timestamp + WINDOW);
        vm.expectRevert(PayeeFactory.WindowClosed.selector);
        factory.defend(HOST, _proof(alice, 10 minutes));
    }

    function test_noDefenceWithoutOwner() public {
        vm.prank(alice);
        factory.claim(HOST, _proof(alice, 1 hours), address(0));
        vm.expectRevert(PayeeFactory.NoChallenge.selector);
        factory.defend(HOST, _proof(mallory, 10 minutes));
    }

    // ------------------------------------------------------------------ FAC-8: change of owner and vault

    function test_undefendedChangeVoidsOldOwnersWithdrawals() public {
        address payable vault = payable(_claimAndFinalize(alice, guardian));
        vm.deal(vault, 5 ether);

        vm.prank(alice);
        uint256 id = PayeeVault(vault).requestWithdraw(address(0), alice, 5 ether);

        // The domain is sold to Bob, who claims it; nobody defends.
        address bob = makeAddr("bob");
        vm.warp(block.timestamp + 2 days);
        vm.prank(bob);
        factory.claim(HOST, _proof(bob, 1 hours), address(0));
        vm.warp(block.timestamp + WINDOW);
        vm.expectEmit(true, true, true, true, address(factory));
        emit PayeeFactory.ClaimFinalized(hostHash, HOST, alice, bob, address(0), 2, vault);
        factory.finalizeClaim(HOST, _proof(bob, 1 hours));

        assertEq(PayeeVault(vault).owner(), bob);
        vm.expectRevert(PayeeVault.OwnerChanged.selector);
        PayeeVault(vault).executeWithdraw(id);
        vm.prank(alice);
        vm.expectRevert(PayeeVault.NotOwner.selector);
        PayeeVault(vault).requestWithdraw(address(0), alice, 1);

        vm.prank(bob);
        uint256 id2 = PayeeVault(vault).requestWithdraw(address(0), bob, 5 ether);
        vm.warp(block.timestamp + WITHDRAW_DELAY);
        PayeeVault(vault).executeWithdraw(id2);
        assertEq(bob.balance, 5 ether);
    }

    function test_vaultWithdrawDelayAndGuardianCancel() public {
        address payable vault = payable(_claimAndFinalize(alice, guardian));
        vm.deal(vault, 3 ether);

        vm.expectRevert(PayeeVault.NotOwner.selector);
        PayeeVault(vault).requestWithdraw(address(0), mallory, 1 ether);

        vm.prank(alice);
        uint256 id = PayeeVault(vault).requestWithdraw(address(0), alice, 1 ether);
        vm.expectPartialRevert(PayeeVault.TooEarly.selector);
        PayeeVault(vault).executeWithdraw(id);

        vm.prank(mallory);
        vm.expectRevert(PayeeVault.NotOwnerOrGuardian.selector);
        PayeeVault(vault).cancelWithdraw(id);
        vm.prank(guardian);
        PayeeVault(vault).cancelWithdraw(id);
        vm.warp(block.timestamp + WITHDRAW_DELAY);
        vm.expectRevert(PayeeVault.AlreadyDone.selector);
        PayeeVault(vault).executeWithdraw(id);

        vm.prank(alice);
        id = PayeeVault(vault).requestWithdraw(address(0), alice, 1 ether);
        vm.warp(block.timestamp + WITHDRAW_DELAY);
        PayeeVault(vault).executeWithdraw(id);
        assertEq(alice.balance, 1 ether);
        vm.expectRevert(PayeeVault.AlreadyDone.selector);
        PayeeVault(vault).executeWithdraw(id);
    }

    function test_vaultHoldsTokensSentBeforeDeployment() public {
        MockERC20 usdc = new MockERC20("USD Coin", "USDC", 6);
        address vault = factory.addressOf(HOST);
        usdc.mint(vault, 250e6); // paid before anyone claimed or deployed

        _claimAndFinalize(alice, guardian);
        vm.prank(alice);
        uint256 id = PayeeVault(payable(vault)).requestWithdraw(address(usdc), alice, 250e6);
        vm.warp(block.timestamp + WITHDRAW_DELAY);
        PayeeVault(payable(vault)).executeWithdraw(id);
        assertEq(usdc.balanceOf(alice), 250e6);
    }

    // ------------------------------------------------------------------ DnssecProof

    function test_freshnessUsesTldSignedDs() public view {
        IDNSSEC.RRSetWithSignature[] memory p = Kit.proof(HOST, alice, T0, 500, T0 + 200);
        DnssecProof.Freshness memory f = lib.freshness(p);
        assertEq(f.dsInception, T0); // com's DS signature, not the root's on com
        assertEq(f.dsValidity, 500);
        assertEq(f.txtInception, T0 + 200);
        assertEq(DnssecProof.packed(f), (uint64(T0) << 32) | (T0 + 200));
    }

    function test_payeeParsing() public {
        bytes memory name = lib.payeeRecordName(bytes(HOST));
        assertEq(name, hex"065f7061796565076578616d706c6503636f6d00");

        string[] memory s = new string[](3);
        s[0] = "v=spf1 -all";
        s[1] = Kit.payeeString(alice);
        s[2] = "payee=0xnothex0000000000000000000000000000000000"; // ignored: not hex
        assertEq(lib.payeeFromTxt(Kit.txtRR(name, s), name), alice);

        string[] memory two = new string[](2);
        two[0] = Kit.payeeString(alice);
        two[1] = Kit.payeeString(mallory);
        vm.expectRevert(DnssecProof.AmbiguousPayeeRecord.selector);
        lib.payeeFromTxt(Kit.txtRR(name, two), name);

        string[] memory none = new string[](1);
        none[0] = "hello";
        vm.expectRevert(DnssecProof.NoPayeeRecord.selector);
        lib.payeeFromTxt(Kit.txtRR(name, none), name);
    }

    /// The proof recorded from cloudflare.com (services/proofs) parses: the TLD-signed DS step is found.
    function test_freshnessOfRecordedProof() public view {
        IDNSSEC.RRSetWithSignature[] memory p = recordedProof();
        assertEq(p.length, 6);
        DnssecProof.Freshness memory f = lib.freshness(p);
        assertEq(f.dsInception, 1796341947); // 2026-12-03T23:52:27Z, com's signature on cloudflare.com DS
        assertEq(f.dsValidity, 609000); // ~7 days
        assertEq(f.txtInception, 1796316178); // 2026-12-03T16:42:58Z
    }

    /// Runs only on a Sepolia fork: the real ENS oracle verifies the recorded proof, and the factory then
    /// rejects it because it's for `cloudflare.com`'s own TXT, not `_payee.cloudflare.com`.
    function test_fork_realOracle() public {
        if (!onSepoliaFork) return;
        vm.chainId(11155111);
        vm.warp(1796406179); // when the proof was recorded
        PayeeFactory f = new PayeeFactory(WINDOW, WITHDRAW_DELAY);
        IDNSSEC.RRSetWithSignature[] memory p = recordedProof();
        (bytes memory rrs, uint32 inception) = f.oracle().verifyRRSet(p);
        assertGt(rrs.length, 0);
        assertEq(inception, 1796316178);
        vm.expectRevert(DnssecProof.WrongName.selector);
        f.claim("cloudflare.com", p, address(0));
    }

    function recordedProof() internal view returns (IDNSSEC.RRSetWithSignature[] memory p) {
        string memory json = vm.readFile("../services/proofs/cloudflare.com/2026-12-04T17-42-59-139Z.json");
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".proof[", vm.toString(n), "]"))) ++n;
        p = new IDNSSEC.RRSetWithSignature[](n);
        for (uint256 i; i < n; ++i) {
            string memory k = string.concat(".proof[", vm.toString(i), "]");
            p[i].rrset = vm.parseJsonBytes(json, string.concat(k, ".rrset"));
            p[i].sig = vm.parseJsonBytes(json, string.concat(k, ".sig"));
        }
    }

    function _repeat(string memory s, uint256 n) internal pure returns (string memory out) {
        for (uint256 i; i < n; ++i) {
            out = string.concat(out, s);
        }
    }
}

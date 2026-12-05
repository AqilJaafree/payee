// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Base64} from "solady/utils/Base64.sol";
import {WebAuthn} from "solady/utils/WebAuthn.sol";
import {PayeeAccount} from "../src/PayeeAccount.sol";
import {PayeeAccountFactory} from "../src/PayeeAccountFactory.sol";

contract Target {
    uint256 public value;

    function set(uint256 v) external payable {
        value = v;
    }

    function boom() external pure {
        revert("boom");
    }
}

contract PayeeAccountTest is Test {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    uint256 constant DELAY = 2 days;

    PayeeAccountFactory factory;
    Target target;

    uint256 pk = 0xA11CE;
    uint256 newPk = 0xB0B;
    bytes32 x;
    bytes32 y;
    bytes cred = hex"c0ffee";

    function setUp() public {
        factory = new PayeeAccountFactory(DELAY);
        target = new Target();
        (uint256 px, uint256 py) = vm.publicKeyP256(pk);
        (x, y) = (bytes32(px), bytes32(py));
    }

    // --- helpers: build a WebAuthn assertion the way a browser does

    function _sign(uint256 key, bytes32 challenge) internal pure returns (bytes memory) {
        bytes memory authData = abi.encodePacked(sha256("localhost"), uint8(0x05), uint32(1)); // UP + UV
        string memory clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encode(abi.encode(challenge), true, true),
            '","origin":"http://localhost:3000","crossOrigin":false}'
        );
        bytes32 message = sha256(abi.encodePacked(authData, sha256(bytes(clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, message);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s)); // low-s, as the client normalises
        return abi.encode(
            WebAuthn.WebAuthnAuth({
                authenticatorData: authData,
                clientDataJSON: clientDataJSON,
                challengeIndex: 23,
                typeIndex: 1,
                r: r,
                s: s
            })
        );
    }

    function _create(string memory label, address guardian) internal returns (PayeeAccount) {
        return guardian == address(0) ? _create(label, new address[](0), 0) : _create(label, _list(guardian), 1);
    }

    function _create(string memory label, address[] memory guardians, uint8 threshold) internal returns (PayeeAccount) {
        return PayeeAccount(payable(factory.createAccount(label, x, y, cred, guardians, threshold)));
    }

    function _list(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _list(address a, address b, address c) internal pure returns (address[] memory l) {
        l = new address[](3);
        (l[0], l[1], l[2]) = (a, b, c);
    }

    function _approve(PayeeAccount acct, address guardian, uint256 key, bytes memory credId) internal {
        (uint256 nx, uint256 ny) = vm.publicKeyP256(key);
        vm.prank(guardian);
        acct.approveRecovery(bytes32(nx), bytes32(ny), credId);
    }

    function _keyHash(PayeeAccount acct, uint256 key, bytes memory credId) internal view returns (bytes32) {
        (uint256 nx, uint256 ny) = vm.publicKeyP256(key);
        return acct.recoveryKeyHash(bytes32(nx), bytes32(ny), credId);
    }

    function _calls(address to, uint256 value, bytes memory data)
        internal
        pure
        returns (PayeeAccount.Call[] memory calls)
    {
        calls = new PayeeAccount.Call[](1);
        calls[0] = PayeeAccount.Call(to, value, data);
    }

    function _exec(PayeeAccount acct, uint256 key, PayeeAccount.Call[] memory calls) internal {
        uint256 deadline = block.timestamp + 5 minutes;
        bytes32 digest = this.digestOf(acct, calls, acct.nonce(), deadline);
        acct.execute(calls, deadline, _sign(key, digest));
    }

    function digestOf(PayeeAccount acct, PayeeAccount.Call[] calldata calls, uint256 n, uint256 deadline)
        external
        view
        returns (bytes32)
    {
        return acct.executeDigest(calls, n, deadline);
    }

    // --- factory: address from name + passkey, unique names

    function test_addressIsKnownBeforeDeploy() public {
        address predicted = factory.addressOf("alice", x, y);
        assertEq(predicted.code.length, 0);
        PayeeAccount acct = _create("alice", address(0));
        assertEq(address(acct), predicted);
        assertEq(factory.accountOf("alice"), predicted);
        assertEq(acct.label(), "alice");
        assertEq(acct.keyX(), x);
        assertEq(acct.credentialId(), cred);
        assertEq(factory.accountCount(), 1);
    }

    function test_addressDependsOnNameAndKey() public view {
        (uint256 ox, uint256 oy) = vm.publicKeyP256(newPk);
        assertTrue(factory.addressOf("alice", x, y) != factory.addressOf("alicia", x, y));
        assertTrue(factory.addressOf("alice", x, y) != factory.addressOf("alice", bytes32(ox), bytes32(oy)));
    }

    function test_fundsSentBeforeDeployArrive() public {
        address predicted = factory.addressOf("alice", x, y);
        vm.deal(predicted, 1 ether);
        PayeeAccount acct = _create("alice", address(0));
        address to = makeAddr("recipient");
        uint256 before = to.balance; // forks may hold dust at well-known test addresses
        _exec(acct, pk, _calls(to, 0.4 ether, ""));
        assertEq(to.balance - before, 0.4 ether);
    }

    function test_namesAreUnique() public {
        _create("alice", address(0));
        (uint256 ox, uint256 oy) = vm.publicKeyP256(newPk);
        vm.expectRevert(abi.encodeWithSelector(PayeeAccountFactory.LabelUnavailable.selector, "alice"));
        factory.createAccount("alice", bytes32(ox), bytes32(oy), cred, new address[](0), 0);
    }

    function test_labelRules() public view {
        assertTrue(factory.isValidLabel("abc"));
        assertTrue(factory.isValidLabel("my-agent-01"));
        assertFalse(factory.isValidLabel("ab"));
        assertFalse(factory.isValidLabel("-abc"));
        assertFalse(factory.isValidLabel("abc-"));
        assertFalse(factory.isValidLabel("Alice"));
        assertFalse(factory.isValidLabel("api.weather"));
        assertFalse(factory.isValidLabel("abcdefghijklmnopqrstuvwxyz0123456"));
        assertFalse(factory.available("payee"));
        assertFalse(factory.available("wallet"));
        assertTrue(factory.available("alice"));
    }

    function test_reservedLabelReverts() public {
        vm.expectRevert(abi.encodeWithSelector(PayeeAccountFactory.LabelUnavailable.selector, "vault"));
        factory.createAccount("vault", x, y, cred, new address[](0), 0);
    }

    function test_onlyFactoryInitialises() public {
        PayeeAccount acct = _create("alice", address(0));
        vm.expectRevert(PayeeAccount.NotFactory.selector);
        acct.initialize("bob", x, y, cred, new address[](0), 0);
        PayeeAccount impl = PayeeAccount(payable(factory.implementation()));
        vm.prank(address(factory));
        vm.expectRevert(PayeeAccount.AlreadyInitialized.selector);
        impl.initialize("x", x, y, cred, new address[](0), 0);
    }

    // --- execute: passkey signs, anyone submits

    function test_executeWithPasskey() public {
        PayeeAccount acct = _create("alice", address(0));
        vm.prank(address(0x5EED)); // a relayer
        _exec(acct, pk, _calls(address(target), 0, abi.encodeCall(Target.set, (42))));
        assertEq(target.value(), 42);
        assertEq(acct.nonce(), 1);
    }

    function test_wrongPasskeyRejected() public {
        PayeeAccount acct = _create("alice", address(0));
        PayeeAccount.Call[] memory calls = _calls(address(target), 0, abi.encodeCall(Target.set, (1)));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(newPk, this.digestOf(acct, calls, 0, deadline));
        vm.expectRevert(PayeeAccount.BadSignature.selector);
        acct.execute(calls, deadline, sig);
    }

    function test_signatureNotReplayable() public {
        PayeeAccount acct = _create("alice", address(0));
        PayeeAccount.Call[] memory calls = _calls(address(target), 0, abi.encodeCall(Target.set, (7)));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(pk, this.digestOf(acct, calls, 0, deadline));
        acct.execute(calls, deadline, sig);
        vm.expectRevert(PayeeAccount.BadSignature.selector);
        acct.execute(calls, deadline, sig);
    }

    function test_tamperedCallsRejected() public {
        PayeeAccount acct = _create("alice", address(0));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(
            pk, this.digestOf(acct, _calls(address(target), 0, abi.encodeCall(Target.set, (1))), 0, deadline)
        );
        vm.expectRevert(PayeeAccount.BadSignature.selector);
        acct.execute(_calls(address(target), 0, abi.encodeCall(Target.set, (999))), deadline, sig);
    }

    function test_expiredSignatureRejected() public {
        PayeeAccount acct = _create("alice", address(0));
        PayeeAccount.Call[] memory calls = _calls(address(target), 0, abi.encodeCall(Target.set, (1)));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(pk, this.digestOf(acct, calls, 0, deadline));
        vm.warp(deadline + 1);
        vm.expectRevert(PayeeAccount.Expired.selector);
        acct.execute(calls, deadline, sig);
    }

    function test_failedCallReverts() public {
        PayeeAccount acct = _create("alice", address(0));
        PayeeAccount.Call[] memory calls = _calls(address(target), 0, abi.encodeCall(Target.boom, ()));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(pk, this.digestOf(acct, calls, 0, deadline));
        vm.expectPartialRevert(PayeeAccount.CallFailed.selector);
        acct.execute(calls, deadline, sig);
        assertEq(acct.nonce(), 0);
    }

    function test_erc1271() public {
        PayeeAccount acct = _create("alice", address(0));
        bytes32 h = keccak256("hello");
        assertEq(acct.isValidSignature(h, _sign(pk, acct.replaySafeHash(h))), bytes4(0x1626ba7e));
        assertEq(acct.isValidSignature(h, _sign(pk, h)), bytes4(0xffffffff)); // raw hash isn't enough
        assertEq(acct.isValidSignature(h, _sign(newPk, acct.replaySafeHash(h))), bytes4(0xffffffff));
    }

    // --- guardians and recovery

    address constant G1 = address(0xD01);
    address constant G2 = address(0xD02);
    address constant G3 = address(0xD03);

    function test_setGuardiansOnlyThroughPasskey() public {
        PayeeAccount acct = _create("alice", address(0));
        vm.expectRevert(PayeeAccount.NotSelf.selector);
        acct.setGuardians(_list(G1), 1);
        _exec(acct, pk, _calls(address(acct), 0, abi.encodeCall(PayeeAccount.setGuardians, (_list(G1, G2, G3), 2))));
        assertEq(acct.guardians().length, 3);
        assertEq(acct.threshold(), 2);
        assertTrue(acct.isGuardian(G2));
        assertFalse(acct.isGuardian(address(0xBAD)));
        // and off again
        _exec(acct, pk, _calls(address(acct), 0, abi.encodeCall(PayeeAccount.setGuardians, (new address[](0), 0))));
        assertEq(acct.guardians().length, 0);
        assertEq(acct.threshold(), 0);
    }

    function test_guardianListRules() public {
        vm.expectRevert(PayeeAccount.InvalidThreshold.selector);
        _create("alice", _list(G1, G2, G3), 4); // more than the guardians
        vm.expectRevert(PayeeAccount.InvalidThreshold.selector);
        _create("alice", _list(G1, G2, G3), 0);
        vm.expectRevert(PayeeAccount.InvalidThreshold.selector);
        _create("alice", new address[](0), 1);
        vm.expectRevert(abi.encodeWithSelector(PayeeAccount.InvalidGuardian.selector, G1));
        _create("alice", _list(G1, G2, G1), 2); // duplicate
        vm.expectRevert(abi.encodeWithSelector(PayeeAccount.InvalidGuardian.selector, address(0)));
        _create("alice", _list(G1, address(0), G3), 2);
        address[] memory eight = new address[](8);
        for (uint256 i; i < 8; ++i) eight[i] = address(uint160(0xE00 + i));
        vm.expectRevert(PayeeAccount.TooManyGuardians.selector);
        _create("alice", eight, 5);
    }

    function test_recoveryNeedsTheThreshold() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        _approve(acct, G1, newPk, hex"beef");
        assertEq(acct.approvals(_keyHash(acct, newPk, hex"beef")), 1);
        assertEq(acct.pendingRecovery().executeAfter, 0); // one of two isn't enough

        _approve(acct, G2, newPk, hex"beef");
        assertEq(acct.pendingRecovery().executeAfter, block.timestamp + DELAY);

        vm.expectRevert(
            abi.encodeWithSelector(PayeeAccount.RecoveryNotReady.selector, uint64(block.timestamp + DELAY))
        );
        acct.finishRecovery();

        // A third approval doesn't restart the clock.
        vm.warp(block.timestamp + 1 hours);
        _approve(acct, G3, newPk, hex"beef");
        assertEq(acct.pendingRecovery().executeAfter, block.timestamp - 1 hours + DELAY);

        vm.warp(block.timestamp + DELAY);
        acct.finishRecovery(); // anyone
        assertEq(acct.keyX(), bytes32(_x(newPk)));
        assertEq(acct.credentialId(), hex"beef");
        assertEq(acct.approvals(_keyHash(acct, newPk, hex"beef")), 0); // approvals don't carry over

        // the new passkey works, the old one doesn't
        _exec(acct, newPk, _calls(address(target), 0, abi.encodeCall(Target.set, (5))));
        assertEq(target.value(), 5);
        PayeeAccount.Call[] memory calls = _calls(address(target), 0, abi.encodeCall(Target.set, (6)));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(pk, this.digestOf(acct, calls, acct.nonce(), deadline));
        vm.expectRevert(PayeeAccount.BadSignature.selector);
        acct.execute(calls, deadline, sig);
    }

    function test_approvalsForDifferentKeysDontAdd() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        _approve(acct, G1, newPk, hex"beef");
        _approve(acct, G2, 0xE1E, hex"beef"); // another key
        _approve(acct, G3, newPk, hex"cafe"); // same key, another credential ID
        assertEq(acct.pendingRecovery().executeAfter, 0);
    }

    function test_guardianWithdrawingStopsAShortRecovery() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        _approve(acct, G1, newPk, hex"beef");
        _approve(acct, G2, newPk, hex"beef");
        assertGt(acct.pendingRecovery().executeAfter, 0);

        vm.prank(G2);
        acct.revokeApproval();
        assertEq(acct.pendingRecovery().executeAfter, 0);
        vm.prank(G2);
        vm.expectRevert(PayeeAccount.NoApproval.selector);
        acct.revokeApproval();

        // Switching an approval to another key withdraws it from the pending one too.
        _approve(acct, G2, newPk, hex"beef");
        assertGt(acct.pendingRecovery().executeAfter, 0);
        _approve(acct, G1, 0xE1E, hex"beef");
        assertEq(acct.pendingRecovery().executeAfter, 0);
    }

    function test_withdrawingAboveTheThresholdKeepsTheRecovery() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        _approve(acct, G1, newPk, hex"beef");
        _approve(acct, G2, newPk, hex"beef");
        _approve(acct, G3, newPk, hex"beef");
        vm.prank(G3);
        acct.revokeApproval(); // 2 of 2 needed still approve
        assertGt(acct.pendingRecovery().executeAfter, 0);
    }

    function test_ownerCancelsRecovery() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        _approve(acct, G1, newPk, hex"beef");
        _approve(acct, G2, newPk, hex"beef");

        // Guardians can't cancel for everyone, only the passkey can.
        vm.prank(G3);
        vm.expectRevert(PayeeAccount.NotSelf.selector);
        acct.cancelRecovery();

        _exec(acct, pk, _calls(address(acct), 0, abi.encodeCall(PayeeAccount.cancelRecovery, ())));
        assertEq(acct.pendingRecovery().executeAfter, 0);
        assertEq(acct.approvals(_keyHash(acct, newPk, hex"beef")), 0); // cleared, not just paused

        // The same guardians must approve again from scratch.
        _approve(acct, G1, newPk, hex"beef");
        assertEq(acct.pendingRecovery().executeAfter, 0);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(PayeeAccount.NoRecovery.selector);
        acct.finishRecovery();
        assertEq(acct.keyX(), x);
    }

    function test_changingGuardiansClearsApprovalsAndCancels() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        _approve(acct, G1, newPk, hex"beef");
        _approve(acct, G2, newPk, hex"beef");
        address[] memory next = _list(G1, G3, address(0xD04));
        _exec(acct, pk, _calls(address(acct), 0, abi.encodeCall(PayeeAccount.setGuardians, (next, 2))));
        assertEq(acct.pendingRecovery().executeAfter, 0);
        assertEq(acct.approvalOf(G1), bytes32(0));

        // A removed guardian is out.
        vm.prank(G2);
        vm.expectRevert(PayeeAccount.NotGuardian.selector);
        acct.approveRecovery(bytes32(_x(newPk)), bytes32(_x(newPk)), hex"beef");
    }

    function test_onlyGuardiansApprove() public {
        PayeeAccount acct = _create("alice", _list(G1, G2, G3), 2);
        vm.prank(address(0xBAD));
        vm.expectRevert(PayeeAccount.NotGuardian.selector);
        acct.approveRecovery(x, y, cred);
        PayeeAccount noGuardian = _create("bobby", address(0));
        vm.expectRevert(PayeeAccount.NotGuardian.selector);
        noGuardian.approveRecovery(x, y, cred);
        vm.prank(address(0));
        vm.expectRevert(PayeeAccount.NotGuardian.selector);
        noGuardian.approveRecovery(x, y, cred);
    }

    function test_singleGuardian() public {
        PayeeAccount acct = _create("alice", G1);
        _approve(acct, G1, newPk, hex"beef");
        vm.warp(block.timestamp + DELAY);
        acct.finishRecovery();
        assertEq(acct.keyX(), bytes32(_x(newPk)));
    }

    function test_guardianCanBeAnotherPasskeyWallet() public {
        (uint256 gx, uint256 gy) = vm.publicKeyP256(0xC4A1);
        PayeeAccount guardianWallet = PayeeAccount(
            payable(factory.createAccount("carol", bytes32(gx), bytes32(gy), cred, new address[](0), 0))
        );
        PayeeAccount acct = _create("alice", _list(address(guardianWallet), G2, G3), 2);
        (uint256 nx, uint256 ny) = vm.publicKeyP256(newPk);

        // Carol approves Alice's recovery with Carol's own passkey; an external wallet approves too.
        _exec(
            guardianWallet,
            0xC4A1,
            _calls(
                address(acct),
                0,
                abi.encodeCall(PayeeAccount.approveRecovery, (bytes32(nx), bytes32(ny), hex"beef"))
            )
        );
        _approve(acct, G2, newPk, hex"beef");
        vm.warp(block.timestamp + DELAY);
        acct.finishRecovery();
        assertEq(acct.keyX(), bytes32(nx));
    }

    function _x(uint256 key) internal pure returns (uint256 px) {
        (px,) = vm.publicKeyP256(key);
    }

    function testFuzz_onlyPasskeyMovesFunds(address caller, uint256 amount) public {
        PayeeAccount acct = _create("alice", address(0));
        vm.deal(address(acct), 1 ether);
        amount = bound(amount, 1, 1 ether);
        PayeeAccount.Call[] memory calls = _calls(caller, amount, "");
        vm.prank(caller);
        vm.expectRevert(PayeeAccount.BadSignature.selector);
        acct.execute(calls, block.timestamp, "");
        assertEq(address(acct).balance, 1 ether);
    }
}

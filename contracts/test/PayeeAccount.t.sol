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
        return PayeeAccount(payable(factory.createAccount(label, x, y, cred, guardian)));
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
        factory.createAccount("alice", bytes32(ox), bytes32(oy), cred, address(0));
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
        factory.createAccount("vault", x, y, cred, address(0));
    }

    function test_onlyFactoryInitialises() public {
        PayeeAccount acct = _create("alice", address(0));
        vm.expectRevert(PayeeAccount.NotFactory.selector);
        acct.initialize("bob", x, y, cred, address(0));
        PayeeAccount impl = PayeeAccount(payable(factory.implementation()));
        vm.prank(address(factory));
        vm.expectRevert(PayeeAccount.AlreadyInitialized.selector);
        impl.initialize("x", x, y, cred, address(0));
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

    // --- guardian and recovery

    function test_setGuardianOnlyThroughPasskey() public {
        PayeeAccount acct = _create("alice", address(0));
        vm.expectRevert(PayeeAccount.NotSelf.selector);
        acct.setGuardian(address(0xD0D));
        _exec(acct, pk, _calls(address(acct), 0, abi.encodeCall(PayeeAccount.setGuardian, (address(0xD0D)))));
        assertEq(acct.guardian(), address(0xD0D));
    }

    function test_recoveryRotatesPasskeyAfterDelay() public {
        address guardian = address(0xD0D);
        PayeeAccount acct = _create("alice", guardian);
        (uint256 nx, uint256 ny) = vm.publicKeyP256(newPk);

        vm.prank(guardian);
        acct.startRecovery(bytes32(nx), bytes32(ny), hex"beef");
        assertEq(acct.pendingRecovery().executeAfter, block.timestamp + DELAY);

        vm.expectRevert(
            abi.encodeWithSelector(PayeeAccount.RecoveryNotReady.selector, uint64(block.timestamp + DELAY))
        );
        acct.finishRecovery();

        vm.warp(block.timestamp + DELAY);
        acct.finishRecovery(); // anyone
        assertEq(acct.keyX(), bytes32(nx));
        assertEq(acct.credentialId(), hex"beef");

        // the new passkey works, the old one doesn't
        _exec(acct, newPk, _calls(address(target), 0, abi.encodeCall(Target.set, (5))));
        assertEq(target.value(), 5);
        PayeeAccount.Call[] memory calls = _calls(address(target), 0, abi.encodeCall(Target.set, (6)));
        uint256 deadline = block.timestamp + 60;
        bytes memory sig = _sign(pk, this.digestOf(acct, calls, acct.nonce(), deadline));
        vm.expectRevert(PayeeAccount.BadSignature.selector);
        acct.execute(calls, deadline, sig);
    }

    function test_ownerCancelsRecovery() public {
        address guardian = address(0xD0D);
        PayeeAccount acct = _create("alice", guardian);
        (uint256 nx, uint256 ny) = vm.publicKeyP256(newPk);
        vm.prank(guardian);
        acct.startRecovery(bytes32(nx), bytes32(ny), hex"beef");

        _exec(acct, pk, _calls(address(acct), 0, abi.encodeCall(PayeeAccount.cancelRecovery, ())));
        assertEq(acct.pendingRecovery().executeAfter, 0);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(PayeeAccount.NoRecovery.selector);
        acct.finishRecovery();
        assertEq(acct.keyX(), x);
    }

    function test_onlyGuardianStartsRecovery() public {
        PayeeAccount acct = _create("alice", address(0xD0D));
        vm.prank(address(0xBAD));
        vm.expectRevert(PayeeAccount.NotGuardian.selector);
        acct.startRecovery(x, y, cred);
        PayeeAccount noGuardian = _create("bobby", address(0));
        vm.expectRevert(PayeeAccount.NotGuardian.selector);
        noGuardian.startRecovery(x, y, cred);
    }

    function test_guardianCanBeAnotherPasskeyWallet() public {
        (uint256 gx, uint256 gy) = vm.publicKeyP256(0xC4A1);
        PayeeAccount guardianWallet =
            PayeeAccount(payable(factory.createAccount("carol", bytes32(gx), bytes32(gy), cred, address(0))));
        PayeeAccount acct = _create("alice", address(guardianWallet));
        (uint256 nx, uint256 ny) = vm.publicKeyP256(newPk);

        // Carol approves Alice's recovery with Carol's own passkey.
        _exec(
            guardianWallet,
            0xC4A1,
            _calls(
                address(acct),
                0,
                abi.encodeCall(PayeeAccount.startRecovery, (bytes32(nx), bytes32(ny), hex"beef"))
            )
        );
        vm.warp(block.timestamp + DELAY);
        acct.finishRecovery();
        assertEq(acct.keyX(), bytes32(nx));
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

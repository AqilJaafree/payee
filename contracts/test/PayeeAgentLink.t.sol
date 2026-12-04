// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PayeeFactory} from "../src/PayeeFactory.sol";
import {PayeeVault} from "../src/PayeeVault.sol";
import {PayeeVerifier, IPayeeFactoryView} from "../src/PayeeVerifier.sol";
import {MockDNSSEC, DnssecTestKit as Kit} from "./utils/DnssecTestKit.sol";

/// @notice The parts of ERC-8004's IdentityRegistry (v2.0.0, commit b9e466c) that `setAgentWallet` uses,
/// without the upgradeable plumbing: same typehash, EIP-712 domain, deadline rule, ECDSA-then-ERC-1271.
contract MockIdentityRegistry {
    bytes32 constant TYPEHASH =
        keccak256("AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)");
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => address) public getAgentWallet;
    uint256 public next;

    function register() external returns (uint256 id) {
        id = next++;
        ownerOf[id] = msg.sender;
        getAgentWallet[id] = msg.sender;
    }

    function transfer(uint256 id, address to) external {
        require(msg.sender == ownerOf[id], "Not authorized");
        ownerOf[id] = to;
        getAgentWallet[id] = address(0); // ERC-8004 clears agentWallet on transfer
    }

    function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes calldata signature) external {
        address owner = ownerOf[agentId];
        require(msg.sender == owner, "Not authorized");
        require(block.timestamp <= deadline, "expired");
        require(deadline <= block.timestamp + 5 minutes, "deadline too far");
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ERC8004IdentityRegistry"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(TYPEHASH, agentId, newWallet, owner, deadline)))
        );
        bool ok;
        if (signature.length == 65) {
            (bytes32 r, bytes32 s) = abi.decode(signature[:64], (bytes32, bytes32));
            ok = ecrecover(digest, uint8(signature[64]), r, s) == newWallet;
        }
        if (!ok) {
            (bool success, bytes memory res) =
                newWallet.staticcall(abi.encodeWithSelector(0x1626ba7e, digest, signature));
            require(success && res.length >= 32 && abi.decode(res, (bytes4)) == 0x1626ba7e, "invalid wallet sig");
        }
        getAgentWallet[agentId] = newWallet;
    }
}

interface IIdentityRegistry {
    function register() external returns (uint256);
    function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes calldata signature) external;
    function getAgentWallet(uint256 agentId) external view returns (address);
}

/// VLT-4 (restricted ERC-1271 and the ERC-8004 link), VER-1/VER-2 (PayeeVerifier), acceptance 10.
contract PayeeAgentLinkTest is Test {
    PayeeFactory factory;
    PayeeVerifier verifier;
    MockIdentityRegistry registry;

    string constant HOST = "example.com";
    bytes32 hostHash = keccak256(bytes(HOST));
    uint256 constant WINDOW = 3 days;
    uint32 constant V = 7 days;
    address constant SEPOLIA_IDENTITY = 0x8004A818BFB912233c491871b3d84c89A494BD9e;

    address alice = makeAddr("alice"); // owns the host
    address agentOwner = makeAddr("agentOwner"); // owns the agent NFT
    address mallory = makeAddr("mallory");

    bool onSepoliaFork;

    function setUp() public {
        onSepoliaFork = block.chainid == 11155111;
        vm.warp(1_800_000_000);
        vm.chainId(31337);
        vm.etch(address(uint160(uint256(keccak256("payee.local-dnssec-oracle")))), address(new MockDNSSEC()).code);
        factory = new PayeeFactory(WINDOW, 1 days);
        verifier = new PayeeVerifier(IPayeeFactoryView(address(factory)));
        registry = new MockIdentityRegistry();
    }

    function _own(address who) internal returns (PayeeVault vault) {
        uint32 t = uint32(block.timestamp);
        vm.prank(who);
        factory.claim(HOST, Kit.proof(HOST, who, t - 1 hours, V, t - 60), address(0));
        vm.warp(block.timestamp + WINDOW);
        t = uint32(block.timestamp);
        vault = PayeeVault(payable(factory.finalizeClaim(HOST, Kit.proof(HOST, who, t - 1 hours, V, t - 60))));
    }

    function _agent() internal returns (uint256 id) {
        vm.prank(agentOwner);
        id = registry.register();
    }

    // ------------------------------------------------------------------ VLT-4

    function test_LinkAgentWalletToVault() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        uint256 deadline = block.timestamp + 5 minutes;
        vm.prank(alice);
        vault.approveAgentWallet(address(registry), id, deadline);
        vm.prank(agentOwner);
        registry.setAgentWallet(id, address(vault), deadline, "");
        assertEq(registry.getAgentWallet(id), address(vault));
    }

    function test_ArbitraryHashIsNotSigned() public {
        PayeeVault vault = _own(alice);
        assertEq(vault.isValidSignature(keccak256("permit anything"), ""), bytes4(0xffffffff));
        assertEq(vault.isValidSignature(bytes32(0), hex"00"), bytes4(0xffffffff));
    }

    function test_OnlyOwnerApproves() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        vm.prank(mallory);
        vm.expectRevert(PayeeVault.NotOwner.selector);
        vault.approveAgentWallet(address(registry), id, block.timestamp + 1 minutes);
    }

    function test_UnclaimedVaultCannotApprove() public {
        PayeeVault vault = PayeeVault(payable(factory.deploy(hostHash)));
        uint256 id = _agent();
        vm.expectRevert(PayeeVault.NotOwner.selector);
        vault.approveAgentWallet(address(registry), id, block.timestamp + 1 minutes);
    }

    function test_DeadlineAtMostFiveMinutes() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        vm.startPrank(alice);
        vm.expectRevert(PayeeVault.BadDeadline.selector);
        vault.approveAgentWallet(address(registry), id, block.timestamp + 5 minutes + 1);
        vm.expectRevert(PayeeVault.BadDeadline.selector);
        vault.approveAgentWallet(address(registry), id, block.timestamp - 1);
        vm.stopPrank();
    }

    function test_ApprovalExpires() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        uint256 deadline = block.timestamp + 2 minutes;
        vm.prank(alice);
        bytes32 digest = vault.approveAgentWallet(address(registry), id, deadline);
        assertEq(vault.isValidSignature(digest, ""), bytes4(0x1626ba7e));
        vm.warp(deadline + 1);
        assertEq(vault.isValidSignature(digest, ""), bytes4(0xffffffff));
    }

    function test_ApprovalDiesWithOwnerChange() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        vm.prank(alice);
        bytes32 digest = vault.approveAgentWallet(address(registry), id, block.timestamp + 5 minutes);
        // A real change of owner takes a whole window, longer than any deadline, so simulate the next
        // owner epoch: an approval from a previous owner is refused even before its deadline.
        (uint64 deadline, uint64 epoch) = vault.agentApprovals(digest);
        assertEq(epoch, factory.ownerEpoch(hostHash));
        vm.mockCall(
            address(factory), abi.encodeWithSelector(factory.ownerEpoch.selector, hostHash), abi.encode(epoch + 1)
        );
        assertLe(block.timestamp, deadline);
        assertEq(vault.isValidSignature(digest, ""), bytes4(0xffffffff));
    }

    function test_DigestIsForThisAgentOwnerOnly() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        uint256 deadline = block.timestamp + 5 minutes;
        vm.prank(alice);
        vault.approveAgentWallet(address(registry), id, deadline);
        // The NFT changes hands: the digest named the old owner, so the new owner can't use it.
        vm.prank(agentOwner);
        registry.transfer(id, mallory);
        vm.prank(mallory);
        vm.expectRevert("invalid wallet sig");
        registry.setAgentWallet(id, address(vault), deadline, "");
    }

    /// The real Sepolia IdentityRegistry (v2.0.0 at 0x8004A818…BD9e) accepts the vault's ERC-1271 answer.
    function test_Fork_SepoliaIdentityRegistry() public {
        if (!onSepoliaFork) return;
        PayeeVault vault = _own(alice);
        IIdentityRegistry reg = IIdentityRegistry(SEPOLIA_IDENTITY);
        vm.prank(agentOwner);
        uint256 id = reg.register();
        uint256 deadline = block.timestamp + 5 minutes;
        vm.prank(alice);
        vault.approveAgentWallet(SEPOLIA_IDENTITY, id, deadline);
        vm.prank(agentOwner);
        reg.setAgentWallet(id, address(vault), deadline, "");
        assertEq(reg.getAgentWallet(id), address(vault));
        assertEq(vault.isValidSignature(keccak256("anything else"), ""), bytes4(0xffffffff));
    }

    // ------------------------------------------------------------------ VER-1, VER-2

    function test_VerifierUnclaimedHost() public view {
        (bool ok, uint8 r) = verifier.check(HOST, factory.addressOf(HOST));
        assertTrue(ok);
        assertEq(r, verifier.OK());
        (ok, r) = verifier.check(HOST, mallory);
        assertFalse(ok);
        assertEq(r, verifier.NOT_ADOPTED());
    }

    function test_VerifierClaimedHost() public {
        _own(alice);
        (bool ok, uint8 r) = verifier.check(HOST, mallory);
        assertFalse(ok);
        assertEq(r, verifier.PAYTO_MISMATCH());
        // WAL-5 on-chain: the owner's own address is not the payee either.
        (ok, r) = verifier.check(HOST, alice);
        assertEq(r, verifier.PAYTO_MISMATCH());
        (ok, r) = verifier.check(HOST, factory.addressOf(HOST));
        assertTrue(ok);
    }

    function test_VerifierInvalidHost() public view {
        (bool ok, uint8 r) = verifier.check("Example.COM", address(1));
        assertFalse(ok);
        assertEq(r, verifier.INVALID_HOST());
    }

    function test_VerifierAgent() public {
        PayeeVault vault = _own(alice);
        uint256 id = _agent();
        (bool ok, uint8 r) = verifier.checkAgent(address(registry), id, HOST, address(vault));
        assertFalse(ok);
        assertEq(r, verifier.AGENT_WALLET_MISMATCH());

        uint256 deadline = block.timestamp + 5 minutes;
        vm.prank(alice);
        vault.approveAgentWallet(address(registry), id, deadline);
        vm.prank(agentOwner);
        registry.setAgentWallet(id, address(vault), deadline, "");
        (ok, r) = verifier.checkAgent(address(registry), id, HOST, address(vault));
        assertTrue(ok);
        assertEq(r, verifier.OK());
        (ok, r) = verifier.checkAgent(address(registry), id, HOST, mallory);
        assertEq(r, verifier.PAYTO_MISMATCH());
    }
}

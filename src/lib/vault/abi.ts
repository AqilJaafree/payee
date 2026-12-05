// SPDX-License-Identifier: MIT
import { parseAbi } from "viem";

export const payeeFactoryAbi = parseAbi([
  "struct RRSetWithSignature { bytes rrset; bytes sig; }",
  "struct Challenge { address challenger; address guardian; uint64 startFreshness; uint64 end; }",
  "function WINDOW() view returns (uint256)",
  "function vaultImplementation() view returns (address)",
  "function addressOfHash(bytes32 hostHash) view returns (address)",
  "function ownerOf(bytes32 hostHash) view returns (address)",
  "function guardianOf(bytes32 hostHash) view returns (address)",
  "function ownerEpoch(bytes32 hostHash) view returns (uint64)",
  "function freshnessOf(bytes32 hostHash) view returns (uint64)",
  "function status(bytes32 hostHash) view returns (uint8 status, address challenger, uint64 end)",
  "event VaultDeployed(bytes32 indexed hostHash, address vault)",
  "event ClaimLapsed(bytes32 indexed hostHash, address indexed challenger, uint64 end)",
  "event ClaimOpened(bytes32 indexed hostHash, string host, address indexed challenger, address guardian, address indexed currentOwner, uint64 freshness, uint64 end)",
  "event ClaimDefended(bytes32 indexed hostHash, address indexed challenger, address indexed owner, uint64 freshness)",
  "event ClaimFinalized(bytes32 indexed hostHash, string host, address indexed previousOwner, address indexed owner, address guardian, uint64 epoch, address vault)",
  "function challengeOf(bytes32 hostHash) view returns (Challenge)",
  "function deploy(bytes32 hostHash) returns (address)",
  "function claim(string host, RRSetWithSignature[] proof, address guardian) returns (uint64)",
  "function defend(string host, RRSetWithSignature[] proof)",
  "function finalizeClaim(string host, RRSetWithSignature[] proof) returns (address)",
  "error InvalidHost()",
  "error NotNamedInProof(address named)",
  "error AlreadyOwner()",
  "error ChallengeOpen(uint64 end)",
  "error NoChallenge()",
  "error WindowClosed()",
  "error WindowOpen(uint64 end)",
  "error ClaimExpired(uint64 lapsedAt)",
  "error NotFresher(uint64 freshness, uint64 required)",
  "error ProofTooOld(uint32 dsInception, uint256 required)",
  "error MalformedProof()",
  "error NoTldSignedDS()",
  "error NoPayeeRecord()",
  "error AmbiguousPayeeRecord()",
  "error WrongName()",
]);

export const payeeVaultAbi = parseAbi([
  "struct Withdrawal { address token; address to; uint256 amount; uint64 executeAt; uint64 epoch; bool done; }",
  "function withdrawDelay() view returns (uint256)",
  "function withdrawalCount() view returns (uint256)",
  "function withdrawals(uint256 id) view returns (address token, address to, uint256 amount, uint64 executeAt, uint64 epoch, bool done)",
  "function requestWithdraw(address token, address to, uint256 amount) returns (uint256)",
  "function cancelWithdraw(uint256 id)",
  "function executeWithdraw(uint256 id)",
  "function setText(string key, string value)",
  "function text(string key) view returns (string)",
  "function approveAgentWallet(address registry, uint256 agentId, uint256 deadline) returns (bytes32)",
  "error NotOwner()",
  "error BadDeadline()",
  "error NotOwnerOrGuardian()",
  "error UnknownWithdrawal()",
  "error AlreadyDone()",
  "error TooEarly(uint64 executeAt)",
  "error OwnerChanged()",
]);

/** PayeeNames: publishes `<host>.vault.payee.eth` as a real ENSv2 subname. */
export const payeeNamesAbi = parseAbi([
  "function publishHost(string host)",
  "function isHostPublished(string host) view returns (bool)",
  "error InvalidHost()",
  "error AlreadyPublished()",
]);

/** ERC-8004 IdentityRegistry (v2.0.0): the agent wallet link. */
export const identityRegistryAbi = parseAbi([
  "function ownerOf(uint256 agentId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)",
]);

/** Plain words for the contracts' errors. */
export const ERROR_TEXT: Record<string, string> = {
  InvalidHost: "That isn't a host Payee accepts.",
  NotNamedInProof: "The TXT record names a different address than the wallet you connected.",
  AlreadyOwner: "You already own this host.",
  ChallengeOpen: "Someone else's claim is already open on this host.",
  NoChallenge: "There's no open claim to act on.",
  WindowClosed: "The defence window has closed.",
  WindowOpen: "The claim window hasn't ended yet.",
  ClaimExpired: "This claim lapsed: nobody finalised it in time. Start a new claim.",
  NotFresher: "This proof isn't fresher than the one already on record. Wait for the TLD to re-sign the domain's DS record.",
  ProofTooOld: "The proof's DS signature is too old for this claim.",
  MalformedProof: "The proof is malformed.",
  NoTldSignedDS: "The proof has no DS record signed by a top-level domain.",
  NoPayeeRecord: "No payee=0x… string in the TXT record.",
  AmbiguousPayeeRecord: "More than one payee address in the TXT record. Keep exactly one.",
  WrongName: "The proof is for a different name than _payee.<host>.",
  NotOwner: "Only the host's current owner can do that.",
  NotOwnerOrGuardian: "Only the owner or the guardian can cancel.",
  UnknownWithdrawal: "No such withdrawal.",
  AlreadyDone: "That withdrawal was already executed or cancelled.",
  TooEarly: "The withdrawal delay hasn't passed yet.",
  BadDeadline: "The agent link deadline must be within the next 5 minutes.",
  OwnerChanged: "The host changed owner since this withdrawal was requested, so it can't execute.",
};

export const STATUS = ["unclaimed", "claimPending", "claimed", "changePending"] as const;
export type HostStatusName = (typeof STATUS)[number];

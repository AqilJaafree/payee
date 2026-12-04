// SPDX-License-Identifier: MIT
import { parseAbi } from "viem";

export const factoryAbi = parseAbi([
  "function implementation() view returns (address)",
  "function accountCount() view returns (uint256)",
  "function accountOf(string label) view returns (address)",
  "function addressOf(string label, bytes32 x, bytes32 y) view returns (address)",
  "function available(string label) view returns (bool)",
  "function isValidLabel(string label) pure returns (bool)",
  "function isReserved(string label) pure returns (bool)",
  "function createAccount(string label, bytes32 x, bytes32 y, bytes credentialId, address guardian) returns (address)",
  "event AccountCreated(bytes32 indexed labelHash, string label, address indexed account, bytes32 x, bytes32 y, address guardian)",
  "error LabelUnavailable(string label)",
]);

export const accountAbi = parseAbi([
  "struct Call { address target; uint256 value; bytes data; }",
  "struct Recovery { bytes32 x; bytes32 y; uint64 executeAfter; bytes credentialId; }",
  "function factory() view returns (address)",
  "function recoveryDelay() view returns (uint256)",
  "function label() view returns (string)",
  "function keyX() view returns (bytes32)",
  "function keyY() view returns (bytes32)",
  "function credentialId() view returns (bytes)",
  "function guardian() view returns (address)",
  "function nonce() view returns (uint256)",
  "function pendingRecovery() view returns (Recovery)",
  "function executeDigest(Call[] calls, uint256 nonce, uint256 deadline) view returns (bytes32)",
  "function execute(Call[] calls, uint256 deadline, bytes signature) payable",
  "function setGuardian(address guardian)",
  "function startRecovery(bytes32 x, bytes32 y, bytes credentialId)",
  "function cancelRecovery()",
  "function finishRecovery()",
  "event Executed(uint256 indexed nonce, bytes32 digest, uint256 calls)",
  "event KeySet(bytes32 x, bytes32 y, bytes credentialId)",
  "event GuardianSet(address indexed previous, address indexed guardian)",
  "event RecoveryStarted(address indexed guardian, bytes32 x, bytes32 y, uint64 executeAfter)",
  "event RecoveryCancelled(address indexed by)",
  "event Recovered(bytes32 x, bytes32 y)",
  "error NotSelf()",
  "error NotGuardian()",
  "error NotGuardianOrSelf()",
  "error InvalidKey()",
  "error InvalidGuardian()",
  "error Expired()",
  "error BadSignature()",
  "error NoRecovery()",
  "error RecoveryNotReady(uint64 executeAfter)",
  "error CallFailed(uint256 index, bytes reason)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

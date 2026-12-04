// SPDX-License-Identifier: MIT
import { keccak256, toBytes } from "viem";

/**
 * Where the check saves what it saw (the 402 response, an agent's registration file) before it returns.
 * `save` resolves to the path the verdict cites. A refusal is only reported after this resolves.
 */
export interface EvidenceStore {
  save(name: string, content: string): Promise<string>;
}

/** Content-addressed path: the same bytes always get the same name. */
export const evidencePath = (name: string, content: string) =>
  `evidence/${keccak256(toBytes(content)).slice(2, 10)}-${name}.json`;

/** Keeps evidence in memory (default). Node apps can use `fileEvidence` from `@payee/fetch`. */
export function memoryEvidence(): EvidenceStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async save(name, content) {
      const path = evidencePath(name, content);
      files.set(path, content);
      return path;
    },
  };
}

// SPDX-License-Identifier: MIT
import { evidencePath, type EvidenceStore } from "@payee/verify";

/** Node: writes evidence under `dir` (e.g. `./payee`), so `evidence/…` paths in verdicts resolve there. */
export function fileEvidence(dir: string): EvidenceStore {
  return {
    async save(name, content) {
      const { mkdir, writeFile } = await import("node:fs/promises");
      const { join, dirname } = await import("node:path");
      const path = evidencePath(name, content);
      const full = join(dir, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, { flag: "w" });
      return path;
    },
  };
}

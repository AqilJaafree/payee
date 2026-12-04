// SPDX-License-Identifier: MIT
/** What this buyer has paid, for `maxPerPeriod` caps. In memory; one per guard unless you pass your own. */
export interface SpendLedger {
  record(network: string, asset: string, amount: bigint, atSeconds?: number): void | Promise<void>;
  spentSince(network: string, asset: string, sinceSeconds: number): bigint | Promise<bigint>;
}

export function memoryLedger(): SpendLedger {
  const rows: { key: string; amount: bigint; at: number }[] = [];
  const key = (network: string, asset: string) => `${network}/${asset.toLowerCase()}`;
  return {
    record(network, asset, amount, atSeconds = Math.floor(Date.now() / 1000)) {
      rows.push({ key: key(network, asset), amount, at: atSeconds });
    },
    spentSince(network, asset, since) {
      const k = key(network, asset);
      return rows.filter((r) => r.key === k && r.at >= since).reduce((s, r) => s + r.amount, 0n);
    },
  };
}

// SPDX-License-Identifier: MIT
import { createPublicClient, http, type Address } from "viem";
import { foundry, sepolia } from "viem/chains";

/** Chain and contract config. Everything comes from env (PRD NFR-1); nothing is hard-coded in the flow. */
const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || sepolia.id);
export const chain = chainId === foundry.id ? foundry : sepolia;
export const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || chain.rpcUrls.default.http[0];
export const accountFactory = (process.env.NEXT_PUBLIC_ACCOUNT_FACTORY || undefined) as Address | undefined;
export const usdcAddress = (process.env.NEXT_PUBLIC_USDC || undefined) as Address | undefined;
export const explorerUrl = chain.blockExplorers?.default.url;

export const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });

export const txUrl = (hash: string) => (explorerUrl ? `${explorerUrl}/tx/${hash}` : undefined);
export const addressUrl = (addr: string) => (explorerUrl ? `${explorerUrl}/address/${addr}` : undefined);

/** First block to scan for wallet events (the factory's deployment block). */
export const fromBlock = BigInt(process.env.NEXT_PUBLIC_DEPLOY_BLOCK || 0);

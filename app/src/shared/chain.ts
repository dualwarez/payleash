import { defineChain, type Address, type Chain } from "viem";

import { MandatePaymasterAbi } from "../abi/MandatePaymaster";
import { PayeeDirectoryAbi } from "../abi/PayeeDirectory";
import { deployment } from "./deployment";

/**
 * Resolve which contracts the app talks to. The addresses ship in `deployment.ts`
 * (`npm run publish` writes it after a deployment) and any of them can be overridden
 * with an environment variable of the same name, which is how the local Anvil setup
 * in the README reuses this code.
 */

/**
 * Look a value up in an environment. Serverless functions read `process.env`
 * directly; the browser bundle only sees what Vite exposes under `VITE_`.
 */
function pick(env: Record<string, string | undefined>, key: string, fallback: string | number) {
  return env[key] || env[`VITE_${key}`] || fallback;
}

/** Resolve the deployment against an environment (`import.meta.env` or `process.env`). */
export function resolveDeployment(env: Record<string, string | undefined>) {
  return {
    chainId: Number(pick(env, "CHAIN_ID", deployment.chainId)),
    chainName: String(pick(env, "CHAIN_NAME", deployment.chainName)),
    rpcUrl: String(pick(env, "RPC_URL", deployment.rpcUrl)),
    explorerUrl: String(pick(env, "EXPLORER_URL", deployment.explorerUrl)).replace(/\/$/, ""),
    currencyName: deployment.currencyName,
    currencySymbol: deployment.currencySymbol,
    token: pick(env, "TOKEN_ADDRESS", deployment.token) as Address,
    tokenSymbol: deployment.tokenSymbol,
    tokenDecimals: deployment.tokenDecimals,
    directory: pick(env, "DIRECTORY_ADDRESS", deployment.directory) as Address,
    paymaster: pick(env, "PAYMASTER_ADDRESS", deployment.paymaster) as Address,
    demoTreasury: pick(env, "DEMO_TREASURY_ADDRESS", deployment.demoTreasury) as Address,
    demoAgent: pick(env, "DEMO_AGENT_ADDRESS", deployment.demoAgent) as Address,
    vendorA: pick(env, "VENDOR_A_ADDRESS", deployment.vendorA) as Address,
    vendorB: pick(env, "VENDOR_B_ADDRESS", deployment.vendorB) as Address,
    deployBlock: Number(pick(env, "DEPLOY_BLOCK", deployment.deployBlock)),
  };
}

export type ResolvedDeployment = ReturnType<typeof resolveDeployment>;

export function toChain(d: ResolvedDeployment): Chain {
  return defineChain({
    id: d.chainId,
    name: d.chainName,
    nativeCurrency: { name: d.currencyName, symbol: d.currencySymbol, decimals: 18 },
    rpcUrls: { default: { http: [d.rpcUrl] } },
    blockExplorers: { default: { name: "Block explorer", url: d.explorerUrl } },
  });
}

export const paymasterAbi = MandatePaymasterAbi;
export const directoryAbi = PayeeDirectoryAbi;

/** Minimal ERC-20 surface used by the app (tUSD8 is not verified on the explorer). */
export const tokenAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const proposalCreatedEvent = {
  type: "event",
  name: "ProposalCreated",
  inputs: [
    { name: "id", type: "uint256", indexed: true },
    { name: "agent", type: "address", indexed: true },
    { name: "payee", type: "address", indexed: true },
    { name: "amount", type: "uint128" },
    { name: "invoiceId", type: "bytes32" },
    { name: "payeeNameHash", type: "bytes32" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "confirmationOfPayee", type: "uint8" },
    { name: "needsApproval", type: "bool" },
  ],
} as const;

export const proposalPaidEvent = {
  type: "event",
  name: "ProposalPaid",
  inputs: [
    { name: "id", type: "uint256", indexed: true },
    { name: "payee", type: "address", indexed: true },
    { name: "amount", type: "uint128" },
    { name: "invoiceId", type: "bytes32" },
    { name: "decidedBy", type: "address" },
    { name: "autoApproved", type: "bool" },
  ],
} as const;

export function txUrl(d: ResolvedDeployment, hash?: string | null) {
  return hash ? `${d.explorerUrl}/tx/${hash}` : undefined;
}

export function addressUrl(d: ResolvedDeployment, address?: string | null) {
  return address ? `${d.explorerUrl}/address/${address}` : undefined;
}

export function short(value?: string | null) {
  return value ? `${value.slice(0, 8)}…${value.slice(-6)}` : "";
}

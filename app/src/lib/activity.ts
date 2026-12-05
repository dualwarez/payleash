import type { Address, Hash } from "viem";

import { directoryAbi, paymasterAbi, proposalCreatedEvent, type ResolvedDeployment } from "../shared/chain";
import { toMandate, type MandateInfo } from "../shared/mandate";
import type { Client } from "./client";

export type { MandateInfo };

export type ChainState = {
  owner: Address;
  paused: boolean;
  balance: bigint;
  remaining: bigint;
  proposalCount: bigint;
  pendingTtl: bigint;
  mandate: MandateInfo;
  agent: { id: bigint; name: string; verified: boolean } | null;
};

export type ProposalStatus = "Pending" | "Paid" | "Rejected" | "Cancelled";

export type ProposalRow = {
  id: number;
  agent: Address;
  payee: Address;
  amount: bigint;
  createdAt: bigint;
  expiresAt: bigint;
  decidedBy: Address;
  status: ProposalStatus;
  payeeName: string;
};

/** Facts that only the ProposalCreated event carries. */
export type EventInfo = {
  txHash: Hash;
  /** PayeeDirectory.CoP at proposal time: 0 unknown, 1 match, 2 mismatch. */
  confirmationOfPayee: number;
  needsApproval: boolean;
};

const STATUS: ProposalStatus[] = ["Pending", "Paid", "Rejected", "Cancelled"];
/** Newest proposals shown in the activity table. */
const MAX_ROWS = 100;

/** Run `fn` over `items` in parallel batches, so the RPC is never hit with hundreds of calls at once. */
async function batch<T, R>(items: T[], size: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map((item, j) => fn(item, i + j)))));
  }
  return out;
}

export async function loadState(client: Client, dep: ResolvedDeployment): Promise<ChainState> {
  const pm = { address: dep.paymaster, abi: paymasterAbi } as const;
  const dir = { address: dep.directory, abi: directoryAbi } as const;
  const [owner, paused, balance, remaining, proposalCount, pendingTtl, m, agentId] = await Promise.all([
    client.readContract({ ...pm, functionName: "owner" }),
    client.readContract({ ...pm, functionName: "paused" }),
    client.readContract({ ...pm, functionName: "treasuryBalance" }),
    client.readContract({ ...pm, functionName: "remainingBudget", args: [dep.demoAgent] }),
    client.readContract({ ...pm, functionName: "proposalCount" }),
    client.readContract({ ...pm, functionName: "pendingTtl" }),
    client.readContract({ ...pm, functionName: "mandates", args: [dep.demoAgent] }),
    client.readContract({ ...dir, functionName: "idOfOwner", args: [dep.demoAgent] }),
  ]);
  const identity = agentId !== 0n ? await client.readContract({ ...dir, functionName: "get", args: [agentId] }) : null;
  return {
    owner,
    paused,
    balance,
    remaining,
    proposalCount,
    pendingTtl,
    mandate: toMandate(m),
    agent: identity ? { id: identity.id, name: identity.name, verified: identity.verified } : null,
  };
}

async function payeeName(client: Client, dep: ResolvedDeployment, nameHash: Hash, names: Map<string, string>) {
  const hit = names.get(nameHash);
  if (hit !== undefined) return hit;
  const dir = { address: dep.directory, abi: directoryAbi } as const;
  const id = await client.readContract({ ...dir, functionName: "idOfName", args: [nameHash] });
  if (id === 0n) {
    names.set(nameHash, "Not registered");
    return "Not registered";
  }
  const identity = await client.readContract({ ...dir, functionName: "get", args: [id] });
  const name = identity.name;
  names.set(nameHash, name);
  return name;
}

/** Every proposal, newest first. Reads `proposal(id)` directly, so the status is always current. */
export async function loadProposals(client: Client, dep: ResolvedDeployment, names: Map<string, string>): Promise<ProposalRow[]> {
  const total = Number(await client.readContract({ address: dep.paymaster, abi: paymasterAbi, functionName: "proposalCount" }));
  if (total === 0) return [];
  const ids: bigint[] = [];
  for (let i = Math.max(1, total - MAX_ROWS + 1); i <= total; i++) ids.push(BigInt(i));
  const proposals = await batch(ids, 20, (id) =>
    client.readContract({ address: dep.paymaster, abi: paymasterAbi, functionName: "proposal", args: [id] }),
  );
  const rows = await batch(proposals, 10, async (p, i) => ({
    id: Number(ids[i]),
    agent: p.agent,
    payee: p.payee,
    amount: p.amount,
    createdAt: p.createdAt,
    expiresAt: p.expiresAt,
    decidedBy: p.decidedBy,
    status: STATUS[p.status] ?? "Pending",
    payeeName: await payeeName(client, dep, p.payeeNameHash, names),
  }));
  return rows.reverse();
}

const eventsByPaymaster = new Map<string, Map<number, EventInfo>>();
const syncedTo = new Map<string, bigint>();

type CreatedEvent = EventInfo & { id: number };

/** ProposalCreated events of one block range, split recursively when the RPC caps the range. */
async function createdEvents(client: Client, dep: ResolvedDeployment, from: bigint, to: bigint): Promise<CreatedEvent[]> {
  const range = async (start: bigint, end: bigint): Promise<CreatedEvent[]> => {
    try {
      const logs = await client.getLogs({ address: dep.paymaster, event: proposalCreatedEvent, fromBlock: start, toBlock: end });
      return logs.flatMap((log) =>
        log.transactionHash
          ? [
              {
                id: Number(log.args.id),
                txHash: log.transactionHash,
                confirmationOfPayee: Number(log.args.confirmationOfPayee ?? 0),
                needsApproval: log.args.needsApproval === true,
              },
            ]
          : [],
      );
    } catch (e) {
      // Some RPCs cap the block range of a log query: split until the range is accepted.
      const message = e instanceof Error ? e.message.toLowerCase() : "";
      if (end - start < 2_000n || !/limit|range|too many|exceed|maximum|response size/.test(message)) throw e;
      const mid = (start + end) / 2n;
      const [left, right] = await Promise.all([range(start, mid), range(mid + 1n, end)]);
      return [...left, ...right];
    }
  };
  return range(from, to);
}

/**
 * Proposal id -> transaction hash and CoP, taken from ProposalCreated events.
 * Purely for the explorer links and the CoP badge, so callers treat a failure as
 * "no link", never as an error. Remembers where it stopped between page refreshes.
 */
export async function loadEvents(client: Client, dep: ResolvedDeployment): Promise<Map<number, EventInfo>> {
  const known = new Map(eventsByPaymaster.get(dep.paymaster) ?? []);
  const latest = await client.getBlockNumber();
  const floor = BigInt(Math.max(0, dep.deployBlock));
  const last = syncedTo.get(dep.paymaster);
  // Re-read a little before the last synced block in case of a small reorg.
  const start = last === undefined ? floor : last - 50n > floor ? last - 50n : floor;
  if (latest > start) {
    for (const { id, txHash, confirmationOfPayee, needsApproval } of await createdEvents(client, dep, start, latest)) {
      known.set(id, { txHash, confirmationOfPayee, needsApproval });
    }
    syncedTo.set(dep.paymaster, latest);
  }
  eventsByPaymaster.set(dep.paymaster, known);
  return known;
}

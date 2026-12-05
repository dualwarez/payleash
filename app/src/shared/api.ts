import type { Hash } from "viem";

import type { PaymentRequest, ShieldResult } from "./shield";

/** What the assistant endpoint returns for one invoice. */
export type AnalyzeResult = {
  request: PaymentRequest;
  extractedBy: "model+rules" | "rules";
  shield: ShieldResult;
  invoiceId: Hash;
  evidenceHash: Hash;
  proposalId: number | null;
  txHash: Hash | null;
  paid: boolean;
  status: "blocked" | "refused" | "paid" | "pending" | "reverted";
};

/** What the treasury endpoint returns for one action. */
export type TreasuryResult = { action: string; id: number | null; txHash: Hash };

export type TreasuryAction = "approve" | "reject" | "revoke" | "resume" | "pause" | "unpause";

/** Any response, success or failure: the fields that arrived plus `ok`, `httpStatus` and an `error` message. */
export type Envelope<T> = Partial<T> & { ok: boolean; httpStatus: number; error?: string };

export type AnalyzeResponse = Envelope<AnalyzeResult>;
export type TreasuryResponse = Envelope<TreasuryResult>;

const API = (import.meta.env.VITE_API_BASE as string | undefined) ?? "/.netlify/functions";

/** POST JSON and normalise every outcome (network failure, non-JSON error page, API error) into one shape. */
export async function post<T>(path: string, payload: unknown): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(`${API}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return { ok: false, httpStatus: 0, error: e instanceof Error ? e.message : "Network error." } as Envelope<T>;
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // A proxy error page or an empty body: fall through to the generic message.
  }
  const error = res.ok ? undefined : String(body.error ?? `Request failed with status ${res.status}.`);
  return { ...(body as Partial<T>), ok: res.ok, httpStatus: res.status, error };
}

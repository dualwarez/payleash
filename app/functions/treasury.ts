import { encodeFunctionData, type Hex } from "viem";

import { allow, clientIp, dep, json, ownerSigner, publicClient, readBody } from "./_lib/server";
import { paymasterAbi } from "../src/shared/chain";
import { errorText, plainError } from "../src/shared/errors";

const UNIT = 10n ** BigInt(dep.tokenDecimals);
/** The default leash of the hosted assistant. "Resume" puts it back in place. */
const MANDATE = {
  perPaymentCap: 1_000n * UNIT,
  autoLimit: 150n * UNIT,
  dailyBudget: 3_000n * UNIT,
  maxPayments: 50n,
  validDays: 30,
};

const ACTIONS = ["approve", "reject", "revoke", "resume", "pause", "unpause"] as const;
type Action = (typeof ACTIONS)[number];

/**
 * POST { action, id? }
 *
 * Treasury controls for the hosted demo: approve / reject a pending proposal,
 * revoke or resume the assistant's mandate, pause the whole treasury. Each action
 * is simulated before it is sent, so a refusal comes back as a sentence.
 */
export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "Method not allowed." });
  const ip = clientIp(req);
  if (!allow(`treasury:${ip}`, 20, 60_000)) {
    return json(429, { error: "Too many treasury actions from this address. Wait a minute." });
  }
  if (!ownerSigner) return json(503, { error: "The hosted treasury is not configured on this deployment." });

  const body = await readBody(req);
  const action = String(body.action ?? "") as Action;
  if (!ACTIONS.includes(action)) return json(400, { error: "Unknown action." });

  const rawId = Number(body.id);
  const now = Math.floor(Date.now() / 1000);

  let data: Hex;
  switch (action) {
    case "approve":
    case "reject":
      if (!Number.isInteger(rawId) || rawId < 1) return json(400, { error: "A proposal id is required." });
      data = encodeFunctionData({ abi: paymasterAbi, functionName: action, args: [BigInt(rawId)] });
      break;
    case "revoke":
      data = encodeFunctionData({ abi: paymasterAbi, functionName: "revokeMandate", args: [dep.demoAgent] });
      break;
    case "resume":
      data = encodeFunctionData({
        abi: paymasterAbi,
        functionName: "setMandate",
        args: [
          dep.demoAgent,
          MANDATE.perPaymentCap,
          MANDATE.autoLimit,
          MANDATE.dailyBudget,
          BigInt(now + MANDATE.validDays * 86_400),
          MANDATE.maxPayments,
          false,
          true,
        ],
      });
      break;
    default:
      data = encodeFunctionData({ abi: paymasterAbi, functionName: action });
  }

  try {
    await publicClient.call({ account: ownerSigner.account.address, data, to: dep.paymaster });
  } catch (e) {
    return json(409, { error: `The contract refused: ${plainError(e, paymasterAbi)}` });
  }

  try {
    const txHash = await ownerSigner.sendTransaction({ to: dep.paymaster, data });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 45_000 });
    if (receipt.status !== "success") return json(409, { error: "The transaction reverted on-chain. Refresh and try again.", txHash });
    return json(200, { ok: true, action, id: rawId || null, txHash });
  } catch (e) {
    return json(504, { error: `The transaction did not confirm in time: ${errorText(e)}` });
  }
}

import { encodeFunctionData, isAddress, parseEventLogs, type Address, type Hash } from "viem";

import {
  agentSigner,
  allow,
  clientIp,
  dep,
  extractPayment,
  json,
  publicClient,
  readBody,
  readMandate,
} from "./_lib/server";
import {
  directoryAbi,
  paymasterAbi,
  proposalCreatedEvent,
  proposalPaidEvent,
} from "../src/shared/chain";
import { errorText, plainError } from "../src/shared/errors";
import { findPurchaseOrder } from "../src/shared/samples";
import { evidenceHashOf, evaluateShield, invoiceIdOf, isValidRequest, nameHashOf } from "../src/shared/shield";

/**
 * POST { invoiceText }
 *
 * The hosted assistant: extract the payment request, run the shield, and (unless
 * blocked) propose the payment on-chain under its mandate. The agent key that
 * signs can do exactly one thing in the protocol, `propose`.
 */
export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "Method not allowed." });
  const ip = clientIp(req);
  if (!allow(ip, 30, 60_000)) {
    return json(429, { error: "Too many requests from this address. Wait a minute and try again." });
  }

  const body = await readBody(req);
  const rawText = String(body.invoiceText ?? "").slice(0, 8_000);
  if (rawText.trim().length < 20) return json(400, { error: "Paste an invoice first. A few lines are enough." });

  const { request, source } = await extractPayment(rawText);
  if (!isValidRequest(request)) {
    return json(422, {
      error: "Could not read a payee name, a wallet address, an amount and an invoice number from that text.",
      request,
      extractedBy: source,
    });
  }

  const payee = request.payeeAddress as Address;
  const payeeNameHash = nameHashOf(request.payeeName);
  const invoiceId = invoiceIdOf(request);
  const amount = BigInt(Math.round(request.amount * 10 ** dep.tokenDecimals));

  let cop: number;
  let existing: bigint;
  let mandate: Awaited<ReturnType<typeof readMandate>>;
  let paused: boolean;
  try {
    [cop, existing, mandate, paused] = await Promise.all([
      publicClient.readContract({
        address: dep.directory,
        abi: directoryAbi,
        functionName: "check",
        args: [payeeNameHash, payee],
      }),
      publicClient.readContract({
        address: dep.paymaster,
        abi: paymasterAbi,
        functionName: "proposalOfInvoice",
        args: [invoiceId],
      }),
      readMandate(dep.demoAgent),
      publicClient.readContract({ address: dep.paymaster, abi: paymasterAbi, functionName: "paused" }),
    ]);
  } catch (e) {
    return json(502, { error: `The chain did not answer (${errorText(e)}). Try again.` });
  }

  const shield = evaluateShield({
    rawText,
    request,
    purchaseOrder: findPurchaseOrder(request.poNumber, request.payeeName),
    tokenDecimals: dep.tokenDecimals,
    facts: {
      confirmationOfPayee: cop === 1 ? 1 : cop === 2 ? 2 : 0,
      existingProposalId: existing,
      perPaymentCap: mandate.perPaymentCap,
      autoLimit: mandate.autoLimit,
      mandateActive: mandate.active,
    },
  });
  if (paused) {
    shield.checks.unshift({
      id: "paused",
      label: "Treasury paused",
      status: "fail",
      detail: "The owner paused every payment. Nothing moves until the treasury is unpaused.",
    });
    shield.decision = "block";
    shield.summary = "Blocked. The treasury is paused.";
  }
  const evidenceHash = evidenceHashOf(rawText, request, shield);
  const result = { request, extractedBy: source, shield, invoiceId, evidenceHash };

  // The first rule of PayLeash: a blocked invoice is never sent to the chain.
  if (shield.decision === "block") {
    return json(200, { ...result, proposalId: null, txHash: null, paid: false, status: "blocked" });
  }
  if (!agentSigner) {
    return json(503, { ...result, error: "The hosted assistant is not configured on this deployment." });
  }
  if (!isAddress(payee)) {
    return json(422, { ...result, error: "That does not look like a valid address." });
  }

  const data = encodeFunctionData({
    abi: paymasterAbi,
    functionName: "propose",
    // When the shield wants a human, the assistant asks the contract to hold the payment.
    // It can only ask for more caution this way; the contract's own rules still apply on top.
    args: [payee, amount, invoiceId, payeeNameHash, evidenceHash, shield.decision === "review"],
  });

  // Simulate first: a revert is reported as a sentence, and no failed transaction is ever sent.
  try {
    await publicClient.call({ account: agentSigner.account.address, data, to: dep.paymaster });
  } catch (e) {
    return json(409, { ...result, error: `The contract refused the payment: ${plainError(e, paymasterAbi)}`, status: "refused" });
  }

  try {
    const txHash = await agentSigner.sendTransaction({ to: dep.paymaster, data });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 45_000 });
    // The receipt is the truth: was there a payment, or is the proposal waiting?
    const logs = parseEventLogs({ abi: [proposalCreatedEvent, proposalPaidEvent], logs: receipt.logs });
    const created = logs.find((log) => log.eventName === "ProposalCreated");
    const paid = receipt.status === "success" && logs.some((log) => log.eventName === "ProposalPaid");
    return json(200, {
      ...result,
      proposalId: created ? Number(created.args.id) : null,
      txHash: txHash as Hash,
      paid,
      status: paid ? "paid" : receipt.status === "success" ? "pending" : "reverted",
    });
  } catch (e) {
    return json(504, { ...result, error: `The transaction did not confirm in time: ${errorText(e)}` });
  }
}

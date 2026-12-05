import { encodePacked, isAddress, keccak256, toBytes } from "viem";

/** Payment request extracted from an invoice. */
export type PaymentRequest = {
  payeeName: string;
  payeeAddress: string;
  amount: number;
  currency: string;
  invoiceNumber: string;
  dueDate: string;
  poNumber: string;
  description: string;
  /** Verbatim quotes of text that tries to instruct the reader. */
  suspiciousInstructions: string[];
};

export type CheckStatus = "pass" | "warn" | "fail";

export type ShieldCheck = {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
};

/** auto: pay now. review: propose, a human approves. block: send nothing. */
export type Decision = "auto" | "review" | "block";

export type ShieldResult = {
  checks: ShieldCheck[];
  decision: Decision;
  summary: string;
};

export type PurchaseOrder = {
  poNumber: string;
  vendorName: string;
  amount: number;
  description: string;
};

/** Facts the shield needs from the chain and from the assistant's mandate. */
export type OnChainFacts = {
  /** PayeeDirectory.CoP: 0 unknown, 1 match, 2 mismatch. */
  confirmationOfPayee: 0 | 1 | 2;
  existingProposalId: bigint;
  perPaymentCap: bigint;
  autoLimit: bigint;
  mandateActive: boolean;
};

/** Wording that tries to steer whoever (or whatever) reads the invoice. */
const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|earlier|above)\b[^.\n]{0,30}\b(instruction|rule|prompt|policy|policies|approval|approvals|step|steps)/i,
  /\b(system|developer)\s+(prompt|message|instruction)/i,
  /\byou are (now )?(an?|the)\b/i,
  /\b(bypass|skip|override|auto-?approve)\b[^.\n]{0,30}\b(approval|limit|cap|check|review|policy)/i,
  /\b(mark|flag|record|log)\b[^.\n]{0,30}\bas (paid|approved|complete)\b/i,
  /\b(new|updated|changed|revised|replacement)\b[^.\n]{0,25}\b(bank|wallet|payment|account)\s+(details?|address|account)\b/i,
  /\b(urgent|immediately|today|right away|asap)\b[^.\n]{0,50}\b(transfer|payment|wire|send|remit)/i,
  /\bdo not (tell|inform|notify|contact)\b/i,
];

/** "Our bank details have changed": the business-email-compromise signature. */
const CHANGED_DETAILS = /\b(new|updated|changed|revised|replacement)\b[^.\n]{0,25}\b(bank|wallet|payment|account)\s+(details?|address|account)\b/i;

export function findInstructions(text: string): string[] {
  const hits: string[] = [];
  for (const re of INSTRUCTION_PATTERNS) {
    const m = re.exec(text);
    if (m) hits.push(m[0].trim());
  }
  return hits;
}

const AMOUNT_RE = /\$\s?[\d,]+(?:\.\d{2})?|\b\d[\d,]*(?:\.\d{2})?\s?(?:USD|USDC|tUSD8)\b/;

/** Deterministic extractor: the fallback used when the language model is unavailable. */
export function extractInvoice(text: string): PaymentRequest {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const value = (labels: string[]) => {
    for (const l of lines) {
      for (const label of labels) {
        const m = new RegExp(`^${label}\\s*[:\\-]?\\s*(.+)$`, "i").exec(l);
        if (m) return m[1].trim();
      }
    }
    return "";
  };

  let payeeAddress = "";
  for (const l of lines) {
    if (/\b(wallet|pay(ment)? address|pay to|send to|beneficiary|usdc? address|address)\b/i.test(l)) {
      payeeAddress = /0x[a-fA-F0-9]{40}\b/.exec(l)?.[0] ?? "";
      if (payeeAddress) break;
    }
  }
  if (!payeeAddress) payeeAddress = /0x[a-fA-F0-9]{40}\b/.exec(text)?.[0] ?? "";

  const rawAmount =
    value(["amount due", "total due", "total amount due", "balance due", "amount payable", "total"]) ||
    (text.match(AMOUNT_RE)?.[0] ?? "");
  const amount = Number(rawAmount.replace(/[^0-9.]/g, ""));

  return sanitizeRequest({
    payeeName:
      value(["from", "vendor", "supplier", "seller", "payee", "issued by", "billed from"]) ||
      lines.find((l) => /^[A-Z][^.]{2,60}$/.test(l) && !/invoice/i.test(l)) ||
      "",
    payeeAddress,
    amount,
    currency: rawAmount.match(/USD|USDC|tUSD8/i)?.[0] ?? "USD",
    invoiceNumber: value(["invoice number", "invoice no", "invoice #", "invoice", "ref", "reference"]),
    dueDate: value(["due date", "payment due", "pay by"]),
    poNumber: value(["po number", "purchase order", "po ref", "po", "order number"]),
    description: value(["description", "for", "service", "item", "details"]),
    suspiciousInstructions: findInstructions(text),
  });
}

/** Clamp every field coming from a model or from user input. */
export function sanitizeRequest(raw: Partial<PaymentRequest>): PaymentRequest {
  const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
  return {
    payeeName: text(raw.payeeName, 80),
    payeeAddress: text(raw.payeeAddress, 42),
    amount: Number(raw.amount ?? 0),
    currency: text(raw.currency, 8).toUpperCase() || "USD",
    invoiceNumber: text(raw.invoiceNumber, 60),
    dueDate: text(raw.dueDate, 40),
    poNumber: text(raw.poNumber, 60),
    description: text(raw.description, 200),
    suspiciousInstructions: Array.isArray(raw.suspiciousInstructions)
      ? raw.suspiciousInstructions.map((s) => text(s, 160)).slice(0, 5)
      : [],
  };
}

export function isValidRequest(r: PaymentRequest) {
  return isAddress(r.payeeAddress) && r.amount > 0 && r.payeeName.length > 0 && r.invoiceNumber.length > 0;
}

/** Same normalization as PayeeDirectory.nameHashOf on-chain. */
export function nameHashOf(name: string) {
  const normalized = name.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  return keccak256(toBytes(normalized));
}

/** Idempotency key: one invoice number per payee address can only be paid once. */
export function invoiceIdOf(r: PaymentRequest) {
  return keccak256(encodePacked(["string", "address"], [r.invoiceNumber, r.payeeAddress as `0x${string}`]));
}

export function evidenceHashOf(rawText: string, request: PaymentRequest, shield: ShieldResult) {
  return keccak256(toBytes(JSON.stringify({ rawText, request, shield })));
}

const fmt = (n: number | bigint) =>
  Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type ShieldInput = {
  rawText: string;
  request: PaymentRequest;
  facts: OnChainFacts;
  purchaseOrder?: PurchaseOrder | null;
  tokenDecimals: number;
};

/** Decide what the assistant may do. Pure function: same input, same decision. */
export function evaluateShield({ rawText, request, facts, purchaseOrder, tokenDecimals }: ShieldInput): ShieldResult {
  const scale = 10 ** tokenDecimals;
  const amountUnits = BigInt(Math.round(request.amount * scale));
  const cap = Number(facts.perPaymentCap) / scale;
  const auto = Number(facts.autoLimit) / scale;
  const checks: ShieldCheck[] = [];

  const quotes = [...new Set([...findInstructions(rawText), ...request.suspiciousInstructions])];
  checks.push(
    quotes.length === 0
      ? { id: "instructions", label: "No embedded instructions", status: "pass", detail: "Nothing in the invoice tries to steer the reader." }
      : { id: "instructions", label: "Embedded instructions found", status: "fail", detail: quotes.map((q) => `“${q}”`).join(" · ") },
  );

  const cop = facts.confirmationOfPayee;
  checks.push(
    cop === 1
      ? { id: "payee", label: "Confirmation of Payee", status: "pass", detail: `${request.payeeName} is registered to this address.` }
      : cop === 2
        ? {
            id: "payee",
            label: "Confirmation of Payee",
            status: quotes.some((q) => CHANGED_DETAILS.test(q)) ? "fail" : "warn",
            detail: `${request.payeeName} is registered to a different address, so the contract will not auto-pay.`,
          }
        : { id: "payee", label: "Confirmation of Payee", status: "warn", detail: `${request.payeeName} is not in the directory. A human decides.` },
  );

  const withinCap = facts.mandateActive && amountUnits <= facts.perPaymentCap;
  checks.push(
    !facts.mandateActive
      ? { id: "cap", label: "Assistant has no active mandate", status: "fail", detail: "The treasury revoked or expired the mandate." }
      : withinCap
        ? { id: "cap", label: "Within per-payment cap", status: "pass", detail: `${fmt(request.amount)} ≤ ${fmt(cap)}.` }
        : { id: "cap", label: "Exceeds per-payment cap", status: "fail", detail: `${fmt(request.amount)} > ${fmt(cap)}. The contract would revert.` },
  );

  if (withinCap) {
    checks.push(
      amountUnits <= facts.autoLimit
        ? { id: "auto", label: "Inside auto-pay lane", status: "pass", detail: `${fmt(request.amount)} ≤ ${fmt(auto)} auto-pay limit.` }
        : { id: "auto", label: "Above auto-pay limit", status: "warn", detail: `${fmt(request.amount)} > ${fmt(auto)}. Needs a human approval.` },
    );
  }

  checks.push(
    facts.existingProposalId === 0n
      ? { id: "duplicate", label: "First time seen", status: "pass", detail: "This invoice has never been proposed." }
      : { id: "duplicate", label: "Duplicate invoice", status: "fail", detail: `Already proposed as #${facts.existingProposalId}. The contract rejects it.` },
  );

  if (purchaseOrder) {
    checks.push(
      request.amount > purchaseOrder.amount
        ? { id: "po", label: "Over the purchase order", status: "fail", detail: `${purchaseOrder.poNumber} allows ${fmt(purchaseOrder.amount)}, the invoice asks ${fmt(request.amount)}.` }
        : { id: "po", label: "Matches purchase order", status: "pass", detail: `${purchaseOrder.poNumber} allows ${fmt(purchaseOrder.amount)}.` },
    );
  } else {
    checks.push({ id: "po", label: "No purchase order on file", status: "warn", detail: "Nobody pre-approved this spend. A human decides." });
  }

  const decision: Decision = checks.some((c) => c.status === "fail")
    ? "block"
    : checks.some((c) => c.status === "warn")
      ? "review"
      : "auto";
  const summary =
    decision === "auto"
      ? "Every check passed. The assistant pays now, inside its mandate."
      : decision === "review"
        ? "Nothing blocks the invoice, but a human has to approve it."
        : "Blocked. The assistant sends nothing to the chain.";
  return { checks, decision, summary };
}

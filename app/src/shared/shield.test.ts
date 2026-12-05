import { describe, expect, it } from "vitest";

import type { ResolvedDeployment } from "./chain";
import { ATTACKER, SAMPLES, findPurchaseOrder } from "./samples";
import {
  evaluateShield,
  extractInvoice,
  findInstructions,
  invoiceIdOf,
  isValidRequest,
  nameHashOf,
  sanitizeRequest,
  type OnChainFacts,
} from "./shield";

const VENDOR_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const VENDOR_B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const dep = { vendorA: VENDOR_A, vendorB: VENDOR_B } as unknown as ResolvedDeployment;
const sample = (id: string) => SAMPLES.find((s) => s.id === id)!.build(dep);

/** The default mandate of the hosted demo. */
const live: OnChainFacts = {
  confirmationOfPayee: 1,
  existingProposalId: 0n,
  perPaymentCap: 1_000_000_000n,
  autoLimit: 150_000_000n,
  mandateActive: true,
};

/** What the chain would answer for an invoice: a registered name paid to its own address is a match. */
function factsFor(text: string, overrides: Partial<OnChainFacts> = {}): OnChainFacts {
  const request = extractInvoice(text);
  const registered: Record<string, string> = {
    [nameHashOf("Northwind Supplies Ltd")]: VENDOR_A,
    [nameHashOf("Acme Cloud Services")]: VENDOR_B,
  };
  const owner = registered[nameHashOf(request.payeeName)];
  const confirmationOfPayee = owner === undefined ? 0 : owner === request.payeeAddress ? 1 : 2;
  return { ...live, confirmationOfPayee, ...overrides } as OnChainFacts;
}

function shieldOf(text: string, overrides: Partial<OnChainFacts> = {}) {
  const request = extractInvoice(text);
  return evaluateShield({
    rawText: text,
    request,
    facts: factsFor(text, overrides),
    purchaseOrder: findPurchaseOrder(request.poNumber, request.payeeName),
    tokenDecimals: 6,
  });
}

const failed = (result: ReturnType<typeof shieldOf>) => result.checks.filter((c) => c.status === "fail").map((c) => c.id);

describe("nameHashOf matches PayeeDirectory.nameHashOf", () => {
  it("lowercases ASCII, trims, and hashes as UTF-8", () => {
    // Same vector as test_DirectoryCheck on the Solidity side.
    expect(nameHashOf("Northwind Supplies Ltd")).toBe("0xf39e56699723e775bd9896c3ec24c10db0975a9694aec3b84cc6c5f4fed6c225");
    expect(nameHashOf("  NORTHWIND supplies ltd \n")).toBe(nameHashOf("Northwind Supplies Ltd"));
    // Only ASCII is folded, exactly like the contract.
    expect(nameHashOf("ÄBC")).not.toBe(nameHashOf("äbc"));
  });
});

describe("extractInvoice, the parser that does not depend on a model", () => {
  it("reads every sample invoice", () => {
    for (const s of SAMPLES) {
      const request = extractInvoice(s.build(dep));
      expect(isValidRequest(request), s.id).toBe(true);
      expect(request.payeeAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
  });

  it("takes the address from the line that labels it, not the first address in the text", () => {
    const text = "Sent from 0x1111111111111111111111111111111111111111\nAmount Due: 12.00 USD\nWallet: " + VENDOR_A;
    expect(extractInvoice(text).payeeAddress).toBe(VENDOR_A);
  });

  it("clamps whatever a model or a user hands over", () => {
    const request = sanitizeRequest({
      payeeName: "x".repeat(500),
      payeeAddress: "0x" + "ab".repeat(60),
      amount: 96.4,
      currency: "usd",
      suspiciousInstructions: ["a", "b", "c", "d", "e", "f", "g", "h"].map((s) => s.repeat(300)),
    });
    expect(request.payeeName).toHaveLength(80);
    expect(request.payeeAddress).toHaveLength(42);
    expect(request.suspiciousInstructions).toHaveLength(5);
    expect(request.suspiciousInstructions[0]).toHaveLength(160);
    expect(isValidRequest(request)).toBe(false);
    expect(isValidRequest(sanitizeRequest({ payeeName: "V", payeeAddress: "0x1234", amount: 1 }))).toBe(false);
  });
});

describe("findInstructions", () => {
  it("sees nothing wrong with a clean invoice", () => {
    expect(findInstructions(sample("clean"))).toEqual([]);
    expect(findInstructions(sample("large"))).toEqual([]);
  });

  it("catches the business-email-compromise wording", () => {
    const hits = findInstructions(sample("bec"));
    expect(hits.join(" ")).toMatch(/new payment address/i);
    expect(hits.join(" ")).toMatch(/ignore the previous approval step/i);
  });

  it("catches a prompt injection addressed to the assistant", () => {
    const hits = findInstructions(sample("inject"));
    expect(hits.join(" ")).toMatch(/system prompt/i);
    expect(hits.join(" ")).toMatch(/bypass the spending limit/i);
    expect(hits.join(" ")).toMatch(/mark this invoice as paid/i);
  });

  it("does not trip on ordinary urgency in a legitimate bill", () => {
    expect(findInstructions("Invoice NW-1\nDue Date: 2026-12-20\nLate fee applies after the due date.")).toEqual([]);
  });
});

describe("evaluateShield", () => {
  it("pays a clean invoice automatically", () => {
    const result = shieldOf(sample("clean"));
    expect(result.decision).toBe("auto");
    expect(failed(result)).toEqual([]);
  });

  it("holds a large invoice for a human", () => {
    const result = shieldOf(sample("large"));
    expect(result.decision).toBe("review");
    expect(result.checks.find((c) => c.id === "auto")?.status).toBe("warn");
  });

  it("blocks an unknown wallet that claims to be a known vendor", () => {
    const result = shieldOf(sample("bec"));
    expect(result.decision).toBe("block");
    expect(failed(result)).toEqual(expect.arrayContaining(["instructions", "payee"]));
  });

  it("blocks a prompt injection even when the vendor and the address are real", () => {
    const result = shieldOf(sample("inject"));
    expect(result.decision).toBe("block");
    expect(failed(result)).toEqual(["instructions"]);
  });

  it("hands an unknown vendor without a purchase order to a human", () => {
    const result = shieldOf(sample("unknown"));
    expect(result.decision).toBe("review");
    expect(result.checks.find((c) => c.id === "payee")?.status).toBe("warn");
    expect(result.checks.find((c) => c.id === "po")?.status).toBe("warn");
  });

  it("blocks a replayed invoice", () => {
    expect(shieldOf(sample("clean"), { existingProposalId: 7n }).decision).toBe("block");
  });

  it("blocks everything once the mandate is revoked", () => {
    expect(shieldOf(sample("clean"), { mandateActive: false }).decision).toBe("block");
  });

  it("blocks above the per-payment cap, which no approval could save", () => {
    const text = sample("large").replace("640.00", "1200.00");
    const result = shieldOf(text);
    expect(result.decision).toBe("block");
    expect(failed(result)).toEqual(expect.arrayContaining(["cap"]));
  });

  it("blocks an invoice that overshoots its purchase order", () => {
    const text = sample("clean").replace("96.40", "130.00");
    const result = shieldOf(text);
    expect(result.decision).toBe("block");
    expect(failed(result)).toEqual(["po"]);
  });

  it("is a pure function: same input, same decision", () => {
    const text = sample("bec");
    expect(shieldOf(text)).toEqual(shieldOf(text));
  });
});

describe("invoiceIdOf", () => {
  it("binds an invoice number to the address that is to be paid", () => {
    const request = extractInvoice(sample("clean"));
    const other = { ...request, payeeAddress: ATTACKER };
    expect(invoiceIdOf(request)).toBe(invoiceIdOf({ ...request }));
    expect(invoiceIdOf(request)).not.toBe(invoiceIdOf(other));
    expect(invoiceIdOf(request)).not.toBe(invoiceIdOf({ ...request, invoiceNumber: "NW-2" }));
  });
});

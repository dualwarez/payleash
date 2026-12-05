import { decodeErrorResult, type Abi, type Hex } from "viem";

/**
 * Plain-English versions of the contracts' custom errors, keyed by error name.
 * Used wherever a transaction is simulated before it is sent, so that people see
 * a sentence instead of `CapExceeded(640000000, 150000000)`.
 */
export const PLAIN_ERRORS: Record<string, string> = {
  NotOwner: "only the treasury owner can do this.",
  NotApprover: "only a human approver can do this.",
  EnforcedPause: "the treasury is paused.",
  NotPending: "this proposal was already decided.",
  NotProposalAgent: "only the assistant that created this proposal can do this.",
  ProposalExpired: "this proposal expired before it was approved.",
  MandateInactive: "the assistant's mandate has been revoked.",
  MandateExpired: "the assistant's mandate has expired.",
  ZeroAmount: "the amount is zero.",
  CapExceeded: "the amount is above the assistant's per-payment cap.",
  BudgetExceeded: "the amount is above the assistant's remaining daily budget.",
  PaymentCountExhausted: "the assistant has used up its allowed number of payments.",
  PayeeNotAllowed: "this payee is not on the allowlist.",
  InvoiceAlreadyUsed: "this invoice was already proposed. Each invoice is paid once.",
  AgentNotRegistered: "the assistant has no identity in the payee directory.",
  InvalidMandate: "the mandate is invalid: the cap must be positive, at most the daily budget, and the auto-pay limit at most the cap.",
  Reentrancy: "re-entrant call.",
  TransferFailed: "the token transfer failed. Does the treasury hold enough tUSD8?",
  NameTaken: "that name is already registered to another address.",
  AlreadyRegistered: "that address already has an identity.",
  NameEmpty: "the name cannot be empty.",
  NotIdentityOwner: "only the identity's owner can do this.",
  NotRegistrar: "only the registrar can do this.",
};

/** The shortest useful message of a viem / network error. */
export function errorText(e: unknown) {
  if (e && typeof e === "object" && "shortMessage" in e && typeof e.shortMessage === "string") return e.shortMessage;
  return e instanceof Error ? e.message : "unknown error";
}

/**
 * A contract error as a sentence, e.g. "the amount is above the assistant's per-payment cap."
 * Pass the contract's `abi` so that a raw revert can be decoded by its selector.
 */
export function plainError(e: unknown, abi?: Abi) {
  if (e && typeof e === "object" && "data" in e && e.data && typeof e.data === "object") {
    const data = e.data as { errorName?: string | null; data?: unknown };
    let name = data.errorName;
    if (!name && abi && typeof data.data === "string") {
      try {
        name = decodeErrorResult({ abi, data: data.data as Hex }).errorName;
      } catch {
        // Not one of this contract's custom errors: fall through to the raw message.
      }
    }
    if (name) return PLAIN_ERRORS[name] ?? `the contract reverted with ${name}.`;
  }
  return errorText(e);
}

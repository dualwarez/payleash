/** The spending authority MandatePaymaster grants to one assistant. */
export type MandateInfo = {
  perPaymentCap: bigint;
  autoLimit: bigint;
  dailyBudget: bigint;
  spentInWindow: bigint;
  windowStart: bigint;
  validUntil: bigint;
  maxPayments: bigint;
  paidCount: bigint;
  restrictPayees: boolean;
  requireKnownPayee: boolean;
  active: boolean;
};

/** `MandatePaymaster.mandates(agent)` returns a tuple: cap, auto limit, budget, spent, window, expiry, count. */
export type MandateTuple = readonly [
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  boolean,
  boolean,
  boolean,
];

/** Give the eleven tuple fields of a mandate their names. */
export function toMandate(m: MandateTuple): MandateInfo {
  return {
    perPaymentCap: m[0],
    autoLimit: m[1],
    dailyBudget: m[2],
    spentInWindow: m[3],
    windowStart: m[4],
    validUntil: m[5],
    maxPayments: m[6],
    paidCount: m[7],
    restrictPayees: m[8],
    requireKnownPayee: m[9],
    active: m[10],
  };
}

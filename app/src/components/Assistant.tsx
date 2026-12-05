import { useState, type ReactNode } from "react";

import type { MandateInfo } from "../lib/activity";
import { fmtAmount } from "../lib/format";
import { post, type AnalyzeResponse, type AnalyzeResult } from "../shared/api";
import { addressUrl, short, txUrl, type ResolvedDeployment } from "../shared/chain";
import { SAMPLES } from "../shared/samples";
import type { PaymentRequest, ShieldResult } from "../shared/shield";

type Props = {
  dep: ResolvedDeployment;
  invoice: string;
  onInvoice: (text: string) => void;
  /** The assistant's mandate as it stands right now, for the leash meter. */
  mandate: MandateInfo | null;
  onDone: () => void;
};

type Verdict = { tone: "green" | "amber" | "red"; title: string; line: string };

function verdictOf(r: AnalyzeResponse): Verdict {
  if (!r.shield || !r.request) return { tone: "red", title: "Could not read that invoice", line: r.error ?? "Try another one." };
  if (r.status === "reverted") return { tone: "red", title: "The transaction reverted", line: r.error ?? "Nothing was paid." };
  if (r.httpStatus === 409) return { tone: "red", title: "The contract refused", line: r.error ?? "" };
  if (!r.ok) return { tone: "red", title: "Something went wrong", line: r.error ?? "" };
  if (r.status === "paid") {
    return {
      tone: "green",
      title: "Paid automatically",
      line: `Proposal #${r.proposalId} was paid inside the mandate. Nobody had to touch a key.`,
    };
  }
  if (r.status === "pending") {
    return {
      tone: "amber",
      title: "Waiting for a human",
      line: `Proposal #${r.proposalId} holds the payment until an approver decides.`,
    };
  }
  return { tone: "red", title: "Blocked", line: "The shield stopped this invoice. Nothing was sent to the chain." };
}

export function Assistant({ dep, invoice, onInvoice, mandate, onDone }: Props) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AnalyzeResponse | null>(null);

  async function review(text = invoice) {
    setBusy(true);
    setResult(null);
    const res = await post<AnalyzeResult>("assistant", { invoiceText: text });
    setResult(res);
    setBusy(false);
    onDone();
  }

  const verdict = result ? verdictOf(result) : null;
  const request = result?.request;
  const shield = result?.shield;
  const canRepeat = result?.status === "paid" || result?.status === "pending";

  return (
    <section className="card assistant" aria-labelledby="assistant-title">
      <header className="card-head">
        <div>
          <h1 id="assistant-title">Invoices for the assistant</h1>
          <p>
            Paste a bill, an email or the text of a PDF. The assistant reads it, runs the shield, and may only act
            inside its mandate.
          </p>
        </div>
        <a
          className="pill agent"
          href={addressUrl(dep, dep.demoAgent)}
          target="_blank"
          rel="noreferrer"
          title="The hosted assistant's on-chain identity"
        >
          Assistant <span className="mono">{short(dep.demoAgent)}</span>
        </a>
      </header>

      <div className="samples">
        <span className="samples-label">Try one</span>
        {SAMPLES.map((sample) => (
          <button
            key={sample.id}
            type="button"
            className={`chip chip-${sample.expect}`}
            title={sample.hint}
            onClick={() => {
              onInvoice(sample.build(dep));
              setResult(null);
            }}
          >
            {sample.title}
          </button>
        ))}
      </div>

      <textarea
        className="invoice"
        spellCheck={false}
        placeholder={"Paste an invoice here, for example:\n\nINVOICE\nFrom: Northwind Supplies Ltd\nInvoice Number: NW-1042\nAmount Due: 96.40 USD\nWallet: 0x…"}
        value={invoice}
        onChange={(e) => onInvoice(e.target.value)}
      />

      <div className="actions">
        <button type="button" className="btn primary" disabled={busy || invoice.trim().length < 20} onClick={() => review()}>
          {busy ? "Working…" : "Review invoice"}
        </button>
        {canRepeat && (
          <button type="button" className="btn" disabled={busy} onClick={() => review()}>
            Send the same invoice again
          </button>
        )}
        <button
          type="button"
          className="btn ghost"
          disabled={busy || !invoice}
          onClick={() => {
            onInvoice("");
            setResult(null);
          }}
        >
          Clear
        </button>
      </div>

      {busy && (
        <div className="verdict verdict-working" aria-live="polite">
          <strong>Working on it…</strong>
          <ol className="pipeline">
            <li>Reading the invoice</li>
            <li>Running the shield checks</li>
            <li>Asking the contract</li>
          </ol>
        </div>
      )}

      {verdict && result && (
        <div className={`verdict verdict-${verdict.tone}`} aria-live="polite">
          <div className="verdict-head">
            <strong>{verdict.title}</strong>
            <span>{verdict.line}</span>
            {result.txHash && (
              <a className="tx" href={txUrl(dep, result.txHash)} target="_blank" rel="noreferrer">
                Transaction ↗
              </a>
            )}
          </div>
          {request && <Request dep={dep} request={request} by={result.extractedBy} />}
          {shield && <Checks shield={shield} />}
          {request && mandate && (
            <LeashMeter amount={request.amount} cap={Number(mandate.perPaymentCap) / 1e6} auto={Number(mandate.autoLimit) / 1e6} />
          )}
          {result.evidenceHash && result.invoiceId && (
            <p className="hashline">
              Invoice id <code>{short(result.invoiceId)}</code> · Evidence hash <code>{short(result.evidenceHash)}</code>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function Request({ dep, request, by }: { dep: ResolvedDeployment; request: PaymentRequest; by?: AnalyzeResult["extractedBy"] }) {
  const rows: [string, ReactNode][] = [
    ["Vendor", request.payeeName],
    [
      "Pay to",
      <a className="mono" href={addressUrl(dep, request.payeeAddress)} target="_blank" rel="noreferrer">
        {short(request.payeeAddress)} ↗
      </a>,
    ],
    ["Amount", `${request.amount.toFixed(2)} ${request.currency}`],
    ["Invoice", request.invoiceNumber],
    ["Purchase order", request.poNumber || "none"],
    ["Due", request.dueDate || "—"],
  ];
  return (
    <div className="request">
      <div className="sub-head">
        <h3>What the assistant read</h3>
        <span className="tag">{by === "model+rules" ? "Gemini + rules" : by === "rules" ? "Rules only" : ""}</span>
      </div>
      <dl className="facts two">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Checks({ shield }: { shield: ShieldResult }) {
  return (
    <div className="checks">
      <div className="sub-head">
        <h3>Shield checks</h3>
      </div>
      <ul>
        {shield.checks.map((check) => (
          <li key={check.id} className={`check check-${check.status}`}>
            <span className="check-icon" aria-hidden="true">
              {check.status === "pass" ? "✓" : check.status === "warn" ? "!" : "✕"}
            </span>
            <div>
              <strong>{check.label}</strong>
              <span>{check.detail}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className="summary">{shield.summary}</p>
    </div>
  );
}

/** Where the invoice lands between "assistant may pay alone" and "nobody may pay this". */
function LeashMeter({ amount, cap, auto }: { amount: number; cap: number; auto: number }) {
  if (!(cap > 0)) return null;
  const at = (value: number) => `${Math.max(0, Math.min(100, (value / cap) * 100))}%`;
  const over = amount > cap;
  return (
    <div className="meter">
      <div className="meter-title">Where the invoice lands on the leash</div>
      <div className="meter-track">
        <div className="meter-auto" style={{ width: at(auto) }} />
        <div className={`meter-mark${over ? " over" : amount > auto ? " review" : ""}`} style={{ left: at(amount) }} />
      </div>
      <div className="meter-labels">
        <span>0</span>
        <span className="meter-auto-label" style={{ left: at(auto) }}>
          Auto-pay up to {fmtAmount(auto * 1e6)}
        </span>
        <span>Cap {fmtAmount(cap * 1e6)}</span>
      </div>
      {over && <p className="muted">The invoice is above the cap, so the contract would revert even if a human approved.</p>}
    </div>
  );
}

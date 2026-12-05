import { useEffect, useState } from "react";

import type { ChainState } from "../lib/activity";
import { fmtAmount, fmtLeft, fmtWhen } from "../lib/format";
import type { TreasuryAction } from "../shared/api";
import { addressUrl, short, type ResolvedDeployment } from "../shared/chain";

type Props = {
  dep: ResolvedDeployment;
  state: ChainState | null;
  busy: boolean;
  onAction: (action: TreasuryAction, id?: number) => void;
};

export function Treasury({ dep, state, busy, onAction }: Props) {
  // Destructive buttons ask for a second click instead of a browser confirm box.
  const [armed, setArmed] = useState<TreasuryAction | null>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), 5_000);
    return () => clearTimeout(timer);
  }, [armed]);

  const m = state?.mandate;
  const now = Math.floor(Date.now() / 1000);
  const live = !!m && m.active && Number(m.validUntil) >= now;
  const status = !state
    ? null
    : state.paused
      ? ["amber", "Treasury paused"]
      : live
        ? ["green", "Mandate active"]
        : Number(m?.validUntil ?? 0) < now && m?.active
          ? ["red", "Mandate expired"]
          : ["red", "Mandate revoked"];

  return (
    <section className="card treasury" aria-labelledby="treasury-title">
      <header className="card-head">
        <div>
          <h2 id="treasury-title">Treasury</h2>
          <p>The vault the assistant spends from. Its key never leaves the owner.</p>
        </div>
        {status && <span className={`status status-${status[0]}`}>{status[1]}</span>}
      </header>

      <div className="balance">
        <span className="balance-value">{state ? fmtAmount(state.balance) : "…"}</span>
        <span className="balance-unit">{dep.tokenSymbol} in the vault</span>
      </div>

      {state && m && (
        <>
          <dl className="facts">
            <div>
              <dt>Vault contract</dt>
              <dd>
                <a href={addressUrl(dep, dep.paymaster)} target="_blank" rel="noreferrer">
                  <span className="mono">{short(dep.paymaster)}</span> ↗
                </a>
              </dd>
            </div>
            <div>
              <dt>Owner</dt>
              <dd>
                <a href={addressUrl(dep, state.owner)} target="_blank" rel="noreferrer">
                  <span className="mono">{short(state.owner)}</span> ↗
                </a>
              </dd>
            </div>
            <div>
              <dt>Assistant identity</dt>
              <dd>
                {state.agent
                  ? `${state.agent.name} · #${state.agent.id}${state.agent.verified ? " · verified" : ""}`
                  : "not registered"}
              </dd>
            </div>
          </dl>

          <div className="sub-head">
            <h3>Assistant mandate</h3>
            <span className="muted">written by the owner, enforced by the contract</span>
          </div>
          <dl className="facts">
            <div>
              <dt>Per-payment cap</dt>
              <dd>{fmtAmount(m.perPaymentCap)}</dd>
            </div>
            <div>
              <dt>Auto-pay limit</dt>
              <dd>{fmtAmount(m.autoLimit)}</dd>
            </div>
            <div>
              <dt>Daily budget left</dt>
              <dd>
                {fmtAmount(state.remaining)} <span className="muted">of {fmtAmount(m.dailyBudget)}</span>
              </dd>
            </div>
            <div>
              <dt>Payments</dt>
              <dd>
                {String(m.paidCount)} <span className="muted">of {String(m.maxPayments)} allowed</span>
              </dd>
            </div>
            <div>
              <dt>Valid until</dt>
              <dd>
                {fmtWhen(m.validUntil)} <span className="muted">({fmtLeft(m.validUntil)})</span>
              </dd>
            </div>
            <div>
              <dt>Unknown payees</dt>
              <dd>{m.requireKnownPayee ? "always need a human" : "may use the auto lane"}</dd>
            </div>
          </dl>

          <div className="actions">
            {state.paused ? (
              <button type="button" className="btn primary" disabled={busy} onClick={() => onAction("unpause")}>
                Unpause the treasury
              </button>
            ) : (
              <>
                <button type="button" className="btn ghost" disabled={busy} onClick={() => onAction("pause")}>
                  Pause the treasury
                </button>
                {live ? (
                  <button
                    type="button"
                    className={`btn danger${armed === "revoke" ? " armed" : ""}`}
                    disabled={busy}
                    onClick={() => (armed === "revoke" ? onAction("revoke") : setArmed("revoke"))}
                  >
                    {armed === "revoke" ? "Click again to revoke" : "Revoke the mandate"}
                  </button>
                ) : (
                  <button type="button" className="btn primary" disabled={busy} onClick={() => onAction("resume")}>
                    Restore the mandate
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

import type { EventInfo, ProposalRow, ProposalStatus } from "../lib/activity";
import { fmtAmount, fmtWhen } from "../lib/format";
import { short, txUrl, type ResolvedDeployment } from "../shared/chain";

type Props = {
  dep: ResolvedDeployment;
  rows: ProposalRow[];
  events: Map<number, EventInfo>;
  loading: boolean;
  busy: boolean;
  onDecide: (id: number, action: "approve" | "reject") => void;
};

const LABEL: Record<ProposalStatus, string> = {
  Pending: "Waiting for approval",
  Paid: "Paid",
  Rejected: "Rejected",
  Cancelled: "Cancelled",
};

const TONE: Record<ProposalStatus, string> = {
  Pending: "amber",
  Paid: "green",
  Rejected: "red",
  Cancelled: "grey",
};

/** Confirmation of Payee as recorded when the proposal was made. */
function Cop({ value }: { value?: number }) {
  if (value === undefined) return <span className="cop">…</span>;
  if (value === 1) return <span className="cop cop-match" title="The vendor name is registered to this address">Match</span>;
  if (value === 2) return <span className="cop cop-mismatch" title="The vendor name is registered to a different address">Mismatch</span>;
  return <span className="cop cop-unknown" title="The vendor name is not registered">Unknown</span>;
}

export function Activity({ dep, rows, events, loading, busy, onDecide }: Props) {
  const waiting = rows.filter((row) => row.status === "Pending").length;
  return (
    <section className="card activity" aria-labelledby="activity-title">
      <header className="card-head">
        <div>
          <h2 id="activity-title">Activity</h2>
          <p>Every proposal the contract has ever seen, read straight from the chain. Blocked invoices never get here.</p>
        </div>
        {waiting > 0 && <span className={`status status-amber`}>{waiting} waiting for approval</span>}
      </header>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Vendor</th>
              <th className="num">Amount</th>
              <th>Payee check</th>
              <th>Status</th>
              <th>Decided by</th>
              <th>Created</th>
              <th className="right">Proof</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {loading ? "Reading the chain…" : "No proposals yet. Send the assistant an invoice."}
                </td>
              </tr>
            )}
            {rows.map((row) => {
              const event = events.get(row.id);
              const decided = row.status === "Paid" && row.decidedBy === row.agent ? "assistant, auto" : row.status === "Pending" ? "—" : short(row.decidedBy);
              return (
                <tr key={row.id}>
                  <td className="mono muted">{row.id}</td>
                  <td>
                    <div className="vendor">{row.payeeName}</div>
                    <div className="mono muted">{short(row.payee)}</div>
                  </td>
                  <td className="num">{fmtAmount(row.amount)}</td>
                  <td>
                    <Cop value={event?.confirmationOfPayee} />
                  </td>
                  <td>
                    <span className={`status status-${TONE[row.status]}`}>{LABEL[row.status]}</span>
                  </td>
                  <td className="mono">{decided}</td>
                  <td className="mono muted">{fmtWhen(row.createdAt)}</td>
                  <td className="right row-actions">
                    {event && (
                      <a href={txUrl(dep, event.txHash)} target="_blank" rel="noreferrer">
                        Tx ↗
                      </a>
                    )}
                    {row.status === "Pending" && (
                      <>
                        <button type="button" className="btn tiny" disabled={busy} onClick={() => onDecide(row.id, "approve")}>
                          Approve
                        </button>
                        <button type="button" className="btn tiny danger" disabled={busy} onClick={() => onDecide(row.id, "reject")}>
                          Reject
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

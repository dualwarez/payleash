import { useCallback, useEffect, useMemo, useState } from "react";

import { Activity } from "./components/Activity";
import { Assistant } from "./components/Assistant";
import { Treasury } from "./components/Treasury";
import { WalletPanel } from "./components/WalletPanel";
import { loadEvents, loadProposals, loadState, type ChainState, type EventInfo, type ProposalRow } from "./lib/activity";
import { connectWallet, makePublicClient, type ConnectedWallet } from "./lib/client";
import { post, type TreasuryAction, type TreasuryResult } from "./shared/api";
import { addressUrl, resolveDeployment } from "./shared/chain";
import { errorText } from "./shared/errors";

type Mode = "demo" | "wallet";

const env = import.meta.env as unknown as Record<string, string | undefined>;
const REPO = env.VITE_REPO_URL || "https://github.com/dualwarez/payleash";

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
      <circle cx="21" cy="11" r="6.5" fill="currentColor" />
      <path d="M15.5 15.5c-3 3-6 4-8.5 8.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none" />
      <circle cx="6" cy="26.5" r="3.5" fill="currentColor" />
    </svg>
  );
}

function HowItWorks() {
  const steps: [string, string][] = [
    [
      "Give a mandate, not a key",
      "The owner caps what the assistant may pay: per payment, per day, until when. The treasury key stays with the owner.",
    ],
    [
      "The assistant only proposes",
      "It reads the invoice and calls propose(). Its key can do nothing else, and an invoice the shield blocks never reaches the chain.",
    ],
    [
      "The contract decides",
      "Inside the lane the payment runs at once. Above the auto-pay limit or with an unmatched payee it waits for a human. Over the cap, a duplicate, an expired mandate: reverted.",
    ],
  ];
  return (
    <section className="card how" aria-labelledby="how-title">
      <header className="card-head">
        <div>
          <h2 id="how-title">How the leash works</h2>
        </div>
      </header>
      <ol className="steps">
        {steps.map(([title, text], i) => (
          <li key={title}>
            <span className="step-no">{i + 1}</span>
            <div>
              <strong>{title}</strong>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function App() {
  const dep = useMemo(() => resolveDeployment(env), []);
  const client = useMemo(() => makePublicClient(dep), [dep]);
  const names = useMemo(() => new Map<string, string>(), [dep]);
  const [invoice, setInvoice] = useState("");
  const [mode, setMode] = useState<Mode>("demo");
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState("");
  const [state, setState] = useState<ChainState | null>(null);
  const [rows, setRows] = useState<ProposalRow[]>([]);
  const [events, setEvents] = useState<Map<number, EventInfo>>(new Map());
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  // Read everything from the chain. The table shows first; explorer links follow when the events arrive.
  useEffect(() => {
    let cancelled = false;
    loadState(client, dep).then(
      (next) => {
        if (cancelled) return;
        setState(next);
        setLoadError("");
      },
      (e) => {
        if (!cancelled) setLoadError(errorText(e));
      },
    );
    loadProposals(client, dep, names).then(
      (next) => {
        if (cancelled) return;
        setRows(next);
        loadEvents(client, dep).then(
          (map) => {
            if (!cancelled) setEvents(new Map(map));
          },
          () => {},
        );
      },
      (e) => {
        if (!cancelled) setLoadError(errorText(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, dep, names, tick]);

  // Other visitors use the same demo contracts, so keep the page current while it is open.
  useEffect(() => {
    const timer = setInterval(refresh, 20_000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function act(action: TreasuryAction, id?: number) {
    setBusy(true);
    setActionError("");
    const res = await post<TreasuryResult>("treasury", { action, id });
    setBusy(false);
    if (!res.ok) setActionError(res.error ?? "The action failed.");
    refresh();
  }

  async function connect() {
    setConnecting(true);
    setWalletError("");
    try {
      setWallet(await connectWallet(dep));
      refresh();
    } catch (e) {
      setWalletError(errorText(e));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href=".">
          <Logo />
          <span>PayLeash</span>
        </a>
        <p className="tagline">AI pays. The contract decides.</p>
        <div className="modeswitch" role="tablist" aria-label="Mode">
          <button type="button" role="tab" aria-selected={mode === "demo"} className={mode === "demo" ? "on" : ""} onClick={() => setMode("demo")}>
            Hosted demo
          </button>
          <button type="button" role="tab" aria-selected={mode === "wallet"} className={mode === "wallet" ? "on" : ""} onClick={() => setMode("wallet")}>
            Connect a wallet
          </button>
        </div>
      </header>

      {loadError && (
        <div className="banner error" role="alert">
          The chain did not answer ({loadError}). The page keeps retrying.
        </div>
      )}
      {actionError && (
        <div className="banner error" role="alert">
          {actionError}
          <button type="button" className="link" onClick={() => setActionError("")}>
            Dismiss
          </button>
        </div>
      )}
      {walletError && (
        <div className="banner error" role="alert">
          {walletError}
        </div>
      )}

      <main>
        <div className="grid">
          <Assistant dep={dep} invoice={invoice} onInvoice={setInvoice} mandate={state?.mandate ?? null} onDone={refresh} />
          <aside className="side">
            <Treasury dep={dep} state={state} busy={busy} onAction={act} />
            {mode === "wallet" && (
              <WalletPanel dep={dep} client={client} wallet={wallet} onConnect={connect} connecting={connecting} onInvoice={setInvoice} onChanged={refresh} />
            )}
            <HowItWorks />
          </aside>
        </div>
        <Activity
          dep={dep}
          rows={rows}
          events={events}
          loading={state === null && !loadError}
          busy={busy}
          onDecide={(id, action) => act(action, id)}
        />
      </main>

      <footer className="foot">
        <span>
          Built for the Aevum Builder Challenge on {dep.chainName}. Everything on this page is a real transaction.
        </span>
        <nav>
          <a href={REPO} target="_blank" rel="noreferrer">
            Source ↗
          </a>
          <a href={addressUrl(dep, dep.paymaster)} target="_blank" rel="noreferrer">
            MandatePaymaster ↗
          </a>
          <a href={addressUrl(dep, dep.directory)} target="_blank" rel="noreferrer">
            PayeeDirectory ↗
          </a>
          <a href={addressUrl(dep, dep.token)} target="_blank" rel="noreferrer">
            {dep.tokenSymbol} ↗
          </a>
        </nav>
      </footer>
    </div>
  );
}

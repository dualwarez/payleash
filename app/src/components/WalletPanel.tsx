import { useEffect, useState } from "react";
import { encodeFunctionData } from "viem";

import { send, type Client, type ConnectedWallet } from "../lib/client";
import { fmtAmount } from "../lib/format";
import { plainError } from "../shared/errors";
import { addressUrl, directoryAbi, short, tokenAbi, type ResolvedDeployment } from "../shared/chain";

type Props = {
  dep: ResolvedDeployment;
  client: Client;
  wallet: ConnectedWallet | null;
  onConnect: () => void;
  connecting: boolean;
  /** Put a ready-made invoice into the assistant's text box. */
  onInvoice: (text: string) => void;
  onChanged: () => void;
};

/**
 * "Connect a wallet" mode: anyone may claim a vendor name in the open directory.
 * From then on an invoice that names them is paid only to the address they registered.
 */
export function WalletPanel({ dep, client, wallet, onConnect, connecting, onInvoice, onChanged }: Props) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [identity, setIdentity] = useState<{ id: bigint; name: string } | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);

  useEffect(() => {
    if (!wallet) {
      setIdentity(null);
      setBalance(null);
      return;
    }
    let cancelled = false;
    const dir = { address: dep.directory, abi: directoryAbi } as const;
    (async () => {
      try {
        const [id, tokens] = await Promise.all([
          client.readContract({ ...dir, functionName: "idOfOwner", args: [wallet.account] }),
          client.readContract({ address: dep.token, abi: tokenAbi, functionName: "balanceOf", args: [wallet.account] }),
        ]);
        if (cancelled) return;
        setBalance(tokens);
        if (id !== 0n) {
          const info = await client.readContract({ ...dir, functionName: "get", args: [id] });
          if (!cancelled) setIdentity({ id, name: info.name });
        }
      } catch {
        // Read-only refresh; the panel simply stays as it is.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wallet, client, dep]);

  async function register() {
    if (!wallet) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = encodeFunctionData({ abi: directoryAbi, functionName: "register", args: [name.trim(), ""] });
      // Simulate first so a refusal (name taken, already registered) reads as a sentence.
      await client.call({ account: wallet.account, data, to: dep.directory });
      const hash = await send(wallet.wallet, dep, wallet.account, dep.directory, data);
      await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
      setNotice("Registered. Invoices that name you are now bound to this address.");
      onChanged();
    } catch (e) {
      setError(plainError(e, directoryAbi));
    } finally {
      setBusy(false);
    }
  }

  function sampleInvoice() {
    if (!identity || !wallet) return;
    onInvoice(
      [
        "INVOICE",
        "",
        `From: ${identity.name}`,
        `Invoice Number: MY-${Math.floor(10_000 + Math.random() * 90_000)}`,
        "Description: Consulting, first milestone",
        "Amount Due: 60.00 USD",
        "Due Date: 2026-12-31",
        `Wallet: ${wallet.account}`,
      ].join("\n"),
    );
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <section className="card wallet" aria-labelledby="wallet-title">
      <header className="card-head">
        <div>
          <h2 id="wallet-title">Your wallet</h2>
          <p>Claim a vendor name in the directory. It is open to everyone.</p>
        </div>
      </header>

      {!wallet ? (
        <>
          <p>
            Connecting adds the {dep.chainName} network to your wallet and asks for one address. Nothing is signed
            until you register a name.
          </p>
          <button type="button" className="btn primary" disabled={connecting} onClick={onConnect}>
            {connecting ? "Waiting for the wallet…" : "Connect wallet"}
          </button>
        </>
      ) : (
        <>
          <dl className="facts">
            <div>
              <dt>Address</dt>
              <dd>
                <a className="mono" href={addressUrl(dep, wallet.account)} target="_blank" rel="noreferrer">
                  {short(wallet.account)}
                </a>{" "}
                ↗
              </dd>
            </div>
            <div>
              <dt>{dep.tokenSymbol} balance</dt>
              <dd>{balance === null ? "…" : fmtAmount(balance)}</dd>
            </div>
            <div>
              <dt>Registered name</dt>
              <dd>{identity ? `${identity.name} · #${identity.id}` : "none yet"}</dd>
            </div>
          </dl>

          {identity ? (
            <div className="actions">
              <button type="button" className="btn" onClick={sampleInvoice}>
                Put an invoice with my name in the box
              </button>
            </div>
          ) : (
            <div className="inline-form">
              <input
                value={name}
                maxLength={60}
                placeholder="Your company name, e.g. Dhwaj Platform Private Limited"
                onChange={(e) => setName(e.target.value)}
              />
              <button type="button" className="btn primary" disabled={busy || name.trim().length < 3} onClick={register}>
                {busy ? "Registering…" : "Register name"}
              </button>
            </div>
          )}
          {notice && <p className="notice">{notice} It has no purchase order, so a human approves it.</p>}
          {error && <p className="notice error">{error[0]?.toUpperCase() + error.slice(1)}</p>}
        </>
      )}
    </section>
  );
}

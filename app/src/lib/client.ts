import { createPublicClient, createWalletClient, custom, http, type Address, type EIP1193Provider, type Hash, type Hex } from "viem";

import { toChain, type ResolvedDeployment } from "../shared/chain";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/** Read-only client pointed at the deployment's RPC. */
export function makePublicClient(dep: ResolvedDeployment) {
  return createPublicClient({ transport: http(dep.rpcUrl, { timeout: 15_000 }) });
}

export type Client = ReturnType<typeof makePublicClient>;
export type Wallet = ReturnType<typeof makeWallet>;

function makeWallet(provider: EIP1193Provider) {
  return createWalletClient({ transport: custom(provider) });
}

export type ConnectedWallet = { account: Address; wallet: Wallet };

/** Ask the browser wallet for an account and make sure it is on the deployment's chain. */
export async function connectWallet(dep: ResolvedDeployment): Promise<ConnectedWallet> {
  const provider = window.ethereum;
  if (!provider) {
    throw new Error("No wallet found in this browser. Install MetaMask, Trust Wallet or Rabby, then reload the page.");
  }
  const wallet = makeWallet(provider);
  const [account] = await wallet.requestAddresses();
  if (!account) throw new Error("The wallet did not share an address.");

  const chain = toChain(dep);
  if ((await wallet.getChainId()) !== chain.id) {
    try {
      await wallet.switchChain({ id: chain.id });
    } catch (e) {
      // Error 4902: the wallet has never heard of this network, so teach it first.
      if (!isUnknownChain(e)) throw e;
      await wallet.addChain({ chain });
      await wallet.switchChain({ id: chain.id });
    }
  }
  return { account, wallet };
}

function isUnknownChain(e: unknown) {
  const raw = (e as { code?: number | string } | null)?.code;
  const code = typeof raw === "string" ? Number.parseInt(raw, 16) : raw;
  return code === 4902 || /unrecognized chain|not been added|unsupported chain/i.test(String((e as Error)?.message ?? e));
}

/** Broadcast a signed contract call and return its hash. The wallet signs, never this app. */
export function send(wallet: Wallet, dep: ResolvedDeployment, account: Address, to: Address, data: Hex): Promise<Hash> {
  return wallet.sendTransaction({ account, chain: toChain(dep), to, data });
}

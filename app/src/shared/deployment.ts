/* Placeholder until the first deployment: `npm run publish -- ../contracts/deployments/<file>.json`
   overwrites this file with the real addresses. Public information. */

/** Addresses of the deployed contracts. `resolveDeployment` reads them, and environment variables can override each one. */
export const deployment = {
  chainId: 44005,
  chainName: "QDay Aevum Testnet",
  rpcUrl: "https://rpc-test.qday.info",
  explorerUrl: "https://explorer-test.qday.info",
  currencyName: "tQDAY",
  currencySymbol: "tQDAY",
  token: "0x456569838f1d43009A91ebA4263147Afd7233483",
  tokenSymbol: "tUSD8",
  tokenDecimals: 6,
  directory: "0x0000000000000000000000000000000000000000",
  paymaster: "0x0000000000000000000000000000000000000000",
  /** Treasury of the hosted demo. Its key lives only in the host's environment. */
  demoTreasury: "0x0000000000000000000000000000000000000000",
  /** The hosted PayLeash assistant. It only ever holds an agent key. */
  demoAgent: "0x0000000000000000000000000000000000000000",
  /** Two sample vendors used by the demo invoices. */
  vendorA: "0x0000000000000000000000000000000000000000",
  vendorB: "0x0000000000000000000000000000000000000000",
  /** Block in which the contracts were deployed; the activity feed starts here. */
  deployBlock: 0,
} as const;

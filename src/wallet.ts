// Minimal wrapper around an EIP-1193 injected wallet provider.
// No wallet library — just typed eth_* request helpers.

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, cb: (...args: unknown[]) => void): void;
}

// Returns the injected browser wallet (window.ethereum), or null outside a
// browser (tests run under Bun, where `window` does not exist) or when no
// wallet is installed.
export function getInjectedProvider(): Eip1193Provider | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { ethereum?: Eip1193Provider };
  return w.ethereum ?? null;
}

// eth_requestAccounts → first account, lowercased. Throws if the wallet
// returns no accounts.
export async function requestAccount(p: Eip1193Provider): Promise<string> {
  const accounts = (await p.request({ method: 'eth_requestAccounts' })) as string[];
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new Error('Wallet returned no accounts — unlock your wallet and try again.');
  }
  return accounts[0].toLowerCase();
}

// eth_accounts (the non-prompting read) → first account, lowercased, or null
// when the wallet reports none. Used at load time to restore an
// already-connected session without prompting.
export async function getConnectedAccount(p: Eip1193Provider): Promise<string | null> {
  const accounts = (await p.request({ method: 'eth_accounts' })) as unknown;
  if (!Array.isArray(accounts) || accounts.length === 0 || typeof accounts[0] !== 'string') return null;
  return accounts[0].toLowerCase();
}

// eth_chainId (hex string) → chain id number.
export async function getChainId(p: Eip1193Provider): Promise<number> {
  const hex = (await p.request({ method: 'eth_chainId' })) as string;
  return parseInt(hex, 16);
}

// Asks the wallet to switch to Ethereum mainnet.
export async function switchToMainnet(p: Eip1193Provider): Promise<void> {
  await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
}

// Read-only contract call at the latest block. Returns raw '0x' hex data.
export async function call(p: Eip1193Provider, to: string, data: string): Promise<string> {
  return (await p.request({ method: 'eth_call', params: [{ to, data }, 'latest'] })) as string;
}

export type TransactionReceipt = { status: 'success' | 'reverted'; blockNumber: bigint; gasUsed: bigint };

// eth_getTransactionReceipt → the mined receipt, or null when the transaction
// is not mined yet (the JSON-RPC result is null). Throws on a malformed
// receipt (anything other than status '0x1'/'0x0').
export async function getTransactionReceipt(p: Eip1193Provider, hash: string): Promise<TransactionReceipt | null> {
  const receipt = (await p.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as {
    status: string;
    blockNumber: string;
    gasUsed: string;
  } | null;
  if (receipt === null) return null;
  if (receipt.status !== '0x1' && receipt.status !== '0x0') {
    throw new Error(`Malformed transaction receipt: unexpected status ${String(receipt.status)}`);
  }
  return {
    status: receipt.status === '0x1' ? 'success' : 'reverted',
    blockNumber: BigInt(receipt.blockNumber),
    gasUsed: BigInt(receipt.gasUsed),
  };
}

// Sends a transaction; returns the transaction hash. `value` is included (as
// 0x-hex wei) only when valueWei is provided and greater than zero.
export async function sendTransaction(
  p: Eip1193Provider,
  from: string,
  tx: { to: string; data: string; valueWei?: bigint },
): Promise<string> {
  const txParams: { from: string; to: string; data: string; value?: string } = {
    from,
    to: tx.to,
    data: tx.data,
  };
  if (tx.valueWei !== undefined && tx.valueWei > 0n) {
    txParams.value = '0x' + tx.valueWei.toString(16);
  }
  return (await p.request({ method: 'eth_sendTransaction', params: [txParams] })) as string;
}

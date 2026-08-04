// wallet.ts tests: getConnectedAccount and getTransactionReceipt against a
// mock EIP-1193 provider (no network). The mocks record nothing beyond what
// the assertions need — any unexpected method throws, so a test fails loudly
// on surprise chain access.

import { describe, expect, test } from 'bun:test';

import { getConnectedAccount, getTransactionReceipt, type Eip1193Provider } from '../src/wallet.js';

// Mock EIP-1193 provider: replies to eth_accounts with `response`.
function mockProvider(response: unknown): Eip1193Provider {
  return {
    request: async ({ method }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_accounts') return response;
      throw new Error(`mockProvider: unexpected method ${method}`);
    },
  };
}

describe('getConnectedAccount', () => {
  test('returns the first account, lowercased', async () => {
    const provider = mockProvider(['0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb']);
    expect(await getConnectedAccount(provider)).toBe('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  });

  test('null on empty array', async () => {
    expect(await getConnectedAccount(mockProvider([]))).toBeNull();
  });

  test('null on non-array / garbage response', async () => {
    expect(await getConnectedAccount(mockProvider(undefined))).toBeNull();
    expect(await getConnectedAccount(mockProvider('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))).toBeNull();
    expect(await getConnectedAccount(mockProvider([42]))).toBeNull();
  });
});

// Mock EIP-1193 provider: replies to eth_getTransactionReceipt with `response`
// and records the requested hashes.
function receiptProvider(response: unknown): { provider: Eip1193Provider; hashes: unknown[] } {
  const hashes: unknown[] = [];
  const provider: Eip1193Provider = {
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_getTransactionReceipt') {
        hashes.push((params as unknown[])[0]);
        return response;
      }
      throw new Error(`receiptProvider: unexpected method ${method}`);
    },
  };
  return { provider, hashes };
}

describe('getTransactionReceipt', () => {
  const HASH = '0x' + 'cd'.repeat(32);

  test('null receipt (not mined yet) → null; hash passed as the only param', async () => {
    const { provider, hashes } = receiptProvider(null);
    expect(await getTransactionReceipt(provider, HASH)).toBeNull();
    expect(hashes).toEqual([HASH]);
  });

  test("status '0x1' → success, blockNumber/gasUsed hex → bigint", async () => {
    const { provider } = receiptProvider({ status: '0x1', blockNumber: '0x10a', gasUsed: '0x5208' });
    expect(await getTransactionReceipt(provider, HASH)).toEqual({ status: 'success', blockNumber: 266n, gasUsed: 21000n });
  });

  test("status '0x0' → reverted", async () => {
    const { provider } = receiptProvider({ status: '0x0', blockNumber: '0x10a', gasUsed: '0x5208' });
    expect(await getTransactionReceipt(provider, HASH)).toEqual({ status: 'reverted', blockNumber: 266n, gasUsed: 21000n });
  });

  test('garbage status → throws (malformed receipt)', async () => {
    const { provider } = receiptProvider({ status: '0x2', blockNumber: '0x10a', gasUsed: '0x5208' });
    await expect(getTransactionReceipt(provider, HASH)).rejects.toThrow('Malformed transaction receipt');
  });
});

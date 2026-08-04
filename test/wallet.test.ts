// wallet.ts tests: getConnectedAccount against a mock EIP-1193 provider (no
// network). The mock records nothing — any method other than eth_accounts
// throws, so a test fails loudly on surprise chain access.

import { describe, expect, test } from 'bun:test';

import { getConnectedAccount, type Eip1193Provider } from '../src/wallet.js';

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

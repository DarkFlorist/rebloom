// renewal.ts tests: method mapping, years validation, quote math and the exact
// eth_sendTransaction shapes — all against a mock EIP-1193 provider (no
// network). eth_call responses are routed by (target address, selector) to
// canned hex; calldata expectations are built with the real encoders from
// src/abi.ts (already cross-validated against micro-eth-signer in abi.test.ts).

import { describe, expect, test } from 'bun:test';

import {
  encodeAggregate3Value,
  encodeEthRenew,
  encodeExtendExpiry,
  encodeGnsRenew,
  u256,
} from '../src/abi.js';
import {
  BASE_REGISTRAR,
  ENS_REGISTRAR_CONTROLLER,
  GNS_NAME_NFT,
  MULTICALL3,
  OPEN_RENEWAL_MANAGER,
  SECONDS_PER_YEAR,
  gnsFeePerYear,
} from '../src/contracts.js';
import { gnsTokenId, labelhash, namehash } from '../src/namehash.js';
import { parseName } from '../src/names.js';
import { availableMethods, quoteRenewal, sendRenewal, trackTransaction, type TrackedTx } from '../src/renewal.js';
import type { Eip1193Provider } from '../src/wallet.js';

// Research-verified values: live rentPrice('petallock', 1y).base and a
// far-future expiry (2030-03-18) so status is 'active' when tests run.
const RENT_PRICE_BASE = 2_695_054_574_858_150n;
const NAME_EXPIRES = 1_900_000_000n;
const FROM = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TX_HASH = '0x' + 'ab'.repeat(32);

// Research-verified selectors (also pinned in abi.test.ts).
const SEL_RENT_PRICE = '0x83e7f6ff'; // rentPrice(string,uint256)
const SEL_NAME_EXPIRES = '0xd6e4fa86'; // nameExpires(uint256)
const SEL_EXPIRES_AT = '0x17c95709'; // expiresAt(uint256)

type SentTx = { from: string; to: string; data: string; value?: string };

// Mock EIP-1193 provider: records every eth_sendTransaction and routes
// eth_call to `handlers["<to-lowercase>:<selector>"]`. Any unexpected request
// throws, so a test fails loudly on surprise chain access.
function mockProvider(handlers: Record<string, string>): { provider: Eip1193Provider; sent: SentTx[] } {
  const sent: SentTx[] = [];
  const provider: Eip1193Provider = {
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_sendTransaction') {
        sent.push((params as SentTx[])[0]);
        return TX_HASH;
      }
      if (method === 'eth_call') {
        const { to, data } = (params as Array<{ to: string; data: string }>)[0];
        const key = `${to.toLowerCase()}:${data.slice(0, 10)}`;
        const response = handlers[key];
        if (response === undefined) throw new Error(`mockProvider: unexpected eth_call ${key}`);
        return response;
      }
      throw new Error(`mockProvider: unexpected method ${method}`);
    },
  };
  return { provider, sent };
}

const rentPriceHandler = (base: bigint): Record<string, string> => ({
  [`${ENS_REGISTRAR_CONTROLLER.toLowerCase()}:${SEL_RENT_PRICE}`]: '0x' + u256(base) + u256(0n),
});
const nameExpiresHandler = (expiry: bigint): Record<string, string> => ({
  [`${BASE_REGISTRAR.toLowerCase()}:${SEL_NAME_EXPIRES}`]: '0x' + u256(expiry),
});
const expiresAtHandler = (expiry: bigint): Record<string, string> => ({
  [`${GNS_NAME_NFT.toLowerCase()}:${SEL_EXPIRES_AT}`]: '0x' + u256(expiry),
});

describe('availableMethods', () => {
  test('eth-2ld → paid controller only (no free extendExpiry footgun)', () => {
    expect(availableMethods(parseName('vitalik.eth'))).toEqual(['eth-controller']);
  });
  test('eth-sub → free OpenRenewalManager extension', () => {
    expect(availableMethods(parseName('sub.vitalik.eth'))).toEqual(['eth-open-renewal-manager']);
  });
  test('gns → GNS NameNFT renewal', () => {
    expect(availableMethods(parseName('foo.gwei'))).toEqual(['gns']);
  });
  test('eth-2ld via eth-open-renewal-manager is rejected at quote and send time', async () => {
    const { provider } = mockProvider({});
    const parsed = parseName('vitalik.eth');
    await expect(quoteRenewal(provider, parsed, 'eth-open-renewal-manager', 1)).rejects.toThrow('not available');
    await expect(sendRenewal(provider, FROM, parsed, 'eth-open-renewal-manager', 1)).rejects.toThrow('not available');
  });
});

describe('years validation', () => {
  test('non-integer years rejected for every method', async () => {
    const { provider } = mockProvider({});
    await expect(quoteRenewal(provider, parseName('vitalik.eth'), 'eth-controller', 1.5)).rejects.toThrow('whole number');
  });
  test('eth-controller range: 1–100', async () => {
    const { provider } = mockProvider({});
    const parsed = parseName('vitalik.eth');
    await expect(quoteRenewal(provider, parsed, 'eth-controller', 0)).rejects.toThrow('1–100');
    await expect(quoteRenewal(provider, parsed, 'eth-controller', 101)).rejects.toThrow('1–100');
  });
  test('gns range: 1–25 per transaction', async () => {
    const { provider } = mockProvider({});
    const parsed = parseName('foo.gwei');
    await expect(quoteRenewal(provider, parsed, 'gns', 0)).rejects.toThrow('1–25');
    await expect(quoteRenewal(provider, parsed, 'gns', 26)).rejects.toThrow('1–25');
  });
  test('eth-open-renewal-manager accepts any integer years (it always extends to uint64 max)', async () => {
    const { provider } = mockProvider({});
    const q = await quoteRenewal(provider, parseName('sub.vitalik.eth'), 'eth-open-renewal-manager', 999);
    expect(q.feeWei).toBe(0n);
    expect(q.maxFeeWei).toBeNull();
  });
});

describe('quoteRenewal', () => {
  test('eth-controller: feeWei = base, maxFeeWei = base * 102/100, newExpiry = old + duration', async () => {
    const years = 2;
    const { provider } = mockProvider({ ...rentPriceHandler(RENT_PRICE_BASE), ...nameExpiresHandler(NAME_EXPIRES) });
    const q = await quoteRenewal(provider, parseName('petallock.eth'), 'eth-controller', years);
    expect(q.feeWei).toBe(RENT_PRICE_BASE);
    expect(q.maxFeeWei).toBe((RENT_PRICE_BASE * 102n) / 100n);
    expect(q.currentExpiryUnix).toBe(NAME_EXPIRES);
    expect(q.newExpiryUnix).toBe(NAME_EXPIRES + BigInt(years) * SECONDS_PER_YEAR);
    expect(q.status).toBe('active');
  });

  test('gns with expiresAt = 0: fee quoted but all expiry fields null', async () => {
    const years = 2;
    const { provider } = mockProvider(expiresAtHandler(0n));
    const q = await quoteRenewal(provider, parseName('foo.gwei'), 'gns', years);
    expect(q.feeWei).toBe(gnsFeePerYear(3) * BigInt(years)); // 'foo' is 3 bytes
    expect(q.maxFeeWei).toBeNull();
    expect(q.currentExpiryUnix).toBeNull();
    expect(q.newExpiryUnix).toBeNull();
    expect(q.status).toBeNull();
  });
});

describe('sendRenewal — exact transaction shapes', () => {
  test('eth-controller: 3-arg renew, value = fresh base * 102/100', async () => {
    const years = 2;
    const { provider, sent } = mockProvider(rentPriceHandler(RENT_PRICE_BASE));
    const hash = await sendRenewal(provider, FROM, parseName('petallock.eth'), 'eth-controller', years);
    expect(hash).toBe(TX_HASH);
    expect(sent).toHaveLength(1);
    const tx = sent[0];
    expect(tx.from).toBe(FROM);
    expect(tx.to).toBe(ENS_REGISTRAR_CONTROLLER);
    expect(tx.data).toBe(encodeEthRenew('petallock', BigInt(years) * SECONDS_PER_YEAR));
    expect(tx.value).toBe('0x' + ((RENT_PRICE_BASE * 102n) / 100n).toString(16));
  });

  test('gns single year: direct renew(tokenId) with the exact fee', async () => {
    const { provider, sent } = mockProvider({});
    await sendRenewal(provider, FROM, parseName('foo.gwei'), 'gns', 1);
    expect(sent).toHaveLength(1);
    const tx = sent[0];
    expect(tx.to).toBe(GNS_NAME_NFT);
    expect(tx.data).toBe(encodeGnsRenew(gnsTokenId('foo')));
    expect(tx.value).toBe('0x' + gnsFeePerYear(3).toString(16));
  });

  test('gns multi-year: one Multicall3 tx, total = fee*years, exact fee per sub-call', async () => {
    const years = 3;
    const { provider, sent } = mockProvider({});
    await sendRenewal(provider, FROM, parseName('foo.gwei'), 'gns', years);
    const fee = gnsFeePerYear(3);
    expect(sent).toHaveLength(1);
    const tx = sent[0];
    expect(tx.to).toBe(MULTICALL3);
    expect(tx.value).toBe('0x' + (fee * BigInt(years)).toString(16));
    // Per-call value must equal the fee exactly so renew()'s refund branch can
    // never fire inside Multicall3 (refunded ETH would be stuck there).
    const renewData = encodeGnsRenew(gnsTokenId('foo'));
    expect(tx.data).toBe(
      encodeAggregate3Value(
        Array.from({ length: years }, () => ({ target: GNS_NAME_NFT, allowFailure: false, value: fee, callData: renewData })),
      ),
    );
  });

  test('eth-open-renewal-manager: extendExpiry to uint64 max, NO value field', async () => {
    const { provider, sent } = mockProvider({});
    await sendRenewal(provider, FROM, parseName('sub.vitalik.eth'), 'eth-open-renewal-manager', 1);
    expect(sent).toHaveLength(1);
    const tx = sent[0];
    expect(tx.to).toBe(OPEN_RENEWAL_MANAGER);
    expect(tx.data).toBe(encodeExtendExpiry(namehash('vitalik.eth'), labelhash('sub'), (1n << 64n) - 1n));
    expect('value' in tx).toBe(false); // non-payable: no value, not even 0x0
  });
});

// --- trackTransaction ---

type RawReceipt = { status: string; blockNumber: string; gasUsed: string } | null;

const SUCCESS_RECEIPT = { status: '0x1', blockNumber: '0x10a', gasUsed: '0x5208' }; // block 266, 21000 gas
const REVERTED_RECEIPT = { status: '0x0', blockNumber: '0x10a', gasUsed: '0x5208' };

// Mock EIP-1193 provider for eth_getTransactionReceipt: shifts one scripted
// response per call ('reject' makes that call reject), repeating the last
// entry once the script is exhausted. Counts calls so tests can assert that
// polling stops after a terminal update.
function trackerProvider(script: Array<RawReceipt | 'reject'>): { provider: Eip1193Provider; callCount: () => number } {
  let count = 0;
  const provider: Eip1193Provider = {
    request: async ({ method }: { method: string; params?: unknown[] }) => {
      if (method !== 'eth_getTransactionReceipt') throw new Error(`trackerProvider: unexpected method ${method}`);
      count++;
      const next = script.length > 1 ? script.shift() : script[0];
      if (next === 'reject') throw new Error('transient wallet error');
      return next;
    },
  };
  return { provider, callCount: () => count };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('trackTransaction', () => {
  test('null×2 then a success receipt → exactly [pending, confirmed] and polling stops', async () => {
    const { provider, callCount } = trackerProvider([null, null, SUCCESS_RECEIPT]);
    const seen: TrackedTx[] = [];
    await trackTransaction(provider, TX_HASH, (tx) => seen.push(tx), 5, 60_000);
    expect(seen).toEqual([{ state: 'pending' }, { state: 'confirmed', blockNumber: 266n, gasUsed: 21000n }]);
    expect(callCount()).toBe(3);
    await wait(30); // several more poll intervals pass…
    expect(callCount()).toBe(3); // …with no further requests after the terminal update
  });

  test("reverted receipt ('0x0') → exactly [pending, failed]", async () => {
    const { provider } = trackerProvider([REVERTED_RECEIPT]);
    const seen: TrackedTx[] = [];
    await trackTransaction(provider, TX_HASH, (tx) => seen.push(tx), 5, 60_000);
    expect(seen).toEqual([{ state: 'pending' }, { state: 'failed', blockNumber: 266n }]);
  });

  test('always null + elapsed past timeout → exactly [pending, unknown]', async () => {
    const { provider } = trackerProvider([null]);
    const seen: TrackedTx[] = [];
    await trackTransaction(provider, TX_HASH, (tx) => seen.push(tx), 5, 60);
    expect(seen).toEqual([{ state: 'pending' }, { state: 'unknown' }]);
  });

  test('a rejected receipt request is treated as pending; polling continues to confirmation', async () => {
    const { provider, callCount } = trackerProvider([null, 'reject', SUCCESS_RECEIPT]);
    const seen: TrackedTx[] = [];
    await trackTransaction(provider, TX_HASH, (tx) => seen.push(tx), 5, 60_000);
    expect(seen).toEqual([{ state: 'pending' }, { state: 'confirmed', blockNumber: 266n, gasUsed: 21000n }]);
    expect(callCount()).toBe(3);
  });
});

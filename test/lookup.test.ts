// lookup.ts tests: ownership role resolution (including NameWrapper unwrapping and revert/zero → null mapping) and reverse resolution (.gwei preferred, forward-verified .eth) — all against a mock EIP-1193 provider (no network). Handlers are keyed by exact (target, calldata), built with the real encoders from ts/abi.ts (cross-validated in abi.test.ts).

import { describe, expect, test } from 'bun:test';

import { encodeGnsReverseResolve, encodeOwnerOf, encodeRegistryOwner, encodeUrReverse, u256 } from '../app/ts/abi.js';
import { bytesToHex, utf8ToBytes } from '../app/ts/bytes.js';
import { BASE_REGISTRAR, ENS_REGISTRY, ENS_UNIVERSAL_RESOLVER, GNS_NAME_NFT, NAME_WRAPPER } from '../app/ts/contracts.js';
import { lookupOwnership, lookupReverseName } from '../app/ts/lookup.js';
import { gnsTokenId, labelhash, namehash } from '../app/ts/namehash.js';
import { parseName } from '../app/ts/names.js';
import type { Eip1193Provider } from '../app/ts/wallet.js';

const ACCOUNT = '0x' + 'aa'.repeat(20);
const OWNER = '0x' + '11'.repeat(20);
const MANAGER = '0x' + '22'.repeat(20);
const WRAPPED_OWNER = '0x' + '33'.repeat(20);

// ABI return-data builders.
const addrReturn = (address: string): string => '0x' + '0'.repeat(24) + address.toLowerCase().replace(/^0x/, '');
const ZERO_RETURN = addrReturn('0x' + '0'.repeat(40));
const strTail = (s: string): string => {
  const bytes = utf8ToBytes(s);
  return u256(BigInt(bytes.length)) + bytesToHex(bytes).slice(2).padEnd(Math.ceil(bytes.length / 32) * 64, '0');
};
const strReturn = (s: string): string => '0x' + u256(32n) + strTail(s);
// UR reverse() return tuple (string primary, address resolver, address reverseResolver): three head words, then the string tail.
const urReturn = (name: string): string => '0x' + u256(96n) + '0'.repeat(24) + 'a7d635c8de9a58a228aa69353a1699c7cc240dcf' + '0'.repeat(24) + '231b0ee14048e9dccd1d247744d114a4eb5e8e63' + strTail(name);

const REVERT = Symbol('revert'); // handler value: the eth_call rejects (e.g. ERC-721 ownerOf of a never-minted token)
type Handler = string | typeof REVERT;

// Handler key: exact (target, calldata) pair, so the same selector on different contracts/args can return different canned data.
const on = (to: string, data: string): string => `${to.toLowerCase()}:${data}`;

// Mock EIP-1193 provider: routes eth_call to handlers by exact calldata. Any unexpected call throws, so a test fails loudly on surprise chain access.
function mockProvider(handlers: Map<string, Handler>): Eip1193Provider {
  return {
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      if (method !== 'eth_call') throw new Error(`mockProvider: unexpected method ${method}`);
      const { to, data } = (params as Array<{ to: string; data: string }>)[0];
      const response = handlers.get(on(to, data));
      if (response === undefined) throw new Error(`mockProvider: unexpected eth_call ${on(to, data)}`);
      if (response === REVERT) throw new Error('execution reverted');
      return response;
    },
  };
}

describe('lookupOwnership', () => {
  test('.eth 2LD, unwrapped: registrant from the Base Registrar, manager from the registry', async () => {
    const handlers = new Map<string, Handler>([
      [on(ENS_REGISTRY, encodeRegistryOwner(namehash('vitalik.eth'))), addrReturn(MANAGER)],
      [on(BASE_REGISTRAR, encodeOwnerOf(BigInt(bytesToHex(labelhash('vitalik'))))), addrReturn(OWNER)],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('vitalik.eth'))).toEqual({ owner: OWNER, manager: MANAGER });
  });

  test('.eth 2LD, wrapped: both roles unwrap to the NameWrapper owner (registrar never queried)', async () => {
    const handlers = new Map<string, Handler>([
      [on(ENS_REGISTRY, encodeRegistryOwner(namehash('vitalik.eth'))), addrReturn(NAME_WRAPPER)],
      [on(NAME_WRAPPER, encodeOwnerOf(BigInt(bytesToHex(namehash('vitalik.eth'))))), addrReturn(WRAPPED_OWNER)],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('vitalik.eth'))).toEqual({ owner: WRAPPED_OWNER, manager: WRAPPED_OWNER });
  });

  test('.eth subname, unwrapped: the registry owner plays both roles (no further reads)', async () => {
    const handlers = new Map<string, Handler>([
      [on(ENS_REGISTRY, encodeRegistryOwner(namehash('sub.vitalik.eth'))), addrReturn(OWNER)],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('sub.vitalik.eth'))).toEqual({ owner: OWNER, manager: OWNER });
  });

  test('.eth subname, deep, wrapped: unwraps via the NameWrapper', async () => {
    const handlers = new Map<string, Handler>([
      [on(ENS_REGISTRY, encodeRegistryOwner(namehash('a.b.vitalik.eth'))), addrReturn(NAME_WRAPPER)],
      [on(NAME_WRAPPER, encodeOwnerOf(BigInt(bytesToHex(namehash('a.b.vitalik.eth'))))), addrReturn(WRAPPED_OWNER)],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('a.b.vitalik.eth'))).toEqual({ owner: WRAPPED_OWNER, manager: WRAPPED_OWNER });
  });

  test('.gwei: owner from the NameNFT, never a manager role', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeOwnerOf(gnsTokenId('foo'))), addrReturn(OWNER)],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('foo.gwei'))).toEqual({ owner: OWNER, manager: null });
  });

  test('never-registered .eth 2LD: ownerOf reverts and the registry owner is zero → both null', async () => {
    const handlers = new Map<string, Handler>([
      [on(ENS_REGISTRY, encodeRegistryOwner(namehash('vitalik.eth'))), ZERO_RETURN],
      [on(BASE_REGISTRAR, encodeOwnerOf(BigInt(bytesToHex(labelhash('vitalik'))))), REVERT],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('vitalik.eth'))).toEqual({ owner: null, manager: null });
  });

  test('wrapped but the wrapper reports no owner (burned/unknown) → both null', async () => {
    const handlers = new Map<string, Handler>([
      [on(ENS_REGISTRY, encodeRegistryOwner(namehash('sub.vitalik.eth'))), addrReturn(NAME_WRAPPER)],
      [on(NAME_WRAPPER, encodeOwnerOf(BigInt(bytesToHex(namehash('sub.vitalik.eth'))))), ZERO_RETURN],
    ]);
    expect(await lookupOwnership(mockProvider(handlers), parseName('sub.vitalik.eth'))).toEqual({ owner: null, manager: null });
  });
});

describe('lookupReverseName', () => {
  test('.gwei primary name wins and ENS is never queried', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeGnsReverseResolve(ACCOUNT)), strReturn('darkflorist.gwei')],
    ]);
    expect(await lookupReverseName(mockProvider(handlers), ACCOUNT)).toEqual({ name: 'darkflorist.gwei', source: 'gwei' });
  });

  test('.gwei preferred over .eth when both would answer', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeGnsReverseResolve(ACCOUNT)), strReturn('darkflorist.gwei')],
      [on(ENS_UNIVERSAL_RESOLVER, encodeUrReverse(ACCOUNT, 60n)), urReturn('micah.darkflorist.eth')],
    ]);
    expect(await lookupReverseName(mockProvider(handlers), ACCOUNT)).toEqual({ name: 'darkflorist.gwei', source: 'gwei' });
  });

  test('.eth via the Universal Resolver: a verified primary name is returned (coinType 60)', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeGnsReverseResolve(ACCOUNT)), strReturn('')],
      [on(ENS_UNIVERSAL_RESOLVER, encodeUrReverse(ACCOUNT, 60n)), urReturn('micah.darkflorist.eth')],
    ]);
    expect(await lookupReverseName(mockProvider(handlers), ACCOUNT)).toEqual({ name: 'micah.darkflorist.eth', source: 'eth' });
  });

  test('UR revert (no record / forward mismatch / CCIP-Read) → null', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeGnsReverseResolve(ACCOUNT)), strReturn('')],
      [on(ENS_UNIVERSAL_RESOLVER, encodeUrReverse(ACCOUNT, 60n)), REVERT],
    ]);
    expect(await lookupReverseName(mockProvider(handlers), ACCOUNT)).toBeNull();
  });

  test('UR returns an empty primary name → null', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeGnsReverseResolve(ACCOUNT)), strReturn('')],
      [on(ENS_UNIVERSAL_RESOLVER, encodeUrReverse(ACCOUNT, 60n)), urReturn('')],
    ]);
    expect(await lookupReverseName(mockProvider(handlers), ACCOUNT)).toBeNull();
  });

  test('a reverting .gwei read still allows the ENS lookup', async () => {
    const handlers = new Map<string, Handler>([
      [on(GNS_NAME_NFT, encodeGnsReverseResolve(ACCOUNT)), REVERT],
      [on(ENS_UNIVERSAL_RESOLVER, encodeUrReverse(ACCOUNT, 60n)), urReturn('vitalik.eth')],
    ]);
    expect(await lookupReverseName(mockProvider(handlers), ACCOUNT)).toEqual({ name: 'vitalik.eth', source: 'eth' });
  });
});

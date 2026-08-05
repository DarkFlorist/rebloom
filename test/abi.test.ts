// ABI coder tests: research-verified selectors + full cross-validation of every encoder/decoder against micro-eth-signer (devDependency, test-only).
// Installed micro-eth-signer is npm 0.19.0: createContract lives at 'micro-eth-signer/advanced/abi.js' and takes JSON ABI fragments (no parseAbi).

import { describe, expect, test } from 'bun:test';
import { createContract } from 'micro-eth-signer/advanced/abi.js';

import { decodeAddress, decodeEthRentPrice, decodeString, decodeUint256, encodeAggregate3Value, encodeEthRenew, encodeEthRentPrice, encodeExtendExpiry, encodeGnsExpiresAt, encodeGnsRenew, encodeGnsReverseResolve, encodeNameExpires, encodeOwnerOf, encodeRegistryOwner, encodeUrReverse, functionSelector, u256 } from '../app/ts/abi.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '../app/ts/bytes.js';
import { GNS_NAME_NFT, ZERO_BYTES32 } from '../app/ts/contracts.js';

describe('function selectors (research-verified constants)', () => {
  const cases: Array<[string, string]> = [
    ['renew(string,uint256,bytes32)', '0x18026ad1'],
    ['renew(string,uint256)', '0xacf1a841'],
    ['rentPrice(string,uint256)', '0x83e7f6ff'],
    ['available(string)', '0xaeb8ce9b'],
    ['renew(uint256)', '0x5baa7509'],
    ['getFee(uint256)', '0xfcee45f4'],
    ['expiresAt(uint256)', '0x17c95709'],
    ['extendExpiry(bytes32,bytes32,uint64)', '0x6e5d6ad2'],
    ['owner(bytes32)', '0x02571be3'], // ENS Registry; 4byte.directory id 4671
    ['ownerOf(uint256)', '0x6352211e'], // ERC-721; 4byte id 9100
    ['reverseResolve(address)', '0x9af8b7aa'], // GNS NameNFT; 4byte id 908657, SDK client.ts REVERSE_RESOLVE
    ['reverse(bytes,uint256)', '0x5d78a217'], // ENS Universal Resolver (ENSIP-23); live-verified against the deployed contract 2026-08-05 (research/openrenewal-and-ens.md §5.2)
  ];
  for (const [sig, expected] of cases) {
    test(`${sig} → ${expected}`, () => {
      expect(functionSelector(sig)).toBe(expected);
    });
  }
});

describe('u256', () => {
  test('encodes as 32-byte word', () => {
    expect(u256(0n)).toBe('0'.repeat(64));
    expect(u256(1n)).toBe('0'.repeat(63) + '1');
    expect(u256(255n)).toBe('0'.repeat(62) + 'ff');
    expect(u256((1n << 256n) - 1n)).toBe('f'.repeat(64));
  });
  test('rejects out-of-range values', () => {
    expect(() => u256(-1n)).toThrow();
    expect(() => u256(1n << 256n)).toThrow();
  });
});

// --- micro-eth-signer reference contracts (JSON ABIs) ---

const ethController = createContract([
  {
    type: 'function',
    name: 'renew',
    stateMutability: 'payable',
    inputs: [
      { name: 'label', type: 'string' },
      { name: 'duration', type: 'uint256' },
      { name: 'referrer', type: 'bytes32' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'rentPrice',
    stateMutability: 'view',
    inputs: [
      { name: 'label', type: 'string' },
      { name: 'duration', type: 'uint256' },
    ],
    outputs: [
      {
        name: 'price',
        type: 'tuple',
        components: [
          { name: 'base', type: 'uint256' },
          { name: 'premium', type: 'uint256' },
        ],
      },
    ],
  },
] as const);

const baseRegistrar = createContract([
  {
    type: 'function',
    name: 'nameExpires',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'uint256' }],
    outputs: [{ name: 'expiry', type: 'uint256' }],
  },
] as const);

const gnsNft = createContract([
  {
    type: 'function',
    name: 'renew',
    stateMutability: 'payable',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'expiresAt',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: 'expiry', type: 'uint256' }],
  },
] as const);

const openRenewalManager = createContract([
  {
    type: 'function',
    name: 'extendExpiry',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'parentNode', type: 'bytes32' },
      { name: 'labelhash', type: 'bytes32' },
      { name: 'expiry', type: 'uint64' },
    ],
    outputs: [{ name: '', type: 'uint64' }],
  },
] as const);

const multicall3 = createContract([
  {
    type: 'function',
    name: 'aggregate3Value',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'target', type: 'address' },
          { name: 'allowFailure', type: 'bool' },
          { name: 'value', type: 'uint256' },
          { name: 'callData', type: 'bytes' },
        ],
      },
    ],
    outputs: [{ name: 'returnData', type: 'bytes[]' }],
  },
] as const);

const ensRegistry = createContract([
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [{ name: 'node', type: 'bytes32' }], outputs: [{ name: 'manager', type: 'address' }] },
] as const);

const erc721 = createContract([
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ name: 'owner', type: 'address' }] },
] as const);

const gnsReverse = createContract([
  { type: 'function', name: 'reverseResolve', stateMutability: 'view', inputs: [{ name: 'addr', type: 'address' }], outputs: [{ name: 'name', type: 'string' }] },
] as const);

const universalResolver = createContract([
  {
    type: 'function',
    name: 'reverse',
    stateMutability: 'view',
    inputs: [
      { name: 'lookupAddress', type: 'bytes' },
      { name: 'coinType', type: 'uint256' },
    ],
    outputs: [
      { name: 'primary', type: 'string' },
      { name: 'resolver', type: 'address' },
      { name: 'reverseResolver', type: 'address' },
    ],
  },
] as const);

// Argument sets chosen to exercise edge cases: empty string, multi-word (>32 byte) string tails, zero and large numbers.
const LABELS = ['', 'vitalik', 'a'.repeat(32), 'b'.repeat(33), 'some-quite-long-label-name-over-two-words'];
const DURATIONS = [0n, 31536000n, 123456789012345678901234567890n];
const UINT256S = [0n, 1n, 2695054574858150n, (1n << 256n) - 1n];

describe('cross-validation vs micro-eth-signer', () => {
  test('encodeEthRenew', () => {
    for (const label of LABELS) {
      for (const duration of DURATIONS) {
        const theirs = bytesToHex(ethController.renew.encodeInput({ label, duration, referrer: new Uint8Array(32) }));
        expect(encodeEthRenew(label, duration)).toBe(theirs);
      }
    }
  });

  test('encodeEthRentPrice', () => {
    for (const label of LABELS) {
      for (const duration of DURATIONS) {
        const theirs = bytesToHex(ethController.rentPrice.encodeInput({ label, duration }));
        expect(encodeEthRentPrice(label, duration)).toBe(theirs);
      }
    }
  });

  // micro-eth-signer calling convention: a function with a single input takes the value directly (not wrapped in an object).
  test('encodeNameExpires', () => {
    for (const id of UINT256S) {
      const theirs = bytesToHex(baseRegistrar.nameExpires.encodeInput(id));
      expect(encodeNameExpires(id)).toBe(theirs);
    }
  });

  test('encodeGnsRenew', () => {
    for (const tokenId of UINT256S) {
      const theirs = bytesToHex(gnsNft.renew.encodeInput(tokenId));
      expect(encodeGnsRenew(tokenId)).toBe(theirs);
    }
  });

  test('encodeGnsExpiresAt', () => {
    for (const tokenId of UINT256S) {
      const theirs = bytesToHex(gnsNft.expiresAt.encodeInput(tokenId));
      expect(encodeGnsExpiresAt(tokenId)).toBe(theirs);
    }
  });

  test('encodeExtendExpiry', () => {
    const nodes = [new Uint8Array(32), hexToBytes(ZERO_BYTES32), hexToBytes('0x' + 'ab'.repeat(32))];
    const expiries = [0n, 1n, 1780000000n, (1n << 64n) - 1n];
    for (const parentNode of nodes) {
      for (const labelhash of nodes) {
        for (const expiry of expiries) {
          const theirs = bytesToHex(openRenewalManager.extendExpiry.encodeInput({ parentNode, labelhash, expiry }));
          expect(encodeExtendExpiry(parentNode, labelhash, expiry)).toBe(theirs);
        }
      }
    }
    expect(() => encodeExtendExpiry(new Uint8Array(32), new Uint8Array(32), 1n << 64n)).toThrow();
  });

  test('encodeAggregate3Value — single call and 3-call batch', () => {
    const renewData = encodeGnsRenew(12345n);
    const batches = [
      [{ target: GNS_NAME_NFT, allowFailure: false, value: 500000000000000n, callData: renewData }],
      [
        { target: GNS_NAME_NFT, allowFailure: false, value: 500000000000000n, callData: renewData },
        { target: GNS_NAME_NFT, allowFailure: false, value: 500000000000000n, callData: renewData },
        { target: GNS_NAME_NFT, allowFailure: false, value: 500000000000000n, callData: renewData },
      ],
      // mixed targets/values/callData lengths (incl. empty callData and a >32-byte tail)
      [
        { target: GNS_NAME_NFT, allowFailure: true, value: 0n, callData: '0x' },
        { target: '0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85', allowFailure: false, value: 1n, callData: renewData },
        { target: GNS_NAME_NFT, allowFailure: false, value: (1n << 200n) + 5n, callData: '0x' + 'cd'.repeat(70) },
      ],
    ];
    for (const calls of batches) {
      // single input (the tuple array) is passed directly; tuple elements are objects keyed by component name.
      const theirs = bytesToHex(multicall3.aggregate3Value.encodeInput(calls.map((c) => ({ ...c, callData: hexToBytes(c.callData) }))));
      expect(encodeAggregate3Value(calls)).toBe(theirs);
    }
    expect(() => encodeAggregate3Value([])).toThrow();
  });

  test('decodeEthRentPrice vs their decodeOutput (round trip both ways)', () => {
    const cases: Array<[bigint, bigint]> = [
      [0n, 0n],
      [2695054574858150n, 0n],
      [1n, (1n << 256n) - 1n],
    ];
    for (const [base, premium] of cases) {
      // our word encoding → their decodeOutput (single tuple output → the tuple object itself, keyed by component name)
      const data = '0x' + u256(base) + u256(premium);
      const theirs = ethController.rentPrice.decodeOutput(hexToBytes(data));
      expect(theirs.base).toBe(base);
      expect(theirs.premium).toBe(premium);
      // and our decoder agrees
      expect(decodeEthRentPrice(data)).toEqual({ base, premium });
    }
  });

  test('decodeUint256 vs their decodeOutput', () => {
    for (const value of UINT256S) {
      const data = '0x' + u256(value);
      // single output → the value itself
      expect(baseRegistrar.nameExpires.decodeOutput(hexToBytes(data))).toBe(value);
      expect(decodeUint256(data)).toBe(value);
    }
  });

  const NODES = [new Uint8Array(32), hexToBytes(ZERO_BYTES32), hexToBytes('0x' + 'ab'.repeat(32)), hexToBytes('0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae')]; // last = namehash('eth')

  test('encodeRegistryOwner (bytes32-in)', () => {
    for (const node of NODES) {
      expect(encodeRegistryOwner(node)).toBe(bytesToHex(ensRegistry.owner.encodeInput(node)));
    }
  });

  test('encodeOwnerOf', () => {
    for (const tokenId of UINT256S) {
      expect(encodeOwnerOf(tokenId)).toBe(bytesToHex(erc721.ownerOf.encodeInput(tokenId)));
    }
  });

  const ADDRESSES = ['0x' + 'aa'.repeat(20), '0x0000000000000000000000000000000000000000', '0xd8da6bf26964af9d7eed9e03e53415d37aa96045'];

  test('encodeGnsReverseResolve', () => {
    for (const address of ADDRESSES) {
      expect(encodeGnsReverseResolve(address)).toBe(bytesToHex(gnsReverse.reverseResolve.encodeInput(address)));
    }
  });

  test('encodeUrReverse', () => {
    for (const address of ADDRESSES) {
      for (const coinType of [60n, 0n, 1n << 31n]) {
        expect(encodeUrReverse(address, coinType)).toBe(bytesToHex(universalResolver.reverse.encodeInput({ lookupAddress: hexToBytes(address), coinType })));
      }
    }
  });

  test('decodeAddress vs their decodeOutput', () => {
    for (const address of ADDRESSES) {
      const data = '0x' + '0'.repeat(24) + address.slice(2);
      expect(erc721.ownerOf.decodeOutput(hexToBytes(data))).toBe(address);
      expect(decodeAddress(data)).toBe(address);
    }
  });

  test('decodeString vs their decodeOutput (incl. empty and multi-word tails)', () => {
    const strings = ['', 'vitalik.eth', 'darkflorist.gwei', 'a'.repeat(64), 'b'.repeat(65)];
    for (const s of strings) {
      const bytes = utf8ToBytes(s);
      const data = '0x' + u256(32n) + u256(BigInt(bytes.length)) + bytesToHex(bytes).slice(2).padEnd(Math.ceil(bytes.length / 32) * 64, '0');
      expect(gnsReverse.reverseResolve.decodeOutput(hexToBytes(data))).toBe(s);
      expect(decodeString(data)).toBe(s);
    }
  });

  test('decodeString extracts the primary name from a UR reverse() tuple return', () => {
    const strings = ['', 'vitalik.eth', 'micah.darkflorist.eth', 'c'.repeat(64)];
    for (const s of strings) {
      const bytes = utf8ToBytes(s);
      // UR returns (string primary, address resolver, address reverseResolver): three head words, then the string tail.
      const data = '0x' + u256(96n) + '0'.repeat(24) + 'a7d635c8de9a58a228aa69353a1699c7cc240dcf' + '0'.repeat(24) + '231b0ee14048e9dccd1d247744d114a4eb5e8e63' + u256(BigInt(bytes.length)) + bytesToHex(bytes).slice(2).padEnd(Math.ceil(bytes.length / 32) * 64, '0');
      expect(universalResolver.reverse.decodeOutput(hexToBytes(data)).primary).toBe(s);
      expect(decodeString(data)).toBe(s);
    }
  });
});

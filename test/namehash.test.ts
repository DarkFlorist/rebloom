// EIP-137 namehash + GNS token ID tests. The 'eth'/'gwei' vectors are the well-known published values (also asserted in the PetalLock and gwei-names repos), so a broken keccak would fail here immediately.

import { describe, expect, test } from 'bun:test';

import { keccak_256 } from '../app/vendor/noble-hashes/sha3.js';
import { bytesToHex, concatBytes } from '../app/src/bytes.js';
import { GWEI_NODE } from '../app/src/contracts.js';
import { gnsTokenId, labelhash, namehash } from '../app/src/namehash.js';

describe('namehash', () => {
  test("namehash('') is 32 zero bytes", () => {
    expect(bytesToHex(namehash(''))).toBe('0x' + '0'.repeat(64));
  });

  test("namehash('eth') matches the published constant", () => {
    // Same constant as PetalLock.sol ETH_NAME_HASH.
    expect(bytesToHex(namehash('eth'))).toBe('0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae');
  });

  test("namehash('gwei') equals GWEI_NODE (do not hardcode-trust it)", () => {
    // From NameNFT.sol; asserted here against our own EIP-137 computation.
    expect(bytesToHex(namehash('gwei'))).toBe(GWEI_NODE);
  });

  test('structural: namehash(x.eth) === keccak(namehash(eth) ++ labelhash(x))', () => {
    for (const x of ['vitalik', 'a', 'some-longer-label', '0']) {
      const expected = keccak_256(concatBytes(namehash('eth'), labelhash(x)));
      expect(bytesToHex(namehash(`${x}.eth`))).toBe(bytesToHex(expected));
    }
  });
});

describe('gnsTokenId', () => {
  test('equals the EIP-137 namehash of "<label>.gwei"', () => {
    for (const label of ['foo', 'a', 'another-one']) {
      expect(gnsTokenId(label)).toBe(BigInt(bytesToHex(namehash(`${label}.gwei`))));
    }
  });

  test("snapshot: gnsTokenId('foo') is stable", () => {
    // Derived once from first principles: keccak256(GWEI_NODE ++ keccak256('foo')), cross-checked with an independent @noble/hashes computation at authoring time.
    expect(gnsTokenId('foo')).toBe(0xb92dce5da819e477d6cf383bf7816cb68383d27b87cbd687f9fcab9d91a9aef0n);
  });
});

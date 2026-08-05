// Contract constants tests: EIP-55 checksum verification of every exported address, and the exact GNS fee tier table.

import { describe, expect, test } from 'bun:test';

import { keccak_256 } from '../app/vendor/noble-hashes/sha3.js';
import { utf8ToBytes } from '../app/ts/bytes.js';
import { BASE_REGISTRAR, ENS_REGISTRAR_CONTROLLER, ENS_REGISTRY, ENS_UNIVERSAL_RESOLVER, GNS_NAME_NFT, MULTICALL3, NAME_WRAPPER, OPEN_RENEWAL_MANAGER, gnsFeePerYear } from '../app/ts/contracts.js';

// Standard EIP-55: lowercase the hex address, keccak256 its ASCII form, and uppercase each hex letter whose corresponding hash nibble is >= 8.
// https://eips.ethereum.org/EIPS/eip-55
function toEip55(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, '');
  const hash = keccak_256(utf8ToBytes(lower));
  const hashHex = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  let out = '0x';
  for (let i = 0; i < 40; i++) {
    const c = lower[i];
    out += /[a-f]/.test(c) && parseInt(hashHex[i], 16) >= 8 ? c.toUpperCase() : c;
  }
  return out;
}

describe('address constants are valid EIP-55 checksummed', () => {
  const addresses: Array<[string, string]> = [
    ['ENS_REGISTRAR_CONTROLLER', ENS_REGISTRAR_CONTROLLER],
    ['BASE_REGISTRAR', BASE_REGISTRAR],
    ['ENS_REGISTRY', ENS_REGISTRY],
    ['NAME_WRAPPER', NAME_WRAPPER],
    ['ENS_UNIVERSAL_RESOLVER', ENS_UNIVERSAL_RESOLVER],
    ['OPEN_RENEWAL_MANAGER', OPEN_RENEWAL_MANAGER],
    ['GNS_NAME_NFT', GNS_NAME_NFT],
    ['MULTICALL3', MULTICALL3],
  ];
  for (const [name, address] of addresses) {
    test(name, () => {
      expect(address).toBe(toEip55(address));
    });
  }
});

describe('gnsFeePerYear tier table (from NameNFT.sol getFee)', () => {
  const tiers: Array<[number, bigint]> = [
    [1, 500_000_000_000_000_000n], // 0.5 ETH
    [2, 100_000_000_000_000_000n], // 0.1 ETH
    [3, 50_000_000_000_000_000n], // 0.05 ETH
    [4, 10_000_000_000_000_000n], // 0.01 ETH
    [5, 500_000_000_000_000n], // 0.0005 ETH
    [6, 500_000_000_000_000n], // boundary: >=5 all pay DEFAULT_FEE
    [255, 500_000_000_000_000n],
  ];
  for (const [len, wei] of tiers) {
    test(`${len} byte(s) → ${wei} wei`, () => {
      expect(gnsFeePerYear(len)).toBe(wei);
    });
  }
  test('rejects zero/negative length', () => {
    expect(() => gnsFeePerYear(0)).toThrow();
    expect(() => gnsFeePerYear(-1)).toThrow();
  });
});

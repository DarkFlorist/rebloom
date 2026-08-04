// EIP-137 namehash and the GNS token ID derivation.
// Spec: https://eips.ethereum.org/EIPS/eip-137

import { keccak_256 } from '../vendor/noble-hashes/sha3.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from './bytes.js';
import { GWEI_NODE } from './contracts.js';

// keccak256 of the label's UTF-8 bytes (the ENS "labelhash").
export function labelhash(label: string): Uint8Array {
  return keccak_256(utf8ToBytes(label));
}

// EIP-137: namehash('') = 32 zero bytes;
// namehash('a.b.c') = keccak256(namehash('b.c') ++ labelhash('a')).
export function namehash(name: string): Uint8Array {
  let node: Uint8Array = new Uint8Array(32);
  if (name === '') return node;
  const labels = name.split('.');
  for (let i = labels.length - 1; i >= 0; i--) {
    node = keccak_256(concatBytes(node, labelhash(labels[i])));
  }
  return node;
}

// GNS token ID for a top-level .gwei label:
// uint256(keccak256(GWEI_NODE ++ labelhash(label))) — packed, no ABI padding.
export function gnsTokenId(label: string): bigint {
  const node = keccak_256(concatBytes(hexToBytes(GWEI_NODE), labelhash(label)));
  return BigInt(bytesToHex(node));
}

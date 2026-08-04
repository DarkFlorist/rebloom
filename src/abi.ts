// Minimal hand-rolled ABI coder covering exactly the calls this dApp makes.
// Deliberately small and auditable: everything is built from 32-byte hex words.
// All returned calldata is '0x'-prefixed lowercase hex.

import { keccak_256 } from '../vendor/noble-hashes/sha3.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from './bytes.js';
import { ZERO_BYTES32 } from './contracts.js';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

// A non-negative bigint as one 32-byte big-endian hex word (64 hex chars, no 0x).
export function u256(value: bigint): string {
  if (value < 0n) throw new Error('u256: negative value');
  if (value >= 1n << 256n) throw new Error('u256: value exceeds 256 bits');
  return value.toString(16).padStart(64, '0');
}

// 4-byte function selector: first 4 bytes of keccak256 of the canonical
// solidity signature. Computed at runtime — no hardcoded magic selectors.
export function functionSelector(signature: string): string {
  return bytesToHex(keccak_256(utf8ToBytes(signature)).slice(0, 4));
}

function strip0x(hex: string): string {
  return hex.startsWith('0x') ? hex.slice(2) : hex;
}

// address → 32-byte word: 12 zero bytes + 20 address bytes.
function addressWord(address: string): string {
  const s = strip0x(address);
  if (!/^[0-9a-fA-F]{40}$/.test(s)) throw new Error(`invalid address: ${address}`);
  return '0'.repeat(24) + s.toLowerCase();
}

function boolWord(value: boolean): string {
  return u256(value ? 1n : 0n);
}

// Exactly 32 bytes → one word, verbatim.
function bytes32Word(bytes: Uint8Array): string {
  if (bytes.length !== 32) throw new Error(`bytes32: expected 32 bytes, got ${bytes.length}`);
  return strip0x(bytesToHex(bytes));
}

// Right-pads data with zero bytes to a 32-byte multiple; returns hex (no 0x).
function padTail(data: Uint8Array): string {
  const padded = new Uint8Array(Math.ceil(data.length / 32) * 32);
  padded.set(data);
  return strip0x(bytesToHex(padded));
}

// Dynamic bytes/string tail: length word + data right-padded to 32 bytes.
function dynamicTail(data: Uint8Array): string {
  return u256(BigInt(data.length)) + padTail(data);
}

// ---------------------------------------------------------------------------
// Per-call encoders (one-line solidity signature above each)
// ---------------------------------------------------------------------------

// renew(string,uint256,bytes32) — ENS ETH Registrar Controller; referrer = ZERO_BYTES32.
// Layout: heads [string offset, duration, referrer], then the string tail.
export function encodeEthRenew(label: string, durationSeconds: bigint): string {
  const offset = u256(96n); // 3 head words
  return (
    functionSelector('renew(string,uint256,bytes32)') +
    offset +
    u256(durationSeconds) +
    strip0x(ZERO_BYTES32) +
    dynamicTail(utf8ToBytes(label))
  );
}

// rentPrice(string,uint256)
export function encodeEthRentPrice(label: string, durationSeconds: bigint): string {
  const offset = u256(64n); // 2 head words
  return (
    functionSelector('rentPrice(string,uint256)') +
    offset +
    u256(durationSeconds) +
    dynamicTail(utf8ToBytes(label))
  );
}

// Decodes rentPrice's return tuple (uint256 base, uint256 premium) = two words.
export function decodeEthRentPrice(data: string): { base: bigint; premium: bigint } {
  const s = strip0x(data);
  if (s.length < 128) throw new Error('decodeEthRentPrice: expected at least 2 words');
  return { base: BigInt('0x' + s.slice(0, 64)), premium: BigInt('0x' + s.slice(64, 128)) };
}

// nameExpires(uint256)
export function encodeNameExpires(labelId: bigint): string {
  return functionSelector('nameExpires(uint256)') + u256(labelId);
}

// renew(uint256)
export function encodeGnsRenew(tokenId: bigint): string {
  return functionSelector('renew(uint256)') + u256(tokenId);
}

// expiresAt(uint256)
export function encodeGnsExpiresAt(tokenId: bigint): string {
  return functionSelector('expiresAt(uint256)') + u256(tokenId);
}

// extendExpiry(bytes32,bytes32,uint64) — all static, three words in a row.
export function encodeExtendExpiry(parentNode: Uint8Array, labelHash: Uint8Array, expiry: bigint): string {
  if (expiry < 0n || expiry > 0xffffffffffffffffn) throw new Error('extendExpiry: expiry out of uint64 range');
  return (
    functionSelector('extendExpiry(bytes32,bytes32,uint64)') +
    bytes32Word(parentNode) +
    bytes32Word(labelHash) +
    u256(expiry)
  );
}

// aggregate3Value((address,bool,uint256,bytes)[]) — Multicall3.
// Encoding: arg head = offset (0x20) to the array tail; tail = length word,
// then an offset table (offsets relative to the start of the table, i.e. the
// word right after the length), then the tuple encodings. Each tuple has 4
// head words (address, bool, uint256, bytes offset=0x80) plus the bytes tail.
export function encodeAggregate3Value(
  calls: ReadonlyArray<{ target: string; allowFailure: boolean; value: bigint; callData: string }>,
): string {
  if (calls.length === 0) throw new Error('aggregate3Value: empty call array');
  const offsets: string[] = [];
  const tuples: string[] = [];
  let offset = BigInt(calls.length * 32); // first tuple begins right after the offset table
  for (const call of calls) {
    const data = hexToBytes(call.callData);
    const tuple =
      addressWord(call.target) +
      boolWord(call.allowFailure) +
      u256(call.value) +
      u256(128n) + // bytes tail begins after the tuple's 4 head words
      dynamicTail(data);
    offsets.push(u256(offset));
    tuples.push(tuple);
    offset += BigInt(tuple.length / 2); // hex chars → bytes
  }
  const arrayTail = u256(BigInt(calls.length)) + offsets.join('') + tuples.join('');
  return functionSelector('aggregate3Value((address,bool,uint256,bytes)[])') + u256(32n) + arrayTail;
}

// Decodes the first 32-byte word of return data as a uint256.
export function decodeUint256(data: string): bigint {
  const s = strip0x(data);
  if (s.length < 64) throw new Error('decodeUint256: expected at least 1 word');
  return BigInt('0x' + s.slice(0, 64));
}

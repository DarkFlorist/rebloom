// Byte/hex conversion helpers. Hex strings in this project are always
// '0x'-prefixed lowercase.

const HEX_CHARS = '0123456789abcdef';

// Converts a '0x'-prefixed (or bare) even-length hex string to bytes.
// Throws on odd length or non-hex characters.
export function hexToBytes(hex: string): Uint8Array {
  const s = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (s.length % 2 !== 0) throw new Error(`hexToBytes: odd-length hex string (${s.length} chars)`);
  if (!/^[0-9a-f]*$/.test(s)) throw new Error('hexToBytes: non-hex character (expected lowercase 0-9a-f)');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

// Converts bytes to a '0x'-prefixed lowercase hex string.
export function bytesToHex(bytes: Uint8Array): string {
  let out = '0x';
  for (let i = 0; i < bytes.length; i++) {
    out += HEX_CHARS[bytes[i] >> 4] + HEX_CHARS[bytes[i] & 0x0f];
  }
  return out;
}

// Encodes a JS string as UTF-8 bytes.
export function utf8ToBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

// Concatenates byte arrays in order.
export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

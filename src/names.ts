// Name parsing and validation. Deliberately ASCII-only: no UTS-46
// normalization is performed, so non-ASCII names are rejected outright.
// Renewing a wrongly-normalized name burns ETH, and rejecting them keeps this
// code small and auditable — the same approach PetalLock takes.

export type ParsedName =
  | { kind: 'eth-2ld'; label: string } // e.g. "vitalik.eth"
  | { kind: 'eth-sub'; label: string; parent: string } // e.g. "sub.vitalik.eth" → parent "vitalik.eth"
  | { kind: 'gns'; label: string }; // e.g. "foo.gwei" (top-level only)

// One label: ASCII alnum, interior hyphens allowed, no leading/trailing hyphen.
const LABEL_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

// Parses user input into a ParsedName. Throws Error with a user-facing
// message on any invalid input.
export function parseName(input: string): ParsedName {
  const name = input.trim().toLowerCase();
  if (name === '') throw new Error('Enter a name, e.g. "vitalik.eth" or "foo.gwei".');

  const isGwei = name.endsWith('.gwei');
  const isEth = !isGwei && name.endsWith('.eth');
  if (!isEth && !isGwei) {
    throw new Error(`"${input}" is not a supported name — only .eth and .gwei renewals are supported.`);
  }

  const body = isGwei ? name.slice(0, -'.gwei'.length) : name.slice(0, -'.eth'.length);
  const labels = body.split('.');
  for (const label of labels) {
    if (!LABEL_RE.test(label)) {
      throw new Error(
        `Invalid label "${label}" — labels may only contain a-z, 0-9 and interior hyphens ` +
          '(ASCII only; no leading/trailing hyphen, no empty labels, no unicode).',
      );
    }
  }

  if (isGwei) {
    if (labels.length !== 1) {
      throw new Error(
        `"${name}" is a .gwei subdomain — only top-level .gwei renewals are supported ` +
          '(subdomains go through the SubdomainRegistrar, which is out of scope).',
      );
    }
    return { kind: 'gns', label: labels[0] }; // length >= 1 is guaranteed by LABEL_RE
  }

  if (labels.length === 1) {
    const label = labels[0];
    if (label.length < 3) {
      throw new Error(`"${label}.eth" is too short — .eth names must be at least 3 characters (controller valid() requirement).`);
    }
    return { kind: 'eth-2ld', label };
  }

  // Arbitrary-depth .eth subname: first label is renewed, the rest is the parent.
  return { kind: 'eth-sub', label: labels[0], parent: labels.slice(1).join('.') + '.eth' };
}

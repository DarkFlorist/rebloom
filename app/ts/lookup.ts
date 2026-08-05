// Read-only chain lookups that are not part of the renewal flow itself: who owns/manages a name, and what name an address goes by (reverse resolution).
// Everything is eth_call through the injected wallet; a revert simply means "no record" and is mapped to null.

import { decodeAddress, decodeString, encodeGnsReverseResolve, encodeOwnerOf, encodeRegistryOwner, encodeUrReverse } from './abi.js';
import { bytesToHex } from './bytes.js';
import { BASE_REGISTRAR, ENS_REGISTRY, ENS_UNIVERSAL_RESOLVER, GNS_NAME_NFT, NAME_WRAPPER } from './contracts.js';
import { gnsTokenId, labelhash, namehash } from './namehash.js';
import type { ParsedName } from './names.js';
import { call, type Eip1193Provider } from './wallet.js';

const ZERO_ADDRESS = '0x' + '0'.repeat(40);

// eth_call that tolerates failure: contracts revert when there is no record (e.g. ERC-721 ownerOf of a never-minted token), and wallets can error transiently. Both cases mean "unknown", not "crash".
async function callOrNull(p: Eip1193Provider, to: string, data: string): Promise<string | null> {
  return call(p, to, data).catch(() => null);
}

async function readAddress(p: Eip1193Provider, to: string, data: string): Promise<string | null> {
  const raw = await callOrNull(p, to, data);
  if (raw === null) return null;
  const address = decodeAddress(raw);
  return address === ZERO_ADDRESS ? null : address;
}

// The full dotted ENS name a ParsedName refers to (e.g. sub.vitalik.eth).
function fullName(parsed: ParsedName & { kind: 'eth-2ld' | 'eth-sub' }): string {
  return parsed.kind === 'eth-2ld' ? `${parsed.label}.eth` : `${parsed.label}.${parsed.parent}`;
}

export type NameOwnership = {
  // The "registrant" role: ERC-721 owner of the registrar NFT for .eth 2LDs and .gwei names; the wrapper/registry owner for .eth subnames. null = no record (never registered) or unreadable.
  owner: string | null;
  // The "manager" role (ENS registry owner). null when the name has no manager record — for .gwei names always null: GNS has no manager role, ownerOf is the only authority.
  manager: string | null;
};

// Resolves who owns/manages a parsed name, unwrapping the NameWrapper where needed. All returned addresses are lowercase 0x-prefixed.
//
// ENS roles (see research/openrenewal-and-ens.md §2): the Base Registrar NFT holder is a 2LD's "owner" (registrant); the ENS registry owner(node) is its "manager". For a *wrapped* name both reads report the NameWrapper contract itself, and the wrapper's ownerOf(uint256(namehash(name))) gives the real owner of both roles (the wrapper merges the roles into one).
// Caveat: a name past its grace period keeps its last owner on-chain until re-registered — the quote panel already blocks released names, so a stale owner here is only cosmetic.
export async function lookupOwnership(p: Eip1193Provider, parsed: ParsedName): Promise<NameOwnership> {
  if (parsed.kind === 'gns') {
    // GNS NameNFT is a plain ERC-721 (research/gwei-and-micro-eth-signer.md §1.1); there is no separate manager concept.
    const owner = await readAddress(p, GNS_NAME_NFT, encodeOwnerOf(gnsTokenId(parsed.label)));
    return { owner, manager: null };
  }

  const node = namehash(fullName(parsed));
  const nodeId = BigInt(bytesToHex(node));
  const registryOwner = await readAddress(p, ENS_REGISTRY, encodeRegistryOwner(node));

  if (registryOwner === NAME_WRAPPER.toLowerCase()) {
    // Wrapped name: one wrapper read covers both roles (2LD registrant and manager alike point at the wrapper).
    const wrappedOwner = await readAddress(p, NAME_WRAPPER, encodeOwnerOf(nodeId));
    return { owner: wrappedOwner, manager: wrappedOwner };
  }

  if (parsed.kind === 'eth-sub') {
    // Unwrapped subname: the registry owner is the only authority — it plays both roles.
    return { owner: registryOwner, manager: registryOwner };
  }

  // Unwrapped 2LD: registrant from the registrar NFT, manager from the registry. ownerOf reverts for a never-registered label → owner null.
  const registrant = await readAddress(p, BASE_REGISTRAR, encodeOwnerOf(BigInt(bytesToHex(labelhash(parsed.label)))));
  return { owner: registrant, manager: registryOwner };
}

export type ReverseName = { name: string; source: 'gwei' | 'eth' };

// Reverse-resolves an account address to its primary name, preferring .gwei over .eth when both exist.
//
// .gwei: NameNFT.reverseResolve(address) returns the account's primary name only when it still resolves back to the account — the forward check happens inside the contract, so a single call is both lookup and verification (src/NameNFT.sol reverseResolve: `if (tokenId == 0 || !_isActive(tokenId) || resolve(tokenId) != addr) return ""`).
// .eth: one call to the ENS Universal Resolver (ENSIP-23). Its reverse(bytes,uint256) performs the full ENSIP-19 primary-name algorithm — classic resolver records on <addr>.addr.reverse AND the standalone reverse registrars (default/chain-specific, where the modern ENS app stores primary names) — and forward-verifies internally: it reverts ResolverNotFound when there is no record, ReverseAddressMismatch when the record does not resolve back, and possibly OffchainLookup for offchain-resolving names. All of those mean "no verified name", so callOrNull maps them to null. coinType 60 = Ethereum mainnet (this app is mainnet-only). See research/openrenewal-and-ens.md §5.2.
export async function lookupReverseName(p: Eip1193Provider, account: string): Promise<ReverseName | null> {
  const gweiRaw = await callOrNull(p, GNS_NAME_NFT, encodeGnsReverseResolve(account));
  if (gweiRaw !== null) {
    const gweiName = decodeString(gweiRaw);
    if (gweiName !== '') return { name: gweiName, source: 'gwei' };
  }

  const raw = await callOrNull(p, ENS_UNIVERSAL_RESOLVER, encodeUrReverse(account, 60n));
  if (raw === null) return null;
  const name = decodeString(raw); // the UR return tuple (string primary, address resolver, address reverseResolver) starts with the string's offset
  return name === '' ? null : { name, source: 'eth' };
}

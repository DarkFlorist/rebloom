// UI-facing facade: quote and send a renewal for any supported name, behind
// two async functions. All chain access goes through the EIP-1193 provider.

import {
  decodeEthRentPrice,
  decodeUint256,
  encodeAggregate3Value,
  encodeEthRenew,
  encodeEthRentPrice,
  encodeExtendExpiry,
  encodeGnsExpiresAt,
  encodeGnsRenew,
  encodeNameExpires,
} from './abi.js';
import { bytesToHex, utf8ToBytes } from './bytes.js';
import {
  BASE_REGISTRAR,
  ENS_REGISTRAR_CONTROLLER,
  ETH_PRICE_BUFFER_PERCENT,
  GNS_NAME_NFT,
  MAX_ETH_YEARS,
  MAX_GNS_YEARS_PER_TX,
  MULTICALL3,
  OPEN_RENEWAL_MANAGER,
  SECONDS_PER_YEAR,
  gnsFeePerYear,
} from './contracts.js';
import { renewalStatus } from './format.js';
import { gnsTokenId, labelhash, namehash } from './namehash.js';
import type { ParsedName } from './names.js';
import { call, getTransactionReceipt, sendTransaction, type Eip1193Provider } from './wallet.js';

export type RenewalMethod = 'eth-controller' | 'eth-open-renewal-manager' | 'gns';

// Which renewal methods apply to a parsed name:
// - a top-level .eth name can only be renewed via the controller (costs ETH);
// - a .eth subname can only be extended for free via the OpenRenewalManager;
// - a .gwei name renews via its NameNFT.
//
// Why no free extendExpiry path for top-level .eth names: for a 2LD the parent
// is the `eth` node, which OpenRenewalManager cannot be approved on — the call
// reverts unless the rare CAN_EXTEND_EXPIRY fuse is burned — and even on
// success NameWrapper.extendExpiry only rewrites the wrapper's internal expiry
// record; it never extends the BaseRegistrar registration (the actual
// ownership), which only the paid controller renew() extends. Offering it as
// "renewal" for a 2LD would be a dangerous footgun. PetalLock itself always
// routes 2LDs through the paid controller and uses extendExpiry for subnames
// only (research/openrenewal-and-ens.md §1.4, §2.6; NameWrapper.sol
// extendExpiry, PetalLock.sol batchExtend).
export function availableMethods(parsed: ParsedName): RenewalMethod[] {
  if (parsed.kind === 'eth-2ld') return ['eth-controller'];
  if (parsed.kind === 'eth-sub') return ['eth-open-renewal-manager'];
  return ['gns'];
}

export type Quote = {
  method: RenewalMethod;
  years: number;
  feeWei: bigint;
  // The maximum wei the wallet will be asked to send, for display. For
  // eth-controller this is feeWei plus the oracle-drift buffer (excess is
  // refunded); null for the other methods, which send exact/zero value.
  maxFeeWei: bigint | null;
  currentExpiryUnix: bigint | null; // null when the name has no on-chain expiry (never registered / no record)
  newExpiryUnix: bigint | null;
  status: 'active' | 'grace' | 'released' | null; // null when expiry is unknown
};

// uint64 max — passed to extendExpiry so the NameWrapper clamps to the parent expiry.
const UINT64_MAX = (1n << 64n) - 1n;

function nowUnix(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

// Ensures the method applies to this name kind (throws otherwise).
function checkMethod(parsed: ParsedName, method: RenewalMethod): void {
  if (!availableMethods(parsed).includes(method)) {
    throw new Error(`Renewal method "${method}" is not available for "${parsed.kind}" names.`);
  }
}

// Validates the years range per method. The open-renewal-manager path ignores
// `years` entirely (it always extends to uint64 max, clamped by the
// NameWrapper), so no range check applies there.
function validateYears(method: RenewalMethod, years: number): void {
  if (!Number.isInteger(years)) throw new Error('Years must be a whole number.');
  if (method === 'eth-controller') {
    if (years < 1 || years > MAX_ETH_YEARS) {
      throw new Error(`.eth renewals accept 1–${MAX_ETH_YEARS} years (client-side cap).`);
    }
  } else if (method === 'gns') {
    if (years < 1 || years > MAX_GNS_YEARS_PER_TX) {
      throw new Error(`.gwei renewals accept 1–${MAX_GNS_YEARS_PER_TX} years per transaction (client-side cap, mirroring the official dapp).`);
    }
  }
}

// The wei value sent with an eth-controller renewal: rentPrice().base plus a
// small buffer against USD-oracle drift between quoting and mining (the
// controller refunds ALL excess — see ETH_PRICE_BUFFER_PERCENT).
function bufferedValue(base: bigint): bigint {
  return (base * (100n + ETH_PRICE_BUFFER_PERCENT)) / 100n;
}

// Builds a Quote from an on-chain expiry. An expiry of 0 means the name has no
// record (renewal would revert on-chain), so all expiry-derived fields are null.
function quoteFromExpiry(
  method: RenewalMethod,
  years: number,
  feeWei: bigint,
  maxFeeWei: bigint | null,
  expiryUnix: bigint,
  extensionSeconds: bigint,
): Quote {
  if (expiryUnix === 0n) {
    return { method, years, feeWei, maxFeeWei, currentExpiryUnix: null, newExpiryUnix: null, status: null };
  }
  return {
    method,
    years,
    feeWei,
    maxFeeWei,
    currentExpiryUnix: expiryUnix,
    newExpiryUnix: expiryUnix + extensionSeconds,
    status: renewalStatus(expiryUnix, nowUnix()),
  };
}

// Fetches a quote for renewing `parsed` via `method` for `years` years.
export async function quoteRenewal(
  p: Eip1193Provider,
  parsed: ParsedName,
  method: RenewalMethod,
  years: number,
): Promise<Quote> {
  checkMethod(parsed, method);
  validateYears(method, years);

  if (method === 'eth-controller' && parsed.kind === 'eth-2ld') {
    const duration = BigInt(years) * SECONDS_PER_YEAR;
    const priceHex = await call(p, ENS_REGISTRAR_CONTROLLER, encodeEthRentPrice(parsed.label, duration));
    const { base } = decodeEthRentPrice(priceHex); // renew() never charges the premium
    const labelId = BigInt(bytesToHex(labelhash(parsed.label)));
    const expiry = decodeUint256(await call(p, BASE_REGISTRAR, encodeNameExpires(labelId)));
    return quoteFromExpiry(method, years, base, bufferedValue(base), expiry, duration);
  }

  if (method === 'gns' && parsed.kind === 'gns') {
    const tokenId = gnsTokenId(parsed.label);
    const feeWei = gnsFeePerYear(utf8ToBytes(parsed.label).length) * BigInt(years);
    const expiry = decodeUint256(await call(p, GNS_NAME_NFT, encodeGnsExpiresAt(tokenId)));
    // If expiry is 0 the name does not exist and renew() would revert
    // TokenDoesNotExist — the UI should warn (status/currentExpiry are null).
    return quoteFromExpiry(method, years, feeWei, null, expiry, BigInt(years) * SECONDS_PER_YEAR);
  }

  // eth-open-renewal-manager: no chain calls. The NameWrapper clamps the new
  // expiry to the parent's expiry, which we cannot predict without further
  // reads — so expiry/status stay unknown. The call itself costs no ETH.
  return { method, years: 1, feeWei: 0n, maxFeeWei: null, currentExpiryUnix: null, newExpiryUnix: null, status: null };
}

// Sends the renewal transaction. Returns the transaction hash.
export async function sendRenewal(
  p: Eip1193Provider,
  from: string,
  parsed: ParsedName,
  method: RenewalMethod,
  years: number,
): Promise<string> {
  checkMethod(parsed, method);
  validateYears(method, years);

  if (method === 'eth-controller' && parsed.kind === 'eth-2ld') {
    const duration = BigInt(years) * SECONDS_PER_YEAR;
    // Re-quote rentPrice fresh at send time — never trust a stale quote: the
    // USD-denominated price oracle moves with ETH/USD, and sending a stale
    // (now too-low) value would revert InsufficientValue() on-chain.
    const priceHex = await call(p, ENS_REGISTRAR_CONTROLLER, encodeEthRentPrice(parsed.label, duration));
    const { base } = decodeEthRentPrice(priceHex);
    // Add a small buffer against oracle drift between this quote and mining;
    // the controller refunds ALL excess (see ETH_PRICE_BUFFER_PERCENT).
    const valueWei = bufferedValue(base);
    return sendTransaction(p, from, {
      to: ENS_REGISTRAR_CONTROLLER,
      data: encodeEthRenew(parsed.label, duration),
      valueWei,
    });
  }

  if (method === 'gns' && parsed.kind === 'gns') {
    const tokenId = gnsTokenId(parsed.label);
    const fee = gnsFeePerYear(utf8ToBytes(parsed.label).length);
    if (years === 1) {
      return sendTransaction(p, from, { to: GNS_NAME_NFT, data: encodeGnsRenew(tokenId), valueWei: fee });
    }
    // Multi-year GNS renewal = N renew() calls (+365 days each) batched into
    // one Multicall3 transaction. Each sub-call carries the exact fee so
    // renew()'s refund branch never fires inside Multicall3 — ETH refunded to
    // the Multicall3 contract would be stuck forever. Same approach as the
    // official gwei.domains dapp.
    const renewData = encodeGnsRenew(tokenId);
    const calls = Array.from({ length: years }, () => ({
      target: GNS_NAME_NFT,
      allowFailure: false,
      value: fee,
      callData: renewData,
    }));
    return sendTransaction(p, from, {
      to: MULTICALL3,
      data: encodeAggregate3Value(calls),
      valueWei: fee * BigInt(years),
    });
  }

  if (method === 'eth-open-renewal-manager' && (parsed.kind === 'eth-2ld' || parsed.kind === 'eth-sub')) {
    const parent = parsed.kind === 'eth-2ld' ? 'eth' : parsed.parent;
    // uint64 max expiry: the NameWrapper clamps to the parent's expiry.
    // extendExpiry is non-payable — no value is sent.
    const data = encodeExtendExpiry(namehash(parent), labelhash(parsed.label), UINT64_MAX);
    return sendTransaction(p, from, { to: OPEN_RENEWAL_MANAGER, data });
  }

  // Unreachable: checkMethod() above guarantees the branch matched.
  throw new Error(`Unhandled renewal method "${method}".`);
}

// --- Transaction tracking ---

// Poll cadence for receipt reads: cheaper and more responsive than waiting a
// full ~12s mainnet block — eth_getTransactionReceipt is a cheap local read
// for the wallet's node.
export const TX_POLL_INTERVAL_MS = 4000;
// Give up waiting after 5 minutes and report 'unknown' instead of polling forever.
export const TX_TRACK_TIMEOUT_MS = 5 * 60_000;

export type TrackedTx =
  | { state: 'pending' }
  | { state: 'confirmed'; blockNumber: bigint; gasUsed: bigint }
  | { state: 'failed'; blockNumber: bigint } // mined but reverted on-chain
  | { state: 'unknown' }; // gave up waiting (timeout)

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Polls eth_getTransactionReceipt until the transaction is mined (confirmed /
// failed) or the timeout elapses (unknown). onUpdate fires immediately with
// 'pending', then exactly once with a terminal state.
export async function trackTransaction(
  p: Eip1193Provider,
  hash: string,
  onUpdate: (tx: TrackedTx) => void,
  intervalMs: number = TX_POLL_INTERVAL_MS,
  timeoutMs: number = TX_TRACK_TIMEOUT_MS,
): Promise<void> {
  onUpdate({ state: 'pending' });
  const start = Date.now();
  for (;;) {
    // A rejected receipt request is treated as "still pending" — wallets can
    // transiently error (node hiccup, extension reload) and the tx is unaffected.
    const receipt = await getTransactionReceipt(p, hash).catch(() => null);
    if (receipt !== null) {
      onUpdate(
        receipt.status === 'success'
          ? { state: 'confirmed', blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed }
          : { state: 'failed', blockNumber: receipt.blockNumber },
      );
      return;
    }
    if (Date.now() - start > timeoutMs) {
      onUpdate({ state: 'unknown' });
      return;
    }
    await sleep(intervalMs);
  }
}

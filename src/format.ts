// Display formatting helpers. Pure functions, no localization magic.

import { GRACE_PERIOD_SECONDS } from './contracts.js';

const WEI_PER_ETH = 1_000_000_000_000_000_000n;

// Formats wei as an exact decimal ether string with up to 6 decimal places
// (truncated, never rounded — all arithmetic is bigint). Trailing zeros are
// trimmed. A nonzero amount too small to show at 6dp renders as '<0.000001'
// rather than a misleading '0'.
export function formatEth(wei: bigint): string {
  if (wei < 0n) throw new Error('formatEth: negative wei');
  const whole = wei / WEI_PER_ETH;
  const frac = wei % WEI_PER_ETH;
  const frac6 = frac.toString().padStart(18, '0').slice(0, 6);
  const trimmed = frac6.replace(/0+$/, '');
  if (trimmed === '') {
    if (whole > 0n) return whole.toString();
    return wei > 0n ? '<0.000001' : '0';
  }
  return `${whole}.${trimmed}`;
}

// Formats a unix timestamp (seconds) as a UTC calendar date, YYYY-MM-DD.
export function formatDate(unixSeconds: bigint): string {
  return new Date(Number(unixSeconds) * 1000).toISOString().slice(0, 10);
}

// Renewal lifecycle status at a point in time: registered and unexpired, in
// the 90-day post-expiry grace period (still renewable), or fully released.
export function renewalStatus(expiryUnix: bigint, nowUnix: bigint): 'active' | 'grace' | 'released' {
  if (nowUnix < expiryUnix) return 'active';
  if (expiryUnix + GRACE_PERIOD_SECONDS > nowUnix) return 'grace';
  return 'released';
}

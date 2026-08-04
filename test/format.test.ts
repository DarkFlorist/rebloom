// format.ts tests: exact bigint decimal formatting, UTC dates, status boundaries.

import { describe, expect, test } from 'bun:test';

import { GRACE_PERIOD_SECONDS } from '../app/src/contracts.js';
import { formatDate, formatEth, renewalStatus } from '../app/src/format.js';

describe('formatEth', () => {
  const cases: Array<[bigint, string]> = [
    [0n, '0'],
    [1n, '<0.000001'], // nonzero but truncates below display precision — never show as '0'
    [999_999_999_999n, '<0.000001'], // largest wei amount still below 0.000001 ETH
    [1_000_000_000_000n, '0.000001'], // smallest representable at 6dp (10^12 wei)
    [1_000_000_000_000_000_000n, '1'],
    [2_695_054_574_858_150n, '0.002695'], // live rentPrice('petallock', 1y) from research; truncates, not rounds
    [500_000_000_000_000_000n, '0.5'],
    [10_000_000_000_000_000n, '0.01'],
    [1_234_567_890_123_456_789n, '1.234567'], // truncation at 6dp (next digit is 8, must NOT round up)
    [1_000_000_000_000_000_000_000n, '1000'], // huge value (1000 ETH)
    [123_456_000_000_000_000_000_000_000n, '123456000'],
    [1_000_000_000_000_000_001n, '1'], // 1 ETH + 1 wei: dust below 6dp with nonzero whole part
    [2_000_000_000_000n, '0.000002'],
    [100_000_100_000_000_000n, '0.1'], // trailing zeros trimmed
  ];
  for (const [wei, expected] of cases) {
    test(`${wei} → "${expected}"`, () => {
      expect(formatEth(wei)).toBe(expected);
    });
  }

  test('negative wei throws', () => {
    expect(() => formatEth(-1n)).toThrow();
  });
});

describe('formatDate', () => {
  test('epoch', () => {
    expect(formatDate(0n)).toBe('1970-01-01');
  });
  test('a known 2026 timestamp (UTC date part)', () => {
    expect(formatDate(1_780_000_000n)).toBe('2026-05-28');
  });
});

describe('renewalStatus boundaries', () => {
  const expiry = 1_000_000n;
  const graceEnd = expiry + GRACE_PERIOD_SECONDS;
  const cases: Array<[bigint, 'active' | 'grace' | 'released']> = [
    [0n, 'active'],
    [expiry - 1n, 'active'],
    [expiry, 'grace'], // exactly at expiry: no longer active, grace has begun
    [graceEnd - 1n, 'grace'],
    [graceEnd, 'released'], // grace = expiry + 90d > now, strictly — at the exact edge it is released
    [graceEnd + 1n, 'released'],
  ];
  for (const [now, expected] of cases) {
    test(`now=${now} → ${expected}`, () => {
      expect(renewalStatus(expiry, now)).toBe(expected);
    });
  }
});

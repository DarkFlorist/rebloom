// parseName validation tests.

import { describe, expect, test } from 'bun:test';

import { parseName } from '../app/src/names.js';

describe('parseName — valid inputs', () => {
  test('simple .eth 2LD', () => {
    expect(parseName('vitalik.eth')).toEqual({ kind: 'eth-2ld', label: 'vitalik' });
  });

  test('.eth subname with hyphenated label', () => {
    expect(parseName('a-b.vitalik.eth')).toEqual({ kind: 'eth-sub', label: 'a-b', parent: 'vitalik.eth' });
  });

  test('deep .eth subname → parent is everything after the first label', () => {
    expect(parseName('x.y.z.eth')).toEqual({ kind: 'eth-sub', label: 'x', parent: 'y.z.eth' });
  });

  test('top-level .gwei', () => {
    expect(parseName('foo.gwei')).toEqual({ kind: 'gns', label: 'foo' });
  });

  test('single-character .gwei label (length >= 1 allowed)', () => {
    expect(parseName('a.gwei')).toEqual({ kind: 'gns', label: 'a' });
  });

  test('uppercase and surrounding whitespace are normalized', () => {
    expect(parseName('  ABC.Eth  ')).toEqual({ kind: 'eth-2ld', label: 'abc' });
    expect(parseName('VITALIK.ETH')).toEqual({ kind: 'eth-2ld', label: 'vitalik' });
    expect(parseName('FOO.GWEI')).toEqual({ kind: 'gns', label: 'foo' });
  });
});

describe('parseName — invalid inputs throw', () => {
  const invalid: Array<[string, string]> = [
    ['', 'empty'],
    ['   ', 'whitespace only'],
    ['vitalik', 'no TLD'],
    ['vitalik.xyz', 'unsupported TLD'],
    ['a..b.eth', 'empty interior label'],
    ['-a.eth', 'leading hyphen'],
    ['a-.eth', 'trailing hyphen'],
    ['ab.eth', '.eth label shorter than 3 characters'],
    ['sub.foo.gwei', '.gwei subdomain not supported'],
    ['ünicode.eth', 'non-ASCII rejected'],
    ['🚀.eth', 'emoji rejected'],
    ['emoji🚀.gwei', 'emoji rejected'],
    ['has space.eth', 'space rejected'],
    ['.eth', 'empty label'],
    ['.gwei', 'empty label'],
  ];
  for (const [input, why] of invalid) {
    test(`"${input}" — ${why}`, () => {
      expect(() => parseName(input)).toThrow();
    });
  }

  test('vitalik.gwei.eth parses as a subname (parents are not length-checked)', () => {
    // Only the .eth 2LD label itself has the >=3 rule; subname labels >= 1.
    expect(parseName('vitalik.gwei.eth')).toEqual({ kind: 'eth-sub', label: 'vitalik', parent: 'gwei.eth' });
  });
});

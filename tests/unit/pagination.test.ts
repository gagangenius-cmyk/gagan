import { describe, expect, it } from 'vitest';
import { parseLimit, parsePage } from '@/lib/pagination';

describe('pagination', () => {
  it.each([
    [null, 20, undefined, 20],
    ['abc', 20, undefined, 20],
    ['-5', 20, undefined, 20],
    ['0', 10, undefined, 10],
    ['50', 10, undefined, 50],
    ['99999999', 10, undefined, 1000],
    ['10000', 10, 10000, 10000],
    ['20000', 10, 10000, 10000],
  ] as const)('limit %s (default %s, max %s) -> %s', (value, fallback, max, expected) => {
    expect(parseLimit(value, fallback, max)).toBe(expected);
  });
  it('page', () => {
    expect(parsePage('-1')).toBe(1);
    expect(parsePage('3')).toBe(3);
    expect(parsePage(null)).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import { costOf, parsePrice, priceOverride, rateFor, RATES } from '../src/lib/pricing';
import { providerFor } from '../src/lib/providers';

const tokens = { input: 1_000_000, output: 0, cache_read: 0, cache_write: 0, cache_write_long: 0 };

describe('pricing', () => {
  it('prices a dated snapshot like the family it belongs to', () => {
    expect(rateFor('claude-haiku-4-5-20251001')).toEqual(rateFor('claude-haiku-4-5'));
  });

  it.each([
    ['claude-fable-5-2', 8, 0.2, 40],
    ['claude-sonnet-5-5', 2, 0.1, 10],
    ['gpt-5.6-sol', 5, 0.5, 30]
  ])('charges the list price for %s', (model, input, cacheRead, output) => {
    expect(rateFor(model)).toMatchObject({ input, cacheRead, output });
  });

  it('picks the longest family, not the first that matches', () => {
    expect(rateFor('gpt-5.6-sol-pro:latest')?.input).toBe(rateFor('gpt-5.6-sol-pro')?.input);
    expect(rateFor('claude-opus-4-1')?.input).toBe(15);
  });

  it('will not treat a near-miss as a match', () => {
    expect(rateFor('claude-opus-5000')).toBeNull();
  });

  it('prices size variants and newer versions from their own rows', () => {
    expect(rateFor('gpt-4o-mini')).toMatchObject({ input: 0.15, output: 0.6 });
    expect(rateFor('gpt-5.5')).toMatchObject({ input: 5, output: 30 });
    expect(rateFor('gpt-5.2')).toMatchObject({ input: 1.75, output: 14 });
  });

  it('leaves variants without their own row unpriced', () => {
    for (const model of [
      'gpt-4.1-mini',
      'gpt-4.1-nano',
      'gemini-2.5-flash-lite',
      'claude-opus-5-9'
    ]) {
      expect(rateFor(model), model).toBeNull();
    }
  });

  it('still prices date snapshots and tags like the model they name', () => {
    expect(rateFor('claude-sonnet-4-5-2025-09-29')).toEqual(rateFor('claude-sonnet-4-5'));
    expect(rateFor('gpt-4o@2024-08-06')).toEqual(rateFor('gpt-4o'));
  });

  it('returns null for an unknown model rather than calling it free', () => {
    expect(costOf('some-new-model', tokens)).toBeNull();
  });

  it('lets a local override win', () => {
    const rate = { input: 99, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(costOf('claude-opus-5', tokens, { 'claude-opus-5': rate })).toBe(99);
  });

  it('charges cache reads at a tenth and cache writes at a premium', () => {
    const read = costOf('claude-opus-5', { ...tokens, input: 0, cache_read: 1_000_000 })!;
    const write = costOf('claude-opus-5', { ...tokens, input: 0, cache_write: 1_000_000 })!;
    const plain = costOf('claude-opus-5', tokens)!;

    expect(read).toBeCloseTo(plain * 0.1);
    expect(write).toBeCloseTo(plain * 1.25);
  });

  it('charges an hour in the cache at twice the input price', () => {
    const write = { ...tokens, input: 0, cache_write: 1_000_000, cache_write_long: 600_000 };
    expect(costOf('claude-opus-5', write)).toBeCloseTo(0.4 * 5 * 1.25 + 0.6 * 5 * 2);
  });
});

describe('custom prices', () => {
  it.each([
    ['0', 0],
    ['1,5', 1.5],
    ['$5', 5],
    [' $ 1,50 ', 1.5],
    ['.25', 0.25],
    ['1e-3', 0.001]
  ])('reads %s as a dollar amount', (text, amount) => {
    expect(parsePrice(text)).toBe(amount);
  });

  it('refuses empty, negative, ambiguous and non-finite amounts', () => {
    const invalid = ['', ' ', '$', '5$', 'abc', '-1', '$-2', '1,2,3', '1,2.3', '0x10', '1e999'];
    for (const text of invalid) {
      expect(parsePrice(text), text).toBeNull();
    }
  });

  it('keeps every listed rate intact when its prices are entered again', () => {
    for (const [model, rate] of Object.entries(RATES)) {
      expect(priceOverride(model, rate.input, rate.output), model).toEqual(rate);
    }
  });

  it('scales cache prices for snapshots and preserves free writes', () => {
    expect(priceOverride('anthropic/claude-opus-5-5-20260101', 8, 30)).toEqual({
      input: 8,
      output: 30,
      cacheRead: 0.4,
      cacheWrite: 10
    });
    expect(priceOverride('gpt-5', 2, 10)?.cacheWrite).toBe(0);
  });

  it('refuses a finite price that would save an infinite cache write', () => {
    expect(priceOverride('new-model', Number.MAX_VALUE, 1)).toBeNull();
  });

  it('keeps the default cache ratios for unknown models', () => {
    expect(priceOverride('new-model', 2, 5)).toMatchObject({ cacheRead: 0.2, cacheWrite: 2.5 });
  });
});

describe('provider matching', () => {
  it.each(['o1', 'o3', 'O3', 'github-copilot/o3', 'o3-pro', 'o4-mini'])(
    'recognises %s as an OpenAI model',
    (model) => {
      expect(providerFor(model)).toBe('openai');
    }
  );

  it.each(['o3x', 'o10', 'o5', 'fo3'])('does not guess the provider for %s', (model) => {
    expect(providerFor(model)).toBe('unknown');
  });

  it('reads the vendor prefix an aggregator adds', () => {
    expect(providerFor('anthropic/claude-sonnet-5')).toBe('anthropic');
    expect(providerFor('openai/gpt-5.6-luna')).toBe('openai');
  });

  it('falls back to other rather than guessing', () => {
    expect(providerFor('some-local-thing')).toBe('unknown');
  });
});

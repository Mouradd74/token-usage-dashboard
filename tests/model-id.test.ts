import { expect, it } from 'vitest';
import { modelName } from '../src/lib/format';
import { rateFor, RATES } from '../src/lib/pricing';
import { providerFor } from '../src/lib/providers';

it.each([
  ['openrouter/anthropic/claude-sonnet-4.5', 'anthropic', 'claude-sonnet-4.5', 'claude-sonnet-4-5'],
  ['openrouter/openai/gpt-5', 'openai', 'gpt-5', 'gpt-5'],
  ['claude-opus-4.5-20251101', 'anthropic', 'claude-opus-4.5', 'claude-opus-4-5'],
  ['gateway/google/gemini-2.5-pro', 'google', 'gemini-2.5-pro', 'gemini-2.5-pro']
])('resolves %s across the dashboard', (id, vendor, label, family) => {
  expect(providerFor(id)).toBe(vendor);
  expect(modelName(id)).toBe(label);
  expect(rateFor(id)).toEqual(RATES[family]);
});

it('uses an explicit vendor even for an unrecognized model', () => {
  expect(providerFor('gateway/OpenAI/custom-deployment')).toBe('openai');
  expect(providerFor('gateway/local/custom-deployment')).toBe('unknown');
});

it('keeps exact and bare dotted price overrides ahead of the built-in alias', () => {
  const id = 'openrouter/anthropic/claude-sonnet-4.5';
  const bare = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
  const exact = { ...bare, input: 7 };
  expect(rateFor(id, { 'claude-sonnet-4.5': bare })).toEqual(bare);
  expect(rateFor(id, { 'claude-sonnet-4.5': bare, [id]: exact })).toEqual(exact);
});

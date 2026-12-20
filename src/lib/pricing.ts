import { splitModelId } from './model-id';

export type Rate = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** `cache_write_long` is the hour-long part of `cache_write`, not more on top of it */
export type Tokens = {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cache_write_long: number;
};

/** Dollars per million. Anthropic bills cache reads at a tenth and 5m writes at 1.25x. */
const anthropic = (input: number, output: number, read = 0.1): Rate => ({
  input,
  output,
  cacheRead: input * read,
  cacheWrite: input * 1.25
});

/** An hour in the cache costs 2x input, where five minutes is 1.25x */
const LONG_WRITE = 2 / 1.25;

/** OpenAI discounts cached input and charges nothing to put it there. */
const openai = (input: number, output: number): Rate => ({
  input,
  output,
  cacheRead: input * 0.1,
  cacheWrite: 0
});

export const RATES: Record<string, Rate> = {
  'claude-fable-5-2': anthropic(8, 40, 0.025),
  'claude-mythos-5-2': anthropic(8, 40, 0.025),
  'claude-fable-5-1': anthropic(10, 50, 0.025),
  'claude-fable-5': anthropic(10, 50),
  'claude-opus-5-5': anthropic(4, 20, 0.05),
  'claude-opus-5': anthropic(5, 25),
  'claude-opus-4-8': anthropic(5, 25),
  'claude-opus-4-7': anthropic(5, 25),
  'claude-opus-4-6': anthropic(5, 25),
  'claude-opus-4-5': anthropic(5, 25),
  'claude-opus-4-1': anthropic(15, 75),
  'claude-sonnet-5-5': anthropic(2, 10, 0.05),
  'claude-sonnet-5': anthropic(2, 10),
  'claude-sonnet-4-6': anthropic(3, 15),
  'claude-sonnet-4-5': anthropic(3, 15),
  'claude-sonnet-4': anthropic(3, 15),
  'claude-haiku-5-5': anthropic(0.1, 0.5),
  'claude-haiku-4-5': anthropic(1, 5),
  'claude-3-5-haiku': anthropic(0.8, 4),
  'gpt-5.6-sol-pro': openai(5, 30),
  'gpt-5.6-sol': openai(5, 30),
  'gpt-5.6-terra': openai(2, 12),
  'gpt-5.6-luna': openai(0.2, 1.2),
  'gpt-5.5': openai(5, 30),
  'gpt-5.4': openai(2.5, 15),
  'gpt-5.2': openai(1.75, 14),
  'gpt-5.1': openai(1.25, 10),
  'gpt-5-codex': openai(1.25, 10),
  'gpt-5': openai(1.25, 10),
  'gpt-5-mini': openai(0.25, 2),
  'gpt-5-nano': openai(0.05, 0.4),
  'gpt-4.1': openai(2, 8),
  'gpt-4o': openai(2.5, 10),
  'gpt-4o-mini': openai(0.15, 0.6),
  'gemini-3-pro-preview': openai(2, 12),
  'gemini-3-pro': openai(2, 12),
  'gemini-2.5-pro': openai(1.25, 10),
  'gemini-2.5-flash': openai(0.3, 2.5)
};

/** Longest matching family, so a dated snapshot prices like the model it is. */
export function rateFor(model: string, overrides: Record<string, Rate> = {}): Rate | null {
  const table = { ...RATES, ...overrides };
  if (table[model]) return table[model];
  const { name: raw } = splitModelId(model);
  if (table[raw]) return table[raw];
  const name = raw.startsWith('claude-') ? raw.replace(/(\d)\.(?=\d)/g, '$1-') : raw;
  if (table[name]) return table[name];
  // only a date or a tag is the same model, a mini or a newer version isn't
  const match = Object.keys(table)
    .filter(
      (key) =>
        name.startsWith(key) &&
        /^(-(\d{8}|\d{4}-\d{2}-\d{2})(?=$|[@:])|[@:])/.test(name.slice(key.length))
    )
    .sort((a, b) => b.length - a.length)[0];
  return match ? table[match] : null;
}

export function parsePrice(text: string): number | null {
  const amount = text
    .trim()
    .replace(/^\$\s*/, '')
    .replace(',', '.');
  if (!/^\+?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(amount)) return null;
  const price = Number(amount);
  return Number.isFinite(price) ? price : null;
}

/** Scale both cache prices from the built-in rate, even when replacing an override. */
export function priceOverride(model: string, input: number, output: number): Rate | null {
  const base = rateFor(model);
  const rate = base?.input
    ? {
        input,
        output,
        cacheRead: input * (base.cacheRead / base.input),
        cacheWrite: input * (base.cacheWrite / base.input)
      }
    : anthropic(input, output);
  return Object.values(rate).every(Number.isFinite) ? rate : null;
}

/** Null rather than zero for a model we have no price for, so the UI can own up to it. */
export function costOf(
  model: string,
  tokens: Tokens,
  overrides: Record<string, Rate> = {}
): number | null {
  const rate = rateFor(model, overrides);
  if (!rate) return null;
  const short = tokens.cache_write - tokens.cache_write_long;
  return (
    (tokens.input * rate.input +
      tokens.output * rate.output +
      tokens.cache_read * rate.cacheRead +
      short * rate.cacheWrite +
      tokens.cache_write_long * rate.cacheWrite * LONG_WRITE) /
    1_000_000
  );
}

export const totalOf = (tokens: Tokens) =>
  tokens.input + tokens.output + tokens.cache_read + tokens.cache_write;

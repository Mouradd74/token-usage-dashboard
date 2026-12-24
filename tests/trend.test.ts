import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Trend from '../src/lib/components/Trend.svelte';

const chart = (from: string | null, to: string, days: string[] = []) =>
  render(Trend, {
    props: {
      bounds: { from, to },
      keys: [{ id: 'a', label: 'A', colour: '#5250d4' }],
      metric: 'tokens',
      series: days.map((day) => ({ day, key: 'a', total: 10, cost: null }))
    }
  }).body;

const count = (html: string) => html.match(/class="column\b/g)?.length ?? 0;

describe('day by day', () => {
  it('keeps leading, intermediate and trailing gaps without duplicating busy days', () => {
    const html = chart('2026-03-06', '2026-03-12', ['2026-03-07', '2026-03-07', '2026-03-10']);
    expect(count(html)).toBe(7);
    expect(html.match(/background: #5250d4/g)).toHaveLength(2);
    expect(html).toContain('Fri 6 Mar');
    expect(html).toContain('Thu 12 Mar');
  });

  it('includes leap days and identifies both years for a long range', () => {
    const html = chart('2024-02-28', '2025-02-28');
    expect(count(html)).toBe(367);
    expect(html).toContain('2024');
    expect(html).toContain('2025');
  });

  it('handles today and an empty all-time history', () => {
    expect(count(chart('2026-09-01', '2026-09-01'))).toBe(1);
    expect(count(chart(null, '2026-09-01'))).toBe(0);
  });
});

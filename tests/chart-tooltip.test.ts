import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Calendar from '../src/lib/components/Calendar.svelte';
import { tooltip } from '../src/lib/tooltip.js';

class TooltipAnchor extends EventTarget {
  constructor(
    readonly namespaceURI: string,
    private readonly tabindex = false
  ) {
    super();
  }

  hasAttribute(name: string) {
    return name === 'tabindex' && this.tabindex;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('chart tooltips', () => {
  it.each([
    ['a passive SVG mark', 'http://www.w3.org/2000/svg', false, false],
    ['an explicitly focusable SVG mark', 'http://www.w3.org/2000/svg', true, true],
    ['an HTML control', 'http://www.w3.org/1999/xhtml', false, true]
  ])(
    'keeps pointer listeners and only adds suitable focus listeners for %s',
    (_, ns, tabindex, focus) => {
      vi.stubGlobal('window', new EventTarget());
      const anchor = new TooltipAnchor(ns, tabindex);
      const add = vi.spyOn(anchor, 'addEventListener');
      const remove = vi.spyOn(anchor, 'removeEventListener');
      const action = tooltip(anchor as unknown as Element, 'Synthetic tooltip');
      const expected = [
        'pointerenter',
        'pointerleave',
        ...(focus ? ['focusin', 'focusout'] : [])
      ].sort();

      expect(add.mock.calls.map(([type]) => type).sort()).toEqual(expected);
      action?.destroy?.();
      expect(remove.mock.calls.map(([type]) => type).sort()).toEqual(expected);
    }
  );
});

it('keeps a tapped SVG tooltip open until an outside tap or scroll', () => {
  const tip = {
    classList: new Set<string>(),
    textContent: '',
    style: {},
    setAttribute: vi.fn(),
    getBoundingClientRect: () => ({ width: 40, height: 20 })
  };
  const classList = {
    add: (name: string) => tip.classList.add(name),
    remove: (name: string) => tip.classList.delete(name)
  };
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      createElement: () => ({ ...tip, classList }),
      body: { append: vi.fn() }
    })
  );
  const window = Object.assign(new EventTarget(), { innerWidth: 390 });
  vi.stubGlobal('window', window);
  const anchor = Object.assign(new TooltipAnchor('http://www.w3.org/2000/svg'), {
    getBoundingClientRect: () => ({ left: 40, width: 10, top: 80, bottom: 90 })
  });
  const action = tooltip(anchor as unknown as Element, 'Synthetic tooltip');
  const touch = (type: string) => Object.assign(new Event(type), { pointerType: 'touch' });

  anchor.dispatchEvent(touch('pointerenter'));
  anchor.dispatchEvent(touch('pointerleave'));
  expect(tip.classList.has('is-open')).toBe(true);
  window.dispatchEvent(new Event('scroll'));
  expect(tip.classList.has('is-open')).toBe(false);

  anchor.dispatchEvent(touch('pointerenter'));
  document.dispatchEvent(touch('pointerdown'));
  expect(tip.classList.has('is-open')).toBe(false);
  action?.destroy?.();
});

describe('calendar keyboard entry point', () => {
  it.each([
    ['tokens', '4.2k tokens'],
    ['cost', '$5.50']
  ] as const)('exposes one day control with the latest %s value', (metric, value) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 17, 12));
    const { body } = render(Calendar, {
      props: {
        days: [{ day: '2026-12-17', total: 4200, cost: 5.5, events: 3 }],
        metric,
        oldest: new Date(2026, 0, 1).getTime()
      }
    });

    expect(body.match(/type="range"/gu) ?? []).toHaveLength(1);
    expect(body).toContain('aria-label="Daily usage by date"');
    expect(body).toContain(`aria-valuetext="Thu 17 Dec - ${value}"`);
  });
});

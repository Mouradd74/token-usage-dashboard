<script lang="ts">
  import { tooltip } from '#lib/tooltip.js';
  import { compact, dayLabel, money, moneyCompact } from '#lib/format.js';
  import type { DayPoint, Usage } from '#lib/types.js';

  let {
    bounds,
    series,
    keys,
    metric
  }: {
    bounds: Usage['trendBounds'];
    series: DayPoint[];
    keys: { id: string; label: string; colour: string }[];
    metric: 'tokens' | 'cost';
  } = $props();

  const amount = (point: DayPoint) => (metric === 'cost' ? (point.cost ?? 0) : point.total);
  const format = (value: number) => (metric === 'cost' ? money(value) : compact(value));

  const columns = $derived.by(() => {
    const days = new Map<string, { day: string; total: number; parts: Map<string, number> }>();
    if (!bounds.from) return [];
    // Step through date-only keys in UTC so DST cannot skip or repeat a day.
    const end = new Date(bounds.to);
    const cursor = new Date(bounds.from);
    while (cursor <= end) {
      const day = cursor.toISOString().slice(0, 10);
      days.set(day, { day, total: 0, parts: new Map() });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    for (const point of series) {
      const entry = days.get(point.day);
      if (!entry) continue;
      entry.total += amount(point);
      entry.parts.set(point.key, (entry.parts.get(point.key) ?? 0) + amount(point));
    }
    return [...days.values()];
  });

  const peak = $derived(Math.max(1, ...columns.map((column) => column.total)));

  const label = (day: string) =>
    bounds.from?.slice(0, 4) === bounds.to.slice(0, 4)
      ? dayLabel(day)
      : dayLabel(day) + ' ' + day.slice(0, 4);

  const caption = (column: { day: string; total: number; parts: Map<string, number> }) => {
    const parts = keys
      .filter((key) => column.parts.get(key.id))
      .map((key) => `${key.label} ${format(column.parts.get(key.id) ?? 0)}`)
      .join(', ');
    return `${label(column.day)} - ${format(column.total)}${parts ? ` (${parts})` : ''}`;
  };

  const tickLabel = (value: number) => (metric === 'cost' ? moneyCompact(value) : compact(value));

  const ticks = $derived(
    (peak <= 1 ? [1, 0] : [1, 0.5, 0]).map((at) => ({ at, label: tickLabel(peak * at) }))
  );
</script>

<div class="trend">
  <div class="plot">
    {#each ticks as tick (tick.at)}
      <div class="tick" style="bottom: {tick.at * 100}%"><span>{tick.label}</span></div>
    {/each}
    <div class="bars" style:--days={columns.length || 1}>
      {#each columns as column (column.day)}
        <div class="column" use:tooltip={caption(column)}>
          <div class="stack" style="height: {(column.total / peak) * 100}%">
            {#each keys as key (key.id)}
              {@const part = column.parts.get(key.id) ?? 0}
              {#if part > 0}
                <span style="flex: {part}; background: {key.colour}" aria-hidden="true"></span>
              {/if}
            {/each}
          </div>
        </div>
      {/each}
    </div>
  </div>
  <div class="axis">
    <span>{columns.length ? label(columns[0].day) : ''}</span>
    <span>{columns.length ? label(columns[columns.length - 1].day) : ''}</span>
  </div>
</div>

<style>
  .trend {
    --gutter: 48px;

    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .plot {
    position: relative;
    height: 200px;
    padding-left: var(--gutter);
  }

  .tick {
    position: absolute;
    left: var(--gutter);
    right: 0;
    border-top: 1px dashed var(--border);

    span {
      position: absolute;
      right: calc(100% + 8px);
      width: calc(var(--gutter) - 8px);
      text-align: right;
      transform: translateY(-50%);
      font-size: 0.6875rem;
      color: var(--text-faint);
      font-variant-numeric: tabular-nums;
    }
  }

  /* Positioned so the bars paint over the grid lines rather than under them. */
  .bars {
    position: relative;
    display: flex;
    align-items: flex-end;
    gap: min(2px, calc(25% / var(--days)));
    height: 100%;
  }

  .column {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: flex-end;
    border-radius: 3px;
    transition: background var(--quick);

    &:hover {
      background: var(--surface-2);
    }
  }

  .stack {
    display: flex;
    flex-direction: column-reverse;
    width: 100%;
    min-width: 2px;
    min-height: 2px;
    overflow: hidden;
    border-radius: 3px;

    span {
      display: block;
      min-height: 1px;
    }
  }

  .axis {
    display: flex;
    justify-content: space-between;
    padding-left: var(--gutter);
    font-size: 0.6875rem;
    color: var(--text-faint);
  }
</style>

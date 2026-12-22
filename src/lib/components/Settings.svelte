<script lang="ts">
  import { tick } from 'svelte';
  import { RANGES } from '#lib/range.js';
  import { SCAN_INTERVALS } from '#lib/intervals.js';
  import { plural, relative } from '#lib/format.js';
  import { parsePrice, priceOverride, RATES, type Rate } from '#lib/pricing.js';
  import { THEMES, type Theme } from '#lib/themes.js';
  import type { Usage } from '#lib/types.js';

  type Saved = {
    theme: Theme;
    range: string;
    metric: 'tokens' | 'cost';
    scanIntervalSec: number;
    claudeWindows: boolean;
    prices: Record<string, Rate>;
  };

  let {
    open = $bindable(),
    saved,
    sources,
    dbPath,
    scannedAt,
    onsave,
    onrescan
  }: {
    open: boolean;
    saved: Saved;
    sources: Usage['sources'];
    dbPath: string;
    scannedAt: number;
    onsave: (patch: Partial<Saved>) => void;
    onrescan: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let priceForm: HTMLDivElement;
  let draft = $state({ model: '', input: '', output: '' });
  let tried = $state(false);
  const model = $derived(draft.model.trim());
  const input = $derived(parsePrice(draft.input));
  const output = $derived(parsePrice(draft.output));
  const rate = $derived(
    input === null || output === null ? null : priceOverride(model, input, output)
  );
  const errors = $derived({
    model: !model && 'Enter a model ID',
    input: input === null ? 'Use 0 or more' : output !== null && !rate && 'Too large',
    output: output === null && 'Use 0 or more'
  });
  const priceFields = [
    { key: 'model', label: 'Model ID', placeholder: 'model id' },
    { key: 'input', label: 'Input price', placeholder: 'in' },
    { key: 'output', label: 'Output price', placeholder: 'out' }
  ] as const;

  $effect(() => {
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });

  const overrides = $derived(Object.entries(saved.prices));

  async function addPrice() {
    if (!model || !rate) {
      tried = true;
      await tick();
      priceForm.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      priceForm.scrollIntoView({ block: 'nearest' });
      return;
    }
    onsave({ prices: { ...saved.prices, [model]: rate } });
    tried = false;
    draft = { model: '', input: '', output: '' };
  }

  function dropPrice(model: string) {
    const next = { ...saved.prices };
    delete next[model];
    onsave({ prices: next });
  }

  const ENV: Record<string, string> = {
    'claude-code': 'AIUSAGE_CLAUDE_DIR',
    codex: 'AIUSAGE_CODEX_DIR',
    opencode: 'AIUSAGE_OPENCODE_DIR'
  };
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="settings-title"
  onclose={() => (open = false)}
  onpointerdown={(event) => {
    if (event.target === dialog) open = false;
  }}
>
  <header>
    <h2 id="settings-title">Settings</h2>
    <button type="button" class="close" aria-label="Close settings" onclick={() => (open = false)}>
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <path
          d="M4 4l8 8M12 4l-8 8"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </header>

  <div class="body">
    <section>
      <h3>Appearance</h3>
      <label class="field">
        <span>Theme</span>
        <select
          value={saved.theme}
          onchange={(event) => onsave({ theme: event.currentTarget.value as Saved['theme'] })}
        >
          {#each THEMES as theme (theme.id)}
            <option value={theme.id}>{theme.label}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span>Range on open</span>
        <select
          value={saved.range}
          onchange={(event) => onsave({ range: event.currentTarget.value })}
        >
          {#each RANGES as range (range.id)}
            <option value={range.id}>{range.label}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span>Headline measure</span>
        <select
          value={saved.metric}
          onchange={(event) => onsave({ metric: event.currentTarget.value as Saved['metric'] })}
        >
          <option value="tokens">Tokens</option>
          <option value="cost">Estimated cost</option>
        </select>
      </label>
    </section>

    <section>
      <h3>Data</h3>
      <ul class="sources">
        {#each sources as source (source.id)}
          <li>
            <div>
              <b>{source.label}</b>
              <code>{source.root}</code>
            </div>
            <span class="badge" class:on={source.present}>
              {source.present
                ? `${source.files} ${plural(source.files, 'file')}`
                : source.unreadable
                  ? 'unreadable'
                  : 'not found'}
            </span>
          </li>
        {/each}
      </ul>
      <p class="note">
        Point these somewhere else with
        {#each sources as source, index (source.id)}<code>
            {ENV[source.id] ?? source.id}
          </code>{index < sources.length - 1 ? ', ' : ''}{/each}. History lives in
        <code>{dbPath}</code>
        and outlives the transcripts, which most tools prune.
      </p>
      <label class="field">
        <span>Rescan every</span>
        <select
          value={String(saved.scanIntervalSec)}
          onchange={(event) => onsave({ scanIntervalSec: Number(event.currentTarget.value) })}
        >
          {#each SCAN_INTERVALS as interval (interval.seconds)}
            <option value={String(interval.seconds)}>{interval.label}</option>
          {/each}
        </select>
      </label>
      <label class="check">
        <input
          type="checkbox"
          checked={saved.claudeWindows}
          onchange={(event) => onsave({ claudeWindows: event.currentTarget.checked })}
        />
        <span>
          Ask Anthropic for your 5-hour and 7-day windows
          <em>Reads the Claude Code credentials on this machine. Nothing else leaves it.</em>
        </span>
      </label>
      <div class="row">
        <button type="button" class="action" onclick={onrescan}>Rescan now</button>
        <span class="note">Last scan {relative(scannedAt)}</span>
      </div>
    </section>

    <section>
      <h3>Prices</h3>
      <p class="note">
        Dollars per million tokens. {Object.keys(RATES).length} models are priced out of the box; anything
        you add here wins, and an unknown model is reported rather than counted as free.
      </p>
      {#if overrides.length}
        <ul class="prices">
          {#each overrides as [model, rate] (model)}
            <li>
              <code>{model}</code>
              <span class="num">in {rate.input} / out {rate.output}</span>
              <button type="button" onclick={() => dropPrice(model)}>Remove</button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="add" bind:this={priceForm}>
        {#each priceFields as { key, label, placeholder } (key)}
          {@const error = tried && errors[key]}
          <div>
            <input
              {placeholder}
              aria-label={label}
              inputmode={key === 'model' ? 'text' : 'decimal'}
              bind:value={draft[key]}
              aria-invalid={!!error}
              aria-describedby={error ? `price-${key}-error` : undefined}
            />
            {#if error}
              <small id={`price-${key}-error`} role="alert">{error}</small>
            {/if}
          </div>
        {/each}
        <button type="button" class="action" onclick={addPrice}>Add</button>
      </div>
    </section>
  </div>
</dialog>

<style>
  dialog {
    width: min(560px, calc(100vw - 32px));
    max-height: min(760px, calc(100vh - 48px));
    padding: 0;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow-pop);

    &[open] {
      display: grid;
      grid-template-rows: auto minmax(0, 1fr);
    }

    &::backdrop {
      background: rgb(10 10 16 / 0.5);
      backdrop-filter: blur(2px);
    }
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px var(--pad);
    border-bottom: 1px solid var(--border);

    h2 {
      font-size: 1rem;
    }
  }

  .close {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    color: var(--text-muted);
    background: none;
    border: 0;
    border-radius: var(--radius-sm);

    &:hover {
      color: var(--text);
      background: var(--surface-2);
    }
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: 26px;
    padding: var(--pad);
    overflow-y: auto;
  }

  section {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  h3 {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-faint);
  }

  .field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    font-size: 0.875rem;
  }

  select,
  input:not([type='checkbox']) {
    padding: 6px 9px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    font-size: 0.8125rem;
  }

  .check {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    font-size: 0.875rem;

    input {
      margin-top: 3px;
      accent-color: var(--accent);
    }

    em {
      display: block;
      font-style: normal;
      font-size: 0.75rem;
      color: var(--text-faint);
    }
  }

  .sources {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;

    li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 9px 12px;
      background: var(--surface-2);
      border-radius: var(--radius-sm);
    }

    b {
      display: block;
      font-size: 0.875rem;
      font-weight: 550;
    }
  }

  code {
    font-family: var(--mono);
    font-size: 0.75rem;
    color: var(--text-muted);
    overflow-wrap: anywhere;
  }

  .badge {
    flex: none;
    padding: 2px 8px;
    font-size: 0.6875rem;
    color: var(--text-muted);
    background: var(--surface);
    border-radius: 999px;

    &.on {
      color: var(--good);
    }
  }

  .note {
    margin: 0;
    font-size: 0.8125rem;
    line-height: 1.55;
    color: var(--text-muted);
  }

  .row {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .action {
    padding: 6px 13px;
    font-size: 0.8125rem;
    font-weight: 550;
    color: var(--accent-text);
    background: var(--accent);
    border: 0;
    border-radius: var(--radius-sm);

    &:hover {
      filter: brightness(1.08);
    }
  }

  .prices {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;

    li {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 0.8125rem;

      code {
        flex: 1;
      }

      button {
        padding: 2px 8px;
        font-size: 0.75rem;
        color: var(--text-muted);
        background: var(--surface-2);
        border: 0;
        border-radius: 6px;

        &:hover {
          color: var(--bad);
        }
      }
    }
  }

  .add {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 5.5rem 5.5rem auto;
    scroll-margin-bottom: var(--pad);
    align-items: start;
    gap: 6px;

    @media (max-width: 460px) {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;

      div:first-child {
        grid-column: 1 / -1;
      }
    }

    input {
      width: 100%;

      &[aria-invalid='true'] {
        border-color: var(--bad);
      }
    }

    small {
      display: block;
      margin-top: 6px;
      color: var(--bad);
      font-size: 0.75rem;
    }
  }
</style>

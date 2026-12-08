import { act } from 'react';
import { expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { UsageChartStaticMarkup, UsageChartValues } from './chartKit.js';

it('distinguishes exact-value disclosures by chart before and after expansion', () => {
  const charts = ['Weekday tide · Tokens', 'Daylight · Tokens'];
  const mounted = mountThroughReactNativeWeb(<>{charts.map(label => <UsageChartValues key={label} theme={theme}
    label={label} labels={{ show: 'Exact values', hide: 'Hide values' }}
    table={{ columns: [{ label: 'Hour' }, { label: 'Tokens' }], rows: [['10:00', 1234]] }} />)}</>);
  try {
    for (const label of charts) {
      const toggle = mounted.container.querySelector<HTMLButtonElement>(`[role="button"][aria-label="${label} · Exact values"]`);
      expect(toggle, `Missing contextual disclosure for ${label}`).not.toBeNull();
      expect(toggle!.getAttribute('aria-expanded')).toBe('false');
      act(() => toggle!.click());
      expect(toggle!.getAttribute('aria-label')).toBe(`${label} · Hide values`);
      expect(toggle!.getAttribute('aria-expanded')).toBe('true');
      expect(mounted.container.querySelector(`[role="table"][aria-label="${label}"]`)).not.toBeNull();
      act(() => toggle!.click());
      expect(toggle!.getAttribute('aria-label')).toBe(`${label} · Exact values`);
    }
  } finally { mounted.unmount(); }
});

it('ends the chart\'s last line with its exact-values toggle instead of a line of its own', () => {
  const mounted = mountThroughReactNativeWeb(<UsageChartValues theme={theme} label="Agents" labels={{ show: 'Exact values', hide: 'Hide values' }}
    lead={<span data-testid="key">Claude · Codex</span>} table={{ columns: [{ label: 'Agent' }], rows: [['Claude']] }} />);
  try {
    const toggle = mounted.container.querySelector<HTMLElement>('[role="button"][aria-label="Agents · Exact values"]')!;
    const key = mounted.container.querySelector('[data-testid="key"]')!;
    // One row holds both: the key's box and the toggle are siblings' children of the same row.
    const row = toggle.parentElement!;
    expect(row.contains(key)).toBe(true);
    expect(getComputedStyle(row).flexDirection).toBe('row');
  } finally { mounted.unmount(); }
});

it('does not build exact values until their disclosure opens', () => {
  let builds = 0;
  const mounted = mountThroughReactNativeWeb(<UsageChartValues theme={theme} label="Run length" labels={{ show: 'Exact values', hide: 'Hide values' }}
    testID="lazy-values" hasRows table={() => {
      builds += 1;
      return { columns: [{ label: 'Agent' }, { label: 'Durations' }], rows: [['Codex', '1,000, 2,000']] };
    }} />);
  try {
    expect(builds, 'closed exact values must not format or allocate their table').toBe(0);
    const toggle = mounted.container.querySelector<HTMLButtonElement>('[data-testid="lazy-values-values-toggle"]')!;
    act(() => toggle.click());
    expect(builds).toBe(1);
    expect(mounted.container.querySelector('[data-testid="lazy-values-values"]')).not.toBeNull();
    act(() => toggle.click());
    expect(builds, 'closing values must not build another table').toBe(1);
  } finally { mounted.unmount(); }
});

it('keeps an empty lazy values table undisclosed without building it', () => {
  let builds = 0;
  const mounted = mountThroughReactNativeWeb(<UsageChartValues theme={theme} label="Rhythm" labels={{ show: 'Exact values', hide: 'Hide values' }}
    testID="empty-lazy-values" hasRows={false} table={() => {
      builds += 1;
      return { columns: [{ label: 'Hour' }], rows: [] };
    }} />);
  try {
    expect(builds, 'the factory must not format an empty table').toBe(0);
    expect(mounted.container.querySelector('[role="button"][aria-label="Rhythm · Exact values"]')).toBeNull();
  } finally { mounted.unmount(); }
});

it('builds lazy exact values for static markup', () => {
  let builds = 0;
  const mounted = mountThroughReactNativeWeb(<UsageChartStaticMarkup.Provider value>
    <UsageChartValues theme={theme} label="Static rhythm" labels={{ show: 'Exact values', hide: 'Hide values' }}
      testID="static-lazy-values" hasRows table={() => {
        builds += 1;
        return { columns: [{ label: 'Hour' }], rows: [['10:00']] };
      }} />
  </UsageChartStaticMarkup.Provider>);
  try {
    expect(builds).toBe(1);
    expect(mounted.container.querySelector('[data-testid="static-lazy-values-values"]')).not.toBeNull();
  } finally { mounted.unmount(); }
});

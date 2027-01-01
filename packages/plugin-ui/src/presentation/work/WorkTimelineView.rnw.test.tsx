import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { buildHappierWorkTimeline, type HappierWorkTimelineBranch } from './workTimeline.js';
import { HappierWorkTimelineView, type HappierWorkTimelineItem } from './WorkTimelineView.js';

const branch = (key: string, starterKey: string | null, startedAtMs: number | null, end: HappierWorkTimelineBranch['end']): HappierWorkTimelineBranch =>
  ({ key, title: key, agentId: null, starterKey, startedAtMs, end });

function mount(branches: readonly HappierWorkTimelineBranch[], { onPress = vi.fn(), width = 390, formatTime = (at: number) => `t${at}`, trailing = undefined as ReactNode } = {}) {
  const timeline = buildHappierWorkTimeline<never>({ lead: { key: 'lead', title: 'Lead', agentId: null, startedAtMs: 0 }, branches, events: [] });
  const view = mountThroughReactNativeWeb(
    <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({}))}>
      <HappierWorkTimelineView timeline={timeline} size="pane" live width={width} formatTime={formatTime} unknownTimeLabel="Time unknown"
        describe={(item: HappierWorkTimelineItem<never>) => ({ title: [item.key], ...(item.kind === 'now' ? { trailing } : {}) })} renderMark={() => null}
        readPress={(item) => (item.kind === 'finished' ? () => onPress(item.line.key) : undefined)}
        accessibilityLabel="Timeline" testIDPrefix="timeline" />
    </HappierUiEnvironmentProvider>,
  );
  const rows = () => [...view.container.querySelectorAll<HTMLElement>('[data-testid^="timeline-row:"]')];
  return { view, rows, onPress };
}

describe('Work timeline', () => {
  it('reads as one list in time order, and says when nobody knows the time', () => {
    const { view, rows } = mount([
      branch('page', 'lead', 10, { kind: 'ongoing' }),
      branch('codes', 'lead', 20, { kind: 'returned', atMs: 30, recipientKey: 'lead' }),
      branch('tests', 'page', 25, { kind: 'ended', atMs: null }),
    ]);
    try {
      expect(rows().map((row) => row.getAttribute('aria-label'))).toEqual([
        't0, lead', 't10, start:page', 't20, start:codes', 't25, start:tests', 't30, end:codes', 'Time unknown, end:tests', 'now:page', 'now',
      ]);
    } finally { view.unmount(); }
  });

  it('opens only what has somewhere to go', () => {
    const { view, rows, onPress } = mount([branch('codes', 'lead', 20, { kind: 'ended', atMs: 30 })]);
    try {
      for (const row of rows()) row.click();
      expect(onPress.mock.calls).toEqual([['codes']]);
    } finally { view.unmount(); }
  });

  it('keeps a narrow pane\'s words whole beside many lines', () => {
    const { view, rows } = mount(Array.from({ length: 14 }, (_, index) => branch(`h${index}`, 'lead', index + 1, { kind: 'ongoing' })),
      { width: 250, formatTime: () => '10:55 AM' });
    try {
      const lines = Number.parseFloat((rows()[0]!.previousElementSibling as HTMLElement).style.width);
      const time = Number.parseFloat((rows()[0]!.firstElementChild as HTMLElement).style.width);
      expect(250 - lines - time).toBeGreaterThanOrEqual(100);
    } finally { view.unmount(); }
  });

  it('puts how a helper stands under its name where a word of the name would not stay whole beside it', () => {
    const { view, rows } = mount([branch('page', 'lead', 10, { kind: 'ongoing' }), branch('Kundenbewertungen', 'lead', 20, { kind: 'ongoing' })],
      { trailing: <span data-testid="state">Permission required</span> });
    try {
      const kept = (name: string) => {
        const row = rows().find(one => one.getAttribute('aria-label') === `now:${name}`)!;
        const words = row.querySelector('[data-testid="state"]')!.parentElement!.previousElementSibling as HTMLElement;
        expect(getComputedStyle(words.parentElement!).flexWrap).toBe('wrap');
        return Number.parseFloat(words.style.flexBasis);
      };
      expect(kept('page')).toBeGreaterThanOrEqual(100);
      expect(kept('Kundenbewertungen')).toBeGreaterThan(kept('page'));
    } finally { view.unmount(); }
  });
});

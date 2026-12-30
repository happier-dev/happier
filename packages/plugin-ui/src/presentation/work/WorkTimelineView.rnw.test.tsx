import { describe, expect, it, vi } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { buildHappierWorkTimeline, type HappierWorkTimelineBranch } from './workTimeline.js';
import { HappierWorkTimelineView, type HappierWorkTimelineItem } from './WorkTimelineView.js';

const branch = (key: string, starterKey: string | null, startedAtMs: number | null, end: HappierWorkTimelineBranch['end']): HappierWorkTimelineBranch =>
  ({ key, title: key, agentId: null, starterKey, startedAtMs, end });

function mount(branches: readonly HappierWorkTimelineBranch[], onPress = vi.fn()) {
  const timeline = buildHappierWorkTimeline<never>({ lead: { key: 'lead', title: 'Lead', agentId: null, startedAtMs: 0 }, branches, events: [] });
  const view = mountThroughReactNativeWeb(
    <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({}))}>
      <HappierWorkTimelineView timeline={timeline} size="pane" live width={390} formatTime={(at) => `t${at}`} unknownTimeLabel="Time unknown"
        describe={(item: HappierWorkTimelineItem<never>) => ({ title: [item.key] })} renderMark={() => null}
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
});

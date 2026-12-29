// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';
import { describe, expect, it, vi } from 'vitest';

import type { DesktopActivityOverlayItemRowModel } from '../presentation/model/desktopActivityOverlayModelTypes';
import { DesktopActivityOverlayExpandedCards } from './cards/DesktopActivityOverlayExpandedCards';
import type { DesktopActivityOverlaySessionRowModel } from './shared/desktopActivityOverlayUiModel';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@shopify/react-native-skia', async () =>
  (
    await import('@/dev/testkit/mocks/reactNativeSkia')
  ).createReactNativeSkiaWebHostsMock(),
);
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);

const harness = createWebListDomHarness({
  rowSelector: '[role="button"]',
  rowHeight: 48,
});

function row(
  sessionId: string,
  tone: DesktopActivityOverlaySessionRowModel['tone'],
): DesktopActivityOverlaySessionRowModel {
  return {
    sessionId,
    serverId: 'home',
    title: sessionId,
    subtitle: null,
    statusText: tone === 'attention' ? 'Action required' : 'Working',
    previewText: null,
    tone,
    agentId: null,
    machineId: null,
    botFace: null,
  };
}

function item(
  key: string,
  overrides: Partial<DesktopActivityOverlayItemRowModel>,
): DesktopActivityOverlayItemRowModel {
  return {
    key,
    interactionTarget: `open-activity-item:${key}`,
    subjectKind: 'workflow_run',
    glyph: 'workflow',
    template: 'status',
    workStatus: {
      state: 'running',
      bucket: 'working',
      tone: 'neutral',
      attentionType: 'update',
      word: 'Running',
    },
    title: key,
    subtitle: null,
    beforeRowKey: null,
    ...overrides,
  } as DesktopActivityOverlayItemRowModel;
}

const ROWS = [row('asking', 'attention'), row('working', 'neutral')];
const ITEMS = [
  item('hold', {
    template: 'needs_you',
    title: 'Nightly release',
    subtitle: 'Approve the production deploy',
    askHeadline: 'Approve the production deploy',
    openLabel: 'Review step',
    progress: { completed: 3, total: 5 },
    workflow: { stepNames: ['Build', 'Test', 'Docs', 'Deploy', 'Notify'], currentStepIndex: 3, heldStepIndex: 3 },
    beforeRowKey: 'home:working',
    workStatus: {
      state: 'waiting_for_review',
      bucket: 'needs_you',
      tone: 'attention',
      attentionType: 'decision',
      word: 'Waiting for review',
    },
  }),
  item('docs', {
    template: 'progress',
    progress: { completed: 2, total: 5 },
    beforeRowKey: 'home:working',
  }),
  item('quiet', { title: 'Running', beforeRowKey: null }),
  item('review', {
    glyph: 'review',
    subjectKind: 'account_notice',
    template: 'needs_you',
    title: 'Retry failed card charges',
    openLabel: 'Open review',
    sinceMs: Date.now() - 64_000,
    review: { verdictOwed: true, findingsBySeverity: { blocker: 1, medium: 2 }, blockingCount: 1 },
    beforeRowKey: null,
    workStatus: {
      state: 'decision',
      bucket: 'needs_you',
      tone: 'attention',
      attentionType: 'decision',
      word: 'Needs your decision',
    },
  }),
  item('verdict', {
    glyph: 'review',
    subjectKind: 'account_notice',
    privacyMode: 'status_only',
    title: 'Needs your decision',
    review: { verdictOwed: true },
    beforeRowKey: null,
    workStatus: {
      state: 'decision',
      bucket: 'needs_you',
      tone: 'attention',
      attentionType: 'decision',
      word: 'Needs your decision',
    },
  }),
  item('triage', {
    glyph: 'triage',
    subjectKind: 'account_notice',
    title: 'Checkout fails on Safari 18',
    triage: { outstanding: 25, partial: true },
    beforeRowKey: null,
    workStatus: { state: 'update', bucket: 'idle', tone: 'neutral', attentionType: 'update', word: 'Updates' },
  }),
];

async function renderList(onAction = vi.fn(), items: readonly DesktopActivityOverlayItemRowModel[] = ITEMS) {
  await act(async () =>
    harness.root.render(
      <DesktopActivityOverlayExpandedCards
        visualMode="notch_integrated"
        onOpenSession={() => {}}
        onAction={onAction}
        model={{
          expanded: {
            title: 'Sessions',
            rows: ROWS,
            items,
            cards: [
              {
                id: 'multi-session-list',
                kind: 'multi_session_list',
                title: 'Sessions',
                rows: ROWS,
              },
            ],
          },
        }}
      />,
    ),
  );
  await harness.flush();
  return onAction;
}

const testId = (element: Element) => element.getAttribute('data-testid') ?? '';

describe('DesktopActivityOverlay item rows', () => {
  it('reads items and Sessions as one list, each item above the row it was placed before', async () => {
    await renderList();
    const order = [
      ...harness.container.querySelectorAll(
        '[data-testid^="desktop-activity-overlay-session-row-"][role="button"], [data-testid$="-row"][role="button"]',
      ),
    ].map(testId);
    expect(order).toEqual([
      'desktop-activity-overlay-session-row-asking',
      'desktop-activity-overlay-item-hold-row',
      'desktop-activity-overlay-item-docs-row',
      'desktop-activity-overlay-session-row-working',
      'desktop-activity-overlay-item-quiet-row',
      'desktop-activity-overlay-item-review-row',
      'desktop-activity-overlay-item-verdict-row',
      'desktop-activity-overlay-item-triage-row',
    ]);
  });

  it('leads a waiting item with its ask: the work name whispers above it and no state word is said', async () => {
    await renderList();
    const query = (id: string) =>
      harness.container.querySelector(`[data-testid="${id}"]`);
    const hold = query('desktop-activity-overlay-item-hold-row')!;
    expect(query('desktop-activity-overlay-item-hold-row-whisper')?.textContent).toBe('Nightly release · step 4 of 5');
    expect(hold.textContent).toContain('Approve the production deploy');
    expect(hold.textContent).not.toContain('Waiting for review');
    // A Review's whisper is its tally; the owner word would only repeat the hollow seal.
    expect(query('desktop-activity-overlay-item-review-row-whisper')?.textContent).toBe('3 findings, 1 blocking');
    expect(query('desktop-activity-overlay-item-review-row')?.textContent).not.toContain('Needs your decision');
    // Its one amber besides the dot: how long it has waited on you.
    expect(query('desktop-activity-overlay-item-review-row-wait')?.textContent).toMatch(/^\d+:\d{2}$/);
  });

  it('distinguishes Runs with the same ask using the names their privacy permits', async () => {
    const held = ITEMS[0]!;
    await renderList(vi.fn(), [
      held,
      { ...held, key: 'other', title: 'Weekend release' },
      { ...held, key: 'withheld', privacyMode: 'status_only', title: 'Waiting for review', askHeadline: undefined },
    ]);
    const label = (key: string) => harness.container
      .querySelector(`[data-testid="desktop-activity-overlay-item-${key}-row"]`)
      ?.getAttribute('aria-label');
    expect(label('hold')).toContain('Nightly release');
    expect(label('other')).toContain('Weekend release');
    expect(label('hold')).toContain(held.askHeadline);
    expect(label('other')).toContain(held.askHeadline);
    expect(label('withheld')).toBe('A workflow is waiting for your review');
  });

  it('says what waits in the island\'s words when its content is withheld', async () => {
    await renderList();
    const verdict = harness.container.querySelector('[data-testid="desktop-activity-overlay-item-verdict-row"]')!;
    expect(verdict.textContent).toContain('A review needs your verdict');
    expect(verdict.textContent).not.toContain('Needs your decision');
  });

  it('draws one form per kind: the rail of steps, the seal and the counted queue', async () => {
    await renderList();
    const query = (id: string) =>
      harness.container.querySelector(`[data-testid="${id}"]`);
    expect(query('desktop-activity-overlay-item-hold-rail-node-3-held')).not.toBeNull();
    expect(query('desktop-activity-overlay-item-hold-rail-node-0-done')).not.toBeNull();
    expect(query('desktop-activity-overlay-item-docs-rail-node-2-current')).not.toBeNull();
    expect(query('desktop-activity-overlay-item-docs-progress')).toBeNull();
    expect(query('desktop-activity-overlay-item-review-seal')).not.toBeNull();
    // The depth is said once, in words; the bars stand alone beside them.
    expect(query('desktop-activity-overlay-item-triage-queue')).not.toBeNull();
    expect(query('desktop-activity-overlay-item-triage-row')?.textContent).toContain('25+ in your queue');
    expect(query('desktop-activity-overlay-item-triage-queue-count')).toBeNull();
    // At rest the queue's depth is its state: no generic update word beside it.
    expect(query('desktop-activity-overlay-item-triage-row')?.textContent).not.toContain('Updates');
  });

  it('draws the Workflow’s mixed execution children and keeps the step rail for a Run without children', async () => {
    const held = ITEMS[0]!;
    await renderList(vi.fn(), [
      { ...held, executionRun: { children: [
        { state: 'done' }, { state: 'waiting' }, { state: 'running' }, { state: 'stalled' },
      ] } },
      ITEMS[1]!,
    ]);
    const branch = harness.container.querySelector('[data-testid="desktop-activity-overlay-item-hold-branch"]');
    expect(branch).not.toBeNull();
    expect([...branch!.querySelectorAll('[data-testid*="-node-"]')].map(testId)).toEqual([
      'desktop-activity-overlay-item-hold-branch-node-0-done',
      'desktop-activity-overlay-item-hold-branch-node-1-held',
      'desktop-activity-overlay-item-hold-branch-node-2-current',
      'desktop-activity-overlay-item-hold-branch-node-3-ahead',
    ]);
    expect(harness.container.querySelector('[data-testid="desktop-activity-overlay-item-hold-rail"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="desktop-activity-overlay-item-docs-rail-node-2-current"]')).not.toBeNull();
  });

  it('keeps one decision row, on a hold only', async () => {
    await renderList();
    const query = (id: string) =>
      harness.container.querySelector(`[data-testid="${id}"]`);
    expect(query('desktop-activity-overlay-item-hold-open')?.textContent).toBe('Review step');
    expect(query('desktop-activity-overlay-item-docs-open')).toBeNull();
    expect(query('desktop-activity-overlay-item-quiet-open')).toBeNull();
  });

  it('opens the exact item through its opaque token from the one action and from the row', async () => {
    const onAction = await renderList();
    await act(async () =>
      harness.container
        .querySelector<HTMLElement>(
          '[data-testid="desktop-activity-overlay-item-hold-open"]',
        )!
        .click(),
    );
    await act(async () =>
      harness.container
        .querySelector<HTMLElement>(
          '[data-testid="desktop-activity-overlay-item-docs-row"]',
        )!
        .click(),
    );
    expect(
      onAction.mock.calls.map(([action]) => action.actionIdentifier),
    ).toEqual(['open-activity-item:hold', 'open-activity-item:docs']);
  });

  it('says a status-only state once', async () => {
    await renderList();
    const quiet = harness.container.querySelector(
      '[data-testid="desktop-activity-overlay-item-quiet-row"]',
    )!;
    expect(quiet.textContent?.match(/Running/g)).toHaveLength(1);
  });
});

// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';
import { describe, expect, it, vi } from 'vitest';

import type { DesktopActivityOverlayItemRowModel } from '../presentation/model/desktopActivityOverlayModelTypes';
import { DesktopActivityOverlayExpandedCards } from './cards/DesktopActivityOverlayExpandedCards';
import type { DesktopActivityOverlaySessionRowModel } from './shared/desktopActivityOverlayUiModel';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@shopify/react-native-skia', async () =>
  (
    await import('@/dev/testkit/mocks/reactNativeSkia')
  ).createReactNativeSkiaMock(),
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
    subtitle: 'Approve the production deploy',
    openLabel: 'Review step',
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
    progressLabel: 'Step 3 of 5',
    beforeRowKey: 'home:working',
  }),
  item('quiet', { title: 'Running', beforeRowKey: null }),
];

async function renderList(onAction = vi.fn()) {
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
            items: ITEMS,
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
    ]);
  });

  it('draws a determinate bar only where the source owns a total, and one open action only on a hold', async () => {
    await renderList();
    const query = (id: string) =>
      harness.container.querySelector(`[data-testid="${id}"]`);
    expect(query('desktop-activity-overlay-item-docs-progress')).not.toBeNull();
    expect(query('desktop-activity-overlay-item-hold-progress')).toBeNull();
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

// @vitest-environment jsdom

import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { createWorkflowActivityProjection } from '@/sync/engine/workflows/workflowActivityProjection';
import { t } from '@/text';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import { createSourceProducedMcpEventFixture } from './workflowMcpEvent.composed.testSupport';
import type { WorkflowEventsFeed } from './WorkflowEventsList';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
await initializeRealAppRuntimeForTests();
const { WorkflowEventsRows } = await import('./WorkflowEventsList');

it('renders three source-produced MCP History rows as neutral Events with time and no subtitle', async () => {
    const now = Date.now();
    const fixtures = await Promise.all([
        { serverId: 'incident', occurredAt: new Date(now - 2 * 60_000).toISOString() },
        { serverId: 'deployment', occurredAt: new Date(now - 12 * 60_000).toISOString() },
        { serverId: 'support', occurredAt: new Date(now - 2 * 60 * 60_000).toISOString() },
    ].map(({ serverId, occurredAt }) => createSourceProducedMcpEventFixture({
        serverId, serverTitle: `${serverId} desk`, occurredAt,
    })));
    const runs = fixtures.map(fixture => createWorkflowRunSummaryFixture({ id: fixture.triggerId + fixture.sourceConfig.serverId,
        origin: { kind: 'automation', automationId: 'incident-response', cause: AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerKind: 'pluginEvent', triggerId: fixture.triggerId, triggerRevision: 1,
            occurrenceKey: fixture.occurrenceKey, occurredAt: fixture.observed.occurredAt,
            evidence: { eventRef: fixture.eventRef, sourceSelectorId: fixture.sourceSelectorId },
        }) },
    }));
    const projection = createWorkflowActivityProjection();
    projection.applyRetained(runs);
    await vi.waitFor(() => expect(projection.getKeys()).toHaveLength(3));
    const feed = { projection, keys: projection.getKeys(), getKeys: projection.getKeys,
        getRow: projection.getRow, subscribeRow: projection.subscribeRow, status: 'live',
        listeningSince: Date.now(), retained: null, error: null, historyError: null,
        hasMore: false, loadingMore: false, loadMoreError: null,
        async loadMore() {}, async readPage() { return null; }, async retry() {},
    } satisfies WorkflowEventsFeed;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<WorkflowEventsRows feed={feed} scope={null} filter="all"
            selectedKey={null} onSelect={() => {}} surface="page" active={false} testID="mcp-history" />));
        const title = t('automations.detail.runMeta.cause.pluginEvent');
        const times = fixtures.map(fixture => formatRelativeTimeShort(fixture.observed.occurredAt, Date.now()));
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 360 },
            texts: [title, ...times], settle: replay => act(replay),
            ...(process.env.HAPPIER_TEST_WEB_LAYOUT_ARTIFACT_DIR ? {
                screenshotPath: `${process.env.HAPPIER_TEST_WEB_LAYOUT_ARTIFACT_DIR}/mcp-history-390-light.png`,
            } : {}),
        });
        expect(layout.textRects(title)).toHaveLength(3);
        for (const time of times) expect(layout.textRects(time)).toHaveLength(1);
        for (const key of projection.getKeys()) {
            const row = host.querySelector(`[data-testid="mcp-history:row:${key}"]`);
            expect(row?.textContent).toBe(title + formatRelativeTimeShort(projection.getRow(key)!.occurredAt, Date.now()));
            expect(layout.rect(`mcp-history:row:${key}`).clipped).toBe(false);
        }
        for (const fixture of fixtures) expect(host.textContent).not.toContain(fixture.eventRef.localId);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        projection.dispose();
    }
});

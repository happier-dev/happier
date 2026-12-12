// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { ConnectedServiceQuotaGetResultV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { storage } from '@/sync/domains/state/storageStore';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
await import('@/agents/backendCatalog/agentCatalogProjection');

it('lists accounts on distinct rows and paints the full unreported allowance at a narrow width', async () => {
    const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
    const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
    const group = { service, groupId: 'fixture-pool' };
    const now = Date.now();
    const quota = [
        { accountId: 'work', used: 40 },
        { accountId: 'research', used: null },
        { accountId: 'personal', used: 75 },
        { accountId: 'outside', used: 21 },
    ].map(({ accountId, used }) => {
        const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
        return ConnectedServiceQuotaGetResultV1Schema.parse({
            source: { ref: { service, accountId }, bindingKind: 'account' },
            current: {
                v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
                providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
                observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000,
                source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null, accountLabel: accountId,
                meters: used === null ? [] : [{
                    meterId: 'weekly', label: 'Weekly', used, limit: 100, utilizationPct: used,
                    unit: 'count', status: 'ok', resetsAt: now + 86_400_000, windowDurationMs: 7 * 86_400_000,
                }],
            },
            pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
        });
    });
    const query = normalizeUsageQuery({});
    const slice = resolveUsagePageAggregation({
        queries: [query],
        quota: { status: 'available', value: quota },
        pools: [{ query, value: [{
            group, memberAccountIds: ['work', 'research', 'personal'], activeAccountId: 'work',
            selection: { status: 'pending' },
        }] }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const previousSnapshot = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const { profile, profileScope } = storage.getState();
    const fixtureProfile = AccountProfileSchema.parse({
        id: 'capacity-account',
        connectedAccountGroupsV4: [{
            v: 1, ref: group, displayName: 'Fixture pool', incarnation: 'fixture-pool:1',
            policy: { strategy: 'priority' }, generation: 1, runtimeStateRevision: 1, state: {},
            members: [], activeConnectedAccountId: null, createdAt: 1, updatedAt: 1,
        }],
    });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const width = 276;
    try {
        publishAppliedActiveServerSnapshot({ serverId: 'home', serverUrl: 'https://capacity.test', generation: 0 }, true);
        storage.setState({ profile: fixtureProfile, profileScope: { serverId: 'home', accountId: fixtureProfile.id } });
        await act(async () => root.render(
            <InjectedAuthProvider credentials={null}>
                <WidgetPresentationProvider value={{
                    size: 'large',
                    footprint: { columns: 1, columnSpan: 1, rowSpan: 2, width: 'full', height: 'regular' },
                    geometry: { width, height: 300 },
                }}>
                    <View style={{ width }}>
                        <UsageCapacityWidget id="usage_capacity" model={{ refresh: async () => {} }}
                            slice={slice} query={query} serverId="home" testID="capacity" />
                    </View>
                </WidgetPresentationProvider>
            </InjectedAuthProvider>,
        ));
        const qualifier = t('usage.board.plans.cellNoAllowance');
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 },
            minimumFontSize: 18, texts: [qualifier], settle: replay => act(replay) });
        const work = layout.rect('capacity.cell.work');
        const research = layout.rect('capacity.cell.research');
        const personal = layout.rect('capacity.cell.personal');
        const pool = layout.rect('capacity.pool.fixture-pool');
        expect(research.top).toBeGreaterThan(work.bottom);
        expect(personal.top).toBeGreaterThan(research.bottom);
        expect(research.left).toBe(work.left);
        expect(research.width).toBe(work.width);
        expect(personal.left).toBe(work.left);
        expect(personal.width).toBe(work.width);
        expect(research.left).toBeGreaterThan(pool.left);
        expect(research.right).toBeLessThan(pool.right);
        const reading = layout.textRects(qualifier);
        expect(reading).toHaveLength(1);
        expect(reading[0]!.clipped).toBe(false);
        expect(reading[0]!.textFragments!.length).toBeGreaterThan(0);
        for (const fragment of reading[0]!.textFragments!) {
            expect(fragment.left).toBeGreaterThanOrEqual(research.left - 1);
            expect(fragment.right).toBeLessThanOrEqual(research.right + 1);
            expect(fragment.top).toBeGreaterThanOrEqual(research.top - 1);
            expect(fragment.bottom).toBeLessThanOrEqual(research.bottom + 1);
            expect(fragment.bottom).toBeLessThanOrEqual(reading[0]!.bottom + 1);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        storage.setState({ profile, profileScope });
        publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
    }
});

import '@/unistyles';
import '@/agents/backendCatalog/agentCatalogProjection';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { UsageWorkAutopsy } from '@/components/settings/usage/widgets/UsageWorkAutopsy';
import { normalizeUsageQuery, getUsageQueryKey } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { allocateUsageOutcomes, type UsageWorkContribution } from '@happier-dev/protocol/usage/usageOutcomeAllocation';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storage';

export function mountUsageWorkAutopsy() {
    const serverId = 'fixture-home';
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: location.origin, generation: 0 });
    const host = document.getElementById('root')!;
    host.style.cssText = 'position:fixed;inset:30px;overflow:auto;z-index:10000;background:Canvas';
    const root = createRoot(host);
    let commits = 0;
    const machineId = 'fixture-machine';
    // Mirror reload 308's six projects and 240 Sessions around its separate priced Session.
    const projectPaths = ['happier-app', 'marketing-site', 'billing-service', 'design-system', 'infra-terraform', 'mobile-shell'];
    const projectBySeed = [0, 0, 1, 2, 2, 3, 3, 4, 4, 5, 5, 0];
    const rows = Array.from({ length: 240 }, (_, index) => createSessionListRenderableSessionFixture({
        id: 'work-session-' + index,
        metadataVersion: 1,
        metadata: {
            name: 'Work Session ' + index,
            path: '/Users/sam/code/' + projectPaths[projectBySeed[index % projectBySeed.length]!],
            host: 'initial-replay-autopsy',
            machineId,
        },
    }));
    const selected = createSessionListRenderableSessionFixture({
        id: 'signed-checkpoint-session',
        metadataVersion: 1,
        metadata: { name: 'Synthetic autopsy fixture', path: '/synthetic/work', machineId, host: 'initial-replay-autopsy' },
    });
    const publish = (...updated: typeof rows) => storage.getState().applyServerScopedSessionListRows(
        serverId, updated, { source: 'rowOnly', mode: 'append' },
    );
    storage.setState({ machineDisplayById: {}, machines: {} });
    publish(...rows, selected);

    const query = normalizeUsageQuery({ period: { relative: '30days' }, session: [selected.id], costBasis: 'reported' });
    const tokens = { input: 120, output: 1, total: 121, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    const cost = { reportedUsd: 0.05, estimatedUsd: null, currency: 'USD' };
    const contribution: UsageWorkContribution = {
        id: 'priced-app-call', sessionId: selected.id, turnId: 'signed-turn', observedAtMs: Date.now(),
        agentId: 'codex', modelId: 'gpt-5.1-codex', machineId, projectKey: null, workspaceId: null,
        source: 'runtime', tokens, cost,
    };
    const work = allocateUsageOutcomes({ contributions: [contribution], evidence: [] });
    const slice: UsageQueryResultSlice = {
        key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query, pending: false, work,
        accounting: { v: 1, totals: { eventCount: 1, tokens, cost }, contributions: [contribution] },
        sources: [{ source: 'accounting', status: 'available' }, { source: 'work', status: 'partial' }],
    };

    const autopsy = <React.Profiler id="autopsy" onRender={() => { commits += 1; }}>
        <UsageWorkAutopsy id="usage_session_value" testID="qa-work-autopsy" serverId={serverId}
            query={query} slice={slice} model={{ refresh: async () => {} }} coveragePresentation="elsewhere" />
    </React.Profiler>;
    const safeArea = {
        frame: { x: 0, y: 0, width: innerWidth, height: innerHeight },
        insets: { top: 0, bottom: 0, left: 0, right: 0 },
    };
    root.render(<InjectedAuthProvider credentials={null}>
        <SafeAreaProvider initialMetrics={safeArea}>{autopsy}</SafeAreaProvider>
    </InjectedAuthProvider>);
    return {
        readCommits: () => commits,
        publishOffscreen: (index: number) => publish({ ...selected, id: 'synthetic-autopsy-offscreen-' + index }),
        publishDisplayed: () => publish({ ...selected, metadataVersion: 2,
            metadata: { ...selected.metadata!, host: 'updated-replay-autopsy' } }),
    };
}

Object.assign(globalThis, { mountUsageWorkAutopsy });

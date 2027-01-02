import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const managedWorkflowRunsCalls = vi.hoisted(() => [] as Array<{ sessionId: string; enabled?: boolean; relation?: string }>);
const taskItemsCalls = vi.hoisted(() => [] as Array<{ sessionId?: string; enabled?: boolean; includeReportChildren?: boolean }>);

vi.mock('@/components/workflows/run/useContextManagedWorkflowRuns', () => ({
    useSessionManagedWorkflowRuns: (input: { sessionId: string; enabled?: boolean; relation?: string }) => {
        if (input.enabled !== false) {
            managedWorkflowRunsCalls.push({ sessionId: input.sessionId, enabled: input.enabled, relation: input.relation });
        }
        return { status: 'idle', runs: [] };
    },
}));

vi.mock('@/components/sessions/work/sessionWorkTaskItems', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/work/sessionWorkTaskItems')>();
    return {
        ...actual,
        usePresentedSessionTaskItems: (
            scope: Parameters<typeof actual.usePresentedSessionTaskItems>[0],
            sessionId: Parameters<typeof actual.usePresentedSessionTaskItems>[1],
            reportIds: Parameters<typeof actual.usePresentedSessionTaskItems>[2],
            enabled?: boolean,
            includeReportChildren?: boolean,
        ) => {
            if (enabled !== false && scope && sessionId) {
                taskItemsCalls.push({ sessionId, enabled, includeReportChildren });
            }
            return null;
        },
    };
});

installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});

const { createSessionFixture, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { seedPersistedHomeProfilesForTests } = await import('@/dev/testkit/fixtures/persistedHomeProfiles');
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { SessionWorkSourcesProvider, useSessionWorkSourcesOwner } = await import('./sessionWorkSources');
const { SessionHeaderTaskLinksProvider } = await import('@/components/sessions/shell/view/SessionHeaderTaskLinks');
import type { SessionWorkSources } from './sessionWorkSources';

const initialStorageState = storage.getInitialState();
const HOME_PROFILE: ServerProfile = {
    id: 'home-a',
    name: 'Home A',
    serverUrl: 'https://home-a.test',
    serverIdentityId: 'srv_home_a',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
};
const ACCOUNT_SCOPE = { serverId: 'srv_home_a', accountId: 'acct-a' } as const;
const IDLE_AGENT_ACTIVITY = Object.freeze({
    entries: Object.freeze([]),
    subagents: Object.freeze([]),
}) as unknown as Parameters<typeof useSessionWorkSourcesOwner>[0]['agentActivity'];

beforeEach(async () => {
    managedWorkflowRunsCalls.length = 0;
    taskItemsCalls.length = 0;
    storage.setState(initialStorageState, true);
    await seedPersistedHomeProfilesForTests({
        profiles: [HOME_PROFILE],
        activeServerId: HOME_PROFILE.id,
    });
});

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetServerProfilesRuntimeForTests();
    storage.setState(initialStorageState, true);
});

describe('closed Work panel remote demand gating (Piece 2 cost contract)', () => {
    it('issues 0 remote Work and Task-item reads while panel is closed (even with SessionHeaderTaskLinksProvider), keeps local child Sessions, and demands remotely on open', async () => {
        storage.setState({ profileScope: ACCOUNT_SCOPE });
        const lead = createSessionFixture({ id: 'lead-1', serverId: 'srv_home_a', active: true });
        const child = createSessionFixture({
            id: 'child-1',
            serverId: 'srv_home_a',
            active: false,
            manager: { sessionId: 'lead-1' },
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: Date.now(),
        });
        storage.setState({ sessions: { [lead.id]: lead, [child.id]: child } });
        storage.getState().applyServerScopedSessionListRows(
            'srv_home_a',
            [lead, child].map((s) => buildSessionListRenderableFromSession(s)),
            { source: 'ordinary', mode: 'replace' },
        );

        let latestWork: SessionWorkSources | null = null;
        function Harness(props: Readonly<{ demandRemoteSources: boolean }>) {
            const sources = useSessionWorkSourcesOwner({
                sessionId: 'lead-1',
                serverId: 'srv_home_a',
                accountScope: ACCOUNT_SCOPE,
                ownerMetadata: null,
                agentActivity: IDLE_AGENT_ACTIVITY,
                enabled: true,
                demandRemoteSources: props.demandRemoteSources,
            });
            latestWork = sources;
            return (
                <SessionWorkSourcesProvider value={sources}>
                    <SessionHeaderTaskLinksProvider taskSession={{ sessionId: 'lead-1', scope: ACCOUNT_SCOPE }}>
                        {null}
                    </SessionHeaderTaskLinksProvider>
                </SessionWorkSourcesProvider>
            );
        }

        const screen = await renderScreen(<Harness demandRemoteSources={false} />);
        expect(managedWorkflowRunsCalls).toHaveLength(0);
        expect(taskItemsCalls).toHaveLength(0);
        // Local child Sessions stay visible for the Work rail badge with 0 network reads.
        const capturedWork = latestWork as SessionWorkSources | null;
        expect(capturedWork?.projection.sessions).toHaveLength(1);
        expect(capturedWork?.projection.sessions[0]?.open).toEqual({ kind: 'session', sessionId: 'child-1' });

        // Opening the Work/Overview panel immediately demands remote Work workflow runs and task items.
        await act(async () => {
            screen.tree.update(<Harness demandRemoteSources={true} />);
        });
        expect(managedWorkflowRunsCalls.some((c) => c.sessionId === 'lead-1' && c.relation === 'work')).toBe(true);
        expect(taskItemsCalls.some((c) => c.sessionId === 'lead-1' && c.includeReportChildren === true)).toBe(true);
    });
});

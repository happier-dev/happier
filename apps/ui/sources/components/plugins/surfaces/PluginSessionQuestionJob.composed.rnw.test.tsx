// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PluginUiReadSessionResultV1Schema, PluginUiSessionStateV1Schema } from '@happier-dev/protocol/plugins/ui';
import { TriageLinkedSessionProjectionV1Schema } from '@happier-dev/triage-protocol/v1';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../../../../../packages/plugins/triage/src/internalTasks/identity';
import type { TaskList } from '../../../../../../packages/plugins/triage/src/internalTasks/source';
import { TriageLinkedSessions } from '../../../../../../packages/plugins/triage/src/ui/detail/linkedSessions';
import { TriageJobStory } from '../../../../../../packages/plugins/triage/src/ui/detail/job/useJobStory';
import { useTriageJob } from '../../../../../../packages/plugins/triage/src/ui/detail/job/useTriageJob';
import { useTriageTaskInventory } from '../../../../../../packages/plugins/triage/src/ui/detail/job/useTriageTaskInventory';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { createPluginSurfaceSessionHandlers } = await import('./pluginSurfaceSessionState');

it('projects open App questions into the job header and updates it when a question changes scope', async () => {
    await homes.reset();
    const serverId = await homes.addHome({ name: 'Shop', serverUrl: 'https://plugin-question-job.test',
        serverIdentityId: 'srv_plugin_question_job', accountId: 'nora', currentAccount: true });
    const scope = { serverId, accountId: 'nora' };
    const sessionId = 'shop';
    const now = Date.now();
    const ask = (taskId?: string) => ({
        tool: 'AskUserQuestion', kind: 'user_action', source: SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1, turnId: 'turn', createdAt: now,
        questionV1: { mode: 'continue', assumption: 'Keep going', type: 'decision', lasting: false },
        arguments: { ...(taskId === undefined ? {} : { task: { taskId, ownerAccountId: scope.accountId } }),
            questions: [{ id: 'answer', required: true, selection: 'single', question: 'Use this key?', options: [{ id: 'yes', label: 'Yes' }] }] },
    } as const);
    const publish = (requests: Record<string, ReturnType<typeof ask>>, active = true) => {
        const session = createSessionFixture({
            id: sessionId, serverId, active, activeAt: now, presence: active ? 'online' : now, thinking: active, thinkingAt: now, latestTurnStatus: active ? 'in_progress' : 'completed',
            metadata: { path: '/shop', host: 'shop' }, agentState: { requests }, access: createSessionAccessFixture('owner'),
        });
        storage.setState({ sessions: { [sessionId]: session }, sessionListRowsByServerId: { [serverId]: { [sessionId]: session } } });
    };
    publish({ payment: ask('payment') });
    const root = { id: 'job', title: 'Checkout', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } } as const;
    const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
        { ...root, group: true, savedLeadSessionId: sessionId },
        { ...root, id: 'phase', parentId: 'job', title: 'Fulfilment', group: true },
        ...['payment', 'basket', 'delivery'].map(id => ({
            ...root, id, parentId: id === 'delivery' ? 'phase' : 'job', state: 'started' as const, attemptBinding: { sessionId }, claimedAt: 2,
        })),
    ] };
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
    function Job() {
        const inventory = useTriageTaskInventory('job');
        const read = useTriageJob({ entryRef, inventory });
        return <TriageJobStory entryRef={entryRef} sourceInstanceId="internal" read={read} canEdit={false} onApplied={async () => {}}>
            {job => job?.top}
        </TriageJobStory>;
    }
    const surface = defineUiSurface(() => <Job />);
    let fixture: PluginUiTestkit | undefined;
    const host = createPluginSurfaceSessionHandlers({
        accountScope: scope,
        accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        isCurrent: () => true,
        deliver: event => { if (event.kind === 'invalidated') fixture?.invalidateSession(sessionId, event.digest); },
    });
    try {
        await act(async () => { fixture = await createPluginUiTestkit({
            identity: { instanceId: 'job', mountNonce: 'app-question-job' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: context => surface({ ...context, activity: { active: true } }),
            surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: {
                async readSession({ sessionId, ...options }) {
                    return PluginUiSessionStateV1Schema.parse(await host.readSession(sessionId, options));
                },
                async watchSession({ signal, ...payload }) {
                    const result = await host.handlers.watchSession({
                        version: 1, method: 'watchSession', requestId: 'job-question-watch',
                        surface: createPluginSurfaceContextFixture({ target: { kind: 'app' } }),
                        payload: { ...payload, subscriptionId: 'job-question-watch' },
                    }, { signal });
                    expect(result).toBeNull();
                },
                executeAction: async () => list,
            },
        }); });
        const header = () => document.querySelector('[data-testid="triage-job-top"]')?.textContent;
        expect(header()).toContain('1 needs you · 2 working');
        await act(async () => { publish({ payment: ask('payment'), basket: ask('basket') }); });
        expect(header()).toContain('2 need you · 1 working');
        await act(async () => { publish({ phase: ask('phase') }); });
        expect(header()).toContain('1 needs you · 3 working');
        await act(async () => { publish({ payment: ask('payment'), unnamed: ask() }); });
        expect(header()).toContain('3 need you');
        await act(async () => { publish({ payment: ask('payment') }, false); });
        expect(header()).toContain('1 needs you');
    } finally {
        await act(async () => { await fixture?.dispose(); });
        host.dispose();
    }
});

it('updates the mounted Triage card when its already-read link gains a Session in the App store', async () => {
    await homes.reset();
    const accountId = 'nora';
    const serverId = await homes.addHome({ name: 'New linked worker', serverUrl: 'https://plugin-linked-worker.test',
        accountId, currentAccount: true });
    const scope = { serverId, accountId };
    const sessionId = 'new-linked-worker';
    const links = [TriageLinkedSessionProjectionV1Schema.parse({ sessionId })];
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { status: 503, body: { error: 'server_unavailable' } });
    const surface = defineUiSurface(() => <TriageLinkedSessions sessions={links} hasMore={false} />);
    let fixture: PluginUiTestkit | undefined;
    const host = createPluginSurfaceSessionHandlers({
        accountScope: scope,
        accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        isCurrent: () => true,
        deliver: event => { if (event.kind === 'invalidated') fixture?.invalidateSession(sessionId, event.digest); },
    });
    try {
        await act(async () => { fixture = await createPluginUiTestkit({
            identity: { instanceId: 'linked-worker', mountNonce: 'app-linked-worker' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: context => surface({ ...context, activity: { active: true } }),
            surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            handlers: {
                async readSession({ sessionId, ...options }) {
                    return PluginUiReadSessionResultV1Schema.parse(await host.readSession(sessionId, options));
                },
                async watchSession({ signal, ...payload }) {
                    const result = await host.handlers.watchSession({
                        version: 1, method: 'watchSession', requestId: 'linked-worker-watch',
                        surface: createPluginSurfaceContextFixture({ target: { kind: 'app' } }),
                        payload: { ...payload, subscriptionId: 'linked-worker-watch' },
                    }, { signal });
                    expect(result).toBeNull();
                },
            },
        }); });
        const card = () => document.querySelector(`[data-testid="triage-session-card-${sessionId}"]`)?.textContent;
        await vi.waitFor(() => expect(card()).toMatch(/unavailable/i));
        const title = 'Fix the checkout';
        await act(async () => {
            storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId,
                metadata: { path: '/shop', host: 'shop', name: title }, access: createSessionAccessFixture('owner') })]);
        });
        await vi.waitFor(() => expect(card()).toContain(title));
    } finally {
        await act(async () => { await fixture?.dispose(); });
        host.dispose();
    }
});

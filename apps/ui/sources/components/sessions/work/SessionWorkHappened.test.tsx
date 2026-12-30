import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

import type { SessionWorkSources } from './sessionWorkSources';
import type { WorkPiece } from './workPieces';

const boundary = vi.hoisted(() => ({ execute: vi.fn(), push: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: boundary.push } }).module);
// The call that leaves for the Home, where the Task owner answers.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => boundary.execute,
}));

await initializeArtifactInventoryDemandHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
const { projectWork } = await import('./workProjection');
const { SessionWorkHappenedActions, SessionWorkHappenedCard, isSessionWorkHappenedResource } = await import('./SessionWorkHappened');

let fixture: Awaited<ReturnType<typeof createArtifactInventoryDemandHarness>>;
let serverId = '';
beforeEach(async () => {
    fixture = await createArtifactInventoryDemandHarness();
    serverId = storage.getState().settingsScope!.serverId;
    boundary.push.mockReset();
    boundary.execute.mockReset().mockResolvedValue({ ok: false, errorCode: 'unavailable', error: 'unavailable' });
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

const piece = (taskId: string, group: WorkPiece['group'] = 'done'): WorkPiece => ({ kind: 'piece', key: taskId, title: taskId, group,
    ref: { kind: 'task', ownerAccountId: 'nora', taskId }, workerKeys: [], phase: null, picture: null });

function work(pieces: readonly WorkPiece[], leadBucket = 'finished'): SessionWorkSources {
    const projection = projectWork({ sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: [], describeAgentStatus: entry => entry.status, describeProgress: () => '' });
    return { sessionId: 'lead', serverId, projection: { ...projection, pieces }, leadStatus: { bucket: leadBucket }, agentActivity: { subagents: [] },
        operationBinding: { scope: { serverId, accountId: 'nora' }, isCurrent: () => true } } as unknown as SessionWorkSources;
}

describe('the way to what happened', () => {
    let tabs: readonly { resource: unknown }[] = [];
    function OpenTabs() {
        tabs = useAppPaneScope(createSessionPaneScopeId('lead', serverId)).scopeState?.details.tabs ?? [];
        return null;
    }
    async function card(sources: SessionWorkSources, goal?: string) {
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId, metadata: { path: '/work', host: 'runner', ...(goal ? { sessionWorkStateV1: {
            v: 1, backendId: 'claude', updatedAt: 1, items: [{ id: 'goal', kind: 'goal', origin: 'vendor', status: goal, title: 'Gift cards', updatedAt: 1 }] } } : {}) } as never }) } });
        const screen = await renderScreen(<AppPaneProvider><SessionWorkSourcesProvider value={sources}><SessionWorkHappenedCard sessionId="lead" serverId={serverId} /><OpenTabs /></SessionWorkSourcesProvider></AppPaneProvider>);
        return { screen, shown: screen.findHostByTestId('session-work-happened') !== null };
    }

    it('stands under the chat once every piece of a job is done, and opens its page', async () => {
        const { screen, shown } = await card(work([piece('a'), piece('b')]));
        expect(shown).toBe(true);
        await screen.pressByTestIdAsync('session-work-happened');
        expect(tabs.some(tab => isSessionWorkHappenedResource(tab.resource) && tab.resource.sessionId === 'lead')).toBe(true);
    });

    it('waits while a piece, the lead or the goal is still open, and for one piece alone', async () => {
        expect((await card(work([piece('a'), piece('b', 'working')]))).shown).toBe(false);
        expect((await card(work([piece('a'), piece('b')], 'working'))).shown).toBe(false);
        expect((await card(work([piece('a')]))).shown).toBe(false);
        expect((await card(work([piece('a'), piece('b')]), 'active')).shown).toBe(false);
        expect((await card(work([piece('a'), piece('b')]), 'complete')).shown).toBe(true);
    });
});

describe('what to do with a finished job', () => {
    const id = (index: number) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
    const document = (index: number) => createPlainArtifactHttpFixture({
        id: id(index), rawHeader: { kind: 'markdown', title: `Doc ${index}`, returned: { v: 1, at: index, by: { kind: 'session', id: 'lead' } } satisfies ArtifactReturnedV1 },
        title: `Doc ${index}`, isDecrypted: true, headerVersion: 1, bodyVersion: 3, seq: index, createdAt: index, updatedAt: index,
    }, fixture.accountId);
    const task = (taskId: string, environmentId: string | null, outcome?: string) => ({ id: taskId, title: taskId, done: true, state: 'completed', createdAt: 1, updatedAt: 1,
        ...(environmentId ? { handoff: { kind: 'mark_completed_on_merge', taskId, prRef: { url: 'https://forge.test/shop/pull/1' }, attempt: { sessionId: 'lead' },
            deployTo: { environmentId, projectSourceId: 'shop' }, ...(outcome ? { deploymentId: 'd1', deploymentOutcome: outcome } : {}) } } : {}) });
    async function actions(results: number, tasks: readonly unknown[] = []) {
        fixture.inventory = Array.from({ length: results }, (_, index) => document(index + 1));
        boundary.execute.mockResolvedValue({ ok: true, result: { status: 'ok', scope: { serverId, accountId: 'nora' }, todos: tasks, undoneOrder: [], completedOrder: [] } });
        const screen = await renderScreen(<SessionWorkHappenedActions sessionId="lead" serverId={serverId} sources={work([piece('a'), piece('b')])} />);
        await fixture.settleInventory();
        await act(async () => {});
        return screen;
    }

    it('looks at the one result in the version that came back, at the list of several, and at nothing without one', async () => {
        const one = await actions(1);
        await one.pressByTestIdAsync('session-work-happened-look');
        expect(boundary.push).toHaveBeenLastCalledWith(expect.stringContaining(`/artifacts/${id(1)}?`));
        expect(boundary.push.mock.lastCall![0]).toContain('bodyVersion=1');
        await one.unmount();
        const several = await actions(2);
        await several.pressByTestIdAsync('session-work-happened-look');
        expect(boundary.push.mock.lastCall![0]).toMatch(/^\/projects\/results\?sessionId=lead/);
        await several.unmount();
        expect((await actions(0)).findHostByTestId('session-work-happened-look')).toBeNull();
    });

    it('goes online only where all its Tasks point, and says so once it is there', async () => {
        const target = await actions(0, [task('a', 'production'), task('b', null)]);
        await target.pressByTestIdAsync('session-work-happened-deploy');
        expect(boundary.push.mock.lastCall![0]).toMatch(/^\/deployments\/shop\?.*deploymentEnvironment=production/);
        await target.unmount();
        const two = await actions(0, [task('a', 'production'), task('b', 'preview')]);
        expect(two.findHostByTestId('session-work-happened-deploy')).toBeNull();
        await two.unmount();
        const online = await actions(0, [task('a', 'production', 'clean')]);
        expect(online.findHostByTestId('session-work-happened-deploy')).toBeNull();
        expect(online.findHostByTestId('session-work-happened-online')).not.toBeNull();
    });
});

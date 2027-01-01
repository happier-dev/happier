import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

import { ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { deriveAgentActivityEntries, toLocalAgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';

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
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
const { SessionWorkTimelineContent } = await import('./SessionWorkTimeline');
const { projectWork } = await import('./workProjection');
const { useSessionWorkHappenedActions, SessionWorkHappenedCard, isSessionWorkHappenedResource } = await import('./SessionWorkHappened');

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
        id: id(index), rawHeader: { kind: 'markdown', title: `Doc ${index}` }, provenance: { returned: { v: 1, at: index, by: { kind: 'session', id: 'lead' } } satisfies ArtifactReturnedV1 },
        title: `Doc ${index}`, isDecrypted: true, headerVersion: 1, bodyVersion: 3, seq: index, createdAt: index, updatedAt: index,
    }, fixture.accountId);
    const task = (taskId: string, environmentId: string | null, outcome?: string) => ({ id: taskId, title: taskId, done: true, state: 'completed', createdAt: 1, updatedAt: 1,
        ...(environmentId ? { handoff: { kind: 'mark_completed_on_merge', taskId, prRef: { url: 'https://forge.test/shop/pull/1' }, attempt: { sessionId: 'lead' },
            deployTo: { environmentId, projectSourceId: 'shop' }, ...(outcome ? { deploymentId: 'd1', deploymentOutcome: outcome } : {}) } } : {}) });
    let shown: React.ReactNode;
    let sources: SessionWorkSources;
    function Actions() {
        shown = useSessionWorkHappenedActions({ sessionId: 'lead', serverId, sources });
        return shown;
    }
    async function actions(results: number, tasks: readonly unknown[] = []) {
        fixture.inventory = Array.from({ length: results }, (_, index) => document(index + 1));
        boundary.execute.mockResolvedValue({ ok: true, result: { status: 'ok', scope: { serverId, accountId: 'nora' }, todos: tasks, undoneOrder: [], completedOrder: [] } });
        sources = work([piece('a'), piece('b')]);
        const screen = await renderScreen(<Actions />);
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
        await actions(0);
        // A header draws a menu for whatever it is given, also when that shows nothing.
        expect(shown).toBeUndefined();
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

it('says You wrote where nobody else takes part, and a person where somebody else could have', async () => {
    const names = ['page', 'email'];
    const history: SessionWorkTimelineHistory = { kind: 'ready', pages: [{ nextCursor: null, exchanges: [],
        personInputs: names.map((sessionId, at) => ({ locator: { sessionId, messageId: sessionId, seq: 1 }, at: 20 + at })),
        members: ['lead', ...names].map((sessionId, at) => ({ sessionId, starterSessionId: at ? 'lead' : null, startedAt: at, endedAt: null, turns: [], models: [] })) }] };
    storage.setState({ sessions: {
        page: createSessionFixture({ id: 'page', serverId, hasOtherNamedCollaborator: false }),
        email: createSessionFixture({ id: 'email', serverId, hasOtherNamedCollaborator: true }),
    } });
    const screen = await renderScreen(<SessionWorkTimelineContent serverId={serverId} onRetry={() => {}} live size="page" projection={work([]).projection}
        lead={{ key: 'session:lead', title: 'Gift cards', agentId: 'claude', startedAtMs: 0 }} onOpenItem={() => {}} history={history} />);
    await act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 600 } } }));
    const said = (id: string) => screen.findByTestId(`session-work-timeline-row:event:person:${id}`)?.props.accessibilityLabel;
    expect(said('page')).toContain('You wrote to');
    expect(said('email')).toContain('A person wrote to');
});

it('names Timeline members that left the current Work roster after handover', async () => {
    const leadId = '77e30d33-0f75-4e76-b3bc-70bae6381386';
    const ids = ['c7cee5a3-ad76-4888-87d6-71d58eb76c9b', '3249b6ed-58d2-431a-ad57-fdd58801b5ec'];
    const names = ['Page', 'Checkout'];
    const history: SessionWorkTimelineHistory = {
        kind: 'ready', pages: [{ nextCursor: null, exchanges: [], personInputs: [],
            members: [leadId, ...ids].map((sessionId, index) => ({
                sessionId, starterSessionId: index ? leadId : null,
                startedAt: index * 10_000, endedAt: null, turns: [], models: [],
            })),
        }],
    };
    storage.setState({ sessions: Object.fromEntries(ids.map((id, index) => [id, createSessionFixture({
        id, serverId, metadata: { summary: { text: names[index]!, updatedAt: 1 }, path: '/shop', host: 'runner' },
    })])) });
    const screen = await renderScreen(<SessionWorkTimelineContent serverId={serverId} onRetry={() => {}} live
        size="page" projection={work([]).projection} history={history} onOpenItem={() => {}}
        lead={{ key: `session:${leadId}`, title: 'Gift vouchers', agentId: null, startedAtMs: 0 }} />);
    await act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 600 } },
    }));
    for (const [index, id] of ids.entries()) {
        expect(screen.findByTestId(`session-work-timeline-row:start:session:${id}`)?.props.accessibilityLabel).toContain(names[index]);
        expect(screen.findByTestId(`session-work-timeline-follow:session:${id}`)?.props.accessibilityLabel).toBe(names[index]);
    }
    expect(screen.getTextContent()).not.toContain('Untitled session');
});

it('names the Session that actually received a Run after handover', async () => {
    const { runs: [returned] } = answerReader(ExecutionRunListResponseSchema).parse({ runs: [{
        runId: "run_ba8a23b2-c08e-43de-9541-7386ce1a4f76",
        resultRecipientSessionId: "ff20f30a-5ea8-4988-9b24-9ef19af49f8c",
        resultOutstanding: false,
        resultReturnedAt: 1798802226086,
        callId: "subagent_run_e9ed8320-b232-4566-80b9-5b2ad231d0f7",
        sidechainId: "subagent_run_e9ed8320-b232-4566-80b9-5b2ad231d0f7",
        intent: "delegate",
        backendTarget: {"kind": "configuredAcpBackend", "backendId": "aaw-walk3"},
        display: {"title": "Check gift voucher prices"},
        launchOrigin: {"kind": "session", "sessionId": "77e30d33-0f75-4e76-b3bc-70bae6381386"},
        permissionMode: "read_only",
        retentionPolicy: "resumable",
        runClass: "bounded",
        ioMode: "request_response",
        status: "succeeded",
        startedAtMs: 1798800379517,
        finishedAtMs: 1798802225676,
    }] });
    const leadId = '77e30d33-0f75-4e76-b3bc-70bae6381386';
    const recipientId = returned!.resultRecipientSessionId!;
    storage.setState({ sessions: {
        [recipientId]: createSessionFixture({ id: recipientId, serverId, metadata: {
            path: '/shop', host: 'runner', summary: { text: 'Postcard stock handoff', updatedAt: 1798802226086 },
        } }),
    } });
    const subagents = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: [returned!] });
    const { entries } = deriveAgentActivityEntries({
        headline: null, local: subagents.map(subagent => toLocalAgentActivityEntry({ subagent })),
    });
    const projection = projectWork({
        sessionId: leadId, reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: entries, describeAgentStatus: entry => entry.status, describeProgress: () => '',
        readExecutionRunResult: id => subagents.find(subagent => subagent.id === id)?.runRef,
    });
    const history: SessionWorkTimelineHistory = { kind: 'ready', pages: [{
        nextCursor: null, exchanges: [], personInputs: [], members: [],
    }] };
    const screen = await renderScreen(<SessionWorkTimelineContent serverId={serverId} onRetry={() => {}} live={false}
        size="page" projection={projection} lead={{ key: `session:${leadId}`, title: 'Gift vouchers', agentId: null, startedAtMs: null }}
        onOpenItem={() => {}} history={history} />);
    await act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 600 } } }));
    const row = screen.findByTestId(`session-work-timeline-row:end:agent:execution_run:${returned!.runId}`);
    expect(row?.props.accessibilityLabel).toContain('Check gift voucher prices came back to Postcard stock handoff');
});

it('names the handed-over Workflow Run from its own metadata and the recipient from its Session', async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Timeline Account');
    const leadId = '22ccd81d-d313-4334-9181-dac2bc45c03e';
    const recipientId = 'ff20f30a-5ea8-4988-9b24-9ef19af49f8c';
    const runId = '72ba3009-50f1-4a67-9e17-18f4a24af52a';
    const title = 'Return the green postcard proof';
    const recipientTitle = 'Postcard stock handoff';
    storage.setState({ sessions: {
        [recipientId]: createSessionFixture({ id: recipientId, serverId, metadata: {
            path: '/shop', host: 'runner', summary: { text: recipientTitle, updatedAt: 1 },
        } }),
    } });
    const answer = { ok: true, result: {
        runs: [createWorkflowRunSummaryFixture({
            id: runId, ownerAccountId: lifetime.scope.accountId, origin: { kind: 'direct', originSessionId: leadId },
            state: 'succeeded', resultRecipientSessionId: recipientId, resultOutstanding: false,
        })],
        metadataByRunId: { [runId]: { kind: 'available', value: { title } } },
    } };
    const exactRead = createDeferred<typeof answer>();
    boundary.execute.mockImplementation((action, input) => action === 'workflow.run.list' && input.runIds?.includes(runId)
        ? exactRead.promise : Promise.resolve({ ok: false, errorCode: 'unavailable', error: 'unavailable' }));
    const history: SessionWorkTimelineHistory = { kind: 'ready', pages: [{
        nextCursor: null, exchanges: [], personInputs: [], members: [],
        workflowReturns: [{ runId, starterSessionId: leadId, recipientSessionId: recipientId, startedAt: 2, observedAt: 3 }],
    }] };
    const screen = await renderScreen(<SessionWorkTimelineContent lifetime={lifetime} serverId={serverId} onRetry={() => {}} live={false}
        size="page" projection={work([]).projection} lead={{ key: `session:${leadId}`, title: 'Postcard delivery desk', agentId: null, startedAtMs: 1 }}
        onOpenItem={() => {}} history={history} />);
    try {
        await act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({
            nativeEvent: { layout: { x: 0, y: 0, width: 1440, height: 600 } },
        }));
        const readLabel = () => screen.findByTestId(`session-work-timeline-row:end:run:${runId}`)?.props.accessibilityLabel;
        expect(readLabel()).toContain(`Untitled run came back to ${recipientTitle}`);
        await act(async () => exactRead.resolve(answer));
        await vi.waitFor(() => expect(readLabel()).toContain(`${title} came back to ${recipientTitle}`));
    } finally {
        exactRead.resolve(answer);
        await screen.unmount();
    }
});

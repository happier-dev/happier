import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { morningDigest } from '@happier-dev/protocol/workflows/builtins/morningDigest';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { createMorningBriefFixture } from '@/components/dev/workflows/morningBriefFixture';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

type Call = Readonly<{ actionId: string; input: Record<string, unknown> }>;
/** The Home behind the Workflow Actions. */
const home = vi.hoisted(() => ({ calls: [] as Call[], answer: (_call: Call): unknown => { throw new Error('unanswered'); } }));
const routerPush = vi.hoisted(() => vi.fn());

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
vi.mock('@/sync/domains/workflows/callWorkflowAction', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/domains/workflows/callWorkflowAction')>()),
    callWorkflowAction: async (args: Readonly<{ actionId: string; input: Record<string, unknown>; parseResult: (value: unknown) => unknown }>) => {
        const call = { actionId: args.actionId, input: args.input };
        home.calls.push(call);
        // One opened Run is given as its reader returns it; every other answer passes the Action's own reader.
        return args.actionId === 'workflow.run.get' ? home.answer(call) : args.parseResult(home.answer(call));
    },
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/syncEngine');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { Modal, ModalProvider } = await import('@/modal');
const { showMorningBriefSheet } = await import('./MorningBriefSheet');
const { MorningBriefView } = await import('./MorningBriefView');
const { writeMorningBriefText } = await import('./MorningBriefSendSheet');
const { HomeMorningBrief } = await import('@/components/hub/HomeMorningBrief');
const { presentReadyHome } = await import('@/components/hub/homeArrival');
const { WorkflowRunMorningBrief } = await import('./WorkflowRunMorningBrief');
const { findMorningBrief, isMorningBriefToday, listMorningBriefNews, listQuietLeads } = await import('./morningBrief');

const HOME_ID = 'srv_shop';
const TRIGGER = '3b1c54b8-7f3c-4a5e-9d0e-6f0a1c2b3d4e';
const AT = Date.UTC(2040, 0, 5, 8);
let serverId = '';
let previousState = getStorage().getState();
let sets: WorkflowTriggerSetV1[] = [];
const writes = () => home.calls.filter(call => /^workflow\.trigger\.(add|update|remove)$/.test(call.actionId));

/** A Session as a saved Workflow names it: with the Home's own identity, not this device's name for that Home. */
const address = (sessionId: string) => ({ serverId: HOME_ID, sessionId });
function savedBrief(over: Readonly<{ id?: string; enabled?: boolean; leads?: readonly string[] }> = {}): WorkflowTriggerSetV1 {
    return WorkflowTriggerSetV1Schema.parse({ automationId: over.id ?? 'my-brief', revision: 4, enabled: true, health: 'available', scopeSessionId: null,
        target: { kind: 'inline', definition: morningDigest }, project: { machineId: 'desk-computer', directory: '~' },
        context: { executionTarget: { kind: 'detached_run' }, inputs: { leads: (over.leads ?? ['checkout', 'archived']).map(address) } },
        triggers: [{ id: TRIGGER, kind: 'schedule', enabled: over.enabled ?? true, revision: 1, nextRunAt: AT, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
            schedule: { kind: 'cron', scheduleExpr: '30 7 * * *', everyMs: null, timezone: 'Europe/Zurich' } }] });
}
/** One ended Run opened: what the lead "checkout" said for itself. */
const openedBrief = (run: unknown, definition: unknown = morningDigest) => ({ run, definition, authoredDefinition: definition, checkpoint: { rootRecordId: 'root' }, acceptedContext: { inputs: { leads: [address('checkout')] }, morningDigestSpan: { kind: 'first', periodMs: 86_400_000 } },
    result: [{ index: 0, results: { recap: { view: 'recap', sessionId: 'checkout', status: 'ready', recap: { source: 'synopsis', text: 'Rounding is finished', atMs: AT } } } }] }) as never;
const lead = (id: string, name: string, over: Record<string, unknown> = {}) => createSessionFixture({ id, serverId, metadata: { path: '/shop', host: 'laptop', name, machineId: `${id}-computer` } as never, ...over });

beforeEach(async () => {
    previousState = getStorage().getState();
    await homes.reset();
    serverId = await homes.addHome({ name: 'Shop', serverUrl: `https://brief-${crypto.randomUUID()}.test`, accountId: 'nora', serverIdentityId: HOME_ID, currentAccount: true });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    homes.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    homes.answer(serverId, 'POST /v3/automations/query', { status: 200, body: { status: 'ready', nextRunAt: AT } });
    setRuntimeFetch(homes.request);
    getStorage().setState({ profileScope: { serverId, accountId: 'nora' }, settingsScope: { serverId, accountId: 'nora' },
        sessions: { checkout: lead('checkout', 'Checkout rounding'), traffic: lead('traffic', 'Monthly traffic') } });
    home.calls = [];
    sets = [];
    routerPush.mockClear();
    home.answer = ({ actionId }) => {
        if (actionId === 'workflow.trigger.list') return { sets };
        if (actionId === 'workflow.trigger.add' || actionId === 'workflow.trigger.update') return { set: savedBrief() };
        throw new Error(`no answer for ${actionId}`);
    };
});
afterEach(async () => {
    Modal.hideAll();
    await standardCleanup();
    resetRuntimeFetch();
    await homes.reset();
    getStorage().setState(previousState);
});

async function openSheet() {
    const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
    await act(async () => { showMorningBriefSheet(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('morning-brief.save')).toBeTruthy());
    return screen;
}

describe('Which leads?', () => {
    it('can not be turned on before a lead is chosen, and saves nothing', async () => {
        const screen = await openSheet();
        expect(screen.findByTestId('morning-brief.save')!.props.disabled).toBe(true);
        expect(screen.findByTestId('morning-brief.choose')).toBeTruthy();
        expect(writes()).toEqual([]);
    });

    it('changes the saved brief with the leads left, its own computer and time, and never adds a second one', async () => {
        sets = [savedBrief({ leads: ['checkout', 'traffic'] })];
        const screen = await openSheet();
        await waitForHomeGovernance(() => expect(screen.findByTestId('morning-brief.lead.traffic.remove')).toBeTruthy());
        await screen.pressByTestIdAsync('morning-brief.lead.traffic.remove');
        await waitForHomeGovernance(() => expect(screen.findByTestId('morning-brief.save')!.props.disabled).toBeFalsy());
        await screen.pressByTestIdAsync('morning-brief.save');
        expect(writes()).toMatchObject([{ actionId: 'workflow.trigger.update', input: { automationId: 'my-brief', triggerId: TRIGGER, expectedRevision: 4,
            patch: { enabled: true, inputs: { leads: [address('checkout')] }, project: { machineId: 'desk-computer' }, trigger: { schedule: { scheduleExpr: '30 7 * * *', timezone: 'Europe/Zurich' } } } } }]);
    });

    it('is turned off as the ordinary schedule it is', async () => {
        sets = [savedBrief()];
        const screen = await openSheet();
        await waitForHomeGovernance(() => expect(screen.findByTestId('morning-brief.turn-off')).toBeTruthy());
        await screen.pressByTestIdAsync('morning-brief.turn-off');
        expect(writes()).toMatchObject([{ actionId: 'workflow.trigger.update', input: { triggerId: TRIGGER, patch: { enabled: false } } }]);
    });

    it('is the brief that is on when an older one is off', () => {
        expect(findMorningBrief([savedBrief({ id: 'older', enabled: false }), savedBrief({ id: 'newer' })])?.set.automationId).toBe('newer');
        expect(findMorningBrief([])).toBeNull();
    });
});

describe('Morning brief', () => {
    const show = (over = {}) => renderScreen(<MorningBriefView testID="brief" serverId={serverId} now={AT} brief={createMorningBriefFixture(AT, over)} onSend={() => {}} />);

    it('leads to the exact Session and to the version of a document the brief is about', async () => {
        const screen = await show();
        await screen.pressByTestIdAsync('brief.needs.which-file.answer');
        expect(routerPush.mock.lastCall![0]).toContain('traffic');
        await screen.pressByTestIdAsync('brief.result:traffic-notes:3');
        expect(routerPush.mock.lastCall![0]).toMatch(/traffic-notes.*bodyVersion=3/);
    });

    it('doesn’t ask again for what was answered since', async () => {
        getStorage().setState({ sessions: { traffic: lead('traffic', 'Monthly traffic', { agentState: { controlledByUser: false, requests: {},
            completedRequests: { 'which-file': { tool: 'AskUserQuestion', arguments: {}, createdAt: AT - 9, completedAt: AT - 1, status: 'approved' } } } }) } });
        const screen = await show();
        expect(screen.findByTestId('brief.needs.which-file')).toBeTruthy();
        expect(screen.findByTestId('brief.needs.which-file.answer')).toBeNull();
    });

    it('says something is left out, whose on demand, and never calls that lead quiet', async () => {
        const screen = await show();
        expect(screen.findByTestId('brief.left-out.release')).toBeNull();
        await screen.pressByTestIdAsync('brief.left-out.which');
        expect(screen.findByTestId('brief.left-out.release')).toBeTruthy();
        expect(listQuietLeads(createMorningBriefFixture(AT)).map(source => source.sessionId)).toEqual(['desk']);
    });

    it('tells what is new from the newest back, whatever kind it is', () => {
        const brief = createMorningBriefFixture(AT);
        const [recap, merged] = brief.changes;
        const changes = [{ ...merged!, at: null }, recap!];
        expect(listMorningBriefNews({ ...brief, changes }).map(news => news.kind)).toEqual(['lead', 'result', 'decision']);
    });

    it('writes the same things as plain words for a copy', () => {
        const text = writeMorningBriefText(createMorningBriefFixture(AT), AT);
        for (const words of ['Which traffic file', '24 of 24 currency cases', 'Merge the rounding fix', 'What changed in November']) expect(text).toContain(words);
    });

    it('is itself on Home on its own day only', () => {
        const nine = new Date(2040, 0, 5, 9).getTime();
        expect(isMorningBriefToday({ at: nine }, new Date(2040, 0, 5, 23, 59).getTime())).toBe(true);
        expect(isMorningBriefToday({ at: nine }, new Date(2040, 0, 6, 0, 1).getTime())).toBe(false);
    });

    it('is on Home from the newest finished Run of the schedule that is on, and opens that Run', async () => {
        sets = [savedBrief()];
        const at = new Date().toISOString();
        const run = (id: string, over = {}) => createWorkflowRunSummaryFixture({ id, visibleTeamId: null, createdAt: at, ...over });
        const running = run('later-run'), made = run('brief-run', { state: 'succeeded' });
        home.answer = ({ actionId, input }) => {
            if (actionId === 'workflow.trigger.list') return { sets };
            if (actionId === 'workflow.run.list') return { runs: [running, made], metadataByRunId: {} };
            if (actionId === 'workflow.run.get' && input.runId === made.id) return openedBrief(made);
            if (actionId === 'workflow.run.invocations.list') return { invocations: [], invocationDetails: [], nextCursor: null };
            throw new Error(`no answer for ${actionId}`);
        };
        getStorage().setState({ automations: { 'my-brief': {} as never } });
        // Home stands before it reads the brief.
        const leaveHome = presentReadyHome();
        const screen = await renderScreen(<HomeMorningBrief />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home.brief.lead:checkout')).toBeTruthy());
        await screen.pressByTestIdAsync('home.brief.open');
        expect(routerPush.mock.lastCall![0]).toContain('brief-run');
        leaveHome();
    });

    it('stands on the Run that made it, read whole over several pages, and on no other Run', async () => {
        const run = createWorkflowRunSummaryFixture({ id: 'brief-run', state: 'succeeded', visibleTeamId: null });
        home.answer = ({ actionId, input }) => {
            if (actionId !== 'workflow.run.invocations.list') throw new Error(`no answer for ${actionId}`);
            return { invocations: [], invocationDetails: [], nextCursor: input.cursor ? null : 'second' };
        };
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const screen = await renderScreen(<>
            <WorkflowRunMorningBrief testID="made" opened={openedBrief(run)} lifetime={lifetime} />
            <WorkflowRunMorningBrief testID="other" opened={openedBrief(run, { ...morningDigest, blocks: [], finalOutput: undefined })} lifetime={lifetime} />
        </>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('made.lead:checkout')).toBeTruthy());
        expect(screen.findByTestId('other.line')).toBeNull();
        expect(home.calls.map(call => call.input.cursor)).toEqual([undefined, 'second']);
    });
});

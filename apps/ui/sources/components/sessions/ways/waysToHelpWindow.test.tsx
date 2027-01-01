import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSessionWorkSuggestionTargetV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

type Call = Readonly<{ actionId: string; input: Record<string, unknown>; sessionId?: string }>;
/** The Home behind the Workflow Actions, and the plugin that keeps the person's Sentry sources. */
const home = vi.hoisted(() => ({ calls: [] as Call[], sources: [] as unknown[], answer: (_call: Call): unknown => { throw new Error('unanswered'); } }));

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/sync/domains/workflows/callWorkflowAction', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/domains/workflows/callWorkflowAction')>()),
    callWorkflowAction: async (args: Readonly<{ actionId: string; input: Record<string, unknown>; context?: Readonly<{ defaultSessionId?: string }>; parseResult: (value: unknown) => unknown }>) => {
        const call = { actionId: args.actionId, input: args.input, sessionId: args.context?.defaultSessionId };
        home.calls.push(call);
        return args.parseResult(home.answer(call));
    },
}));
vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({ scopedHomeActionExecutor: () => async (_actionId: string, input: unknown) => {
    home.calls.push({ actionId: 'sources', input: input as Record<string, unknown> });
    return { ok: true, result: { kind: 'read', instances: home.sources, status: 'complete' } };
} }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/syncEngine');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { Modal, ModalProvider } = await import('@/modal');
const { showWaysToHelpSheet } = await import('./WaysToHelpSheet');
const { t } = await import('@/text');

const HOME_ID = 'srv_shop';
const SESSION = 'shop-session';
const TRIGGER = '3b1c54b8-7f3c-4a5e-9d0e-6f0a1c2b3d4e';
function sentrySource(id: string, label: string) {
    const configured = { v: 1, instance: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, sourceInstanceId: id },
        binding: { purpose: 'sentry-account-use', account: { service: { pluginId: 'happier.sentry', localId: 'sentry-account' }, accountId: `account-${id}` } },
        localInstanceKey: `https://sentry.test\u001F${id}`, locator: { v: 1, displayLabel: label }, configuration: { v: 1, token: id } };
    return { v: 1, lifecycle: 'active', configured, sourceRead: { v: 1, instance: configured, page: { kind: 'initial', limit: 100 } } };
}
const SHOP = sentrySource('2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05', 'Shop');
const OFFICE = sentrySource('2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e04', 'Office');
const placeOf = (source: typeof SHOP) => `ways-to-help.place.${source.configured.instance.sourceInstanceId}`;
const SCAN = 'happier.sentry/actions/sentry/scan-issues';
const scanStep = (source: typeof SHOP, ownerAccountId = 'nora') => ({ actionId: SCAN, input: source.sourceRead, connectedAccount: { account: source.configured.binding.account, ownerAccountId } });
const item = (id: string, title: string, status: string) => ({ id, kind: 'task', title, status, updatedAt: 40, origin: 'vendor' });

let serverId = '';
let previousState = getStorage().getState();
let runState: Partial<WorkflowRunSummaryV1> = {};
let runResult: unknown;
/** What the Home keeps of the looks that repeat, and who owns the Sentry account it would read. */
let sets: WorkflowTriggerSetV1[] = [];
let reviewed: unknown;
const starts = () => home.calls.filter(call => call.actionId === 'workflow.run.start');
const reads = () => home.calls.filter(call => call.actionId.startsWith('workflow.run.'));

const nativeRead = { actionId: 'session.work_state.get', input: { sessionId: SESSION }, connectedAccount: null };
/** The stored weekly look of this conversation, as the Home answers it. */
const savedTarget = buildSessionWorkSuggestionTargetV1({ sessions: [{ sessionId: SESSION, itemId: 'photos' }], sources: [] });

function savedLook(trigger: Readonly<{ enabled?: boolean }> = {}): WorkflowTriggerSetV1 {
    return WorkflowTriggerSetV1Schema.parse({ automationId: 'weekly-look', revision: 3, enabled: true, health: 'available', scopeSessionId: SESSION,
        target: { kind: 'inline', definition: savedTarget.definition }, context: { executionTarget: { kind: 'session' }, inputs: savedTarget.inputs },
        triggers: [{ id: TRIGGER, kind: 'schedule', enabled: trigger.enabled ?? true, revision: 1, nextRunAt: Date.UTC(2040, 0, 5, 8), createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
            schedule: { kind: 'cron', scheduleExpr: '0 8 * * 4', everyMs: null, timezone: 'Europe/Zurich' } }] });
}
const writes = () => home.calls.filter(call => /^workflow\.trigger\.(add|update|remove)$/.test(call.actionId));

async function openWindow(schedule?: true) {
    const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
    await act(async () => { showWaysToHelpSheet({ sessionId: SESSION, serverId, schedule }); });
    await waitForHomeGovernance(() => { expect(screen.findByTestId(schedule ? 'ways-to-help.save' : 'ways-to-help.try')).toBeTruthy(); });
    return screen;
}

beforeEach(async () => {
    previousState = getStorage().getState();
    await homes.reset();
    serverId = await homes.addHome({ name: 'Shop', serverUrl: `https://ways-${crypto.randomUUID()}.test`, accountId: 'nora', serverIdentityId: HOME_ID, currentAccount: true });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    homes.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    setRuntimeFetch(homes.request);
    getStorage().setState({
        profileScope: { serverId, accountId: 'nora' }, settingsScope: { serverId, accountId: 'nora' }, artifacts: {},
        sessions: { [SESSION]: createSessionFixture({ id: SESSION, serverId, metadata: { path: '/shop', host: 'laptop', name: 'Spring catalogue',
            sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 40, items: [item('done', 'Take the photos', 'complete'), item('prices', 'Write the prices', 'active'),
                item('photos', 'Upload the photos', 'blocked')] } as never } }) },
    });
    home.calls = [];
    home.sources = [SHOP];
    runState = { state: 'skipped', skippedReason: 'unchanged' };
    runResult = undefined;
    sets = [];
    reviewed = undefined;
    homes.answer(serverId, 'POST /v3/automations/query', { status: 200, body: { status: 'ready', nextRunAt: Date.UTC(2040, 0, 5, 8) } });
    const run = (id: unknown) => createWorkflowRunSummaryFixture({ id: String(id), origin: { kind: 'direct', originSessionId: SESSION }, finishedAt: '2026-09-08T10:01:00.000Z', ...runState });
    home.answer = ({ actionId, input }) => {
        if (actionId === 'workflow.run.start') return { admission: 'created', run: run(input.runId) };
        if (actionId === 'workflow.run.get') return { run: run(input.runId), authoredDefinition: savedTarget.definition, definition: savedTarget.definition, checkpoint: null, callerAccess: { canEdit: true },
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/shop', checkoutRootPath: '/shop' } }, origin: { kind: 'direct', originSessionId: SESSION },
                materializedLeaves: [], frozenChildren: {} }, ...(runResult === undefined ? {} : { result: runResult }) };
        if (actionId === 'workflow.trigger.list') return { sets, ...('fixedReadReview' in input ? { fixedReadReview: reviewed } : {}) };
        if (actionId === 'workflow.trigger.add') return { set: savedLook({ ...input.trigger as object }) };
        if (actionId === 'workflow.trigger.update') return { set: savedLook({ enabled: (input.patch as { enabled: boolean }).enabled }) };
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

describe('Where may I look?', () => {
    it('reads nothing until Try once, then reads the stuck work and Sentry together in one Run', async () => {
        const screen = await openWindow();
        await waitForHomeGovernance(() => expect(screen.findByTestId(`ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`)).toBeTruthy());
        expect(reads()).toEqual([]);
        await screen.pressByTestIdAsync('ways-to-help.try');
        expect(starts()).toMatchObject([{ sessionId: SESSION, input: { observationComparison: 'compare', inputs: { sessions: [{ sessionId: SESSION, itemId: 'photos' }], sourceReads: [SHOP.sourceRead] },
            source: { kind: 'inline', definition: { blocks: [{ kind: 'parallel', branches: [{ id: 'session-0' }, { blocks: [{ actionId: 'happier.sentry/actions/sentry/scan-issues' }] }] }] } } } }]);
    });

    it('reads only the Session once Sentry is left out', async () => {
        const screen = await openWindow();
        const place = `ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(place)).toBeTruthy());
        await screen.pressByTestIdAsync(place);
        await screen.pressByTestIdAsync('ways-to-help.try');
        expect(starts()[0]!.input.inputs).toEqual(savedTarget.inputs);
    });

    it('asks every Sentry source the person picked, and only those', async () => {
        home.sources = [SHOP, OFFICE];
        const screen = await openWindow();
        await waitForHomeGovernance(() => expect(screen.findByTestId(placeOf(OFFICE))).toBeTruthy());
        await screen.pressByTestIdAsync(placeOf(OFFICE));
        await screen.pressByTestIdAsync('ways-to-help.try');
        expect(starts()[0]!.input.inputs).toMatchObject({ sourceReads: [OFFICE.sourceRead, SHOP.sourceRead] });
    });

    it('looks into another Session the person chose, with the work picked in each', async () => {
        const orders = createSessionFixture({ id: 'orders', serverId, metadata: { path: '/orders', host: 'laptop', name: 'Autumn orders', machineId: 'machine-1',
            sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 40, items: [item('answer', 'Answer the wholesale question', 'active'), item('invoice', 'Send the invoice', 'active')] } as never } });
        const own = getStorage().getState().sessions[SESSION]!;
        const listed = [orders, own].map(session => ({ ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata: session.metadata }), viewer: createSessionOwnerViewerFixture(session) }));
        const { serverUrl } = getActiveServerSnapshot();
        getStorage().setState({ sessions: {}, sessionListIndexByServerId: {}, sessionListRowsByServerId: {} });
        home.sources = [];
        let choosing = false;
        let opens = false;
        const openOrders = createSessionReadBatchFetchBoundary(async url => new URL(String(url)).pathname !== '/v2/sessions/orders' ? null
            : opens ? Response.json({ ...createPlainSessionByIdResponseFixture(orders), observationCursor: 1 }) : Response.json({ error: 'unavailable' }, { status: 503 }));
        const connection = await restoreServerAccountForTest({
            serverUrl, accountId: 'nora', serverIdentityId: HOME_ID, credentialsFromStorage: true, configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return Response.json({ id: 'nora' });
                if (choosing && path === '/v2/sessions') return Response.json({ sessions: listed, observationCursor: 1, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
                const opened = path === '/v2/sessions/orders' || (choosing && path === '/v2/sessions/read-batch') ? await openOrders(url, init) : null;
                if (opened) return opened;
                const answer = await homes.request(url, init);
                return answer.status === 404 ? createEmptyAccountBootstrapHttpResponse(path, init) : answer;
            },
        });
        try {
            serverId = connection.serverId;
            const { sync } = await import('@/sync/syncEngine');
            await sync.awaitBootstrapForegroundAcquisition();
            await vi.waitFor(() => expect(sync.readOrdinarySessionListLifecycle().fetchInFlight).toBe(false));
            await act(async () => { getStorage().setState({ sessions: { [SESSION]: { ...own, serverId } } }); });
            const screen = await openWindow();
            const option = 'ways-to-help.sessions-option-orders';
            choosing = true;
            await screen.pressByTestIdAsync('ways-to-help.place.more');
            await waitForHomeGovernance(() => expect(screen.findByTestId(option)).toBeTruthy());
            expect(screen.findByTestId(`ways-to-help.sessions-option-${SESSION}`)).toBeNull();
            await screen.pressByTestIdAsync(option);
            await screen.pressByTestIdAsync('ways-to-help.sessions-selection-submit');
            // The device didn't hold that Session, so its open work is read once it was chosen. A read that failed says so, and a press tries again.
            const place = () => screen.getTextContent(screen.findByTestId('ways-to-help.place.session.orders')!);
            await waitForHomeGovernance(() => expect(place()).toContain('Autumn orders'));
            await waitForHomeGovernance(() => expect(place()).toContain(t('waysToHelp.workUnread')));
            opens = true;
            await screen.pressByTestIdAsync('ways-to-help.place.session.orders');
            await waitForHomeGovernance(() => expect(place()).toContain('Answer the wholesale question'));
            expect(starts()).toEqual([]);
            await screen.pressByTestIdAsync('ways-to-help.try');
            expect(starts()[0]!.input.inputs).toEqual({ sessions: [{ sessionId: 'orders', itemId: 'answer' }, { sessionId: SESSION, itemId: 'photos' }], sourceReads: [] });
        } finally {
            await connection.dispose();
        }
    });

    it('says Nothing new when it is the same as last time, and runs again only when asked', async () => {
        const screen = await openWindow();
        await screen.pressByTestIdAsync('ways-to-help.try');
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.again')).toBeTruthy());
        expect(starts()).toHaveLength(1);
        await screen.pressByTestIdAsync('ways-to-help.again');
        expect(starts().map(call => call.input.observationComparison)).toEqual(['compare', 'bypass']);
        expect(starts()[1]!.input.runId).not.toBe(starts()[0]!.input.runId);
    });

    it('names Sentry when it could not be read, beside a look that found nothing', async () => {
        runState = { state: 'succeeded' };
        runResult = { sourceCoverage: [{ sourceInstanceId: SHOP.configured.instance.sourceInstanceId,
            actionId: 'happier.sentry/actions/sentry/scan-issues', kind: 'refused', reason: 'account_unavailable' }] };
        const screen = await openWindow();
        await waitForHomeGovernance(() => expect(screen.findByTestId(`ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`)).toBeTruthy());
        await screen.pressByTestIdAsync('ways-to-help.try');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`ways-to-help.unread.${SHOP.configured.instance.sourceInstanceId}`)).toBeTruthy());
    });

    it('shows the one private card the look left, with its first message ready to change', async () => {
        runState = { state: 'succeeded' };
        runResult = { workSuggestions: [{ sessionId: SESSION, itemId: 'photos', artifactId: 'suggestion' }],
            sourceCoverage: [{ sourceInstanceId: SHOP.configured.instance.sourceInstanceId, kind: 'refused', reason: 'account_unavailable' },
                { sourceInstanceId: OFFICE.configured.instance.sourceInstanceId, kind: 'complete' }] };
        getStorage().setState({ artifacts: { suggestion: createAccountNoticeArtifactFixture({ id: 'suggestion', ownerAccountId: 'nora', title: 'Upload the photos', header: { type: 'update', page: undefined,
            source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: SESSION, subject: 'photos', operation: { kind: 'new_session', target: { serverId } } },
            suggestion: { itemTitle: 'Upload the photos', sessionTitle: 'Spring catalogue', reason: { kind: 'item_blocked', sinceMs: 40, statusReason: null }, fingerprint: 'f',
                observation: { runId: 'run-1', stepId: 'read-work-state' }, observedAtMs: 45 } } }) } });
        home.sources = [SHOP, OFFICE];
        const screen = await openWindow();
        await waitForHomeGovernance(() => expect(screen.findByTestId(placeOf(OFFICE))).toBeTruthy());
        await screen.pressByTestIdAsync(placeOf(OFFICE));
        await screen.pressByTestIdAsync('ways-to-help.try');
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.card.message')).toBeTruthy());
        const unread = (source: typeof SHOP) => screen.findByTestId(`ways-to-help.unread.${source.configured.instance.sourceInstanceId}`);
        expect(screen.findByTestId('ways-to-help.card.message')!.props.value).toContain('Upload the photos');
        expect(screen.findByTestId('ways-to-help.card.start')).toBeTruthy();
        // Each place answers for itself: only the one that wasn't read is named, with why.
        expect(screen.getTextContent(unread(SHOP)!)).toContain(t('plugins.triage.surface.failure.authentication'));
        expect(unread(OFFICE)).toBeNull();
    });

    it('stays where it is and says why when the Home refuses to look', async () => {
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        home.answer = () => { throw new WorkflowActionError({ message: 'access_denied', rawCode: 'access_denied' }); };
        const screen = await openWindow();
        await screen.pressByTestIdAsync('ways-to-help.try');
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.status')).toBeTruthy());
        expect(screen.findByTestId('ways-to-help.try')).toBeTruthy();
    });
});

describe('When should I look?', () => {
    it('names the account it would read Sentry with, and saves nothing until it is turned on', async () => {
        reviewed = { steps: [nativeRead, scanStep(SHOP)] };
        const screen = await openWindow(true);
        const place = `ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${place}.account`)).toBeTruthy());
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.save')!.props.disabled).toBeFalsy());
        expect(writes()).toEqual([]);
        expect(starts()).toEqual([]);
        await screen.pressByTestIdAsync('ways-to-help.save');
        expect(writes()).toMatchObject([{ actionId: 'workflow.trigger.add', input: { lifetimeSession: { sessionId: SESSION }, fixedReadReview: reviewed, actionApproval: 'automatic',
            inputs: { sessions: [{ sessionId: SESSION, itemId: 'photos' }], sourceReads: [SHOP.sourceRead] }, trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 8 * * 4' } } } }]);
    });

    it('names the other Account even when its profile has no name or username', async () => {
        reviewed = { steps: [nativeRead, scanStep(SHOP, 'sam')] };
        homes.answer(serverId, 'POST /v1/user/profiles', { body: { users: [
            { id: 'sam', name: null, firstName: '', lastName: null, avatar: null, username: '',
                bio: null, badges: [], status: 'none', publicKey: null },
        ] } });
        const screen = await openWindow(true);
        await waitForHomeGovernance(() => {
            const account = screen.findByTestId(`${placeOf(SHOP)}.account`);
            expect(account && screen.getTextContent(account)).toContain(t('accountDisplay.unnamed'));
        });
    });

    it('asks again what it may read once a place is left out', async () => {
        reviewed = { steps: [nativeRead] };
        const screen = await openWindow(true);
        const place = `ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(place)).toBeTruthy());
        await screen.pressByTestIdAsync(place);
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.save')!.props.disabled).toBeFalsy());
        await screen.pressByTestIdAsync('ways-to-help.save');
        expect(writes()[0]!.input.inputs).toEqual(savedTarget.inputs);
    });

    it('names every source it would read, and leaves out only the one the Home refuses, with why', async () => {
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const answer = home.answer;
        let officeOpen = false;
        home.answer = call => {
            const asked = call.input.fixedReadReview as Readonly<{ inputs: Readonly<{ sourceReads: readonly unknown[] }> }> | undefined;
            if (!asked) return answer(call);
            const read = [SHOP, OFFICE].filter(source => JSON.stringify(asked.inputs.sourceReads).includes(source.configured.instance.sourceInstanceId));
            if (read.includes(OFFICE) && !officeOpen) throw new WorkflowActionError({ message: 'account_unavailable', rawCode: 'account_unavailable' });
            return { sets, fixedReadReview: { steps: [nativeRead, ...read.map(source => scanStep(source))] } };
        };
        home.sources = [SHOP, OFFICE];
        const screen = await openWindow(true);
        await waitForHomeGovernance(() => expect(screen.findByTestId(placeOf(OFFICE))).toBeTruthy());
        await screen.pressByTestIdAsync(placeOf(OFFICE));
        await waitForHomeGovernance(() => expect(screen.getTextContent(screen.findByTestId(`${placeOf(OFFICE)}.reason`)!)).toContain(t('plugins.triage.surface.failure.authentication')));
        expect(screen.findByTestId(`${placeOf(SHOP)}.account`)).toBeTruthy();
        expect(screen.findByTestId(`${placeOf(OFFICE)}.account`)).toBeNull();
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.save')!.props.disabled).toBeFalsy());
        await screen.pressByTestIdAsync('ways-to-help.save');
        expect(writes()).toMatchObject([{ input: { inputs: { sourceReads: [SHOP.sourceRead] }, fixedReadReview: { steps: [nativeRead, { input: SHOP.sourceRead }] } } }]);

        // Its account works again: a press on the place asks for it once more.
        const again = await openWindow(true);
        await waitForHomeGovernance(() => expect(again.findByTestId(placeOf(OFFICE))).toBeTruthy());
        await again.pressByTestIdAsync(placeOf(OFFICE));
        await waitForHomeGovernance(() => expect(again.findByTestId(`${placeOf(OFFICE)}.reason`)).toBeTruthy());
        officeOpen = true;
        await again.pressByTestIdAsync(placeOf(OFFICE));
        await waitForHomeGovernance(() => expect(again.findByTestId(`${placeOf(OFFICE)}.account`)).toBeTruthy());
        expect(again.findByTestId(`${placeOf(OFFICE)}.reason`)).toBeNull();
    });

    it('can not be turned on while the Home refuses the reads, and says so', async () => {
        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        const answer = home.answer;
        home.answer = call => {
            if ('fixedReadReview' in call.input) throw new WorkflowActionError({ message: 'access_denied', rawCode: 'access_denied' });
            return answer(call);
        };
        const screen = await openWindow(true);
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.status')).toBeTruthy());
        expect(screen.findByTestId('ways-to-help.save')!.props.disabled).toBe(true);
        expect(writes()).toEqual([]);
    });

    it('changes the saved look instead of adding a second one, and stops it', async () => {
        reviewed = { steps: [nativeRead] };
        sets = [savedLook()];
        home.sources = [];
        const screen = await openWindow(true);
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.turn-off')).toBeTruthy());
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.save')!.props.disabled).toBeFalsy());
        await screen.pressByTestIdAsync('ways-to-help.save');
        expect(writes()).toMatchObject([{ actionId: 'workflow.trigger.update', input: { automationId: 'weekly-look', triggerId: TRIGGER, expectedRevision: 3, fixedReadReview: reviewed,
            patch: { trigger: { schedule: { scheduleExpr: '0 8 * * 4', timezone: 'Europe/Zurich' } } } } }]);
        const again = await openWindow(true);
        await waitForHomeGovernance(() => expect(again.findByTestId('ways-to-help.turn-off')).toBeTruthy());
        await again.pressByTestIdAsync('ways-to-help.turn-off');
        expect(writes().at(-1)).toMatchObject({ actionId: 'workflow.trigger.update', input: { triggerId: TRIGGER, patch: { enabled: false } } });
        expect(writes().at(-1)!.input.fixedReadReview).toBeUndefined();
    });
});

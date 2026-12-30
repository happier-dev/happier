import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionWorkSuggestionWorkflowV1 as definition } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

type Call = Readonly<{ actionId: string; input: Record<string, unknown>; sessionId?: string }>;
/** The Home behind the Workflow Actions, and the plugin that keeps the person's Sentry sources. */
const home = vi.hoisted(() => ({ calls: [] as Call[], sources: [] as unknown[], answer: (_call: Call): unknown => { throw new Error('unanswered'); } }));

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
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

const SESSION = 'shop-session';
function sentrySource(id: string, label: string) {
    const configured = { v: 1, instance: { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, sourceInstanceId: id },
        binding: { purpose: 'sentry-account-use', account: { service: { pluginId: 'happier.sentry', localId: 'sentry-account' }, accountId: `account-${id}` } },
        localInstanceKey: `https://sentry.test\u001F${id}`, locator: { v: 1, displayLabel: label }, configuration: { v: 1, token: id } };
    return { v: 1, lifecycle: 'active', configured, sourceRead: { v: 1, instance: configured, page: { kind: 'initial', limit: 100 } } };
}
const SHOP = sentrySource('2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05', 'Shop');
const item = (id: string, title: string, status: string) => ({ id, kind: 'task', title, status, updatedAt: 40, origin: 'vendor' });

let serverId = '';
let previousState = getStorage().getState();
let runState: Partial<WorkflowRunSummaryV1> = {};
let runResult: unknown;
const starts = () => home.calls.filter(call => call.actionId === 'workflow.run.start');
const reads = () => home.calls.filter(call => call.actionId.startsWith('workflow.run.'));

async function openWindow() {
    const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
    await act(async () => { showWaysToHelpSheet({ sessionId: SESSION, serverId }); });
    await waitForHomeGovernance(() => { expect(screen.findByTestId('ways-to-help.try')).toBeTruthy(); });
    return screen;
}

beforeEach(async () => {
    previousState = getStorage().getState();
    await homes.reset();
    serverId = await homes.addHome({ name: 'Shop', serverUrl: `https://ways-${crypto.randomUUID()}.test`, accountId: 'nora', currentAccount: true });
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
    const run = (id: unknown) => createWorkflowRunSummaryFixture({ id: String(id), origin: { kind: 'direct', originSessionId: SESSION }, finishedAt: '2026-09-08T10:01:00.000Z', ...runState });
    home.answer = ({ actionId, input }) => {
        if (actionId === 'workflow.run.start') return { admission: 'created', run: run(input.runId) };
        if (actionId === 'workflow.run.get') return { run: run(input.runId), authoredDefinition: definition(), definition: definition(), checkpoint: null, callerAccess: { canEdit: true },
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/shop', checkoutRootPath: '/shop' } }, origin: { kind: 'direct', originSessionId: SESSION },
                materializedLeaves: [], frozenChildren: {} }, ...(runResult === undefined ? {} : { result: runResult }) };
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
        expect(starts()).toMatchObject([{ sessionId: SESSION, input: { observationComparison: 'compare', inputs: { sessionId: SESSION, itemId: 'photos', sourceRead: SHOP.sourceRead },
            source: { kind: 'inline', definition: { blocks: [{ kind: 'parallel', branches: [{ id: 'session' }, { blocks: [{ actionId: 'happier.sentry/actions/sentry/scan-issues' }] }] }] } } } }]);
    });

    it('reads only the Session once Sentry is left out', async () => {
        const screen = await openWindow();
        const place = `ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(place)).toBeTruthy());
        await screen.pressByTestIdAsync(place);
        await screen.pressByTestIdAsync('ways-to-help.try');
        expect(starts()[0]!.input.inputs).toEqual({ sessionId: SESSION, itemId: 'photos' });
    });

    it('asks only the Sentry source the person picked of two', async () => {
        const other = sentrySource('2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e04', 'Office');
        home.sources = [SHOP, other];
        const screen = await openWindow();
        const place = `ways-to-help.place.${other.configured.instance.sourceInstanceId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(place)).toBeTruthy());
        await screen.pressByTestIdAsync(place);
        await screen.pressByTestIdAsync('ways-to-help.try');
        expect(starts()[0]!.input.inputs).toMatchObject({ sourceRead: other.sourceRead });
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
        runResult = { sources: {}, sourceCoverage: { actionId: 'happier.sentry/actions/sentry/scan-issues', kind: 'refused', reason: 'account_unavailable' } };
        const screen = await openWindow();
        await waitForHomeGovernance(() => expect(screen.findByTestId(`ways-to-help.place.${SHOP.configured.instance.sourceInstanceId}`)).toBeTruthy());
        await screen.pressByTestIdAsync('ways-to-help.try');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`ways-to-help.unread.${SHOP.configured.instance.sourceInstanceId}`)).toBeTruthy());
    });

    it('shows the one private card the look left, with its first message ready to change', async () => {
        runState = { state: 'succeeded' };
        runResult = { sources: {}, workSuggestion: { artifactId: 'suggestion' } };
        getStorage().setState({ artifacts: { suggestion: createAccountNoticeArtifactFixture({ id: 'suggestion', ownerAccountId: 'nora', title: 'Upload the photos', header: { type: 'update', page: undefined,
            source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: SESSION, subject: 'photos', operation: { kind: 'new_session', target: { serverId } } },
            suggestion: { itemTitle: 'Upload the photos', sessionTitle: 'Spring catalogue', reason: { kind: 'item_blocked', sinceMs: 40, statusReason: null }, fingerprint: 'f',
                observation: { runId: 'run-1', stepId: 'read-work-state' }, observedAtMs: 45 } } }) } });
        const screen = await openWindow();
        await screen.pressByTestIdAsync('ways-to-help.try');
        await waitForHomeGovernance(() => expect(screen.findByTestId('ways-to-help.card.message')).toBeTruthy());
        expect(screen.findByTestId('ways-to-help.card.message')!.props.value).toContain('Upload the photos');
        expect(screen.findByTestId('ways-to-help.card.start')).toBeTruthy();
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

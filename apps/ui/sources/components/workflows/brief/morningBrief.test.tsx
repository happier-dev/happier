import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MORNING_DIGEST_DECISIONS, morningDigest } from '@happier-dev/protocol/workflows/builtins/morningDigest';
import { projectMorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { createMorningBriefFixture } from '@/components/dev/workflows/morningBriefFixture';
import { createSessionFixture, createToolCallMessageFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHydratedPlainMachineFixture, createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import type { TranscriptJumpTarget } from '@/components/sessions/transcript/viewport/jump/transcriptJumpTargetTypes';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

type Call = Readonly<{ actionId: string; input: Record<string, unknown> }>;
/** The Home behind the Workflow Actions. */
const home = vi.hoisted(() => ({ calls: [] as Call[], answer: (_call: Call): unknown => { throw new Error('unanswered'); } }));
const routerPush = vi.hoisted(() => vi.fn());
const chooseRecipient = vi.hoisted(() => vi.fn());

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

// The Channels plugin's own recipient window, which runs outside this App's code.
vi.mock('@/components/plugins/actions/presentNotificationDestinationSelection', () => ({ presentNotificationDestinationSelection: chooseRecipient }));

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
const { showMorningBriefSendSheet, writeMorningBriefText } = await import('./MorningBriefSendSheet');
const { HomeMorningBrief } = await import('@/components/hub/HomeMorningBrief');
const { presentReadyHome } = await import('@/components/hub/homeArrival');
const { WorkflowRunMorningBrief } = await import('./WorkflowRunMorningBrief');
const { findMorningBrief, isMorningBriefToday, listMorningBriefNews, listQuietLeads } = await import('./morningBrief');
const { usePendingNavigationLanding } = await import('@/activity/source/pendingNavigationRuntime');
const { useTranscriptPendingNavigationLanding } = await import('@/components/sessions/pendingNavigation/useTranscriptPendingNavigationLanding');

const HOME_ID = 'srv_shop';
const TRIGGER = '3b1c54b8-7f3c-4a5e-9d0e-6f0a1c2b3d4e';
const AT = Date.UTC(2040, 0, 5, 8);
let serverId = '';
let previousState = getStorage().getState();
let sets: WorkflowTriggerSetV1[] = [];
const writes = () => home.calls.filter(call => /^workflow\.trigger\.(add|update|remove)$/.test(call.actionId));

/** A Session as a saved Workflow names it: with the Home's own identity, not this device's name for that Home. */
const address = (sessionId: string) => ({ serverId: HOME_ID, sessionId });
function savedBrief(over: Readonly<{ id?: string; enabled?: boolean; leads?: readonly string[]; once?: number }> = {}): WorkflowTriggerSetV1 {
    return WorkflowTriggerSetV1Schema.parse({ automationId: over.id ?? 'my-brief', revision: 4, enabled: true, health: 'available', scopeSessionId: null,
        target: { kind: 'inline', definition: morningDigest }, project: { machineId: 'desk-computer', directory: '~' },
        context: { executionTarget: { kind: 'detached_run' }, inputs: { leads: (over.leads ?? ['checkout', 'archived']).map(address) } },
        triggers: [{ id: TRIGGER, kind: 'schedule', enabled: over.enabled ?? true, revision: 1, nextRunAt: AT, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
            schedule: over.once !== undefined ? { kind: 'once', scheduledAt: over.once } : { kind: 'cron', scheduleExpr: '30 7 * * *', everyMs: null, timezone: 'Europe/Zurich' } }] });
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
    it('hydrates named cold leads from Home and preserves them through Done and reopening Settings and the chooser', async () => {
        const checkout = lead('checkout', 'Checkout rounding');
        const traffic = lead('traffic', 'Monthly traffic');
        const reviewStepOrigin = { kind: 'run_step', runId: 'traffic-review' } as const;
        const leadsByPath = new Map([checkout, traffic].map(session => [`/v2/sessions/${session.id}`, session]));
        const sessions = [checkout, traffic].map(session => ({
            ...createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata: session.metadata }),
            viewer: createSessionOwnerViewerFixture(session),
            ...(session.id === traffic.id ? { origin: reviewStepOrigin } : {}),
        }));
        const checkoutMachine = createMachineFixture({
            id: 'checkout-computer', metadata: createMachineMetadataFixture({ displayName: 'Shop Laptop' }),
        });
        const { serverUrl } = getActiveServerSnapshot();
        getStorage().setState({ sessions: {}, sessionListIndexByServerId: {}, sessionListRowsByServerId: {} });
        let chooserOpened = false;
        let chooserPages = 0;
        const connection = await restoreServerAccountForTest({
            serverUrl, accountId: 'nora', serverIdentityId: HOME_ID, credentialsFromStorage: true,
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return Response.json({ id: 'nora' });
                if (path === '/v1/machines') {
                    return Response.json([createPlainMachineRowFixture({ id: 'checkout-computer', accountId: 'nora', machine: checkoutMachine })]);
                }
                if (chooserOpened && path === '/v2/sessions') {
                    chooserPages++;
                    return Response.json({ sessions, observationCursor: 1, nextCursor: null, hasNext: false,
                        attentionNextCursor: null, attentionHasNext: false });
                }
                const lead = leadsByPath.get(path);
                if (chooserOpened && lead) {
                    const snapshot = createPlainSessionByIdResponseFixture(lead);
                    return Response.json(lead.id === traffic.id
                        ? { ...snapshot, session: { ...snapshot.session, origin: reviewStepOrigin } }
                        : snapshot);
                }
                const answer = await homes.request(url, init);
                return answer.status === 404 ? createEmptyAccountBootstrapHttpResponse(path, init) : answer;
            },
        });
        try {
            serverId = connection.serverId;
            const { sync } = await import('@/sync/syncEngine');
            await sync.awaitBootstrapForegroundAcquisition();
            await vi.waitFor(() => expect(sync.readOrdinarySessionListLifecycle().fetchInFlight).toBe(false));
            const screen = await openSheet();
            expect(getStorage().getState().sessions).toEqual({});
            const checkoutOption = 'morning-brief.leads-option-checkout';
            const trafficOption = 'morning-brief.leads-option-traffic';
            chooserOpened = true;
            await screen.pressByTestIdAsync('morning-brief.choose');
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent(screen.findByTestId(checkoutOption)!)).toContain('Checkout rounding');
                expect(screen.getTextContent(screen.findByTestId(trafficOption)!)).toContain('Monthly traffic');
            });
            expect(chooserPages).toBeGreaterThan(0);
            await screen.pressByTestIdAsync(checkoutOption);
            await screen.pressByTestIdAsync('morning-brief.leads-selection-submit');
            const expectChosenLead = () => {
                expect(screen.getTextContent(screen.findByTestId('morning-brief.lead.checkout')!)).toContain('Checkout rounding');
                expect(screen.getTextContent(screen.findByTestId('morning-brief.runs-on-machine-row')!)).toContain('Shop Laptop');
                expect(screen.findByTestId('morning-brief.lead.traffic')).toBeNull();
            };
            await waitForHomeGovernance(expectChosenLead);
            await screen.pressByTestIdAsync('morning-brief.choose');
            await waitForHomeGovernance(() => expect(screen.getTextContent(screen.findByTestId(checkoutOption)!)).toContain('Checkout rounding'));
            await screen.pressByTestIdAsync('morning-brief.leads-selection-submit');
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(checkoutOption)).toBeNull();
                expectChosenLead();
            });
            home.answer = ({ actionId, input }) => {
                if (actionId === 'workflow.trigger.list') return { sets };
                expect(actionId).toBe('workflow.trigger.add');
                expect(input).toMatchObject({ inputs: { leads: [address('checkout')] }, project: { machineId: 'checkout-computer' } });
                const set = WorkflowTriggerSetV1Schema.parse({ ...savedBrief({ leads: ['checkout'] }), project: input.project });
                sets = [set];
                return { set };
            };
            await screen.pressByTestIdAsync('morning-brief.save');
            await waitForHomeGovernance(() => expect(screen.findByTestId('morning-brief.save')).toBeNull());
            await act(async () => { showMorningBriefSheet(); });
            await waitForHomeGovernance(expectChosenLead);
        } finally {
            await connection.dispose();
        }
    });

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

    it('is not a brief somebody asked for once', () => {
        expect(findMorningBrief([savedBrief({ id: 'once', once: AT })])).toBeNull();
        expect(findMorningBrief([savedBrief({ id: 'once', once: AT }), savedBrief({ id: 'daily', enabled: false })])?.set.automationId).toBe('daily');
    });
});

describe('Send a copy', () => {
    it.each([
        { name: 'says from which account it goes and whose that is', readable: true },
        { name: 'can still be sent from a connection the person can’t read', readable: false },
    ])('$name', async ({ readable }) => {
        const channelId = 'test.mail/mail';
        const connection = { connectionId: 'studio', revision: 1, providerPluginId: 'test.mail', selectedMachineId: 'desk-computer', selectedTransport: 'socket',
            accountName: 'Studio Mail', ownerName: 'Morgan', authorityEpoch: 1, enabled: true, deletionState: 'none',
            attention: { historyGap: null, providerReadiness: null, ingressConflict: null, pollFailure: null, bestEffortBeforeDurableAdmission: false,
                oldTransportStopUnconfirmed: false, acceptedPossibleLoss: false,
                outwardDelivery: { retryDue: false, notDelivered: false, partial: false, outcomeUnknown: false, archiveRecovery: false } } };
        home.answer = ({ actionId }) => {
            if (actionId === 'action.options.resolve') return { actionId: null, fieldPath: null, optionsSourceId: 'notifications.channels.available', options: [{ value: channelId, label: 'Mail' }] };
            if (actionId === 'action.invoke' && readable) return { connections: [connection] };
            throw new Error(`no answer for ${actionId}`);
        };
        chooseRecipient.mockResolvedValue({ kind: 'notificationDestination', channel: { channelId,
            destination: { connectionId: 'studio', endpoint: { kind: 'direct', audience: 'direct', id: 'sam', label: 'Sam Rivera' } } } });
        await publishMachineInventoryForTest({ serverId, accountId: 'nora' }, [createHydratedPlainMachineFixture({ id: 'desk-computer', accountId: 'nora', machine: { activeAt: Date.now() } })]);
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
        await act(async () => { showMorningBriefSendSheet({ brief: createMorningBriefFixture(AT), lifetime: captureActiveServerAccountScopeLifetime()! }); });
        await waitForHomeGovernance(() => expect(home.calls.some(call => call.actionId === 'action.options.resolve')).toBe(true));
        await screen.pressByTestIdAsync('morning-brief-send.to');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`morning-brief-send.to:${channelId}`)).toBeTruthy());
        await screen.pressByTestIdAsync(`morning-brief-send.to:${channelId}`);
        await waitForHomeGovernance(() => expect(home.calls.some(call => call.actionId === 'action.invoke')).toBe(true));
        await waitForHomeGovernance(() => {
            const row = screen.getTextContent(screen.findByTestId('morning-brief-send.to')!);
            expect(row).toContain('Sam Rivera');
            if (readable) expect(row).toContain('From Studio Mail, Morgan’s account');
            else expect(row).not.toContain('From');
        });
        expect(screen.findByTestId('morning-brief-send.send')!.props.disabled).toBeFalsy();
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
            completedRequests: { 'which-file': { tool: 'AskUserQuestion', arguments: {}, createdAt: AT - 2 * 3_600_000, completedAt: AT - 1, status: 'approved' } } } }) } });
        const screen = await show();
        expect(screen.findByTestId('brief.needs.which-file')).toBeTruthy();
        expect(screen.findByTestId('brief.needs.which-file.answer')).toBeNull();
    });

    const requestRow = (requestId: string, subject: string, turnId: string, at: number) => ({
        at,
        source: { sessionId: 'traffic', title: 'Monthly traffic' },
        link: { kind: 'session' as const, sessionId: 'traffic', requestId },
        decision: { sessionId: 'traffic', requestId, at, kind: 'question' as const, status: 'pending' as const, subject, turnId, requestCreatedAt: at },
    });
    const transcriptMessage = (row: ReturnType<typeof requestRow>, status: 'pending' | 'approved') => {
        const { requestId, turnId, requestCreatedAt } = row.decision;
        const id = `message-${turnId}`;
        return createToolCallMessageFixture({
            id, localId: id, createdAt: requestCreatedAt,
            tool: { name: 'AskUserQuestion', state: status === 'approved' ? 'completed' : 'running',
                startedAt: requestCreatedAt, completedAt: status === 'approved' ? requestCreatedAt + 1 : null,
                permission: { id: requestId, status, turnId, requestCreatedAt } },
        });
    };
    it.each([
        { name: 'the already answered question in the brief’s news', olderId: 'older', newerId: 'newer', pressOlder: true, wasAlreadyAnswered: true },
        { name: 'the newer waiting question beside an older answer', olderId: 'older', newerId: 'newer', pressOlder: false, wasAlreadyAnswered: true },
        { name: 'the answered occurrence of a repeated id', olderId: 'same', newerId: 'same', pressOlder: true, wasAlreadyAnswered: false },
        { name: 'the open occurrence of a repeated id', olderId: 'same', newerId: 'same', pressOlder: false, wasAlreadyAnswered: false },
    ])('lands on $name through the real transcript reader', async ({ olderId, newerId, pressOlder, wasAlreadyAnswered }) => {
        const olderAt = AT - 4 * 3_600_000;
        const newerAt = AT - 2 * 3_600_000;
        const older = requestRow(olderId, 'Older question', 'turn-older', olderAt);
        const newer = requestRow(newerId, 'Newer question', 'turn-newer', newerAt);
        getStorage().setState({ sessions: { traffic: lead('traffic', 'Monthly traffic', {
            agentState: { controlledByUser: false,
                requests: { [newerId]: { tool: 'AskUserQuestion', arguments: {}, createdAt: newerAt, turnId: newer.decision.turnId } },
                completedRequests: { [olderId]: { tool: 'AskUserQuestion', arguments: {}, createdAt: olderAt, completedAt: olderAt + 1,
                    turnId: older.decision.turnId, status: 'approved' } },
            },
        }) } });
        const completedAt = olderAt + 1;
        const digest = projectMorningDigestV1({ runId: 'retained-digest', at: AT, since: AT - 86_400_000,
            acceptedInputs: { leads: [address('traffic')] },
            reads: [{ blockId: MORNING_DIGEST_DECISIONS, result: { status: 'decisions',
                sources: [{ sessionId: 'traffic', status: 'read', rows: [
                    { ...older.decision, ...(wasAlreadyAnswered ? { at: completedAt, status: 'approved' } : {}) },
                    newer.decision,
                ] }],
            } }],
        });
        if (!digest) throw new Error('Expected the retained brief');
        const screen = await show(digest);
        if (wasAlreadyAnswered) {
            expect(screen.findByTestId(`brief.needs.${olderId}`)).toBeNull();
            expect(screen.getTextContent(screen.findByTestId(`brief.needs.${newerId}`)!)).toContain(newer.decision.subject);
        }
        const workflowCallsBeforeOpen = home.calls.length;
        const requestsBeforeOpen = homes.requests.length;
        const chosen = pressOlder ? older : newer;
        const row = screen.find(node => node.props.title === chosen.decision.subject && typeof node.props.onPress === 'function');
        expect(row).toBeTruthy();
        await act(async () => { row!.props.onPress(); });

        const targetAddress = { serverId, sessionId: 'traffic' };
        const landing = await renderHook(() => usePendingNavigationLanding(targetAddress));
        const pending = landing.getCurrent();
        const olderMessage = transcriptMessage(older, 'approved');
        const newerMessage = transcriptMessage(newer, 'pending');
        const jumpToTarget = vi.fn(async (target: TranscriptJumpTarget) => ({ status: 'scrolled' as const, target }));
        const reader = await renderHook(() => useTranscriptPendingNavigationLanding({
            address: targetAddress, isLoaded: true, focused: true, hasOlder: false, loadOlder: null,
            messagesById: { [newerMessage.id]: newerMessage, [olderMessage.id]: olderMessage },
            items: [], setToolCallsGroupExpanded: () => {}, waitForVisualUpdate: async () => {}, jumpToTarget,
        }));
        await flushHookEffects();
        await vi.waitFor(() => expect(jumpToTarget).toHaveBeenCalledOnce());
        const target = pressOlder ? olderMessage : newerMessage;
        expect(jumpToTarget.mock.calls[0]![0]).toMatchObject({ routeMessageId: `local:${target.id}` });
        expect(pending).toMatchObject({ requestId: chosen.decision.requestId, matchTranscript: 'exact', state: pressOlder ? 'settled' : 'pending',
            occurrence: { turnId: chosen.decision.turnId, requestCreatedAt: chosen.at } });
        expect(home.calls.slice(workflowCallsBeforeOpen)).toEqual([]);
        expect(homes.requests.slice(requestsBeforeOpen)).toEqual([]);
        await reader.unmount();
        await landing.unmount();
    });

    it('keeps repeated settled questions distinct by occurrence', () => {
        const olderAt = AT - 9 * 3_600_000;
        const newerAt = AT - 2 * 3_600_000;
        const decision = (at: number, turnId: string) => ({ sessionId: 'traffic', requestId: 'which-file', at, kind: 'question' as const, status: 'approved' as const, subject: turnId, turnId, requestCreatedAt: at });
        const brief = createMorningBriefFixture(AT, { changes: [
            { at: olderAt, source: { sessionId: 'traffic', title: 'Monthly traffic' }, link: { kind: 'session', sessionId: 'traffic', requestId: 'which-file' }, decision: decision(olderAt, 'turn-old') },
            { at: newerAt, source: { sessionId: 'traffic', title: 'Monthly traffic' }, link: { kind: 'session', sessionId: 'traffic', requestId: 'which-file' }, decision: decision(newerAt, 'turn-new') },
        ] });
        const keys = listMorningBriefNews(brief).filter(item => item.kind === 'decision').map(item => item.key);
        expect(keys).toHaveLength(2);
        expect(new Set(keys).size).toBe(2);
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

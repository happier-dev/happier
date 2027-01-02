import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { AutomationTriggerDispositionEntryV1Schema } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { createMachineFixture, createSessionAccessFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowActionHttpTransport } from '@/dev/testkit/fixtures/workflowActionHttpTransport';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import type { Message } from '@happier-dev/session-core/messages';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
type Call = Readonly<{ actionId: string; input: Record<string, unknown>; sessionId?: string | null }>;
/** The Home behind the one Workflow Action dispatch, and the scheduler's own dates. */
const server = vi.hoisted(() => ({ calls: [] as Call[], readRunsOverHttp: false, answer: (_call: Call): unknown => { throw new Error('unanswered'); } }));

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ useWindowDimensions: () => viewport }));
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@legendapp/list/react-native', async (importOriginal) => (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 320, placement: 'bottom' }));
vi.mock('@/components/ui/popover/Popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 320, placement: 'bottom' }));
vi.mock('@/sync/domains/workflows/callWorkflowAction', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/sync/domains/workflows/callWorkflowAction')>();
    const callWorkflowAction: typeof real.callWorkflowAction = async args => {
        if (!args.input || typeof args.input !== 'object' || Array.isArray(args.input)) throw new Error('Expected a Workflow input object');
        const input: Record<string, unknown> = Object.fromEntries(Object.entries(args.input));
        const call = { actionId: args.actionId, input, sessionId: args.context?.defaultSessionId };
        server.calls.push(call);
        if (server.readRunsOverHttp && args.actionId === 'workflow.run.get') return real.callWorkflowAction(args);
        return args.parseResult(server.answer(call));
    };
    return { ...real, callWorkflowAction };
});
vi.mock('@/sync/api/automations/apiAutomations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/api/automations/apiAutomations')>()),
    previewAutomationSchedule: async () => ({ status: 'ready', nextRunAt: Date.parse('2099-04-06T07:00:00Z'),
        nextRunAts: [Date.parse('2099-04-06T07:00:00Z'), Date.parse('2099-05-04T07:00:00Z')] }),
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
await import('@/sync/syncEngine');
const { router } = await import('expo-router');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { Modal, ModalProvider } = await import('@/modal');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
const { showRepeatResultSheet } = await import('./RepeatResultSheet');
const { RepeatResultView } = await import('./RepeatResultView');
const { UseResultAgainButton } = await import('./UseResultAgainButton');
const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
const { readPresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { AnswerResults } = await import('@/components/sessions/transcript/markers/AnswerResultsRow');
const { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
const { RepeatResultLine } = await import('./RepeatResultButton');
const { buildRepeatResultWrite, createRepeatResultForm, followRepeatResultSchedule } = await import('./repeatResult');
const { readWorkflowReviewedRunSeed } = await import('@/sync/domains/workflows/workflowReviewedRunSeed');
const { buildTriggerTarget } = await import('../triggers/sessionTriggerForm');

let homeId = '';
const SESSION = 'shop-session';
const PROMPT = 'Tell me how our marketing went last month.';
const HEADER = { v: 1, title: 'Marketing in February', mime: 'text/markdown' };
const ARTIFACT: DecryptedArtifact = { id: 'report', title: 'Marketing in February', header: HEADER, rawHeader: HEADER, headerVersion: 1,
    provenance: { returned: { v: 1, at: 25, by: { kind: 'session', id: SESSION } } },
    bodyVersion: 1, seq: 1, createdAt: 25, updatedAt: 25, isDecrypted: true };

let serverId = '';
let saved: WorkflowTriggerSetV1[] = [];
let previousState = getStorage().getState();
/** The Agent's own step that kept the page; it proves which turn made it. */
const SAVED = { kind: 'tool-call', id: 'saved', localId: null, seq: 5, createdAt: 20, children: [], tool: { id: 'call', name: 'mcp__happier__action_execute', state: 'completed',
    createdAt: 20, startedAt: 20, completedAt: 20, description: null, input: { actionId: 'artifact.publish_from_file', input: { path: 'report.md', title: 'Marketing in February' } },
    result: { ok: true, result: { artifactId: 'report', revision: { headerVersion: 1, bodyVersion: 1 } } } } } as const;
const TURN = { turnId: 'first', initiator: 'user', status: 'completed', startedAt: 10, updatedAt: 30, terminalAt: 30,
    transcriptAnchors: { startUserMessageSeq: 4, startSeqInclusive: 4, endSeqInclusive: 6 } } as const;
const readRow = () => ({ key: 'report', serverId, artifact: ARTIFACT, returned: { v: 1, at: 25, by: { kind: 'session', id: SESSION } }, returnedVersion: 1, latestVersion: 1 }) as const;
const readCloudRow = () => ({
    ...readRow(),
    artifact: { ...ARTIFACT, provenance: { savedBy: { kind: 'agent' as const, accountId: 'nora', sessionId: SESSION },
        source: { machineId: 'laptop', sessionId: SESSION, path: 'report.md', sha: 'a'.repeat(64) } } },
});
const hosts = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) => screen.findAllByTestId(testID).filter(node => typeof node.type === 'string');
const written = () => server.calls.filter(call => call.actionId !== 'workflow.trigger.list');

function savedSet(enabled: boolean, target: unknown, name: string | null = null, scheduleExpr = '0 9 * * 1#1'): WorkflowTriggerSetV1 {
    return WorkflowTriggerSetV1Schema.parse({ automationId: 'repeat', scopeSessionId: SESSION, revision: 4, enabled, health: 'available', target,
        context: { repeatResult: true, executionTarget: { kind: 'session' } },
        ...(name ? { display: { name, description: null } } : {}),
        triggers: [{ id: 'monthly', revision: 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null, kind: 'schedule', enabled,
            schedule: { kind: 'cron', scheduleExpr, everyMs: null, timezone: 'Europe/Berlin' }, nextRunAt: Date.parse('2099-04-06T07:00:00Z') }] });
}
const DAILY = { kind: 'schedule', schedule: { repeat: 'daily', day: 1, hour: 9, minute: 0 }, expression: '0 9 * * *', timezone: 'Europe/Berlin' } as const;
function readTarget(when?: typeof DAILY) {
    const form = createRepeatResultForm({ result: readRow(), session: { serverId, sessionId: SESSION,
        turns: [TURN],
        messages: [{ kind: 'user-text', id: 'asked', localId: null, seq: 4, text: PROMPT, createdAt: 10 }, SAVED as unknown as Message] }, timezone: 'Europe/Berlin' });
    const target = buildTriggerTarget((when ? followRepeatResultSchedule(form, when) : form).then);
    if (!target) throw new Error('the fixture needs a runnable target');
    return target;
}
async function openWindow(row = readRow()) {
    const screen = await renderScreen(<ModalProvider><></></ModalProvider>);
    await act(async () => { showRepeatResultSheet(row); });
    await waitForHomeGovernance(() => { expect(screen.findByTestId('repeat-result.deck:date-0')).toBeTruthy(); });
    return screen;
}

beforeEach(async () => {
    previousState = getStorage().getState();
    await home.reset();
    homeId = `srv_repeat_${crypto.randomUUID()}`;
    serverId = await home.addHome({ name: 'Shop', serverUrl: `https://repeat-${crypto.randomUUID()}.test`, serverIdentityId: homeId, accountId: 'nora', currentAccount: true });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
    for (const path of ['/v2/sessions', '/v2/sessions/active', '/v2/sessions/archived']) {
        home.answer(serverId, path, { body: { sessions: [], nextCursor: null, hasNext: false } });
    }
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    setRuntimeFetch(home.request);
    const session = createSessionFixture({ id: SESSION, serverId, metadata: { path: '/shop', host: 'laptop', name: 'Marketing report' } });
    getStorage().setState({
        profileScope: { serverId, accountId: 'nora' }, settingsScope: { serverId, accountId: 'nora' },
        artifacts: { report: ARTIFACT },
        sessions: { [SESSION]: { ...session, sessionTurns: { v: 1, sessionId: SESSION, updatedAt: TURN.updatedAt, turns: [TURN] } } },
    });
    getStorage().getState().applyMessages(SESSION, [{ id: 'asked', localId: null, seq: 4, createdAt: 10, role: 'user', isSidechain: false, content: { type: 'text', text: PROMPT } },
        { id: 'saved', localId: null, seq: 5, createdAt: 20, role: 'agent', isSidechain: false, content: [{ type: 'tool-call', id: 'call', name: SAVED.tool.name,
            input: SAVED.tool.input, description: null, uuid: 'call', parentUUID: null }] },
        { id: 'saved-result', localId: null, seq: 6, createdAt: 21, role: 'agent', isSidechain: false, content: [{ type: 'tool-result', tool_use_id: 'call',
            content: SAVED.tool.result, is_error: false, uuid: 'result', parentUUID: null }] }] as never);
    saved = [];
    server.calls = [];
    server.readRunsOverHttp = false;
    server.answer = ({ actionId, input }) => {
        if (actionId === 'workflow.trigger.list') return { sets: saved };
        if (actionId === 'workflow.trigger.add') {
            saved = [WorkflowTriggerSetV1Schema.parse({ ...savedSet(true, input.target),
                context: { repeatResult: input.repeatResult, executionTarget: input.executionTarget } })];
        } else if (actionId === 'workflow.trigger.update') {
            const previous = saved[0]!;
            const enabled = (input.patch as { enabled?: boolean }).enabled !== false;
            saved = [{ ...previous, enabled, triggers: previous.triggers.map(trigger => ({ ...trigger, enabled })) }];
        } else throw new Error(`no answer for ${actionId}`);
        return { set: saved[0], triggerId: 'monthly' };
    };
});
afterEach(async () => {
    Modal.hideAll();
    await standardCleanup();
    resetRuntimeFetch();
    await home.reset();
    getStorage().setState(previousState);
});

describe('One like this every month?', () => {
    it('turns the words that asked for the result into a monthly schedule and then says when the next one comes', async () => {
        const screen = await openWindow();
        expect(screen.findByTestId('repeat-result.deck:date-1')).toBeTruthy();
        await screen.pressByTestIdAsync('repeat-result.save');
        expect(written()).toMatchObject([{ actionId: 'workflow.trigger.add', input: { lifetimeSession: { sessionId: SESSION },
            repeatResult: true,
            trigger: { kind: 'schedule', enabled: true, schedule: { scheduleExpr: '0 9 * * 1#1' } },
            target: { definition: { blocks: [{ document: { text: PROMPT } }] } } } }]);
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.done')).toBeTruthy());
        expect(screen.findByTestId('repeat-result.save')).toBeNull();
    });

    it.each([
        { computer: 'a computer of their own', managedMachineRef: null, waits: true },
        { computer: 'a cloud computer that is woken for the work', managedMachineRef: { homeId: 'home', managedId: 'cloud' }, waits: false },
    ])('says that it waits while the computer is off only for $computer', async ({ managedMachineRef, waits }) => {
        const held = getStorage().getState().sessions[SESSION]!;
        getStorage().setState({
            machineListByServerId: { [serverId]: [createMachineFixture({ id: 'laptop', managedMachineRef })] },
            sessions: { [SESSION]: { ...held, metadata: { ...held.metadata!, machineId: 'laptop' } } },
        });
        const screen = await openWindow();
        expect(screen.findByTestId('repeat-result.runs-on')).toBeTruthy();
        expect(screen.findByTestId('repeat-result.only-while') !== null).toBe(waits);
    });

    describe('Runs in', () => {
        const pick = async (screen: Awaited<ReturnType<typeof renderScreen>>, field: string, id: string) => {
            await screen.pressByTestIdAsync(`${field}.trigger`);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${field}:${id}`)).toBeTruthy());
            await screen.pressByTestIdAsync(`${field}:${id}`);
        };
        beforeEach(() => {
            const held = getStorage().getState().sessions[SESSION]!;
            getStorage().setState({ sessions: { [SESSION]: { ...held, metadata: { ...held.metadata!, machineId: 'laptop' } } } });
            getStorage().getState().applyMachines([createAnsweredMachineFixture({ id: 'laptop', activeAt: Date.now() })],
                true, { sourceServerId: serverId, sourceAccountId: 'nora' });
            getStorage().getState().markMachineListSettled(serverId);
        });

        it('makes the next ones in this chat, or each in a new Session that still answers to it', async () => {
            const screen = await openWindow();
            await screen.pressByTestIdAsync('repeat-result-runs-in.trigger');
            await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result-runs-in:newSession')).toBeTruthy());
            expect(screen.findByTestId('repeat-result-runs-in:backgroundRun')).toBeTruthy();
            expect(screen.findByTestId('repeat-result-runs-in-session')).toBeTruthy();
            await screen.pressByTestIdAsync('repeat-result-runs-in:newSession');
            expect(screen.findByTestId('repeat-result-runs-in-session')).toBeNull();
            await pick(screen, 'repeat-result-runs-in', 'session');
            expect(screen.findByTestId('repeat-result-runs-in-session')).toBeTruthy();
            await pick(screen, 'repeat-result-runs-in', 'newSession');
            await screen.pressByTestIdAsync('repeat-result.save');
            expect(written()).toMatchObject([{ actionId: 'workflow.trigger.add', input: { lifetimeSession: { sessionId: SESSION, onComplete: { kind: 'originating_session' } },
                target: { definition: { defaults: { conversation: { kind: 'fresh' } } } } } }]);
        });
    });

    describe('Runs on', () => {
        const OFF = { active: false, activeAt: 1 };
        const show = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) => screen.findByTestId(testID) !== null;
        beforeEach(() => {
            const held = getStorage().getState().sessions[SESSION]!;
            getStorage().setState({ sessions: { [SESSION]: { ...held, metadata: { ...held.metadata!, machineId: 'laptop' } } } });
            getStorage().getState().applyMachines([createAnsweredMachineFixture({ id: 'laptop', activeAt: Date.now() }), createAnsweredMachineFixture({ id: 'shop-computer', ...OFF })],
                true, { sourceServerId: serverId, sourceAccountId: 'nora' });
            getStorage().getState().markMachineListSettled(serverId);
        });
        const choose = async (screen: Awaited<ReturnType<typeof renderScreen>>, machineId: string) => {
            await screen.pressByTestIdAsync('agent-input-machine-chip');
            await waitForHomeGovernance(() => expect(screen.findByTestId(`repeat-result.runs-on-machine-option:${machineId}`)).toBeTruthy());
            await screen.pressByTestIdAsync(`repeat-result.runs-on-machine-option:${machineId}`);
        };

        async function serveCloudOffer(mode: 'plain' | 'e2ee') {
            home.answer(serverId, '/v1/account/encryption', { body: { mode, updatedAt: 0 } });
            await act(async () => { getStorage().getState().applySettingsLocal({ managedMachineCreationEnabled: true }); });
            home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
            home.answer(serverId, CLOUD_COMPUTER_OFFER_PATH_V1, { body: {
                sizes: ['standard'], sources: [{ includedMillicredits: 1_000, availableMillicredits: 1_000 }], encryptedStartReady: true,
            } });
            const preset = createPlainManagedMachinePresetFixture({
                id: 'home-cloud', homeId, revision: 1, name: 'Cloud',
                owner: { kind: 'account', accountId: 'nora' }, funding: { kind: 'home', size: 'standard' },
            });
            home.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
            home.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
        }

        it('uses the offered Home preset for the Repeat and can switch the saved Repeat back to the chat computer', async () => {
            await serveCloudOffer('plain');
            server.answer = ({ actionId, input }) => {
                if (actionId === 'workflow.trigger.list') return { sets: saved };
                if (actionId === 'workflow.trigger.add') {
                    saved = [WorkflowTriggerSetV1Schema.parse({ ...savedSet(true, input.target), project: input.project,
                        context: { repeatResult: input.repeatResult, executionTarget: input.executionTarget } })];
                } else if (actionId !== 'workflow.trigger.update') throw new Error(`no answer for ${actionId}`);
                return { set: saved[0], triggerId: 'monthly' };
            };
            const screen = await openWindow(readCloudRow());
            await waitForHomeGovernance(() => expect(show(screen, 'repeat-result.switch')).toBe(true));
            await screen.pressByTestIdAsync('repeat-result.switch');
            expect(show(screen, 'repeat-result.wakes')).toBe(true);
            expect(screen.findByTestId('repeat-result.save')?.props.disabled).toBeFalsy();
            await screen.pressByTestIdAsync('repeat-result.save');
            await waitForHomeGovernance(() => expect(written()).toHaveLength(1));
            expect(written()).toMatchObject([{ actionId: 'workflow.trigger.add', input: {
                project: { sessionPlacement: { kind: 'preset', homeId, presetId: 'home-cloud' } },
                lifetimeSession: { sessionId: SESSION, onComplete: { kind: 'originating_session' } },
                target: { definition: { defaults: { conversation: { kind: 'fresh' } }, blocks: [{ reportFile: { name: 'report.md', mimeType: 'text/markdown' } }] } },
            } }]);

            await screen.pressByTestIdAsync('repeat-result.done');
            await act(async () => { showRepeatResultSheet(readCloudRow()); });
            await waitForHomeGovernance(() => expect(show(screen, 'repeat-result.wakes')).toBe(true));
            await screen.pressByTestIdAsync('repeat-result.switch');
            expect(show(screen, 'repeat-result.only-while')).toBe(true);
            await screen.pressByTestIdAsync('repeat-result.save');
            expect(written().at(-1)).toMatchObject({ actionId: 'workflow.trigger.update', input: {
                patch: { project: { machineId: 'laptop', directory: '/shop' }, onComplete: null },
            } });
        });

        it('excludes the cloud offer for encrypted Accounts even when the Home offers an encrypted start', async () => {
            await serveCloudOffer('e2ee');
            const screen = await openWindow(readCloudRow());
            await waitForHomeGovernance(() => expect(home.requests.some(request => request.path.startsWith(CLOUD_COMPUTER_OFFER_PATH_V1))).toBe(true));
            expect(show(screen, 'repeat-result.only-while')).toBe(true);
            expect(show(screen, 'repeat-result.switch')).toBe(false);
        });

        it('makes the next ones on another computer, one that is off too, and brings them back to the chat', async () => {
            const screen = await openWindow();
            // The chat's own folder is settled; another computer's is asked for.
            expect(show(screen, 'repeat-result.folder')).toBe(false);
            await choose(screen, 'shop-computer');
            expect(show(screen, 'repeat-result.folder')).toBe(true);
            expect(show(screen, 'repeat-result.only-while')).toBe(true);
            await screen.pressByTestIdAsync('repeat-result.save');
            expect(written()).toMatchObject([{ actionId: 'workflow.trigger.add', input: { project: { machineId: 'shop-computer', directory: expect.any(String) },
                lifetimeSession: { sessionId: SESSION, onComplete: { kind: 'originating_session' } } } }]);
        });

        it('opens the one saved for another computer there, and writes the chat\'s own place when that is chosen again', async () => {
            const elsewhere = { machineId: 'shop-computer', directory: '/orders' };
            const form = createRepeatResultForm({ result: readRow(), timezone: 'Europe/Berlin' });
            const target = buildRepeatResultWrite({ ...form, then: { ...form.then, prompt: PROMPT }, project: elsewhere }, readRow(), SESSION);
            if (target?.kind !== 'add') throw new Error('the fixture needs a saved schedule');
            saved = [WorkflowTriggerSetV1Schema.parse({ ...savedSet(true, target.request.target), project: elsewhere })];
            const screen = await openWindow();
            expect(show(screen, 'repeat-result.turn-off')).toBe(true);
            expect(show(screen, 'repeat-result.folder')).toBe(true);
            await choose(screen, 'laptop');
            expect(show(screen, 'repeat-result.folder')).toBe(false);
            await screen.pressByTestIdAsync('repeat-result.save');
            expect(written()).toMatchObject([{ actionId: 'workflow.trigger.update', input: { patch: { project: { machineId: 'laptop', directory: '/shop' } } } }]);
        });
    });

    it('offers a cloud computer beside the waiting one only where the Home would do it, and the way back', async () => {
        const switched = vi.fn();
        const form = createRepeatResultForm({ result: readRow(), timezone: 'Europe/Berlin' });
        const view = (cloud?: React.ComponentProps<typeof RepeatResultView>['cloud']) => <RepeatResultView sessionId="chat" step="ask" form={form} cloud={cloud} chatProject={null} machineName="Laptop" machineWaits
            result={{ title: 'Marketing', fact: 'Today', picture: () => null }} dates={[]} datesProblem={null} trial={null} onMakeNow={null} sources={[]} sessionTitle="" facts={[]}
            pending={null} status={null} canSave onChange={vi.fn()} onChangeWhen={vi.fn()} onSave={vi.fn()} onTurnOff={vi.fn()} onStep={vi.fn()} onClose={vi.fn()} />;
        const screen = await renderScreen(view());
        expect(screen.findByTestId('repeat-result.only-while')).toBeTruthy();
        expect(screen.findByTestId('repeat-result.switch')).toBeNull();
        for (const chosen of [false, true]) {
            await screen.update(view({ price: null, chosen, other: 'Laptop', onSwitch: switched }));
            expect(screen.findByTestId(chosen ? 'repeat-result.wakes' : 'repeat-result.only-while')).toBeTruthy();
            expect(screen.findByTestId(chosen ? 'repeat-result.only-while' : 'repeat-result.wakes')).toBeNull();
            await screen.pressByTestIdAsync('repeat-result.switch');
        }
        expect(switched).toHaveBeenCalledTimes(2);
    });

    it('turns the one that was turned off on again instead of adding a second', async () => {
        saved = [savedSet(false, readTarget())];
        const screen = await openWindow();
        expect(screen.findByTestId('repeat-result.turn-off')).toBeNull();
        await screen.pressByTestIdAsync('repeat-result.save');
        expect(written()).toMatchObject([{ actionId: 'workflow.trigger.update', input: { automationId: 'repeat', triggerId: 'monthly', expectedRevision: 4, patch: { enabled: true } } }]);
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.done')).toBeTruthy());
    });

    it('opens the one that is on with Turn off, and turns off only its trigger', async () => {
        saved = [savedSet(true, readTarget())];
        const screen = await openWindow();
        await screen.pressByTestIdAsync('repeat-result.turn-off');
        expect(written()).toMatchObject([{ actionId: 'workflow.trigger.update', input: { triggerId: 'monthly', patch: { enabled: false } } }]);
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.deck')).toBeNull());
    });

    it('keeps the window and says why when the Home refuses', async () => {
        const answer = server.answer;
        server.answer = (call) => {
            if (call.actionId === 'workflow.trigger.add') throw new WorkflowActionError({ message: 'access_denied', rawCode: 'access_denied' });
            return answer(call);
        };
        const screen = await openWindow();
        await screen.pressByTestIdAsync('repeat-result.save');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.status')).toBeTruthy());
        expect(screen.findByTestId('repeat-result.done')).toBeNull();
        expect(screen.findByTestId('repeat-result.save')?.props.disabled).not.toBe(true);
    });

    it('makes one now as an ordinary Run for the days so far, and turns nothing on', async () => {
        const answer = server.answer;
        server.answer = (call) => {
            if (call.actionId === 'workflow.run.start') throw new WorkflowActionError({ message: 'access_denied', rawCode: 'access_denied' });
            return answer(call);
        };
        const screen = await openWindow();
        await screen.pressByTestIdAsync('repeat-result.make');
        const starts = written();
        expect(starts.map(call => call.actionId)).toEqual(['workflow.run.start']);
        expect(starts[0]).toMatchObject({ sessionId: SESSION, input: { source: { kind: 'inline' }, inputs: { period: { startDate: expect.any(String), endDate: expect.any(String) } } } });
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.status')).toBeTruthy());
    });

    it('stops saying that it is making one when that Run has ended', async () => {
        const answer = server.answer;
        server.answer = (call) => call.actionId === 'workflow.run.start'
            ? { admission: 'created', run: createWorkflowRunSummaryFixture({ id: String(call.input.runId), origin: { kind: 'direct', originSessionId: SESSION }, state: 'succeeded', finishedAt: '2026-09-08T10:01:00.000Z' }) }
            : answer(call);
        const screen = await openWindow();
        await screen.pressByTestIdAsync('repeat-result.make');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.open-made')).toBeTruthy());
        expect(screen.findByTestId('repeat-result.stop')).toBeNull();
    });
});

describe('the ways into it', () => {
    const chat = () => wrapWithSessionTranscriptSource(<>
        {[false, true].map(newest => <AnswerResults key={String(newest)} newest={newest}
            results={[{ kind: 'artifact', artifactId: 'report', bodyVersion: 1, title: 'Marketing in February' }]} />)}
    </>, { ...createTestSessionTranscriptSource({ serverId, sessionId: SESSION }), kind: 'app' });

    it('offers it once in a chat, under the newest answer', async () => {
        const both = await renderScreen(chat());
        await waitForHomeGovernance(() => expect(hosts(both, 'repeat-result.open')).toHaveLength(1));
        expect(hosts(both, 'transcript-results')).toHaveLength(2);
    });

    it('says when the next one comes under the newest answer only once one is on', async () => {
        saved = [savedSet(true, readTarget())];
        const both = await renderScreen(chat());
        await waitForHomeGovernance(() => expect(hosts(both, 'repeat-result.on')).toHaveLength(1));
        expect(both.findByTestId('repeat-result.open')).toBeNull();
    });

    it('offers it for a file the Agent saved itself while it answered, with the words that asked for it', async () => {
        const header = { v: 1, title: 'Marketing in February', mime: 'text/markdown' };
        const own = { ...ARTIFACT, header, rawHeader: header };
        getStorage().setState({ artifacts: { report: own } });
        const screen = await renderScreen(<ModalProvider><RepeatResultLine artifactId="report" bodyVersion={1} serverId={serverId} sessionId={SESSION} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.open')).toBeTruthy());
        await screen.pressByTestIdAsync('repeat-result.open');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.save')).toBeTruthy());
        await screen.pressByTestIdAsync('repeat-result.save');
        expect(written()).toMatchObject([{ actionId: 'workflow.trigger.add', input: { target: { definition: { blocks: [{ document: { text: PROMPT } }] } } } }]);
        await screen.unmount();
        const page = await renderScreen(<AuthProvider initialCredentials={null}><UseResultAgainButton size="small" iconOnly={false} artifact={{ ...own, provenance: { savedBy: { kind: 'agent', accountId: 'nora', sessionId: SESSION } } }} bodyVersion={1} serverId={serverId} /></AuthProvider>);
        expect(page.findByTestId('artifact:use-again')).toBeTruthy();
    });

    it('reopens the addressed chat schedule from a report made in a fresh Session', async () => {
        saved = [savedSet(true, readTarget())];
        const artifact: DecryptedArtifact = { ...ARTIFACT, provenance: { returned: { v: 1, at: 25,
            by: { kind: 'workflow_run', id: 'report-run', sessionId: 'fresh-worker-session' }, forSessionId: SESSION } } };
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false}
            artifact={artifact} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        expect(screen.findByTestId('artifact:use-again')).toBeTruthy();
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.every')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.every');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.turn-off')).toBeTruthy());
        expect(server.calls).toEqual(expect.arrayContaining([expect.objectContaining({ actionId: 'workflow.trigger.list',
            input: expect.objectContaining({ lifetimeSession: { sessionId: SESSION } }) })]));
    });

    it('offers nothing to somebody who may only read the conversation', async () => {
        const held = getStorage().getState().sessions[SESSION]!;
        getStorage().setState({ sessions: { [SESSION]: { ...held, accessLevel: 'view' } } });
        const screen = await renderScreen(<RepeatResultLine artifactId="report" bodyVersion={1} serverId={serverId} />);
        expect(screen.findByTestId('repeat-result.open')).toBeNull();
    });

    it.each([{ chat: 'no schedule', when: null }, { chat: 'one that comes every day', when: DAILY }])('asks which month for another one, and starts exactly that month, in a chat with $chat', async ({ when }) => {
        if (when) saved = [savedSet(true, readTarget(when), null, when.expression)];
        const answer = server.answer;
        server.answer = (call) => {
            if (call.actionId === 'workflow.run.start') throw new WorkflowActionError({ message: 'access_denied', rawCode: 'access_denied' });
            return answer(call);
        };
        const february = { ...ARTIFACT, createdAt: Date.parse('2026-03-02T12:00:00Z') };
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false} artifact={february} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.month')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.month');
        // The two before the one that is here, the nearest one chosen.
        await waitForHomeGovernance(() => expect(screen.findByTestId('result-month.2025-12')).toBeTruthy());
        expect(screen.findByTestId('result-month.2026-02')).toBeNull();
        await waitForHomeGovernance(() => expect(screen.findByTestId('result-month.make')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('result-month.make');
        expect(written()).toMatchObject([{ actionId: 'workflow.run.start', input: { inputs: { period: { startDate: '2026-01-01', endDate: '2026-01-31' } } } }]);
    });

    it.each([
        { kind: 'runWorkflow', ref: 'builtin:keep-going', inputs: {} },
        { kind: 'doAction', actionId: 'session.list', input: {} },
        { kind: 'notifyMe', message: 'Send the report', title: '', channels: [] },
    ] satisfies Parameters<typeof buildTriggerTarget>[0][])('keeps the repeating schedule and offers no month for $kind', async then => {
        const target = buildTriggerTarget(then);
        if (!target) throw new Error('test needs a runnable target');
        saved = [savedSet(true, target)];
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false}
            artifact={ARTIFACT} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => {
            const every = screen.findByTestId('use-again.every');
            expect(every?.findAll(node => node.props.children === 'repeatResult.every.month').length).toBeGreaterThan(0);
        });
        expect(screen.findByTestId('use-again.month')).toBeNull();
    });

    const openUseAgain = async (chat: Parameters<typeof createSessionFixture>[0]) => {
        const held = getStorage().getState().sessions[SESSION]!;
        getStorage().setState({ sessions: { [SESSION]: { ...createSessionFixture({ id: SESSION, serverId, metadata: held.metadata, ...chat }), sessionTurns: held.sessionTurns } } });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false}
            artifact={ARTIFACT} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.every')).toBeTruthy());
        return screen;
    };

    it('keeps the chat that made the result as a Bot, through the window its own menu opens', async () => {
        const screen = await openUseAgain({});
        expect(screen.findByTestId('keep-as-bot.make')).toBeNull();
        await screen.pressByTestIdAsync('use-again.bot');
        await waitForHomeGovernance(() => expect(screen.findByTestId('keep-as-bot.make')).toBeTruthy());
        expect(screen.findByTestId('keep-as-bot.name')?.props.placeholder).toBe('Marketing report');
    });

    it('offers no Bot where the chat belongs to somebody else', async () => {
        const screen = await openUseAgain({ accessLevel: 'edit' });
        expect(screen.findByTestId('use-again.bot')).toBeNull();
        expect(screen.findByTestId('use-again.bot-chat')).toBeNull();
    });

    const says = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
        screen.findByTestId(testID)?.findAll(node => typeof node.props.children === 'string').map(node => node.props.children) ?? [];

    it('names the Bot the chat already is, and opens its chat', async () => {
        const screen = await openUseAgain({ metadata: { path: '/shop', host: 'laptop', name: 'Marketing report', bot: { kind: 'bot' } } });
        expect(screen.findByTestId('use-again.bot')).toBeNull();
        expect(says(screen, 'use-again.bot-chat')).toContain('Marketing report');
        vi.mocked(router.navigate).mockClear();
        await screen.pressByTestIdAsync('use-again.bot-chat');
        await waitForHomeGovernance(() => expect(JSON.stringify(vi.mocked(router.navigate).mock.calls[0]?.[0])).toContain(SESSION));
    });

    const offerWorkflows = async () => {
        const { features } = createWorkflowActionHttpTransport({ fixtureResponse: async () => ({ ok: true, result: { definitions: [] } }), accountId: () => 'nora' });
        tryWriteServerEnabledBitInPlace(features, 'bots', true);
        home.answer(serverId, '/v1/features', { body: features });
        home.answer(serverId, '/v1/features/authenticated', { body: features });
        await act(async () => {
            getStorage().getState().applySettingsLocal({ experiments: true, featureToggles: { automations: true, workflows: true } });
            await getServerFeaturesSnapshot({ serverId, force: true });
        });
    };
    const FINISHED = { active: false, archivedAt: 1, latestTurnStatus: 'completed', encryptionMode: 'plain', ownerAccountId: 'nora', access: createSessionAccessFixture() } as const;
    const kindShown = (screen: Awaited<ReturnType<typeof renderScreen>>, kind: string) => screen.findByTestId(`save-setup.as:${kind}`) !== null;

    it('takes the name of a setup first, and hands it to the editor that saves it', async () => {
        await offerWorkflows();
        const screen = await openUseAgain(FINISHED);
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.setup')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.setup');
        await waitForHomeGovernance(() => expect(screen.findByTestId('save-setup.name')).toBeTruthy());
        expect(screen.findByTestId('save-setup.name')?.props.value).toBe('Marketing report');
        expect(['template', 'workflow', 'skill'].filter(kind => kindShown(screen, kind))).toEqual(['template', 'workflow', 'skill']);
        expect(says(screen, 'save-setup.paper')).toContain('Marketing report');
        await act(async () => { screen.changeTextByTestId('save-setup.name', '  '); });
        expect(screen.findByTestId('save-setup.continue')?.props.disabled).toBe(true);
        await act(async () => { screen.changeTextByTestId('save-setup.name', 'Monthly marketing'); });
        await screen.pressByTestIdAsync('save-setup.continue');
        // It saves nothing itself: the Workflow's own panel stands there next, with that name.
        await waitForHomeGovernance(() => expect(screen.findByTestId('discussion-pattern-capture')).toBeTruthy());
        expect(screen.findByTestId('save-setup.name')).toBeNull();
        expect(written().map(call => call.actionId)).not.toContain('workflow.definition.create');
    });

    it('asks for no name where a template gets its own in the next step', async () => {
        await offerWorkflows();
        const screen = await openUseAgain(FINISHED);
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.setup')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.setup');
        await waitForHomeGovernance(() => expect(screen.findByTestId('save-setup.name')).toBeTruthy());
        await screen.pressByTestIdAsync('save-setup.as:template');
        expect(screen.findByTestId('save-setup.name')?.props).toMatchObject({ value: '', editable: false });
        expect(screen.findByTestId('save-setup.continue')?.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync('save-setup.as:workflow');
        expect(screen.findByTestId('save-setup.name')?.props.value).toBe('Marketing report');
    });

    const RUN = 'c0af8351-0f52-43bd-8777-1ddc0660b040';
    const openRunResult = async (change: { canEdit?: boolean; files?: boolean } = {}) => {
        await offerWorkflows();
        const target = readTarget();
        if (target.kind !== 'inline') throw new Error('test needs an inline method');
        const definition = { ...target.definition, blocks: target.definition.blocks.map(block => block.kind === 'step' && change.files
            ? { ...block, document: { ...block.document, text: '@sales.csv', references: [{ kind: MENTION_KIND_V1.file, ref: 'file:sales.csv', token: '@sales.csv', label: 'sales.csv' }] } } : block) };
        const run = WorkflowRunGetResultV1Schema.parse({
            run: createWorkflowRunSummaryFixture({ id: RUN, state: 'succeeded', machineId: 'machine-1', ownerAccountId: 'nora', origin: { kind: 'direct', originSessionId: SESSION } }),
            authoredDefinition: definition, definition, checkpoint: null, callerAccess: { canEdit: change.canEdit ?? true },
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, inputs: {}, metadata: { title: 'Marketing numbers' },
                machineId: 'machine-1', executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-1', directory: '/shop', checkoutRootPath: '/shop' } },
                origin: { kind: 'direct', originSessionId: SESSION }, materializedLeaves: [], frozenChildren: {} },
        });
        const answer = server.answer;
        server.answer = call => call.actionId === 'workflow.run.get' ? run : answer(call);
        const artifact: DecryptedArtifact = { ...ARTIFACT, provenance: { returned: { v: 1, at: 25, by: { kind: 'workflow_run', id: RUN, sessionId: SESSION } } } };
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false}
            artifact={artifact} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        expect(server.calls.filter(call => call.actionId === 'workflow.run.get')).toHaveLength(0);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(server.calls.filter(call => call.actionId === 'workflow.run.get')).toHaveLength(1));
        return screen;
    };

    it.each([{ files: false, subtitle: 'repeatResult.sameSteps' }, { files: true, subtitle: 'repeatResult.sameStepsAndFiles' }])(
        'repeats the Run that made it in the window its own page opens, and promises files only where it had some ($files)', async ({ files, subtitle }) => {
            const screen = await openRunResult({ files });
            await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.exact')).toBeTruthy());
            expect(says(screen, 'use-again.exact')).toContain(subtitle);
            vi.mocked(router.push).mockClear();
            await screen.pressByTestIdAsync('use-again.exact');
            await waitForHomeGovernance(() => expect(router.push).toHaveBeenCalled());
            const href = String(vi.mocked(router.push).mock.calls[0]?.[0]);
            expect(href).toContain(RUN);
            expect(href).toContain('runAgain=1');
        });

    it('offers no exact repeat to somebody who may not run it again', async () => {
        const screen = await openRunResult({ canEdit: false });
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.setup')).toBeTruthy());
        expect(screen.findByTestId('use-again.exact')).toBeNull();
    });

    it('saves what a Run did as a Skill or a Workflow, and keeps the Skill\'s steps there after the menu closed', async () => {
        const screen = await openRunResult();
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.setup')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.setup');
        await waitForHomeGovernance(() => expect(screen.findByTestId('save-setup.name')).toBeTruthy());
        expect(screen.findByTestId('save-setup.name')?.props.value).toBe('Marketing numbers');
        expect(['template', 'workflow', 'skill'].filter(kind => kindShown(screen, kind))).toEqual(['workflow', 'skill']);
        await screen.pressByTestIdAsync('save-setup.as:skill');
        await screen.pressByTestIdAsync('save-setup.continue');
        await waitForHomeGovernance(() => expect(screen.findByTestId('discussion-pattern-capture')).toBeTruthy());
        expect(screen.findByTestId('use-again.setup')).toBeNull();
    });

    it('opens the Workflow editor with the Run\'s steps under the name somebody gave it, and saves nothing itself', async () => {
        const screen = await openRunResult();
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.setup')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.setup');
        await waitForHomeGovernance(() => expect(screen.findByTestId('save-setup.name')).toBeTruthy());
        await act(async () => { screen.findByTestId('save-setup.name')?.props.onChangeText('Numbers every time'); });
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('save-setup.continue');
        const opened = vi.mocked(router.push).mock.calls.map(([href]) => href).find(href => typeof href === 'object' && href.pathname === '/workflows/new');
        const seedId = typeof opened === 'object' ? opened.params?.reviewedRunSeedId : undefined;
        expect(readWorkflowReviewedRunSeed(String(seedId), getStorage().getState().profileScope)).toMatchObject({ name: 'Numbers every time', definition: { blocks: [{}] } });
        expect(written().filter(call => call.actionId.startsWith('workflow.definition'))).toEqual([]);
        // The window leaves with its own closing motion; gone is its end.
        await waitForHomeGovernance(() => expect(screen.findByTestId('save-setup.name')).toBeNull());
    });

    it('uses one Run read for the opened result and made-month choices', async () => {
        server.readRunsOverHttp = true;
        const runId = 'c0af8351-0f52-43bd-8777-1ddc0660b040';
        const now = Date.parse('2026-03-02T12:00:00Z');
        const session = getStorage().getState().sessions[SESSION]!;
        getStorage().setState({ sessions: { [SESSION]: { ...session, sessionTurns: { v: 1, sessionId: SESSION, updatedAt: TURN.updatedAt, turns: [{
            ...TURN, workflowInvocation: { runId, invocationRecordId: 'made-month' },
        }] } } } });
        const target = readTarget();
        if (target.kind !== 'inline') throw new Error('test needs an inline method');
        const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'nora', machineId: 'machine-1',
            state: 'succeeded', origin: { kind: 'direct', originSessionId: SESSION } });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition: target.definition, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'inline' }, inputs: { period: { startDate: '2026-01-01', endDate: '2026-01-31' } },
                machineId: 'machine-1', executionTarget: { kind: 'session' }, origin: { kind: 'direct', originSessionId: SESSION },
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/shop', checkoutRootPath: '/shop' } },
                authorization: { principal: { kind: 'host' } } },
        });
        if (!accepted.ok) throw new Error(accepted.error.code);
        const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId: 'nora', runId, acceptedSnapshot: accepted.snapshot });
        const path = '/v3/automations/runs/workflow-storage';
        home.answer(serverId, `POST ${path}`, { body: { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null,
            keyCensus: { runId, ownerAccountId: 'nora', visibleTeamId: null, encryptionMode: 'plain', access: 'owner',
                ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } } });
        const artifact: DecryptedArtifact = { ...ARTIFACT, createdAt: now,
            provenance: { returned: { v: 1, at: now, by: { kind: 'workflow_run', id: runId, sessionId: SESSION } } } };
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small"
            iconOnly={false} artifact={artifact} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.month')).toBeTruthy());
        // The menu reads it while it is open; the window takes that reading.
        await waitForHomeGovernance(() => expect(home.requestsFor(path)).toHaveLength(1));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        await screen.pressByTestIdAsync('use-again.month');
        // Accept January from the Run, even though the Artifact title says February.
        await waitForHomeGovernance(() => expect(screen.findByTestId('result-month.2025-11')).toBeTruthy());
        expect(screen.findByTestId('result-month.2026-01')).toBeNull();
        expect(server.calls.filter(call => call.actionId === 'workflow.run.get' && call.input.runId === runId)).toHaveLength(1);
        expect(home.requestsFor(path).map(request => request.input).filter(input => {
            const read = input as { operation?: string; runId?: string } | null;
            return read?.operation === 'get' && read.runId === runId;
        })).toHaveLength(1);
    });

    it('recovers the same chat month Run after closing the review with a lost answer', async () => {
        const runId = 'c0af8351-0f52-43bd-8777-1ddc0660b040';
        const now = Date.parse('2026-03-02T12:00:00Z');
        const february: DecryptedArtifact = { ...ARTIFACT, createdAt: now,
            provenance: { returned: { v: 1, at: now, by: { kind: 'workflow_run', id: runId, sessionId: SESSION } } } };
        const target = readTarget();
        if (target.kind !== 'inline') throw new Error('test needs an inline method');
        const edited = 'Summarize last month with a separate section for online sales.';
        saved = [savedSet(true, { ...target, definition: { ...target.definition,
            blocks: target.definition.blocks.map(block => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: edited } } : block),
        } })];
        const previous = WorkflowRunGetResultV1Schema.parse({
            run: createWorkflowRunSummaryFixture({ id: runId, state: 'succeeded', origin: { kind: 'direct', originSessionId: SESSION } }),
            authoredDefinition: target.definition, definition: target.definition, checkpoint: null, callerAccess: { canEdit: true },
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' },
                inputs: { period: { startDate: '2026-02-01', endDate: '2026-02-28' } },
                machineId: 'machine-1', executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-1', directory: '/shop', checkoutRootPath: '/shop' } },
                origin: { kind: 'direct', originSessionId: SESSION }, materializedLeaves: [], frozenChildren: {} },
        });
        const answer = server.answer;
        let lost = false;
        server.answer = (call) => {
            if (call.actionId === 'workflow.run.get' && call.input.runId === runId) return previous;
            if (call.actionId !== 'workflow.run.start') return answer(call);
            if (!lost) {
                lost = true;
                throw new WorkflowActionError({ message: 'outcome_unknown', rawCode: 'outcome_unknown' });
            }
            return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: String(call.input.runId),
                origin: { kind: 'direct', originSessionId: SESSION }, state: 'succeeded' }) };
        };
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false}
            artifact={february} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        const openMonth = async () => {
            await screen.pressByTestIdAsync('artifact:use-again');
            await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.month')).toBeTruthy());
            await screen.pressByTestIdAsync('use-again.month');
            await waitForHomeGovernance(() => expect(screen.findByTestId('result-month.make')?.props.disabled).toBe(false));
        };
        await openMonth();
        await screen.pressByTestIdAsync('result-month.2025-12');
        await screen.pressByTestIdAsync('result-month.make');
        await waitForHomeGovernance(() => expect(screen.findByTestId('result-month.status')).toBeTruthy());
        await act(async () => { Modal.hideAll(); });
        await openMonth();
        await screen.pressByTestIdAsync('result-month.make');
        const starts = written().filter(call => call.actionId === 'workflow.run.start');
        expect(starts).toHaveLength(2);
        expect(starts[0]).toMatchObject({ sessionId: SESSION, input: {
            source: { kind: 'inline', definition: { blocks: [{ document: { text: edited } }] } },
            inputs: { period: { startDate: '2025-12-01', endDate: '2025-12-31' } },
        } });
        expect(starts[0]?.input.source).not.toHaveProperty('replay');
        expect(starts[1]).toEqual(starts[0]);
    });

    it('chooses no month while it is not known which one the result is about', async () => {
        const unnamed = { ...ARTIFACT, title: 'Marketing report' };
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false} artifact={unnamed} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.month')).toBeTruthy());
        await screen.pressByTestIdAsync('use-again.month');
        await waitForHomeGovernance(() => expect(screen.findByTestId('result-month.make')).toBeTruthy());
        expect(screen.findByTestId('result-month.make')?.props.disabled).toBe(true);
    });

    it('offers nothing for a file no conversation gave back', async () => {
        const header = { v: 1, title: 'Notes', mimeType: 'text/plain' };
        const screen = await renderScreen(<UseResultAgainButton size="small" iconOnly={false} artifact={{ ...ARTIFACT, header, rawHeader: header, provenance: undefined }} bodyVersion={1} serverId={serverId} />);
        expect(screen.findByTestId('artifact:use-again')).toBeNull();
    });
    it('offers nothing for what a Run without a conversation gave back: no chat could get the next report', async () => {
        const artifact: DecryptedArtifact = { ...ARTIFACT, provenance: { returned: { v: 1, at: 25, by: { kind: 'workflow_run', id: 'run-without-a-chat' } } } };
        const screen = await renderScreen(<UseResultAgainButton size="small" iconOnly={false} artifact={artifact} bodyVersion={1} serverId={serverId} />);
        expect(screen.findByTestId('artifact:use-again')).toBeNull();
    });
});

describe('When something happens…', () => {
    const MAIL = { pluginId: 'example.mail', localId: 'message-arrived' };
    const SHOP = { pluginId: 'example.shop', localId: 'sale-ended' };
    const eligible = ({ pluginId, localId }: typeof MAIL, title: string) => DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({ event: {
        id: `${pluginId}/${localId}`, identity: { pluginId, localId }, occurrenceId: `capture-${pluginId}`, sourceCustody: { kind: 'development', registeredRootId: 'root' },
        title, description: null, payloadSchema: { type: 'object', additionalProperties: false },
        automation: { v: 1, eligible: true, source: { sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull'],
            sourceConfigSchema: { type: 'object', additionalProperties: false }, setupActionRef: { pluginId, localId: 'setup' } } },
    }, setupAction: { id: `${pluginId}/setup`, identity: { pluginId, localId: 'setup' }, occurrenceId: `capture-${pluginId}`, title: 'Set up', description: null,
        inputSchema: { type: 'object', additionalProperties: false }, inputHints: null } });
    /** What the plugin's own setup gives back. */
    const sourceOf = (eventRef: typeof MAIL, displayLabel: string) => ({ kind: 'pluginEvent' as const, enabled: true, eventRef, sourceInstanceId: 'orders', sourceContractVersion: 1,
        sourceConfig: { folder: displayLabel }, displayLabel, filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: { machineId: 'laptop', pluginId: eventRef.pluginId, materializationId: 'mail-1' } } });
    /** The saved one as a Home lists it: which source it follows stays in its private setup. */
    const eventSet = (eventRef: typeof MAIL, enabled = true, revision = 1): WorkflowTriggerSetV1 => WorkflowTriggerSetV1Schema.parse({ ...savedSet(true, readTarget()), automationId: 'event', revision, enabled,
        triggers: [{ id: 'arrives', revision: 1, createdAt: 1, updatedAt: 1, kind: 'pluginEvent', enabled, eventRef, sourceSelectorId: 'b0c6a7b8-6f43-4a5e-9d3c-2f1e0d9c8b7a',
            sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: 'sealed' }] });
    const catalog = { failed: false, events: [] as readonly ReturnType<typeof eligible>[], reads: 0 };
    let dispositions: readonly unknown[] = [];

    beforeEach(() => {
        rpc.reset();
        catalog.failed = false;
        catalog.events = [eligible(MAIL, 'A message arrives'), eligible(SHOP, 'A sale ends')];
        catalog.reads = 0;
        dispositions = [];
        rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => {
            catalog.reads += 1;
            if (catalog.failed) throw new Error('the computer is off');
            return { protocolVersion: 1, projection: { v: 2, generation: 1, installedPackagesById: Object.fromEntries([['example.mail', 'Mail'], ['example.shop', 'Shop']].map(([id, displayName]) =>
                [id, { id, displayName, version: '1.0.0', enabled: true, source: { kind: 'path', locator: `/plugins/${id}` } }])), familiesById: {} }, automationEligibleEvents: [...catalog.events] } as never;
        });
        const held = getStorage().getState().sessions[SESSION]!;
        getStorage().setState({ sessions: { [SESSION]: { ...held, metadata: { ...held.metadata!, machineId: 'laptop' } } } });
        // The Home's own row of that computer: no question reaches a computer its Home doesn't know.
        const machine = createPlainMachineRowFixture({ id: 'laptop', accountId: 'nora' });
        home.answer(serverId, '/v1/machines/laptop', { body: { machine } });
        getStorage().getState().applyMachines([createAnsweredMachineFixture({ id: 'laptop', activeAt: Date.now(), storageMode: 'plain', access: machine.access })], true, { sourceServerId: serverId, sourceAccountId: 'nora' });
        getStorage().getState().markMachineListSettled(serverId);
        server.answer = ({ actionId, input }) => {
            if (actionId === 'workflow.trigger.list') return { sets: saved };
            if (actionId === 'workflow.run.list') return { runs: [], metadataByRunId: {}, triggerDispositions: dispositions };
            const at = saved.findIndex(({ automationId }) => automationId === (input.automationId ?? 'event'));
            const previous = saved[at];
            const patch = input.patch as { enabled?: boolean; trigger?: { eventRef?: typeof MAIL } } | undefined;
            const trigger = (input.trigger ?? patch?.trigger) as { eventRef: typeof MAIL } | undefined;
            if (actionId === 'workflow.trigger.update' && previous && previous.revision !== input.expectedRevision) throw new WorkflowActionError({ message: 'revision_conflict', rawCode: 'revision_conflict' });
            const enabled = patch?.enabled !== false;
            const revision = (previous?.revision ?? 0) + 1;
            const set = previous && previous.automationId !== 'event' ? { ...previous, revision, enabled, triggers: previous.triggers.map(each => ({ ...each, enabled })) }
                : eventSet(trigger?.eventRef ?? (previous!.triggers[0] as unknown as { eventRef: typeof MAIL }).eventRef, enabled, revision);
            saved = at < 0 ? [...saved, set] : saved.map((each, index) => index === at ? set : each);
            return { set, triggerId: set.triggers[0]!.id };
        };
    });

    const openMenu = async () => {
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><ModalProvider><UseResultAgainButton size="small" iconOnly={false}
            artifact={ARTIFACT} bodyVersion={1} serverId={serverId} /></ModalProvider></AuthProvider>);
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.event')).toBeTruthy());
        return screen;
    };
    type Screen = Awaited<ReturnType<typeof openMenu>>;
    const reopenMenu = async (screen: Screen) => {
        await screen.pressByTestIdAsync('artifact:use-again');
        await waitForHomeGovernance(() => expect(screen.findByTestId('use-again.event')).toBeTruthy());
    };
    const openEventWindow = async (screen: Screen, ready: string) => {
        await screen.pressByTestIdAsync('use-again.event');
        await waitForHomeGovernance(() => expect(screen.findByTestId(ready)).toBeTruthy());
    };
    const says = (screen: Screen, testID: string) => screen.findByTestId(testID)?.findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join(' | ') ?? '';
    const choice = (eventRef: typeof MAIL) => `repeat-event.choice:event:${eventRef.pluginId}/${eventRef.localId}`;
    /** Presses through the setup as its plugin's own form would answer. */
    const setUp = async (screen: Screen, source: ReturnType<typeof sourceOf>) => {
        await waitForHomeGovernance(() => expect(screen.root.findAllByType(PluginEventAutomationEditor)).toHaveLength(1));
        await act(async () => { screen.root.findByType(PluginEventAutomationEditor).props.onComplete(source); });
    };

    it('says what the row is for, and reads no computer before somebody looks', async () => {
        const screen = await openMenu();
        expect(says(screen, 'use-again.event')).toContain('repeatResult.event.menuBody');
        expect(catalog.reads).toBe(0);
    });

    it('sets up where it comes from, turns it on with the words that asked for the result, and shows it on', async () => {
        const screen = await openMenu();
        await openEventWindow(screen, choice(MAIL));
        expect(screen.findByTestId('repeat-event.save')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync(choice(MAIL));
        // Nothing is written for an event that nobody said the source of.
        expect(screen.findByTestId('repeat-event.save')).toBeNull();
        await screen.pressByTestIdAsync('repeat-event.set-up');
        await setUp(screen, sourceOf(MAIL, 'Orders inbox'));
        expect(says(screen, 'repeat-event.edit-source')).toContain('Orders inbox');
        await screen.pressByTestIdAsync('repeat-event.save');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-event.done')).toBeTruthy());
        expect(written().filter(call => call.actionId === 'workflow.trigger.add')).toMatchObject([{ input: { lifetimeSession: { sessionId: SESSION }, repeatResult: true,
            trigger: { kind: 'pluginEvent', eventRef: MAIL, sourceInstanceId: 'orders' }, target: { kind: 'inline', definition: { blocks: [{ document: { text: expect.stringContaining(PROMPT) } }] } } } }]);
        expect(screen.findByTestId(choice(MAIL))).toBeNull();
        await screen.pressByTestIdAsync('repeat-event.done');
        await reopenMenu(screen);
        await waitForHomeGovernance(() => expect(says(screen, 'use-again.event')).toContain('repeatResult.event.onLine'));
        await openEventWindow(screen, 'repeat-event.turn-off');
        expect(screen.findByTestId(choice(MAIL))?.props.accessibilityState ?? screen.findByTestId(choice(MAIL))?.props).toMatchObject({ checked: true });
    });

    it('changes the event of the one that is on, and keeps the one', async () => {
        saved = [eventSet(MAIL)];
        const screen = await openMenu();
        await openEventWindow(screen, choice(SHOP));
        await screen.pressByTestIdAsync(choice(SHOP));
        await screen.pressByTestIdAsync('repeat-event.set-up');
        await setUp(screen, sourceOf(SHOP, 'Spring sale'));
        await screen.pressByTestIdAsync('repeat-event.save');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-event.done')).toBeTruthy());
        expect(written().filter(call => call.actionId.startsWith('workflow.trigger.'))).toMatchObject([{ actionId: 'workflow.trigger.update',
            input: { automationId: 'event', triggerId: 'arrives', expectedRevision: 1, patch: { enabled: true, trigger: { eventRef: SHOP } } } }]);
        expect(saved).toHaveLength(1);
        await screen.pressByTestIdAsync('repeat-event.change');
        expect(screen.findByTestId('repeat-event.turn-off')).toBeTruthy();
    });

    it('turns it off, and Undo turns the same one on again', async () => {
        saved = [eventSet(MAIL)];
        const screen = await openMenu();
        await openEventWindow(screen, 'repeat-event.turn-off');
        await screen.pressByTestIdAsync('repeat-event.turn-off');
        await waitForHomeGovernance(() => expect(saved[0]?.enabled).toBe(false));
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-event.strip')).toBeNull());
        const notice = readPresentationNotice();
        expect(notice?.message).toBe('repeatResult.event.turnedOff');
        await act(async () => { notice?.undo?.run(); });
        await waitForHomeGovernance(() => expect(saved).toMatchObject([{ automationId: 'event', enabled: true, triggers: [{ id: 'arrives', enabled: true }] }]));
    });

    it('leaves the monthly one on when the event is turned off, and the other way round', async () => {
        saved = [savedSet(true, readTarget()), eventSet(MAIL)];
        const screen = await openMenu();
        await waitForHomeGovernance(() => {
            expect(says(screen, 'use-again.every')).toContain('repeatResult.on');
            expect(says(screen, 'use-again.event')).toContain('repeatResult.event.onLine');
        });
        await openEventWindow(screen, 'repeat-event.turn-off');
        await screen.pressByTestIdAsync('repeat-event.turn-off');
        await waitForHomeGovernance(() => expect(saved.map(({ automationId, enabled }) => [automationId, enabled])).toEqual([['repeat', true], ['event', false]]));
        saved = [savedSet(true, readTarget()), eventSet(MAIL)];
        await reopenMenu(screen);
        await screen.pressByTestIdAsync('use-again.every');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-result.turn-off')).toBeTruthy());
        await screen.pressByTestIdAsync('repeat-result.turn-off');
        await waitForHomeGovernance(() => expect(saved.map(({ automationId, enabled }) => [automationId, enabled])).toEqual([['repeat', false], ['event', true]]));
    });

    it('draws a day only where one really came', async () => {
        saved = [eventSet(MAIL)];
        const at = Date.now();
        dispositions = (['admitted_ran', 'filter_rejected'] as const).map((disposition, index) => AutomationTriggerDispositionEntryV1Schema.parse({
            v: 1, id: disposition, triggerId: 'arrives', automationId: 'event', disposition, observedAt: at - index, contentLocked: false }));
        const screen = await openMenu();
        await openEventWindow(screen, 'repeat-event.turn-off');
        const papers = () => screen.root.findAll(node => typeof node.type === 'string' && String(node.props.testID).startsWith('repeat-event.strip:came-'));
        await waitForHomeGovernance(() => expect(papers()).toHaveLength(1));
    });

    it('offers to read again what the computer could not tell, and says when it tells of nothing', async () => {
        catalog.failed = true;
        const screen = await openMenu();
        await openEventWindow(screen, 'repeat-event.failed');
        expect(catalog.reads).toBeGreaterThan(0);
        catalog.failed = false;
        catalog.events = [];
        await screen.pressByTestIdAsync('repeat-event.retry');
        await waitForHomeGovernance(() => expect(screen.findByTestId('repeat-event.empty')).toBeTruthy());
        expect(screen.findByTestId('repeat-event.save')?.props.disabled).toBe(true);
    });

    it('finds one of many by its name or its plugin', async () => {
        catalog.events = [eligible(SHOP, 'A sale ends'), ...Array.from({ length: 9 }, (_, index) => eligible({ pluginId: 'example.mail', localId: `event-${index}` }, `Message ${index}`))];
        const screen = await openMenu();
        await openEventWindow(screen, 'repeat-event.search');
        const all = catalog.events.map(({ event }) => choice(event.identity));
        const shown = () => all.filter(testID => screen.findByTestId(testID) !== null);
        const search = (text: string) => act(async () => { screen.findByTestId('repeat-event.search')?.props.onChangeText(text); });
        expect(shown()).toEqual(all);
        await search('sale');
        expect(shown()).toEqual([choice(SHOP)]);
        // No event is called "mail": only its plugin is.
        await search('mail');
        expect(shown()).toEqual(all.slice(1));
    });
});

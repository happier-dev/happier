/// <reference lib="dom" />
// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readVoiceHostText, type VoiceHostTextNow } from '@/voice/session/types';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { BrowserAutomationActionRequestV1Schema, BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { VoiceWaitingApprovals } from '@/components/voice/presence/VoiceWaitingApproval';
import { createSessionFixture, invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { loadBrowserAutomationMachineForTests, loadBrowserDaemonRuntimeForTests } from '@/dev/testkit/harness/browserDaemonRuntime';
import { voiceRunActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit';
import { createRealtimeBargeInCoordinator } from '../runtime/realtime/createRealtimeBargeInCoordinator';
import type { BrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { createReviewedFormPage } from '../../../../cli/src/daemon/browser/automation/adapters/reviewedForm.testkit';
import type { StreamBackgroundTaskTurn } from '../../../../cli/src/providers/broker/backgroundTaskStreaming';

vi.mock('@/components/ui/media/annotation/AnnotatorCanvas', async () => await import('@/components/ui/media/annotation/AnnotatorCanvas.web'));

const machineEffect = vi.fn<(input: unknown, signal?: AbortSignal, context?: ActionExecutorContext) => Promise<unknown>>();

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { admitVoiceVisualTurn, createVoiceToolHandlers } = await import('../tools/handlers');
const { beginVoiceSessionRuntimePreparation, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot, getVoiceSessionAttemptId } = await import('../session/voiceSessionStore');
const { registerVoiceGlancePresentation } = await import('@/components/voice/presence/voiceCompanionSectionReveal');
const { beginLocalVoiceSpokenDecisionLedger, createVoiceSpokenDecisionLedger, registerActiveVoiceDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
const { createRealtimeToolBarrierForVoiceHandlers } = await import('../tools/defaultRealtimeToolBarrier');
const { runVoiceAgentTurnWithTools } = await import('../local/runVoiceAgentTurnWithTools');
const { attachVoiceAgentActionEffectId } = await import('../agent/types');
const { readVoicePrivacySettings } = await import('@/sync/domains/settings/readVoicePrivacySettings');
const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('../session/voiceAdapterRegistry');
const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('../agent/voiceAgentGlobalSessionId');
const { VoiceBrowserWorkCard, resolveVoiceBrowserWorkAnnouncement } = await import('@/components/voice/presence/VoiceBrowserWorkCard');
const { VoiceSharingTrigger, VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
const { storage } = await import('@/sync/domains/state/storage');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { writeApprovalRequestArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { publishRegisteredBrowserViews, registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');

const DRAFT = `
  <form action="https://mail.example.test/send">
    <label>To <input id="to" name="to"></label>
    <label>Subject <input id="subject" name="subject"></label>
    <button id="send">Send</button>
  </form>`;
const initial = { profileScope: storage.getState().profileScope, settingsScope: storage.getState().settingsScope, settings: storage.getState().settings };

/** Voice shares a real form with Allow Use; the Machine decides, admits input and works on that document as it does live. */
async function shareDraft(custodian?: Readonly<{ accountId: string; displayName: string }>) {
    const accountId = 'alice';
    const serverId = await home.addHome({ name: 'Mail', serverUrl: 'https://voice-mail.test', serverIdentityId: 'srv_voice_mail', accountId, currentAccount: true });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    const features = FeaturesResponseSchema.parse({ features: { browser: {
        enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true }, automation: { enabled: true },
    } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });
    storage.setState({ profileScope: scope });
    const snapshotFields: NonNullable<Parameters<typeof createReviewedFormPage>[0]> = [];
    const page = await createReviewedFormPage(snapshotFields);
    document.body.innerHTML = DRAFT;
    const sent: string[] = [];
    const site = { respond: () => {}, yields: true };
    document.querySelector('form')!.addEventListener('submit', event => {
        event.preventDefault();
        sent.push(document.querySelector<HTMLInputElement>('#to')!.value);
        site.respond();
    });
    const controls: string[] = [];
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const machineId = 'laptop';
    const machine = await loadBrowserAutomationMachineForTests(page.adapter);
    machineEffect.mockImplementation((input, signal, context) => {
        const { actionKind } = BrowserAutomationActionRequestV1Schema.parse(input);
        return machine.routes.dispatch(`browser.automation.${actionKind === 'getStatus' ? 'status' : actionKind}`, input, { ...context, signal });
    });
    /** What the Machine would ask the person before doing it. This Machine has nobody to ask, so its question comes back as a refusal. */
    const asks: string[] = [];
    // The Machine that runs a step also replays it once the person approved it, through the real Action executor.
    const account = await captureLazyActionAccountContext(serverId);
    const read = (artifactId: string) => account.fetchArtifact(artifactId);
    const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
        approvalsGet: async ({ artifactId }) => {
            const artifact = await read(artifactId);
            const matched = artifact?.header && typeof artifact.body === 'string'
                ? approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body) : null;
            return matched?.family === 'built_in' ? matched.request : null;
        },
        approvalsUpdate: async ({ artifactId, request }) => {
            const written = await writeApprovalRequestArtifact({ artifactId, request, read,
                write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis) });
            publishHomeAccountChange(serverId, [artifactId]);
            return written;
        },
        isApprovalExecutionOriginCurrent: async () => true,
        runtimeActionExecute: ({ input, context }) => machineEffect(input, context.signal ?? undefined, context),
    }));
    for (const actionId of ['browser.automation.setValue', 'browser.automation.select', 'browser.automation.press', 'browser.automation.tap',
        'browser.automation.type', 'browser.automation.drag', 'browser.automation.scroll', 'browser.automation.navigate',
        'browser.automation.queryElements', 'browser.automation.waitFor', 'browser.automation.click', 'browser.automation.semanticSnapshot',
        'browser.automation.status', 'browser.automation.getInteractionState', 'browser.view.open'] as const) {
        const onMachine = async (input: unknown, request: Readonly<{ requestId?: string; signal?: AbortSignal | null; requestHeaders: Headers }>) => {
            const settled = await daemon.execute(actionId, input, { serverId, serverIdentityId: 'srv_voice_mail', runtimeAccountId: accountId,
                actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }), actionCaller: { kind: 'host' }, actionRequestId: request.requestId,
                interactivePresentation: 'unavailable', surface: 'ui', ...(request.signal ? { signal: request.signal } : {}),
                // Home lowers the App's own sign-in only when the App says that nobody pressed.
                authority: request.requestHeaders.get(AUTHORITY_CEILING_HEADER_V1) === 'account_automation' ? 'account_automation' : 'present_user' });
            if (!settled.ok && settled.errorCode === 'action_interactive_review_required') asks.push(actionId);
            return settled.ok ? settled.result : settled;
        };
        const common = { actionId, machineId, tokenEpoch: 0, execute: onMachine,
            failure: (result: unknown) => ActionExecuteFailureSchema.safeParse(result).data ?? null };
        await answerExternalActionAccountForHome(home, serverId, { ...common, requesterInvocation: 'none', ...(custodian ? { custodian } : {}) });
    }
    await answerExternalActionAccountForHome(home, serverId, {
        actionId: 'approval.request.decide', machineId, tokenEpoch: 0, requesterInvocation: 'none',
        async execute(input, { requestId }) {
            const settled = await daemon.execute('approval.request.decide', input, { serverId, serverIdentityId: 'srv_voice_mail',
                runtimeAccountId: accountId, actionCaller: { kind: 'host' }, actionRequestId: requestId,
                surface: 'ui', authority: 'present_user' });
            return settled.ok ? settled.result : settled;
        },
    });
    for (const kind of ['takeControl', 'handBack'] as const) {
        await answerExternalActionAccountForHome(home, serverId, {
            actionId: `browser.control.${kind}`, machineId, tokenEpoch: 0, requesterInvocation: 'none',
            async execute(input) {
                const { commandId } = input as { commandId: string };
                if (!site.yields) {
                    return { v: 1, commandId, status: 'failed', error: { code: 'view_not_found', message: 'The tab is gone' } };
                }
                controls.push(kind);
                const holder = { browserSessionId: page.browserSessionId, viewId: page.viewId, authority: 'present_user' } as const;
                await (kind === 'takeControl' ? machine.service.recordHumanInput(holder) : machine.service.handBack(holder));
                return { v: 1, commandId, status: 'dispatched', adapterKind: 'externalUrl', events: [] };
            },
        });
    }

    const snapshot = { adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, status: 'connecting', mode: 'idle', canStop: true } as const;
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const feature = await preparation.visualFeature;
    if (!feature?.available) throw new Error('Expected the installed visual feature');
    preparation.adopt({ ...snapshot, status: 'connected' });
    const row = { key: 'draft', browserSessionId: page.browserSessionId, viewId: page.viewId,
        navigationGeneration: page.readGeneration(), url: 'https://mail.example.test/', title: 'Mail', platform: 'web' as const };
    const picker = feature.mountVoiceBrowserPicker({
        machineId, accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        processingDestination: 'Voice', imageDestination: 'Voice', listViews: () => [row],
        readView: () => ({ ...row, navigationGeneration: page.readGeneration() }),
    }, new AbortController().signal);
    expect(picker?.disclose({ key: 'draft', access: 'use' })?.share()).toBe(true);
    expect(feature.readVoiceVisualSelection(getVoiceSessionAttemptId())).not.toBeNull();
    // The mounted Browser holds the tab, which has moved on since it was shared.
    let view: typeof row & Readonly<{ target: unknown; adapterKind: string; currentUrl: string; automationController?: unknown }> = {
        ...row, target: { kind: 'externalUrl', targetId: page.viewId, url: 'https://mail.example.test/compose' },
        adapterKind: 'chromiumSidecar', currentUrl: 'https://mail.example.test/compose' };
    machine.service.subscribeBrowserEvents(event => {
        if (event.kind !== 'controllerChanged') return;
        view = { ...view, automationController: event.state };
        publishRegisteredBrowserViews();
    });
    const mountBrowser = () => registerBrowserRuntimeControlAdapter({ browserSessionId: page.browserSessionId, managedAutomationMachineId: machineId,
        control: { accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            readState: () => ({ viewsById: { [page.viewId]: view } }) } as unknown as BrowserRuntimeControlAdapter }); // The card only reads the view.
    let unmountBrowser = mountBrowser();

    const heard: { text: string; continues: boolean }[] = []; // What the call's model hears after its tool call was answered.
    const announcements: string[] = [];
    const announcementSignals: AbortSignal[] = [];
    const interruptReply = vi.fn(async () => {});
    registerVoiceAdapters([{ id: snapshot.adapterId, engineKind: 'local', interrupt: interruptReply, resolveContextChannel: () => ({ hostAuthoredContext: 'session_context',
        sendContextualUpdate() {}, sendTextMessage(message: string | VoiceHostTextNow, _context?: string, admit?: () => boolean) {
            if (admit?.() === false) return;
            const { text, continuesPersonTurn } = readVoiceHostText(message);
            if (typeof message === 'function' && message.exact && !message.exact.heard) {
                announcements.push(text);
                if (message.exact.signal) announcementSignals.push(message.exact.signal);
                return;
            }
            heard.push({ text, continues: continuesPersonTurn });
        } }) } as unknown as Parameters<typeof registerVoiceAdapters>[0][number]]);
    const ledger = createVoiceSpokenDecisionLedger();
    const unregister = registerActiveVoiceDecisionLedger(ledger);
    const said: string[] = [];
    const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId, decisionLedger: ledger,
        playHostText: async ({ text }) => { said.push(text); return { status: 'completed' }; } });
    let delivery: string | undefined;
    const readouts: Array<{ text: string; continueAfterReadout?: true }> = [];
    const barrier = createRealtimeToolBarrierForVoiceHandlers({ handlers,
        readRedactionPrefs: () => readVoicePrivacySettings(storage.getState().settings),
        submitResults: async (_id, results) => { delivery = JSON.stringify(results); },
        continueResponse: async (_id, _signal, _origin, _turn, hostText, continueAfterReadout) => {
            asksAloud = hostText;
            if (hostText) readouts.push({ text: hostText, continueAfterReadout });
        } });
    let asksAloud: string | undefined;
    let effect = 0;
    let turn = 0;
    /** A new utterance, as the call admits it. */
    const personSpeaks = async () => {
        turn = ledger.beginPersonTurn();
        await admitVoiceVisualTurn(ledger, turn, scope);
    };
    await personSpeaks();
    const call = async (actionId: string, input: unknown, turnOrigin: 'person' | 'synthetic' = 'person'): Promise<Record<string, any>> => { // Untyped tool-result JSON.
        const raw = await handlers.action_execute!({ actionId, input },
            { serverId, personTurnSeq: turn, turnOrigin, effectId: `effect-${++effect}` });
        const settled = JSON.parse(raw);
        return { ...settled.result, ...settled };
    };
    /** The model's own side: a tool call by name, answered with exactly what is delivered to its provider. */
    const tools = async (actions: readonly { t: string; args: unknown; callId?: string }[]) => {
        const responseId = `response-${++effect}`;
        const { results } = await barrier.run({ responseId, turnOrigin: 'person', personTurnSeq: turn,
            calls: actions.map(({ t, args, callId }, order) => ({
                v: 1, responseId, callId: callId ?? (order === 0 ? responseId : `${responseId}-${order}`), toolName: t, order, arguments: args,
            })) });
        return results;
    };
    const tool = async (toolName: string, args: unknown): Promise<Record<string, any>> => // Untyped tool-result JSON.
        (await tools([{ t: toolName, args }]))[0]!;
    return {
        page, snapshotFields, sent, site, controls, feature, serverId, scope, machineId, asks, machine: machine.service, work: feature.browserWork, call, tool, tools, said, heard, announcements, announcementSignals,
        modelDelivery: () => delivery, readouts,
        /** What the call says in these words after the last tool call, instead of a reply the model writes. */
        asksAloud: () => asksAloud,
        shareAgain: (access: 'see' | 'use') => picker?.disclose({ key: 'draft', access })?.share(),
        stopSharing: () => { feature.clearVoiceVisualTarget(feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!); },
        fill: (locator: string, value: string) => call('browser.automation.setValue', { payload: { locator, value }, timeoutMs: 2_000 }),
        /** Voice names the button; what is reviewed comes from the page. */
        askToSend: () => call('browser.automation.click', { timeoutMs: 2_000,
            payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'whatever Voice thinks' } } } }),
        answer: (artifactId: string, decision: 'approve' | 'reject' = 'approve') => call('approval.request.decide', { artifactId, decision }),
        /** The person hears the question to its end. */
        readOut: () => ledger.markReadoutFinished(),
        mayApprove: (artifactId: string) => ledger.canDecide(`approval:${artifactId}`, 'person', turn),
        /** The person hears the question begin and talks over it. */
        startsReading: () => ledger.markReadoutBegun(ledger.snapshotPendingReadout()),
        personSpeaks,
        /** The tab goes to another page, as its mounted Browser shows it. */
        shows(change: Partial<Pick<typeof view, 'title' | 'currentUrl' | 'navigationGeneration'>>) {
            view = { ...view, ...change };
            publishRegisteredBrowserViews();
        },
        async moveSharedTab(url: string) {
            await page.commitPage(url, DRAFT);
            view = { ...view, currentUrl: url, navigationGeneration: page.readGeneration() };
            publishRegisteredBrowserViews();
        },
        closeTab: () => unmountBrowser(),
        registersBrowserAgain() {
            unmountBrowser();
            unmountBrowser = mountBrowser();
        },
        interruptReply,
        startSpeaking() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'connected', mode: 'speaking' });
        },
        startListening() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'connected', mode: 'listening' });
        },
        disconnectVoice() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
        },
        endVoice() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
            unregister();
            resetVoiceAdapterRegistryForTests();
            barrier.dispose();
            unmountBrowser();
            machine.service.dispose();
            account.dispose();
        },
    };
}
type Draft = Awaited<ReturnType<typeof shareDraft>>;
let draft: Draft;

function allowSpokenApproval(allowed: boolean) {
    const { settings } = storage.getState();
    storage.setState({ settings: { ...settings, voice: { ...settings.voice, canApproveRequests: allowed } } });
}

describe.runIf(existsSync(join(process.cwd(), '../../packages/voice-visual')) || existsSync(join(process.cwd(), 'packages/voice-visual')))('Voice drafting and sending in a shared Browser tab', () => {
    beforeEach(async () => {
        await home.reset();
        draft = await shareDraft();
        // The tab is shared with "See and use", which covers filling. Send keeps its default Ask, which the review answers.
    });
    afterEach(async () => {
        draft.endVoice();
        draft.page.dispose();
        resetVoiceSessionStoreForTests();
        storage.setState(initial);
        machineEffect.mockReset();
        document.body.innerHTML = '';
        await home.reset();
    });
    afterAll(() => vi.restoreAllMocks());

    it.each([
        { engine: 'Hosted', errorCode: 'stale_navigation', status: 'stale', completion: 'uncertain' },
        { engine: 'Hosted', errorCode: 'runtime_unavailable', status: 'failed', completion: 'uncertain' },
        { engine: 'Hosted', errorCode: 'outcome_unknown', status: 'policy_denied', completion: 'uncertain' },
        { engine: 'Local', errorCode: 'timed_out', status: 'timed_out', completion: 'uncertain' },
        { engine: 'Hosted', errorCode: 'stale_navigation', status: 'stale', completion: 'stopped' },
    ] as const)('presents the Browser result in $engine ($status, $completion)', async ({ engine, errorCode, status, completion }) => {
        allowSpokenApproval(true);
        const unknownInput = t('computerUse.presentation.inputUnknown');
        const args = { actionId: 'browser.automation.tap', input: { payload: { locator: '#send' }, timeoutMs: 2_000 } };
        machineEffect.mockImplementationOnce(async input => {
            const request = BrowserAutomationActionRequestV1Schema.parse(input);
            const details = BrowserAutomationActionResultV1Schema.parse({
                v: 1, automationRequestId: request.automationRequestId, status, adapterKind: 'chromiumSidecar',
                fidelity: 'cdp', durationMs: 0, trustedInput: true,
                navigationGenerationBefore: request.navigationGeneration, navigationGenerationAfter: request.navigationGeneration,
                controlEpochBefore: 0, controlEpochAfter: 0, resultSummary: { completion },
                errorCode: errorCode === 'outcome_unknown' ? 'policy_denied' : errorCode,
            });
            return { ok: false, errorCode, error: errorCode, details };
        });
        if (engine === 'Hosted') {
            const result = await draft.tool('action_execute', args);
            expect(result).toMatchObject({ status: 'error', errorCode, errorDetails: { resultSummary: { completion } } });
            expect(JSON.parse(draft.modelDelivery()!)).toMatchObject([{ errorDetails: { resultSummary: { completion } } }]);
            if (completion === 'uncertain') expect(draft.readouts).toEqual([{ text: unknownInput, continueAfterReadout: undefined }]);
        } else {
            const { dispose } = beginLocalVoiceSpokenDecisionLedger();
            onTestFinished(dispose);
            const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
            sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [attachVoiceAgentActionEffectId({
                t: 'action_execute', args,
            }, 'browser-input')] }).mockResolvedValueOnce({ assistantText: 'The page timed out.' });
            const heard: string[] = [];
            await runVoiceAgentTurnWithTools({
                sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Press Send', durableLocalId: 'browser-input-result',
                voiceAgentSessions: { sendTurn }, onAssistantTurn: ({ assistantText }) => { heard.push(assistantText); },
            });
            expect(sendTurn).toHaveBeenCalledTimes(2);
            expect(sendTurn.mock.calls[1]?.[1]).toContain('"completion":"uncertain"');
            expect(heard).toEqual([unknownInput]);
        }
        expect(draft.work.read()).toMatchObject({
            review: null,
            messages: [completion === 'uncertain' ? unknownInput : t('voicePresence.browserWork.changed')],
        });
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        onTestFinished(() => card.unmount());
        expect(card.getTextContent()).toContain(completion === 'uncertain' ? unknownInput : t('voicePresence.browserWork.changed'));
        expect(card.findByTestId('voice-browser-work-send')).toBeNull();
        expect(draft.work.readRequest()).toBeNull();
        expect(draft.sent).toEqual([]);
        expect(machineEffect).toHaveBeenCalledTimes(1);
        if (completion === 'stopped') {
            await draft.personSpeaks();
            expect(await draft.tool('action_execute', args)).toMatchObject({ status: 'success' });
            expect(draft.work.readRequest()).toMatchObject({ status: 'open' });
            expect(draft.sent).toEqual([]);
        }
    });

    it('reviews the form in the named section after the page changes', async () => {
        allowSpokenApproval(true);
        onTestFinished(registerVoiceGlancePresentation(() => {}));
        document.body.innerHTML = `
            <section id="staging"><h2>Staging</h2><form action="/stage">
                <label>Replicas <input name="replicas" value="2"></label><button>Apply</button>
            </form></section>
            <section id="production"><h2>Production</h2><form action="/prod">
                <label>Replicas <input name="replicas" value="4"></label><button>Apply</button>
            </form></section>`;
        const staging = document.querySelector('#staging')!;
        const production = document.querySelector('#production')!;
        const firstForm = staging.querySelector('form')!;
        const secondForm = production.querySelector('form')!;
        const clicked = vi.fn();
        const submitted = vi.fn();
        for (const form of [firstForm, secondForm]) {
            form.querySelector('button')!.addEventListener('click', clicked);
            form.addEventListener('submit', event => { event.preventDefault(); submitted(); });
        }
        const locator = 'role=button[name="Apply"][context="Staging"]';
        const first = await draft.tool('action_execute', { actionId: 'browser.automation.click', input: {
            payload: { reviewedClick: { locator } }, timeoutMs: 2_000,
        } });
        expect(first).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created',
            browserForm: { control: 'Apply', fields: [{ label: 'Replicas', value: '2' }] },
        } } });
        const artifactId = first.output.result.artifactId;
        expect(draft.asksAloud()).toContain('Replicas: 2');
        draft.readOut();
        production.append(firstForm);
        staging.append(secondForm);
        await draft.personSpeaks();

        const dispatch = machineEffect.getMockImplementation()!;
        const refused = vi.fn();
        machineEffect.mockImplementation(async (...args) => {
            const request = BrowserAutomationActionRequestV1Schema.parse(args[0]);
            if (request.actionKind !== 'click') return dispatch(...args);
            refused(request.payload);
            // The Machine reports that the approved draft is no longer at this locator.
            return BrowserAutomationActionResultV1Schema.parse({
                v: 1, automationRequestId: request.automationRequestId, status: 'failed', adapterKind: 'chromiumSidecar',
                fidelity: 'cdp', durationMs: 0, trustedInput: true,
                navigationGenerationBefore: request.navigationGeneration, navigationGenerationAfter: request.navigationGeneration,
                controlEpochBefore: 0, controlEpochAfter: 0, resultSummary: {}, errorCode: 'reviewed_form_changed',
            });
        });

        const fresh = await draft.tool('approval_request_decide', { artifactId, decision: 'approve' });

        expect(refused).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reviewedClick: expect.objectContaining({ locator }) }));
        expect(fresh).toMatchObject({ status: 'success', output: { kind: 'approval_request_created',
            browserForm: { control: 'Apply', fields: [{ label: 'Replicas', value: '4' }] },
        } });
        expect(draft.work.readRequest()?.artifactId).not.toBe(artifactId);
        expect(draft.work.read()).toMatchObject({ phase: 'review', review: { changed: true } });
        expect(draft.asksAloud()).toContain(t('voicePresence.browserWork.changed'));
        expect(draft.asksAloud()).toContain('Replicas: 4');
        expect(clicked).not.toHaveBeenCalled();
        expect(submitted).not.toHaveBeenCalled();
    });

    it.each(['Hosted', 'Local'] as const)('delivers Browser row context and disabled controls to the %s model', async engine => {
        const { BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIdsBrowser');
        const { VOICE_ACTION_EXECUTE_TOOL_NAME, VOICE_ACTION_FUNCTION_NAME } = await import('@happier-dev/protocol/voice/actions');
        const { encodeOpenAiToolResult } = await import('../../../../../packages/plugins/openai/src/ui/voice/protocol');
        const { bindDirectVoiceTurn } = await import('../../../../cli/src/agent/voice/agent/directVoiceTurn');
        const { buildVoiceAgentTurnPayload } = await import('../agent/buildVoiceAgentTurnPayload');
        document.body.innerHTML = `
            <form>
                <label>Name <input id="name"></label>
                <label>Email <input id="email" type="email"></label>
                <label>City <input id="city"></label>
                <label>Note <textarea id="note"></textarea></label>
                <table>
                    <tr><th scope="row">Anna</th><td><label>Reason <input id="reason-a"></label></td></tr>
                    <tr><th scope="row">Lucia</th><td><label>Reason <input id="reason-b"></label></td></tr>
                </table>
                <fieldset disabled><button id="send">Send</button></fieldset>
            </form>`;
        const args = { actionId: BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1, input: { payload: {} } };
        const { settings } = storage.getState();
        const switches = {
            shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false,
            shareDeviceInventory: false, shareRecentMessages: false, shareToolNames: false, shareToolArgs: false,
        };
        const policies = [
            { ...switches, currentUiContextMode: 'off' },
            ...Object.keys(switches).map(key => ({ ...switches, [key]: true, currentUiContextMode: 'off' as const })),
            { ...switches, currentUiContextMode: 'on_demand' },
            { ...switches, currentUiContextMode: 'automatic' },
        ] as const;
        const parseSummary = (output: string) => {
            const answer = JSON.parse(output) as { ok?: boolean; result?: unknown };
            expect(answer.ok, output).toBe(true);
            return BrowserAutomationActionResultV1Schema.parse(answer.result).resultSummary;
        };

        if (engine === 'Hosted') {
            const publicResult = await draft.call(BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1, args.input);
            const { resultSummary } = BrowserAutomationActionResultV1Schema.parse(publicResult.result);
            expect(resultSummary.elements).toHaveLength(7);
            expect(resultSummary.interactiveElements).toEqual(resultSummary.elements);
        }

        const local = engine === 'Local' ? beginLocalVoiceSpokenDecisionLedger() : undefined;
        if (local) onTestFinished(() => local.dispose());
        for (const [index, policy] of policies.entries()) {
            storage.setState({ settings: { ...settings, voice: { ...settings.voice, privacy: { ...settings.voice.privacy, ...policy } } } });
            const callId = `snapshot-${index}`;
            let output: string | undefined;
            if (engine === 'Hosted') {
                await draft.tools([{ t: 'action_execute', args }]);
                const delivery = JSON.parse(draft.modelDelivery() ?? '[]');
                const event = encodeOpenAiToolResult(delivery[0]) as { item: { output: string } };
                output = event.item.output;
            } else {
                const stream: StreamBackgroundTaskTurn = async request => {
                    if ('toolResults' in request) {
                        expect(request.toolResults[0]?.id).toBe(callId);
                        output = request.toolResults[0]?.output;
                        return { text: 'I read the form.', toolCalls: [] };
                    }
                    return { text: '', toolCalls: [{ id: callId, name: VOICE_ACTION_FUNCTION_NAME, args: { t: VOICE_ACTION_EXECUTE_TOOL_NAME, args } }] };
                };
                const directTurn = bindDirectVoiceTurn(() => stream);
                await runVoiceAgentTurnWithTools({
                    sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Read this form.', durableLocalId: callId,
                    voiceAgentSessions: {
                        async sendTurn(sessionId, userText) {
                            const { payloadText } = buildVoiceAgentTurnPayload({ sessionId, userText, pendingContext: [] });
                            const reply = await directTurn({ userText: payloadText, prompt: payloadText,
                                signal: new AbortController().signal });
                            return { assistantText: reply.text, actions: reply.actions.map(call => attachVoiceAgentActionEffectId(call, callId)) };
                        },
                    },
                    onAssistantTurn: () => local?.ledger.markReadoutFinished(),
                });
            }
            expect(output).toBeDefined();
            const summary = parseSummary(output!);
            expect.soft(summary.elements).toEqual(expect.arrayContaining([
                expect.objectContaining({ name: 'Reason', selector: 'role=textbox[name="Reason"][context="Anna"]', context: 'Anna', disabled: false }),
                expect.objectContaining({ name: 'Reason', selector: 'role=textbox[name="Reason"][context="Lucia"]', context: 'Lucia', disabled: false }),
                expect.objectContaining({ name: 'Send', selector: '#send', disabled: true }),
            ]));
            expect.soft(summary).not.toHaveProperty('interactiveElements');
        }
    });

    it('tells Voice when a protected field blocks a shared Browser picture', async () => {
        const { DaemonBrowserContextDispatchRequestV1Schema, DaemonBrowserContextDispatchResponseV1Schema } =
            await import('@happier-dev/protocol/browser/context/v1');
        const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const { createManagedChromiumBrowserAnnotationCaptureProvider } =
            await import('@/sync/domains/browser/context/managedChromiumAnnotationProvider');
        const { DaemonVoiceAgentClient } = await import('../agent/daemonVoiceAgentClient');
        const { createVoiceTurnStreaming } = await import('../runtime/execution/voiceTurnStreaming');
        const { SHARED_PICTURE_UNAVAILABLE_GUIDANCE } = await import('./sharedPictureUnavailable');
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async ({ payload }) => {
            const request = DaemonBrowserContextDispatchRequestV1Schema.parse(payload);
            const result = await draft.page.browserContext.dispatch(request.actionId, request.input);
            return DaemonBrowserContextDispatchResponseV1Schema.parse({ protocolVersion: 1, result });
        });
        onTestFinished(() => rpc.mockRestore());
        const client = new DaemonVoiceAgentClient(draft.scope);
        const pictures: string[] = [];
        vi.spyOn(client, 'sendTurn').mockImplementation(async ({ userText, picture }) => {
            expect(picture).toBeUndefined();
            pictures.push(userText);
            return { assistantText: 'Reply.' };
        });
        vi.spyOn(client, 'startTurnStream').mockImplementation(async ({ userText, images }) => {
            expect(images).toBeUndefined();
            pictures.push(userText);
            return { streamId: 'reply' };
        });
        vi.spyOn(client, 'readTurnStream').mockResolvedValue({
            streamId: 'reply', nextCursor: 1, done: true, events: [{ t: 'done', assistantText: 'Reply.' }],
        });
        const { sendTurn } = createVoiceTurnStreaming({
            getVoiceAgentHandle: async () => ({
                accountLifetime: { scope: draft.scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                backend: 'daemon', voiceAgentId: 'voice', rpcSessionId: 'voice-session',
                agentBackendId: null, metadataSessionId: null, transcriptEpoch: 0, voiceImageDestination: 'Voice', client,
            }),
            interruptActiveTurn() {}, resetCachedHandle() {},
            trackActiveTurn: (_, task) => task(undefined),
            voiceAttemptExplicitContextBySessionId: new Map(),
            deferredTargetSessionContextBySessionId: new Map(),
            latestAutomaticUiContextBySessionId: new Map(),
            voiceAgentTurnAbortControllerBySessionId: new Map(),
        });
        expect(draft.shareAgain('see')).toBe(true);
        draft.snapshotFields.push({ type: 'password', value: 'filled' });
        const cdpMethods: string[] = [];
        draft.page.beforeReply(method => { cdpMethods.push(method); return undefined; });
        const provider = createManagedChromiumBrowserAnnotationCaptureProvider({ machineId: draft.machineId, serverId: draft.scope.serverId });
        const outcome = await provider.captureViewport({ browserSessionId: draft.page.browserSessionId, viewId: draft.page.viewId,
            navigationGeneration: draft.page.readGeneration(), adapterKind: 'chromiumSidecar', capturedAtMs: 1 });
        expect.soft(outcome).toMatchObject({
            status: 'unavailable', reason: { lifecycleState: 'sensitiveFieldsPresent', reasonCode: 'browser_context_sensitive_fields_present' },
        });
        const ask = () => sendTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'What do you see on this page?', { includeSharedPicture: true });
        await ask();
        expect.soft(cdpMethods).toContain('DOMSnapshot.captureSnapshot');
        expect.soft(cdpMethods).not.toContain('Page.captureScreenshot');
        expect.soft(pictures[0]).toContain(
            'This page holds a filled-in password or other protected field, so no picture of it is taken. If the current question needs the picture, tell the person exactly that, and that you can look again once the field is empty or another page is open. Do not describe the page from earlier pictures. This only applies to this turn.',
        );
        draft.snapshotFields.length = 0;
        await ask();
        expect(pictures[1]).toContain(SHARED_PICTURE_UNAVAILABLE_GUIDANCE);
    });

    it('marks the Browser picture sent to Voice', async () => {
        const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const transfers = await import('@/sync/domains/transfers/runtime/transferRuntime');
        const record = createMachineFixture({ id: draft.machineId,
            metadata: createMachineMetadataFixture({ happyHomeDir: '/machine-home' }) });
        const priorMachines = storage.getState().machineRecordsByServerId;
        storage.setState({ machineRecordsByServerId: { ...priorMachines, [draft.scope.serverId]: { [draft.machineId]: record } } });
        const pixels = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64'));
        const different = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
        let viewportPixels = pixels;
        const screenshot = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockResolvedValue({
            protocolVersion: 1, result: { v: 1, kind: 'browserScreenshot', contextId: 'viewport', sourceViewId: draft.page.viewId,
                sourceAdapterKind: 'chromiumSidecar', fidelity: 'cdp', navigationGeneration: draft.page.readGeneration(),
                lifecycleState: 'available', redactionLevel: 'none', capturedAtMs: 1, viewport: { width: 1, height: 1 },
                media: { mediaId: 'source', mediaKind: 'image', width: 1, height: 1, sizeBytes: pixels.length,
                    file: { sessionId: draft.page.browserSessionId, storage: 'daemon', path: '/machine-home/viewport.png',
                        mimeType: 'image/png', sha256: 'a'.repeat(64) } } },
        });
        const download = vi.spyOn(transfers, 'downloadDaemonWorkspaceFileToDestination').mockImplementation(async ({ destination }) => {
            await destination.writeBytes(viewportPixels);
            await destination.close();
            return { ok: true, name: 'viewport.png', sizeBytes: viewportPixels.byteLength };
        });
        const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:browser-picture');
        const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        onTestFinished(() => {
            screenshot.mockRestore();
            download.mockRestore();
            createUrl.mockRestore();
            revokeUrl.mockRestore();
            storage.setState({ machineRecordsByServerId: priorMachines });
        });
        const { BrowserShell } = await import('@/components/browser/BrowserShell');
        const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
        const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
        const { executeMediaAnnotationAction } = await import('@/sync/ops/actions/mediaAnnotationActionRuntime');
        const { createBrowserContextState } = await import('@/sync/domains/browser/context');
        const { startBrowserAnnotationDraft, updateBrowserAnnotationDocument } = await import('@/sync/domains/browser/context/annotationDraft');
        const { createManagedChromiumBrowserAnnotationCaptureProvider } = await import('@/sync/domains/browser/context/managedChromiumAnnotationProvider');
        const { browserSessionId, viewId } = draft.page;
        const url = 'https://mail.example.test/';
        const browser = async (session: string, view: string, scope: typeof draft.scope) => {
            const key = { browserSessionId: session, viewId: view, occurredAt: 1 };
            const state = ([
                { ...key, kind: 'sessionCreated', eventId: 'created', profileId: 'profile' },
                { ...key, kind: 'viewOpened', eventId: 'opened', platform: 'web', currentUrl: url,
                    target: { kind: 'externalUrl', targetId: 'mail', url }, adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
                    adapterCapabilities: buildBrowserAdapterCapabilities({
                        adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
                    }) },
                { ...key, kind: 'viewFocused', eventId: 'focused' },
            ] as const).reduce(applyBrowserControlEvent, createBrowserControlState());
            const render = (context?: React.ComponentProps<typeof BrowserShell>['browserContext']) =>
                <BrowserShell browserSessionId={session} viewId={view} accountScope={scope}
                    state={state} platform="web" onCommand={() => {}} browserContext={context} />;
            const screen = await renderScreen(render());
            onTestFinished(() => screen.unmount());
            return { screen, render };
        };
        const { screen: shared, render } = await browser(browserSessionId, viewId, draft.scope);
        const { screen: otherTab } = await browser('another-session', 'another-tab', draft.scope);
        const otherAccount = { ...draft.scope, accountId: 'another-account' };
        const { screen: otherPerson } = await browser(browserSessionId, viewId, otherAccount);
        const uri = `data:image/png;base64,${Buffer.from(pixels).toString('base64')}`;
        const signal = new AbortController().signal;
        let turn = 0;
        const getPicture = async (localVoice = false, expectedPixels = viewportPixels) => {
            const result = await draft.feature.prepareSharedSpokenTurn(`picture-${++turn}`, 'Voice', signal, localVoice);
            expect(result?.status).toBe('sent');
            const picture = result?.status === 'sent' ? result.result.images[0] : null;
            expect(picture?.bytes).toEqual(expectedPixels);
            expect(picture?.captureId).toBeTruthy();
            return picture!.captureId!;
        };
        const target = (captureRef: string) => ({ kind: 'capture' as const, captureRef });
        const operations = [{ kind: 'mark.add' as const, mark: {
            id: 'arrow', kind: 'arrow' as const, from: { x: 0, y: 0 }, to: { x: 1000, y: 1000 }, color: 'blue' as const, size: 'm' as const,
        } }];
        const apply = async (captureRef: string, change: Readonly<Record<string, unknown>>) => {
            let result: Awaited<ReturnType<typeof draft.call>> | undefined;
            await act(async () => { result = await draft.call('media.annotation.apply', { target: target(captureRef), ...change }); });
            return result;
        };
        const draw = (captureRef: string, id = 'arrow') => apply(captureRef,
            { operations: operations.map(operation => ({ ...operation, mark: { ...operation.mark, id } })) });
        const stage = () => shared.findByTestId('browser-annotator-stage');
        const shownGuidance = () => shared.tree.root.findAll(node => node.props.session?.guidance && node.props.annotator)[0]
            ?.props.session;
        const shownMarks = () => shownGuidance()?.guidance.marks.map((mark: { id: string }) => mark.id);
        const first = await getPicture();
        expect(stage()).toBeNull();
        expect(await draft.call('media.annotation.read', { target: target(first) })).toMatchObject({
            ok: true, image: { width: 1000, height: 1000 },
        });
        expect(await draw(first)).toMatchObject({ ok: true, status: 'replaced' });
        expect(stage()).toBeTruthy();
        expect(shared.getTextContent()).toContain(t('voicePresence.heldPicture.interact'));
        expect(otherTab.findByTestId('browser-annotator-stage')).toBeNull();
        expect(otherPerson.findByTestId('browser-annotator-stage')).toBeNull();
        expect(await executeMediaAnnotationAction({
            actionId: 'media.annotation.apply', input: { scope: otherAccount, target: target(first), operations },
            context: { surface: 'voice', serverId: otherAccount.serverId, runtimeAccountId: otherAccount.accountId },
        })).toMatchObject({ status: 'unavailable', reason: 'annotation.targetUnavailable' });
        const layout = stage()!.findAll(node => typeof node.props.onLayout === 'function')[0]!;
        await act(async () => layout.props.onLayout({ nativeEvent: { layout: { width: 480, height: 360 } } }));
        const picture = shared.findByTestId('browser-annotator-picture')!;
        expect(picture.findAll(node => node.props.source?.uri === uri).length).toBeGreaterThan(0);
        expect(picture.findAll(node => node.props.guidance?.marks[0]?.to?.x === 1
            && node.props.guidance?.marks[0]?.to?.y === 1).length).toBeGreaterThan(0);
        await act(async () => draft.shows({ title: 'Updated on the same page' }));
        expect(shared.findByTestId('browser-annotator-picture')).toBeTruthy();
        const attachment = await draft.feature.readSharedObservation('Shared tab', 'session_attachment')?.readImage(signal);
        if (!attachment || 'status' in attachment) throw new Error('Expected the Session attachment');
        expect(attachment.bytes).toEqual(pixels);
        expect(attachment.captureId).toBeUndefined();
        await shared.pressByTestIdAsync('annotator-undo');
        expect(stage()).toBeNull();
        expect(await draw(first)).toMatchObject({ ok: false });

        const second = await getPicture(true);
        expect(await draw(second)).toMatchObject({ ok: true });
        const navigation = draft.page.readGeneration();
        viewportPixels = different;
        await act(async () => draft.shows({ title: 'The controls moved on the same page' }));
        expect(draft.page.readGeneration()).toBe(navigation);
        let newest!: string;
        await act(async () => { newest = await getPicture(true); });
        expect(newest).not.toBe(second);
        // An ordinary next sentence leaves the marks. Voice draws only on the picture it saw last, and that replaces them.
        expect(shownMarks()).toEqual(['arrow']);
        expect(await draw(second, 'late')).toMatchObject({ ok: false });
        expect(await apply(newest, { operations: [{ kind: 'mark.remove', id: 'missing' }] }))
            .toMatchObject({ ok: false });
        expect(await apply(newest, { operations: [{ kind: 'mark.reorder', id: 'arrow', index: 0 }] }))
            .toMatchObject({ ok: true });
        expect(shownGuidance()?.heldPictureId).toBe(second);
        expect(shownMarks()).toEqual(['arrow']);
        expect(await apply(newest, { operations: [{
            ...operations[0]!, mark: { ...operations[0]!.mark, id: 'button-on-left', to: { x: 0, y: 1000 } },
        }] })).toMatchObject({ ok: true });
        expect(shownGuidance()).toMatchObject({
            heldPictureId: newest,
            source: { uri: `data:image/png;base64,${Buffer.from(different).toString('base64')}` },
            guidance: { marks: [{ id: 'button-on-left', to: { x: 0, y: 1 } }] },
        });
        // "Take the arrow away" is said over a newer picture.
        viewportPixels = pixels;
        let cleared!: string;
        await act(async () => { cleared = await getPicture(true); });
        expect(cleared).not.toBe(newest);
        expect(shownMarks()).toEqual(['button-on-left']);
        expect(await apply(cleared, { reset: true })).toMatchObject({ ok: true });
        expect(stage()).toBeNull();
        // The person leaves old marks while Voice is still answering about the newer picture.
        expect(await draw(cleared)).toMatchObject({ ok: true });
        let answering!: string;
        await act(async () => { answering = await getPicture(); });
        await shared.pressByTestIdAsync('browser-annotator-close');
        expect(stage()).toBeNull();
        expect(await draw(answering)).toMatchObject({ ok: true });
        newest = answering;
        await shared.pressByTestIdAsync('browser-annotator-close');
        expect(stage()).toBeNull();
        expect(await draw(newest)).toMatchObject({ ok: false });

        const provider = createManagedChromiumBrowserAnnotationCaptureProvider({
            machineId: draft.machineId, serverId: draft.scope.serverId, machineHappyHomeDir: '/machine-home',
        });
        const heldBeforeDraft = await getPicture();
        const key = { browserSessionId, viewId, navigationGeneration: draft.page.readGeneration() };
        const takeDraft = async () => {
            const capture = await provider.captureViewport({ ...key, capturedAtMs: 1, adapterKind: 'chromiumSidecar',
                browserTarget: { kind: 'externalUrl', targetId: 'mail', url } });
            if (capture.status !== 'captured') throw new Error('Expected a frozen draft capture');
            return startBrowserAnnotationDraft(createBrowserContextState(), { ...key, ...capture, nowMs: 1 });
        };
        const writeCapture = (bytes: Uint8Array) => async (request: Parameters<typeof transfers.downloadDaemonWorkspaceFileToDestination>[0]) => {
            await request.destination.writeBytes(bytes);
            await request.destination.close();
            return { ok: true as const, name: 'viewport.png', sizeBytes: bytes.byteLength };
        };
        download.mockImplementationOnce(writeCapture(different));
        const showDraft = async (state: Awaited<ReturnType<typeof takeDraft>>) => {
            const onStateChange = vi.fn();
            await shared.update(render({ state, accountScope: draft.scope, enabled: true, onStateChange,
                contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserAnnotation'],
                    supportedAdapterKinds: ['chromiumSidecar'], screenshot: { supported: true, requiresAttachmentUploads: true },
                    text: { maxSelectionChars: 2048, maxSummaryChars: 8192 }, disabledReasons: [], policyDeniedReasons: [] } }));
            return onStateChange;
        };
        const otherDraft = await takeDraft();
        expect(otherDraft.annotationDraftByViewId[viewId]?.source.uri).not.toBe(uri);
        const changeOtherDraft = await showDraft(otherDraft);
        expect(shared.findByTestId('browser-annotator-comment')).toBeTruthy();
        expect(await draw(heldBeforeDraft)).toMatchObject({ ok: false });
        expect(changeOtherDraft).not.toHaveBeenCalled();
        await shared.pressByTestIdAsync('browser-annotator-close');
        expect(changeOtherDraft).toHaveBeenCalledWith(expect.objectContaining({ annotationDraftByViewId: {} }));
        await shared.update(render());
        expect(stage()).toBeNull();
        const matchingDraft = await takeDraft();
        expect(matchingDraft.annotationDraftByViewId[viewId]?.source.uri).toBe(uri);
        const changeMatchingDraft = await showDraft(matchingDraft);
        expect(stage()).toBeTruthy();
        const draftPicture = await getPicture();
        expect(await draw(draftPicture)).toMatchObject({ ok: true });
        expect(shared.findByTestId('browser-annotator-comment')).toBeTruthy();
        const draftLayout = stage()!.findAll(node => typeof node.props.onLayout === 'function')[0]!;
        await act(async () => draftLayout.props.onLayout({ nativeEvent: { layout: { width: 480, height: 360 } } }));
        const markedDraft = shared.findByTestId('browser-annotator-picture')!;
        expect(markedDraft.findAll(node => node.props.guidance?.marks[0]?.id === 'arrow').length).toBeGreaterThan(0);
        expect(changeMatchingDraft).not.toHaveBeenCalled();
        await shared.pressByTestIdAsync('annotator-undo');
        expect(stage()).toBeTruthy();
        expect(changeMatchingDraft).not.toHaveBeenCalled();
        expect(await draw(draftPicture)).toMatchObject({ ok: false });

        // Voice reads what the person drew on the still, and again after they moved it.
        await showDraft(matchingDraft);
        const reviewedPicture = await getPicture();
        const { image } = matchingDraft.annotationDraftByViewId[viewId]!.document;
        for (const part of [0.25, 0.5]) {
            const marks = operations.map(({ mark }) => ({ ...mark, id: 'person-arrow',
                from: { x: part * image.width, y: part * image.height }, to: { x: image.width, y: image.height } }));
            await showDraft(updateBrowserAnnotationDocument(matchingDraft, { viewId, document: {
                ...matchingDraft.annotationDraftByViewId[viewId]!.document, marks } }));
            expect(await draft.call('media.annotation.read', { target: target(reviewedPicture) })).toMatchObject({ ok: true,
                document: { marks: [{ id: 'person-arrow', from: { x: part * 1000, y: part * 1000 }, to: { x: 1000, y: 1000 } }] } });
        }

        // The person covers something on the still, then leaves: the uncovered one must not come up behind it.
        await showDraft(matchingDraft);
        const voiceLabel = 'Voice label on this picture';
        expect(await apply(await getPicture(), { operations: [...operations, { kind: 'mark.add', mark: {
            id: 'voice-label', kind: 'text', at: { x: 300, y: 300 }, text: voiceLabel, color: 'blue', size: 'm',
        } }] })).toMatchObject({ ok: true });
        const { document } = matchingDraft.annotationDraftByViewId[viewId]!;
        const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
        const canvas = installImageAnnotationCanvasBoundary();
        let coveredPicture: string;
        try {
            coveredPicture = await getPicture(false, new Uint8Array([9, 8, 7]));
            expect(canvas.encodeCount()).toBe(1);
            expect(canvas.events).toContain('vectorFill');
            expect({
                voiceText: [...canvas.textDraws],
                attachment: await draft.feature.readSharedObservation('Shared tab', 'session_attachment')?.readImage(signal),
            }).toEqual({ voiceText: [voiceLabel], attachment: { kind: 'image', mimeType: 'image/png', bytes: pixels } });
        } finally {
            vi.unstubAllGlobals();
        }
        await showDraft(updateBrowserAnnotationDocument(matchingDraft, { viewId, document: { ...document,
            marks: [{ id: 'cover', kind: 'blur', rect: { x: 0, y: 0, width: 1, height: 1 }, size: 's' }] } }));
        expect(await draw(coveredPicture)).toMatchObject({ ok: false, details: {
            explanation: expect.stringContaining('your marks'),
        } });
        await shared.pressByTestIdAsync('browser-annotator-close');
        await shared.pressByTestIdAsync('browser-annotator-discard');
        await shared.update(render());
        expect(stage()).toBeNull();

        // A new still while one is open, as an Agent takes it after the page moved on.
        await showDraft(await takeDraft());
        await showDraft(await takeDraft());
        expect(stage()).toBeTruthy();
        await shared.update(render());

        // A screenshot of a real page is larger than one message to the service holds, so Voice gets it encoded smaller.
        const large = new Uint8Array(200_000);
        large.set(pixels);
        const encode = vi.spyOn(await import('@/components/ui/media/encodeImageToFit'), 'encodeImageToFit')
            .mockResolvedValue({ mimeType: 'image/webp', bytes: pixels });
        onTestFinished(() => encode.mockRestore());
        download.mockImplementationOnce(writeCapture(large));
        await showDraft(await takeDraft());
        expect(await draw(await getPicture())).toMatchObject({ ok: true });
        expect(encode).toHaveBeenCalled();
        await shared.update(render());

        // The tab's host renders again and registers the same mounted Browser anew.
        const kept = await getPicture();
        expect(await draw(kept)).toMatchObject({ ok: true });
        await act(async () => { draft.registersBrowserAgain(); });
        expect(stage()).toBeTruthy();
        // Nobody sees marks on a tab that is closed.
        await act(async () => { draft.closeTab(); });
        expect(await draw(kept)).toMatchObject({ ok: false });
        draft.registersBrowserAgain();

        // Voice works on the tab itself: the person sees that live, and an older picture must not come up over it.
        const beforeStep = await getPicture();
        expect(await draw(beforeStep)).toMatchObject({ ok: true });
        expect(await draft.call('browser.automation.queryElements', { payload: { locator: '#to' }, timeoutMs: 2_000 })).toMatchObject({ ok: true });
        expect(stage()).toBeTruthy();
        await act(async () => { expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true }); });
        expect(value('#to')).toBe('nora@example.test');
        expect(stage()).toBeNull();
        expect(await draw(beforeStep)).toMatchObject({ ok: false });
        // The person's own draft of the page stays, only Voice's marks on it go.
        const ownDraft = await takeDraft();
        const changeOwnDraft = await showDraft(ownDraft);
        expect(await draw(await getPicture())).toMatchObject({ ok: true });
        expect(shownMarks()).toEqual(['arrow']);
        await act(async () => { expect(await draft.fill('#subject', 'Lunch')).toMatchObject({ ok: true }); });
        expect(shownMarks()).toBeUndefined();
        expect(shared.findByTestId('browser-annotator-comment')).toBeTruthy();
        expect(changeOwnDraft).not.toHaveBeenCalled();
        await shared.update(render());

        const leave = async (retire: () => void) => {
            const captureId = await getPicture();
            expect(await draw(captureId)).toMatchObject({ ok: true });
            await act(async () => { retire(); });
            expect(stage()).toBeNull();
            expect(await draw(captureId)).toMatchObject({ ok: false });
        };
        await leave(() => draft.shows({ navigationGeneration: draft.page.readGeneration() + 1 }));
        await leave(draft.stopSharing);
        await act(async () => { await draft.shareAgain('see'); await draft.personSpeaks(); });
        await leave(draft.disconnectVoice);
    });

    it.each(['tap', 'tap after a changed draft', 'tap after a spoken question', 'spoken yes', 'spoken no', 'take control', 'share ends', 'call ends', 'saved Ask edit'] as const)(
        'answers a daemon Browser review once through its owner after %s', async decision => {
            const spoken = decision === 'spoken yes' || decision === 'spoken no' || decision === 'tap after a spoken question';
            allowSpokenApproval(spoken);
            const [{ createVoiceRunActionReverseHandler }, { DaemonVoiceAgentClient }, { beginLocalVoiceSpokenDecisionLedger },
                { createClientActionReverseDispatcher }, { Modal }] = await Promise.all([
                import('../agent/voiceRunActionReverseHandler'), import('../agent/daemonVoiceAgentClient'),
                import('@/sync/ops/actions/voiceActionApprovalAuthority'), loadBrowserDaemonRuntimeForTests(), import('@/modal'),
            ]);
            const account = await captureLazyActionAccountContext(draft.serverId);
            const callLifetime = new AbortController();
            const local = beginLocalVoiceSpokenDecisionLedger();
            const handle: import('../agent/types').VoiceAgentHandle = {
                client: new DaemonVoiceAgentClient(account.accountLifetime.scope), accountLifetime: account.accountLifetime,
                voiceAgentId: 'draft-run', rpcSessionId: 'draft-session', backend: 'daemon', transcriptEpoch: 0,
                metadataSessionId: null, agentBackendId: 'codex', signal: callLifetime.signal,
                actionInvocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'present_user' }, toolTurnContext: {},
            };
            const receive = createVoiceRunActionReverseHandler(handle, VOICE_AGENT_GLOBAL_SESSION_ID);
            const answered = vi.fn();
            const review = vi.spyOn(Modal, 'show');
            let request = 0;
            const askDaemon = (actionId: ActionId, input: unknown) => {
                const n = ++request;
                const dispatch = createClientActionReverseDispatcher(() => ({
                    hasConnectedClientRpcHandler: method => method === voiceRunActionClientRpcMethod(handle.voiceAgentId),
                    async callConnectedClientRpc(method, payload, options) {
                        expect(method).toBe(voiceRunActionClientRpcMethod(handle.voiceAgentId));
                        options?.onIssued?.();
                        const result = await receive(payload, { signal: new AbortController().signal });
                        answered(result.execution);
                        return { ok: true, result };
                    },
                }), { runId: handle.voiceAgentId, sessionId: handle.rpcSessionId,
                    occurrenceId: 'draft-call', turnId: `turn-${n}`, actionRequestId: `request-${n}` });
                return dispatch({ actionId, input, context: { surface: 'voice', authority: 'present_user',
                    runtimeAccountId: draft.scope.accountId, defaultSessionId: handle.rpcSessionId } });
            };
            const speak = async () => {
                const personTurnSeq = local.ledger.beginPersonTurn();
                await admitVoiceVisualTurn(local.ledger, personTurnSeq, draft.scope);
                handle.toolTurnContext!.current = { turnOrigin: 'person', personTurnSeq };
            };
            const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => draft.work.cancel()} />);
            const genericReviews = () => review.mock.calls.filter(([input]) => input.chrome?.testID === 'approvals.in-place.modal');
            const press = async (testId: string) => {
                await vi.waitFor(() => expect(card.findByTestId(testId)).not.toBeNull());
                await card.pressByTestIdAsync(testId);
            };
            let pending: ReturnType<typeof askDaemon> | undefined;
            try {
                await speak();
                if (decision === 'saved Ask edit') {
                    await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
                    pending = askDaemon('browser.automation.setValue', { payload: { locator: '#to', value: 'nora@example.test' } });
                    await vi.waitFor(() => {
                        expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull();
                        expect(genericReviews()).toHaveLength(0);
                        expect(answered).toHaveBeenCalledTimes(1);
                    });
                    await expect(pending).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                    expect(home.artifacts(draft.serverId).list()).toHaveLength(1);
                    expect(value('#to')).toBe('');
                    await press('voice-browser-work-approval-approve');
                    await vi.waitFor(() => {
                        expect(value('#to')).toBe('nora@example.test');
                        expect(draft.heard).toHaveLength(1);
                    });
                    expect(genericReviews()).toHaveLength(0);
                    return;
                }
                expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true });
                draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
                pending = askDaemon('browser.automation.click', { timeoutMs: 2_000, payload: { reviewedClick: {
                    locator: '#send', field: { locator: '#to', value: 'nora@example.test' },
                } } });
                await vi.waitFor(() => {
                    expect(draft.work.read()?.review?.form.fields, JSON.stringify(answered.mock.calls)).toEqual(
                        expect.arrayContaining([expect.objectContaining({ label: 'To', value: 'nora@example.test' })]));
                    expect(genericReviews()).toHaveLength(0);
                });
                const id = draft.work.read()!.review!.id;
                expect(draft.sent).toEqual([]);
                if (spoken) {
                    await expect(pending).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: id,
                        browserForm: { fields: expect.arrayContaining([expect.objectContaining({ label: 'To', value: 'nora@example.test' })]) } } });
                    local.ledger.markReadoutFinished();
                    if (decision === 'tap after a spoken question') {
                        await press('voice-browser-work-send');
                        await vi.waitFor(() => expect(draft.heard).toEqual([{ text: expect.stringContaining('Message sent'), continues: false }]));
                    } else {
                        await speak();
                        const answer = await askDaemon('approval.request.decide', { artifactId: id, decision: decision === 'spoken yes' ? 'approve' : 'reject' });
                        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, result: { status: decision === 'spoken yes' ? 'page_answered' : 'not_sent' } });
                        expect(draft.heard).toEqual([]);
                    }
                } else {
                    expect(answered).not.toHaveBeenCalled();
                    if (decision === 'tap after a changed draft') {
                        document.querySelector<HTMLInputElement>('#to')!.value = 'mira@example.test';
                        await press('voice-browser-work-send');
                        await vi.waitFor(() => expect(draft.work.read()?.review).toMatchObject({ changed: true }));
                        expect(draft.sent).toEqual([]);
                        expect(answered).not.toHaveBeenCalled();
                    }
                    if (decision.startsWith('tap')) await press('voice-browser-work-send');
                    if (decision === 'take control') await press('voice-browser-work-edit');
                    if (decision === 'share ends') draft.stopSharing();
                    if (decision === 'call ends') draft.disconnectVoice();
                    const answer = await pending;
                    expect(answer, JSON.stringify(answer)).toMatchObject(decision.startsWith('tap') ? { ok: true, result: { status: 'page_answered' } }
                        : { ok: false, errorCode: decision === 'take control' ? 'human_interrupted' : 'tool_cancelled' });
                }
                expect(home.requests.filter(({ path }) => path === '/v1/artifacts/read' || path.startsWith('/v1/artifacts/'))).toEqual([]);
                expect(genericReviews()).toHaveLength(0);
                expect(answered).toHaveBeenCalledTimes(spoken && decision !== 'tap after a spoken question' ? 2 : 1);
                expect(draft.sent).toEqual(decision === 'tap after a changed draft' ? ['mira@example.test']
                    : decision.startsWith('tap') || decision === 'spoken yes' ? ['nora@example.test'] : []);
            } finally {
                callLifetime.abort();
                await pending;
                await card.unmount();
                review.mockRestore();
                local.dispose();
                account.dispose();
            }
        });

    it('says the Browser condition result once after Glance closes', async () => {
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
        expect(draft.shareAgain('see')).toBe(true);
        const glance = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" />);
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        const pressWatch = () => act(async () => {
            const button = glance.findAllByType(RoundButton).find(button => button.props.title === t('voicePresence.browser.watch'));
            expect(button).toBeDefined();
            button!.props.onPress();
        });
        try {
            await pressWatch();
            const inputs = glance.findAllByType(FieldTextInput);
            await act(async () => {
                inputs.find(input => input.props.accessibilityLabel === t('voicePresence.browser.selector'))!.props.onChangeText('#ready');
                inputs.find(input => input.props.accessibilityLabel === t('voicePresence.browser.waitSeconds'))!.props.onChangeText('5');
            });
            await pressWatch();
            await vi.waitFor(() => expect(machineEffect.mock.calls.some(([input]) =>
                BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'waitFor')).toBe(true));
            expect(draft.heard).toEqual([]);
        } finally {
            await glance.unmount();
        }
        document.body.insertAdjacentHTML('beforeend', '<p id="ready">Ready</p>');
        const message = t('voicePresence.browser.matched');
        const spoken = [{ text: expect.stringContaining(message), continues: false }];
        await vi.waitFor(() => {
            expect(draft.feature.browserWatch.read(selection)).toMatchObject({ status: 'matched' });
            expect(draft.heard).toEqual(spoken);
        });
        const reopened = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" />);
        try {
            expect(reopened.getTextContent()).toContain(message);
            expect(draft.heard).toEqual(spoken);
        } finally {
            await reopened.unmount();
        }
    });

    it.each(['once', 'spoken Stop', 'Glance Stop', 'share ends', 'call ends'] as const)('reports shared Browser text changes with Glance closed and ends on %s', async (end) => {
        const mode = end === 'once' ? undefined : 'continuous';
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        document.body.insertAdjacentHTML('beforeend', '<output class="boxes-status">12</output>');
        const boxes = document.querySelector('.boxes-status')!;
        if (end === 'once') boxes.textContent = '12 https://example.test/boxes?token=one';
        const started = await draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '.boxes-status', ...(mode ? { mode } : {}) } });
        expect(started.status, JSON.stringify(started)).toBe('success');
        expect(started.output).toMatchObject({ status: 'completed' });
        const lastWait = () => machineEffect.mock.calls.flatMap(call => {
            const [input] = call;
            const action = BrowserAutomationActionRequestV1Schema.parse(input);
            const condition = action.payload.condition;
            return action.actionKind === 'waitFor' && typeof condition === 'object' && condition !== null
                && 'since' in condition && typeof condition.since === 'number' ? [{ call, revision: condition.since }] : [];
        }).at(-1);
        await vi.waitFor(() => expect(lastWait()).toBeDefined());
        const initial = lastWait()!;
        if (end === 'share ends') {
            // Let the Machine's normal read deadline expire before the page changes.
            await vi.waitFor(() => expect(lastWait()?.call).not.toBe(initial.call), { timeout: 15_000 });
            expect(lastWait()?.revision).toBe(initial.revision);
        }
        if (end === 'once') {
            boxes.textContent = '12 https://example.test/boxes?token=two';
            await vi.waitFor(() => expect(lastWait()?.revision).not.toBe(initial.revision));
            expect(draft.announcements).toEqual([]);
        }
        const beforeFirstReport = lastWait()!;
        expect(draft.heard).toEqual([]);
        boxes.insertAdjacentHTML('beforebegin', '<output class="boxes-status" hidden>Another row</output>');
        boxes.textContent = '23';
        await vi.waitFor(() => expect(draft.announcements).toEqual([
            t('voicePresence.browser.textChanged', { text: '23' }),
        ]));
        if (mode === 'continuous') {
            await vi.waitFor(() => expect(lastWait()?.revision).not.toBe(beforeFirstReport.revision));
            const beforeSecondReport = lastWait()!;
            boxes.textContent = '24';
            await vi.waitFor(() => expect(draft.announcements).toEqual([
                t('voicePresence.browser.textChanged', { text: '23' }),
                t('voicePresence.browser.textChanged', { text: '24' }),
            ]));
            await vi.waitFor(() => expect(lastWait()?.revision).not.toBe(beforeSecondReport.revision));
        }
        const pending = lastWait()?.call[1];
        if (end === 'spoken Stop') {
            const speech = createRealtimeBargeInCoordinator({
                beginOutputInterruptionCandidate: () => 'retained',
                resolveOutputInterruptionCandidate: () => {},
                interrupt: async () => {},
                onStopWatching: async () => { await draft.feature.controlSharedWork('stop_watching'); },
                transitionToSpeaking: () => {},
                transitionToConnected: () => {},
                getControlSessionId: () => 'mail',
                getInterruptionPolicy: () => 'client_two_stage',
            });
            try {
                await speech.onTranscript({ role: 'user', type: 'voice.transcript.final', text: 'Stop watching.' });
            } finally {
                speech.reset();
            }
        } else if (end === 'Glance Stop') {
            const card = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" />);
            try {
                expect(card.getTextContent()).toContain(t('voicePresence.browser.textChanged', { text: '24' }));
                const shared = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId());
                const speaking = draft.announcementSignals.at(-1)!;
                expect(speaking.aborted).toBe(false);
                await card.pressByTestIdAsync('voice-glance-browser-stop-watch');
                expect(speaking.aborted).toBe(true);
                expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())).toBe(shared);
            } finally {
                await card.unmount();
            }
        } else if (end === 'share ends') {
            await draft.feature.controlSharedWork('stop_sharing');
        } else if (end === 'call ends') {
            draft.disconnectVoice();
        }
        if (mode === 'continuous') await vi.waitFor(() => expect(pending?.aborted).toBe(true));
        else expect(lastWait()?.call).toBe(beforeFirstReport.call);
        boxes.textContent = '25';
        expect(draft.announcements).toHaveLength(mode === 'continuous' ? 2 : 1);
        expect(draft.heard).toEqual([]);
    }, 20_000);

    it('stops a Browser Watch from Glance while its first text is pending', async () => {
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        const card = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" />);
        const stopId = 'voice-glance-browser-stop-watch';
        expect(card.findByTestId(stopId)).toBeNull();
        const starting = draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '#pending-text', mode: 'continuous' } });
        try {
            await vi.waitFor(() => expect(draft.feature.browserWatch.isActive(selection)).toBe(true));
            expect(draft.feature.browserWatch.read(selection)).toBeNull();
            expect(card.findByTestId(stopId)).toBeTruthy();
            await card.pressByTestIdAsync(stopId);
            expect(draft.feature.browserWatch.isActive(selection)).toBe(false);
            expect(card.findByTestId(stopId)).toBeNull();
            expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())).toBe(selection);
        } finally {
            // Let the real wait settle even if the missing control made the assertion fail.
            if (draft.feature.browserWatch.isActive(selection)) {
                document.body.insertAdjacentHTML('beforeend', '<output id="pending-text">Ready</output>');
                await starting;
                draft.feature.stopWatching(selection);
            }
            await card.unmount();
        }
    });

    it('reports the Browser Watch failure on the first read', async () => {
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        document.body.insertAdjacentHTML('beforeend', '<output class="boxes">12</output><output class="boxes">23</output>');
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        await draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '.boxes' } });
        expect(draft.feature.browserWatch.read(selection)).toMatchObject({ status: 'unavailable', code: 'selector_ambiguous' });
        await vi.waitFor(() => expect(draft.heard).toContainEqual({
            text: expect.stringContaining(t('errors.browserSelectorAmbiguous')), continues: false,
        }));
        expect(draft.feature.readWatches()).toEqual([]);
    });

    it('names a Browser tab Watch before its first text and stops only the named Watch', async () => {
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        const build = createDeferred<{ status: 'finished'; runStatus: 'succeeded' }>();
        draft.feature.runWatch.start('build', () => build.promise);
        const start = () => draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '#boxes', mode: 'continuous' } });
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        const starting = start();
        await vi.waitFor(() => expect(draft.feature.browserWatch.isActive(selection)).toBe(true));
        expect(draft.feature.browserWatch.read(selection)).toBeNull();
        expect(draft.feature.readWatches()).toEqual([{ id: 'build', kind: 'run' }, { id: 'browser', kind: 'browser', label: 'Mail' }]);
        document.body.insertAdjacentHTML('beforeend', '<output id="boxes">12</output>');
        const boxes = document.querySelector('#boxes')!;
        expect((await starting).output).toMatchObject({ status: 'completed' });
        expect(draft.feature.readWatches()).toEqual([{ id: 'build', kind: 'run' }, { id: 'browser', kind: 'browser', label: 'Mail' }]);
        boxes.textContent = '23';
        await vi.waitFor(() => expect(draft.announcements).toContain(t('voicePresence.browser.textChanged', { text: '23' })));

        const card = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" />);
        try {
            expect(card.getTextContent()).toContain(t('voicePresence.browser.textChanged', { text: '23' }));
            expect(card.findByTestId('voice-glance-browser-stop-watch')).toBeTruthy();
            const listed = await draft.tool('getVoiceWatches', {});
            expect(listed.output).toMatchObject({ watches: [{ id: 'build', kind: 'run' }, { id: 'browser', kind: 'browser' }] });
            const stopped = await draft.tool('stopVoiceWatch', { watchId: 'browser' });
            expect(stopped.output).toMatchObject({ status: 'completed' });
            expect((await draft.tool('getVoiceWatches', {})).output).toMatchObject({ watches: [{ id: 'build' }] });
            boxes.textContent = '24';
            build.resolve({ status: 'finished', runStatus: 'succeeded' });
            await vi.waitFor(() => expect(draft.feature.runWatch.read()).toMatchObject({ status: 'finished' }));
            expect(draft.announcements).not.toContain(t('voicePresence.browser.textChanged', { text: '24' }));
            expect((await start()).output).toMatchObject({ status: 'completed' });
            await draft.feature.controlSharedWork('stop_sharing');
            expect((await draft.tool('getVoiceWatches', {})).output).toMatchObject({ watches: [] });
        } finally {
            build.resolve({ status: 'finished', runStatus: 'succeeded' });
            await card.unmount();
        }
    });

    it.each(['spoken approval', 'sharing again'] as const)('reports the end of a Browser watch after %s', async (change) => {
        allowSpokenApproval(true);
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        document.body.insertAdjacentHTML('beforeend', '<output id="boxes">12</output>');
        await draft.personSpeaks();
        const started = await draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '#boxes', mode: 'continuous' } });
        expect(started.output).toMatchObject({ status: 'completed' });
        expect(draft.feature.browserWatch.read(selection)).toMatchObject({ status: 'watching' });
        expect(draft.heard).toEqual([]);

        if (change === 'spoken approval') {
            await draft.personSpeaks();
            const asked = await draft.tool('action_execute', { actionId: 'browser.automation.setValue',
                input: { payload: { locator: '#to', value: 'nora@example.test' } } });
            expect(asked).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
            draft.readOut();
            await draft.personSpeaks();
            const approved = await draft.tool('approval_request_decide', { artifactId: asked.output.result.artifactId, decision: 'approve' });
            expect(approved).toMatchObject({ status: 'success' });
        } else {
            expect(draft.shareAgain('use')).toBe(true);
        }

        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('use');
        expect(draft.feature.browserWatch.read(selection)).toMatchObject({ status: 'unavailable', code: 'target_unavailable' });
        await vi.waitFor(() => expect(draft.heard).toEqual([
            { text: expect.stringContaining('The watch has ended.'), continues: false },
        ]));
    });

    it('ends a Browser Watch when the tab commits another document', async () => {
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        document.body.insertAdjacentHTML('beforeend', '<output id="boxes">12</output>');
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        const started = await draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '#boxes', mode: 'continuous' } });
        expect(started.output).toMatchObject({ status: 'completed' });
        await vi.waitFor(() => expect(machineEffect.mock.calls.some(([input]) => {
            const request = BrowserAutomationActionRequestV1Schema.parse(input);
            const condition = request.payload.condition;
            return request.actionKind === 'waitFor' && typeof condition === 'object' && condition !== null && 'since' in condition;
        })).toBe(true));

        await draft.page.commitPage('https://mail.example.test/replacement', '<output id="boxes">24</output>');

        await vi.waitFor(() => expect(draft.feature.browserWatch.read(selection)).toMatchObject({
            status: 'unavailable', code: 'stale_navigation',
        }));
        expect(draft.announcements).toEqual([]);
    });

    it('ends a Browser Watch when the next wait reaches a different document', async () => {
        storage.setState({ settingsScope: storage.getState().profileScope });
        expect(draft.shareAgain('see')).toBe(true);
        document.body.insertAdjacentHTML('beforeend', '<output id="boxes">12</output>');
        const selection = draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())!;
        const dispatch = machineEffect.getMockImplementation()!;
        let changedPage = false;
        machineEffect.mockImplementation(async (...args) => {
            const request = BrowserAutomationActionRequestV1Schema.parse(args[0]);
            const condition = request.payload.condition;
            if (!changedPage && request.actionKind === 'waitFor' && typeof condition === 'object' && condition && 'since' in condition) {
                changedPage = true;
                await draft.page.commitPage('https://mail.example.test/replacement', '<output id="boxes">24</output>');
            }
            return dispatch(...args);
        });

        const started = await draft.tool('startVoiceWatch', { target: { kind: 'browser', locator: '#boxes', mode: 'continuous' } });
        expect(started.output).toMatchObject({ status: 'completed' });
        await vi.waitFor(() => expect(draft.feature.browserWatch.read(selection)).toMatchObject({
            status: 'unavailable', code: 'stale_navigation',
        }));
        expect(draft.announcements).toEqual([]);
    });

    it('reports a draft notice from the approved Save Draft and refuses an ordinary invalid send', async () => {
        allowSpokenApproval(true);
        const form = document.querySelector('form')!;
        document.querySelector<HTMLInputElement>('#to')!.required = true;
        await draft.fill('#subject', 'Kickoff notes');
        form.insertAdjacentHTML('beforeend', '<button id="save" formnovalidate>Save Draft</button>');
        const save = form.querySelector<HTMLButtonElement>('#save')!;
        // JSDOM does not apply the clicked submitter's formnovalidate override.
        save.addEventListener('click', event => {
            event.preventDefault();
            form.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: save }));
        });
        const submitted: Array<HTMLElement | null> = [];
        form.addEventListener('submit', event => submitted.push(event.submitter));
        draft.site.respond = () => { form.insertAdjacentHTML('afterend', '<p role="status">Draft saved</p>'); };

        const approve = async (locator: string) => {
            const asked = await draft.call('browser.automation.click', { timeoutMs: 2_000,
                payload: { reviewedClick: { locator, field: { locator: '#to', value: '' } } } });
            expect(asked).toMatchObject({ ok: true, kind: 'approval_request_created' });
            draft.readOut();
            await draft.personSpeaks();
            return draft.answer(asked.artifactId);
        };

        expect(await approve('#save')).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
            details: { status: 'unconfirmed', clicked: true, pageMessages: ['Draft saved'] } });
        expect(draft.work.read()).toMatchObject({ phase: 'unconfirmed', messages: expect.arrayContaining(['Draft saved']) });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');

        expect(await approve('#send')).toMatchObject({ ok: false, details: { status: 'not_sent' } });
        expect(draft.work.read()).toMatchObject({ phase: 'refused' });
        expect(submitted).toEqual([save]);
    });

    it('fills, reviews, asks again after a change, sends on a later yes, keeps a refused draft and reports only a send it saw', async () => {
        allowSpokenApproval(true);
        const { work, sent, site } = draft;
        expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true });
        await draft.fill('#subject', 'Kickoff notes');
        expect(work.read()).toMatchObject({ phase: 'working', steps: [
            { actionId: 'browser.automation.setValue', status: 'done' }, { actionId: 'browser.automation.setValue', status: 'done' },
        ] });

        const asked = await draft.askToSend();
        expect(asked).toMatchObject({ ok: true, voiceApprovalGuidance: 'spoken_decision', browserForm: {
            destination: 'https://mail.example.test/send', control: 'Send',
            fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: 'Kickoff notes' }],
        } });
        expect(work.read()).toMatchObject({ phase: 'review', review: { id: asked.artifactId, form: asked.browserForm } });

        // A yes counts only after the read-out, in a later utterance. Until then the same form is asked again.
        const sameQuestion = { ok: true, kind: 'approval_request_created', artifactId: asked.artifactId, browserForm: asked.browserForm };
        expect(await draft.answer(asked.artifactId)).toMatchObject(sameQuestion);
        draft.readOut();
        expect(await draft.answer(asked.artifactId)).toMatchObject(sameQuestion);
        expect(sent).toEqual([]);
        draft.readOut();

        // The page changed under the review: the yes sends nothing and the new values are asked.
        document.querySelector<HTMLInputElement>('#to')!.value = 'other@example.test';
        document.querySelector('form')!.action = 'https://mail.example.test/reviewed-send';
        await draft.personSpeaks();
        const again = await draft.answer(asked.artifactId);
        expect(again).toMatchObject({ ok: true, browserForm: { destination: 'https://mail.example.test/reviewed-send',
            fields: [{ label: 'To', value: 'other@example.test' }, expect.anything()] } });
        expect(again.artifactId).not.toBe(asked.artifactId);
        expect(work.read()).toMatchObject({ phase: 'review', review: { changed: true } });
        expect(sent).toEqual([]);

        site.respond = () => {
            const to = document.querySelector('#to')!;
            to.setAttribute('aria-invalid', 'true');
            to.setAttribute('aria-describedby', 'to-error');
            to.insertAdjacentHTML('afterend', '<p id="to-error" role="alert">This address does not exist</p>');
        };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(again.artifactId)).toMatchObject({ ok: false, details: {
            status: 'not_sent', pageMessages: ['To: This address does not exist'],
        } });
        expect(work.read()).toMatchObject({ phase: 'refused', messages: ['To: This address does not exist'] });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');

        await draft.fill('#to', 'nora.weiss@example.test');
        const corrected = await draft.askToSend();
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(corrected.artifactId)).toMatchObject({ ok: true, status: 'page_answered', pageMessages: ['Message sent'] });
        expect(work.read()).toMatchObject({ phase: 'accepted', messages: ['Message sent'], review: null });
        expect(sent).toEqual(['other@example.test', 'nora.weiss@example.test']);
    });

    it('asks for the form in its own words however early the model decides, and sends only on the answer to that question', async () => {
        allowSpokenApproval(true);
        const { tool, sent, site } = draft;
        await draft.fill('#to', 'nora@example.test');
        await draft.fill('#subject', 'Kickoff notes');
        const send = () => tool('action_execute', { actionId: 'browser.automation.click',
            input: { payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } } } });
        const decide = (artifactId: string) => tool('approval_request_decide', { artifactId, decision: 'approve' });
        // As it went live: "send it now", asked twice, and decided at once without a word to the person.
        const first = (await send()).output.result.artifactId;
        const second = (await send()).output.result.artifactId;
        const question = draft.asksAloud();
        for (const fact of ['mail.example.test/send', 'Send', 'To: nora@example.test', 'Subject: Kickoff notes', t('voiceSurface.approvalAnswerRequired')]) {
            expect(question).toContain(fact);
        }
        for (const id of [second, second, first]) {
            await decide(id);
            expect(draft.asksAloud()).toBe(question);
        }
        // A yes spoken into it answers nothing yet.
        await draft.personSpeaks();
        await decide(second);
        expect(draft.asksAloud()).toBe(question);
        expect(sent).toEqual([]);

        draft.readOut();
        await draft.personSpeaks();
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        expect(await decide(second)).toMatchObject({ status: 'success', summary: 'The page answered: Message sent' });
        expect(draft.asksAloud()).toBeUndefined();
        expect(sent).toEqual(['nora@example.test']);
    });

    it('asks for a fresh yes when only the private form destination query changes', async () => {
        allowSpokenApproval(true);
        const { sent, site, work } = draft;
        const form = document.querySelector<HTMLFormElement>('form')!;
        form.action = 'https://mail.example.test/send?queue=drafts';
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        draft.readOut();
        await draft.personSpeaks();

        form.action = 'https://mail.example.test/send?queue=outgoing';
        const again = await draft.answer(asked.artifactId);
        expect(again.artifactId).not.toBe(asked.artifactId);
        expect(again.browserForm).toEqual(asked.browserForm);
        expect(again.browserForm?.destination).toBe('https://mail.example.test/send');
        expect(work.read()).toMatchObject({ phase: 'review', review: { changed: true } });
        expect(sent).toEqual([]);

        const destinations: (string | null)[] = [];
        site.respond = () => {
            destinations.push(new URL(form.action).searchParams.get('queue'));
            document.body.innerHTML = '<p role="status">Message sent</p>';
        };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(again.artifactId)).toMatchObject({ ok: true, result: { status: 'page_answered' } });
        expect(sent).toEqual(['nora@example.test']);
        expect(destinations).toEqual(['outgoing']);
    });

    it('finds the form that waits where Voice looks for open requests, and the yes it was looking for still sends it', async () => {
        await draft.fill('#to', 'new@example.test');
        const asked = await draft.askToSend();
        draft.readOut();
        await draft.personSpeaks();
        // What the model called after the yes in the recorded visit, instead of deciding the request it had just asked for.
        const waits = { artifactId: asked.artifactId, status: 'open', actionId: 'browser.automation.click', summary: expect.stringContaining('new@example.test') };
        for (const input of [{ limit: 1, actionId: 'browser.automation.click', status: 'open' }, { limit: 1, status: 'open' }]) {
            expect(await draft.tool('approval_request_list', input)).toMatchObject({ output: { ok: true, items: [waits], voiceApprovalGuidance: 'spoken_decision' } });
        }
        expect(await draft.tool('approval_request_list', { status: 'approved', limit: 5 })).toMatchObject({ output: { ok: true, items: [] } });
        const { artifactId, ...request } = waits;
        expect(await draft.tool('approval_request_get', { artifactId })).toMatchObject({ output: { ok: true, artifactId, request } });

        draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: true, status: 'page_answered' });
        expect(draft.sent).toEqual(['new@example.test']);
        // Nothing waits any more.
        expect(await draft.tool('approval_request_list', { status: 'open' })).toMatchObject({ output: { ok: true, items: [] } });
        expect(await draft.tool('approval_request_get', { artifactId })).toMatchObject({ errorCode: 'approval_not_found' });
    });

    it('requires an individual lookup when the open list contains both an Account request and a Browser review', async () => {
        const { createApprovalChecksSceneFixture } = await import('@/dev/testkit/fixtures/approvalAutomaticChecksFixtures');
        const { createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const { approval } = createApprovalChecksSceneFixture('aoverride', { ...draft.scope, nowMs: Date.now() });
        const artifactId = 'account-approval';
        home.artifacts(draft.serverId).replaceStoredRow(createPlainArtifactHttpFixture({
            id: artifactId, header: buildApprovalRequestArtifactHeaderV1(approval), title: approval.summary ?? '',
            body: JSON.stringify(approval), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
        }, draft.scope.accountId));
        allowSpokenApproval(true);
        const form = await draft.askToSend();
        await draft.personSpeaks();

        expect(await draft.tool('approval_request_list', { status: 'open' })).toMatchObject({
            output: { ok: true, items: [{ artifactId: form.artifactId }, { artifactId }] },
        });
        draft.readOut();
        await draft.personSpeaks();
        expect(draft.mayApprove(artifactId)).toBe(false);

        expect(await draft.tool('approval_request_get', { artifactId })).toMatchObject({ output: { ok: true, artifactId } });
        draft.readOut();
        await draft.personSpeaks();
        expect(draft.mayApprove(artifactId)).toBe(true);
    });

    it('sends the form only on a yes after its question was heard to the end', async () => {
        allowSpokenApproval(true);
        const { tool, sent, work } = draft;
        const hideCard = registerVoiceGlancePresentation(() => {});
        try {
            await draft.fill('#to', 'nora@example.test');
            const send = async () => (await tool('action_execute', { actionId: 'browser.automation.click',
                input: { payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } } } })).output.result.artifactId;
            const decide = (artifactId: string, decision: string) => tool('approval_request_decide', { artifactId, decision });
            const first = await send();
            const question = draft.asksAloud();
            expect(question).toContain('mail.example.test/send');
            await draft.personSpeaks();
            draft.startsReading();
            await decide(first, 'approve');
            expect(draft.asksAloud()).toBe(question);
            expect(sent).toEqual([]);
            draft.startsReading();
            await draft.personSpeaks();
            await decide(first, 'approve');
            expect(sent).toEqual([]);
            expect(work.read()?.review?.id).toBe(first);
            draft.readOut();
            await draft.personSpeaks();
            await decide(first, 'approve');
            expect(sent).toEqual(['nora@example.test']);
            await decide(first, 'approve');
            expect(sent).toHaveLength(1);
        } finally { hideCard(); }
        expect(work.read()?.review).toBeNull();
    });

    it.each([['reject', true], ['cancel', true], ['cancel', false]] as const)('takes a no to a form before it was read out (%s, yes by voice %s)', async (decision, allowed) => {
        allowSpokenApproval(allowed);
        await draft.fill('#to', 'nora@example.test');
        const { artifactId } = (await draft.askToSend()).result;
        await draft.personSpeaks();
        expect(await draft.tool('approval_request_decide', { artifactId, decision })).toMatchObject({ status: 'success', output: { status: 'not_sent' } });
        expect(draft.work.read()).toMatchObject({ phase: 'cancelled', review: null });
        expect(draft.sent).toEqual([]);
    });

    it('asks to send with the call Voice is told, and the same call asks again once the tab was shared anew', async () => {
        allowSpokenApproval(true);
        const { tool, sent } = draft;
        await draft.fill('#to', 'nora@example.test');
        const send = async () => {
            const [, example] = /browser\.automation\.click with (\{.*?\}\}\}\})/.exec(draft.feature.readSharedContext()!) ?? [];
            const input = JSON.parse(example!.replace('<send button>', '#send').replace('<filled field>', '#to').replace('<its value>', 'nora@example.test'));
            return tool('action_execute', { actionId: 'browser.automation.click', input });
        };
        const first = await send();
        expect(first, JSON.stringify(first)).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created', browserForm: { control: 'Send' } } } });
        expect(draft.shareAgain('use')).toBe(true);
        await draft.personSpeaks();
        const again = await send();
        expect(again, JSON.stringify(again)).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
        expect(again.output.result.artifactId).not.toBe(first.output.result.artifactId);
        // The question about the first share is over: its yes sends nothing.
        await tool('approval_request_decide', { artifactId: first.output.result.artifactId, decision: 'approve' });
        expect(sent).toEqual([]);
    });

    it('tells Voice how to activate an ordinary button in the shared tab', async () => {
        const { tool, feature } = draft;
        const button = document.createElement('button');
        button.textContent = 'Show details';
        button.id = 'details';
        button.addEventListener('click', () => { button.textContent = 'Hide details'; });
        document.body.append(button);

        expect(feature.readSharedContext()).toContain('browser.automation.tap');
        expect(await tool('action_execute', { actionId: 'browser.automation.tap', input: { payload: { locator: '#details' } } }))
            .toMatchObject({ status: 'success' });
        expect(button.textContent).toBe('Hide details');
    });

    it('takes the form from read to sent on nothing but what Voice is told, with each fill approved on the card', async () => {
        allowSpokenApproval(false);
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        const { work, sent, site, tool, said, heard } = draft;
        const told = draft.feature.readSharedContext()!;
        /** The model builds an input from the schema it is given; a name the schema doesn't have, or misses, fails here. */
        const build = async (actionId: string, operands: Readonly<Record<string, unknown>>) => {
            expect(told).toContain(actionId);
            const answer = await tool('getActionSpec', { id: actionId });
            expect(answer).toMatchObject({ status: 'success' });
            const { payload } = answer.output.actionSpec.inputSchema.properties;
            expect(Object.keys(payload.properties)).toEqual(expect.arrayContaining(Object.keys(operands)));
            expect(Object.keys(operands)).toEqual(expect.arrayContaining(payload.required ?? []));
            const required: readonly string[] = answer.output.actionSpec.inputSchema.required ?? [];
            expect(required.filter(name => name !== 'payload')).toEqual([]);
            return required.length ? { payload: operands } : {};
        };
        const perform = (actionId: string, input: unknown) => tool('action_execute', { actionId, input });

        const read = await perform('browser.automation.semanticSnapshot', await build('browser.automation.semanticSnapshot', {}));
        expect(read).toMatchObject({ status: 'success' });
        const elements: readonly { role: string; name?: string; selector: string }[] = read.output.result.resultSummary.elements;
        const named = (name: string) => elements.find(element => element.name === name)!.selector;

        const guessed = await perform('browser.automation.setValue', { payload: { fields: [{ label: 'To', value: 'nora@example.test' }] } });
        expect(guessed).toMatchObject({ status: 'error', errorCode: 'invalid_tool_call' });
        expect(guessed.errorDetails.issues).toContainEqual(expect.objectContaining({ path: ['payload', 'locator'] }));
        expect(work.read()).toBeNull();
        expect(home.artifacts(draft.serverId).list()).toEqual([]);

        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        const answerCard = async (decision: 'approve' | 'decline') => {
            await vi.waitFor(() => expect(card.findByTestId(`voice-browser-work-approval-${decision}`)).not.toBeNull());
            const shown = card.getTextContent();
            await card.pressByTestIdAsync(`voice-browser-work-approval-${decision}`);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval')).toBeNull());
            return shown;
        };
        const fill = async (name: string, value: string) => perform('browser.automation.setValue',
            await build('browser.automation.setValue', { locator: `role=textbox[name="${name}"]`, value }));
        const page = (id: string) => document.querySelector<HTMLInputElement>(id)!.value;

        /** The fill is answered while its card waits; how it ended is heard once, after the person's tap. */
        const fillWaits = async (name: string, value: string) => {
            const answer = await fill(name, value);
            expect(answer).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
            expect(answer.summary).toMatch(/nothing has happened yet.*tap/i);
        };
        const heardLast = async (count: number) => {
            await vi.waitFor(() => expect(heard).toHaveLength(count));
            return heard.at(-1)!;
        };
        await fillWaits('To', 'nora@example.test');
        await draft.personSpeaks();
        const shown = await answerCard('approve');
        for (const fact of ['Fill in To · nora@example.test', 'mail.example.test/compose']) expect(shown).toContain(fact);
        // A yes lets Voice go on with the rest of the form without another word from the person.
        expect(await heardLast(1)).toMatchObject({ text: expect.stringContaining('"status":"succeeded"'), continues: true });
        expect(page('#to')).toBe('nora@example.test');
        expect(said).toEqual([]);

        await fillWaits('Subject', 'Wrong subject');
        await answerCard('decline');
        expect(await heardLast(2)).toMatchObject({ text: expect.stringContaining(t('voiceSurface.requestDeclined')), continues: false });
        expect(page('#subject')).toBe('');
        expect(work.read()?.steps.map(step => step.status)).toEqual(['done', 'failed']);

        // A field the page doesn't have: Voice hears why, and the card says what failed and what to do.
        await fillWaits('Cc', 'leo@example.test');
        await answerCard('approve');
        expect(await heardLast(3)).toMatchObject({ text: expect.stringContaining('selector_not_found'), continues: false });
        expect(card.getTextContent()).toContain('Fill in Cc');
        expect(card.getTextContent()).toContain(t('voicePresence.browserWork.changed'));

        await fillWaits('Subject', 'Kickoff notes');
        await answerCard('approve');
        expect((await heardLast(4)).continues).toBe(true);

        allowSpokenApproval(true);
        const asked = await perform('browser.automation.click', await build('browser.automation.click', {
            reviewedClick: { locator: named('Send'), field: { locator: named('To'), value: 'nora@example.test' } },
        }));
        expect(asked).toMatchObject({ status: 'success', output: { result: { browserForm: {
            fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: 'Kickoff notes' }],
        } } } });
        // The answer itself says that nothing was sent and what the person has to do.
        expect(asked.summary).toMatch(/yes or no\?$/i);
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        draft.readOut();
        await draft.personSpeaks();
        const settled = await perform('approval.request.decide', { artifactId: asked.output.result.artifactId, decision: 'approve' });
        expect(settled).toMatchObject({ status: 'success', output: { result: { status: 'page_answered', nextStep: expect.stringContaining('only if the page') } } });
        expect(settled.summary).toBe('The page answered: Message sent');
        expect(sent).toEqual(['nora@example.test']);
        await card.unmount();
    });

    it('tells Voice how to follow a link it asked to send, without claiming a draft on the card', async () => {
        const { work, tool } = draft;
        document.body.innerHTML = '<a id="new" href="https://mail.example.test/new">New request</a>';
        const answer = await tool('action_execute', { actionId: 'browser.automation.click', input: {
            payload: { reviewedClick: { locator: '#new', field: { locator: '#new', value: '' } } } } });
        expect(answer).toMatchObject({ status: 'error', errorCode: 'unsupported_action' });
        expect(JSON.stringify(answer)).toContain('browser.automation.tap');
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            expect(card.getTextContent()).not.toContain(t('voicePresence.browserWork.notSent'));
            expect(card.getTextContent()).not.toContain(t('voicePresence.browserWork.draftKept'));
            expect(work.read()).toMatchObject({ phase: 'working', review: null });
        } finally {
            await card.unmount();
        }
    });

    it('follows a link to its page in the shared tab and works on there, and names an element only the way it is told to', async () => {
        const { page, tool, work } = draft;
        const perform = (actionId: string, payload: Readonly<Record<string, unknown>> = {}) => tool('action_execute', { actionId, input: { payload } });
        document.body.innerHTML = '<a href="https://mail.example.test/new">New request</a>';
        const look = await perform('browser.automation.semanticSnapshot');
        expect(look.output.result.resultSummary.elements).toEqual([expect.objectContaining({ role: 'link', name: 'New request' })]);

        // A name in a form no page understands is refused before anybody is asked, and the answer says which form works.
        const guessed = await perform('browser.automation.tap', { locator: 'a:has-text("New request")' });
        expect(guessed).toMatchObject({ status: 'error', errorCode: 'invalid_tool_call' });
        expect(JSON.stringify(guessed.errorDetails)).toContain('role=link[name=');
        expect(work.read()).toBeNull();

        expect(await perform('browser.automation.tap', { locator: 'role=link[name="New request"]' })).toMatchObject({ status: 'success' });
        // The page is there only after the tap has long been answered.
        await page.commitPage('https://mail.example.test/new', '<label>Reason <input id="reason"></label>');

        const next = await perform('browser.automation.semanticSnapshot');
        expect(next).toMatchObject({ status: 'success' });
        expect(next.output.result.resultSummary.elements).toEqual([expect.objectContaining({ role: 'textbox', name: 'Reason' })]);
        expect(await perform('browser.automation.setValue', { locator: 'role=textbox[name="Reason"]', value: 'Holiday' })).toMatchObject({ status: 'success' });
        expect(value('#reason')).toBe('Holiday');
    });

    it('needs one tap when Voice may not approve requests, and never sends twice', async () => {
        allowSpokenApproval(false);
        const { work, sent, site } = draft;
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        expect(asked).toMatchObject({ ok: true, voiceApprovalGuidance: 'tap_required' });
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: false });
        expect(sent).toEqual([]);
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        try {
            expect(card.getTextContent()).toContain('nora@example.test');
            expect(card.getTextContent()).toContain('mail.example.test/send');
            await card.pressByTestIdAsync('voice-browser-work-send');
            expect(card.findByTestId('voice-browser-work-send')).toBeNull();
            await vi.waitFor(() => expect(work.read()).toMatchObject({ phase: 'accepted' }));
            expect(await work.decide(asked.artifactId, 'approve', 'tap')).toMatchObject({ ok: false });
        } finally {
            await card.unmount();
        }
        expect(sent).toEqual(['nora@example.test']);
    });

    it('goes on with the shared form after a tap, and leaves every yes to the person', async () => {
        allowSpokenApproval(true);
        const asked = await draft.askToSend();
        draft.readOut();
        // The person says something else. An earlier request then ends with a tap, and Voice goes on with what they said last.
        await draft.personSpeaks();
        expect(await draft.call('approval.request.decide', { artifactId: asked.artifactId, decision: 'approve' }, 'synthetic'))
            .toMatchObject({ ok: false, errorCode: 'present_user_required' });
        expect(draft.sent).toEqual([]);
        expect(await draft.call('browser.automation.setValue', { payload: { locator: '#to', value: 'nora@example.test' } }, 'synthetic'))
            .toMatchObject({ ok: true });
        expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('nora@example.test');
        expect(await draft.call('browser.automation.press', { payload: { locator: '#to', key: 'Enter' } }, 'synthetic')).toMatchObject({ kind: 'approval_request_created' });
        expect(draft.work.read()).toMatchObject({ phase: 'review' });
        expect(draft.sent).toEqual([]);
    });

    it('names the page the shared tab shows now', async () => {
        const card = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" onStop={() => {}} />);
        try {
            const page = () => card.findByTestId('voice-browser-shared-page')?.props.children;
            await vi.waitFor(() => expect(page()).toBe('Mail'));
            await act(async () => { draft.shows({ title: 'My bank', currentUrl: 'https://bank.example.test/accounts' }); });
            expect(page()).toBe('My bank');
            // A page without a title is named by its address.
            await act(async () => { draft.shows({ title: '', currentUrl: 'https://www.bank.example.test/transfer' }); });
            expect(page()).toBe('bank.example.test/transfer');
        } finally {
            await card.unmount();
        }
    });

    it('says over the shared tab who works in it now', async () => {
        const { work } = draft;
        const card = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" onStop={() => {}} />);
        const words = {
            sees: t('voicePresence.viewing'), acts: t('voicePresence.controlling'), waits: t('sessionCompanion.status.waitingForYou'),
            paused: t('voicePresence.browserWork.paused'), held: t('browserPresence.youHaveControl'),
        };
        // One word at a time: the others are not said beside it.
        const says = (state: keyof typeof words) => vi.waitFor(() => {
            const text = card.getTextContent();
            expect(Object.entries(words).filter(([, word]) => text.includes(word)).map(([key]) => key)).toEqual([state]);
        });
        try {
            await says('sees');
            await act(async () => { await draft.fill('#to', 'nora@example.test'); });
            await says('acts');
            await act(async () => { work.pause(); });
            await says('paused');
            await act(async () => { await work.resume(); });
            await act(async () => { await draft.askToSend(); });
            await says('waits');
            await act(async () => { await work.takeOver(); });
            await says('held');
            await act(async () => { await work.handBack(); });
            await says('waits');
            await act(async () => { work.cancel(); });
            await says('sees');
        } finally {
            await card.unmount();
        }
    });

    it('takes control from the Voice card while the Browser pane is closed, and keeps Voice paused when refused', async () => {
        const { work, controls, machine, page, site } = draft;
        await draft.fill('#to', 'nora@example.test');
        draft.closeTab();
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        const waitFor = (assertion: () => void) => act(async () => { await vi.waitFor(assertion); });
        try {
            await card.pressByTestIdAsync('voice-browser-work-take');
            await waitFor(() => expect(work.read()).toMatchObject({ hold: 'taken' }));
            expect(machine.getStatus(page)).toMatchObject({ controller: 'human' });
            expect(controls).toEqual(['takeControl']);
            expect(card.getTextContent()).toContain(t('browserPresence.youHaveControl'));

            await card.pressByTestIdAsync('voice-browser-work-hand-back');
            await waitFor(() => expect(work.read()).toMatchObject({ hold: null }));
            expect(controls).toEqual(['takeControl', 'handBack']);

            // A form that waited for the person's answer is read and asked again, also without an open pane.
            await draft.askToSend();
            await act(async () => { await work.takeOver(); });
            await waitFor(() => expect(work.read()).toMatchObject({ phase: 'working', hold: 'taken' }));
            await card.pressByTestIdAsync('voice-browser-work-hand-back');
            await waitFor(() => expect(work.read()).toMatchObject({ phase: 'review', hold: null }));

            site.yields = false;
            await act(async () => { await work.takeOver(); });
            await waitFor(() => expect(work.read()).toMatchObject({ hold: 'paused', messages: [expect.any(String)] }));
            const reason = work.read()?.messages[0];
            expect(reason).toBeTruthy();
            expect(card.getTextContent()).toContain(reason!);
        } finally {
            await card.unmount();
        }
    });

    it('offers a tab of a stopped Session that opens while the person looks at the empty list', async () => {
        const { Modal } = await import('@/modal');
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const { BrowserSurfaceHost } = await import('@/components/browser/surfaces/BrowserSurfaceHost');
        const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
        const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const sessionId = 'stopped';
        storage.getState().applySessions([createSessionFixture({ id: sessionId, active: false, serverId: draft.scope.serverId })]);
        draft.stopSharing();
        draft.closeTab();
        // The dialog frame is the platform's; the card inside it is the real one.
        const frame = createModalModuleMock({ renderCustomModals: true });
        const show = vi.spyOn(Modal, 'show').mockImplementation(frame.spies.show);
        const card = await renderScreen(<frame.module.ModalProvider>
            <VoiceSharingTrigger canUseBrowserTools processor="Voice" />
        </frame.module.ModalProvider>);
        let browser: Awaited<ReturnType<typeof renderScreen>> | null = null;
        try {
            await vi.waitFor(() => expect(card.findByTestId('voice-sharing-trigger')).not.toBeNull());
            await card.pressByTestIdAsync('voice-sharing-trigger');
            await vi.waitFor(() => expect(card.findByTestId('voice-show-happier-no-tabs')).not.toBeNull());

            const view = { browserSessionId: 'browser-of-stopped', viewId: 'visit', occurredAt: 1 };
            const shown = ([
                { ...view, kind: 'sessionCreated', eventId: 'created', profileId: 'profile' },
                { ...view, kind: 'viewOpened', eventId: 'opened', platform: 'web', currentUrl: 'https://visits.example.test/',
                    target: { kind: 'externalUrl', targetId: 'visits', url: 'https://visits.example.test/' },
                    adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
                        adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }) },
                { ...view, kind: 'viewFocused', eventId: 'focused' },
            ] as const).reduce(applyBrowserControlEvent, createBrowserControlState());
            browser = await renderScreen(<BrowserSurfaceHost browserSessionId={view.browserSessionId} platform="web" initialBrowserState={shown}
                pluginBrowserActionContext={{ machineId: draft.machineId, serverId: draft.serverId, sessionId }}
                policy={{ browserEnabled: true, viewTargetsEnabled: true, diagnosticsEnabled: false, contextEnabled: false, automationEnabled: true, recordingEnabled: false }} />);
            await vi.waitFor(() => expect(card.findByTestId('voice-show-happier-browser-tab')).not.toBeNull());
            expect(card.getTextContent()).toContain('visits.example.test');
            expect(card.findByTestId('voice-show-happier-no-tabs')).toBeNull();
            // Asleep all the while: looking at the list or sharing doesn't start the Session.
            expect(storage.getState().sessions[sessionId]?.active).toBe(false);
        } finally {
            await browser?.unmount();
            await card.unmount();
            show.mockRestore();
            publishAppliedActiveServerRuntimeAvailability(false);
        }
    });

    it('waits while paused, stops on Cancel, and reviews again what the person changed after taking over', async () => {
        const { work, sent, site, controls } = draft;
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        const handBack = () => card.findByTestId('voice-browser-work-hand-back');
        const press = (name: string) => card.pressByTestIdAsync(`voice-browser-work-${name}`);
        await act(async () => { await draft.fill('#to', 'nora@example.test'); });
        await act(async () => {
            draft.startSpeaking();
            const pause = card.findAllByTestId('voice-browser-work-pause').find(node => typeof node.props.onPress === 'function');
            invokeTestInstanceHandler(pause, 'onPress', { nativeEvent: {} }, 'Voice Pause');
        });
        expect(draft.interruptReply).toHaveBeenCalledWith({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, replyOnly: true });
        const waiting = draft.fill('#subject', 'Kickoff notes');
        await new Promise(resolve => { setTimeout(resolve, 20); });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('');
        expect(work.read()).toMatchObject({ hold: 'paused' });
        await press('continue');
        expect(await waiting).toMatchObject({ ok: true });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');

        let asked: Record<string, any> = {}; // Untyped tool-result JSON.
        await act(async () => { asked = await draft.askToSend(); });
        const oldSend = card.findAllByTestId('voice-browser-work-send')
            .find(node => typeof node.props.onPress === 'function')!.props.onPress;
        await press('edit');
        await vi.waitFor(() => {
            expect(work.read()).toMatchObject({ hold: 'taken', review: null });
            expect(handBack()).not.toBeNull();
        });
        await press('hand-back');
        await vi.waitFor(() => expect(work.read()).toMatchObject({ phase: 'review', review: { id: asked.artifactId } }));
        site.yields = false;
        await press('edit');
        await vi.waitFor(() => expect(work.read()).toMatchObject({ hold: 'paused', messages: [expect.any(String)] }));
        site.yields = true;
        await press('take');
        await vi.waitFor(() => {
            expect(work.read()).toMatchObject({ hold: 'taken', review: null, messages: [] });
            expect(handBack()).not.toBeNull();
        });
        expect(await work.decide(asked.artifactId, 'approve', 'tap')).toMatchObject({ ok: false });
        document.querySelector<HTMLInputElement>('#to')!.value = 'mine@example.test';
        await press('hand-back');
        await vi.waitFor(() => expect(work.read()).toMatchObject({ phase: 'review' }));
        expect(controls).toEqual(['takeControl', 'handBack', 'takeControl', 'handBack']);
        expect(work.read()).toMatchObject({ phase: 'review', hold: null,
            review: { form: { fields: [{ value: 'mine@example.test' }, { value: 'Kickoff notes' }] } } });
        await act(async () => { await oldSend({ nativeEvent: {} }); });
        expect(sent).toEqual([]);
        expect(work.read()).toMatchObject({ phase: 'review' });

        await press('cancel');
        expect(work.read()).toMatchObject({ phase: 'cancelled', review: null });
        expect(sent).toEqual([]);
        expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('mine@example.test');
        await card.unmount();
    });

    it.each([
        { seen: 'an unrelated notice beside an emptied form that sent nothing', words: 'You have 3 new notifications', posts: 0, respond() {
            document.querySelector('#send')!.addEventListener('click', event => {
                event.preventDefault();
                document.querySelectorAll('input').forEach(field => { field.value = ''; });
                document.body.insertAdjacentHTML('beforeend', '<p role="status">You have 3 new notifications</p>');
            });
        } },
        { seen: 'an ordinary new page that did not take it', words: 'Something is not right, try later', posts: 1, respond() {
            draft.site.respond = () => {
                Reflect.deleteProperty(globalThis, 'happierReviewedForm'); // Another document starts without it.
                // The browser knows how the site answered with the new page; jsdom loads no page.
                const read = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ responseStatus: 200 } as PerformanceNavigationTiming]);
                onTestFinished(() => read.mockRestore());
                document.body.innerHTML = '<h1>Something is not right, try later</h1>';
            };
        } },
        { seen: 'an ordinary receipt', words: 'Message sent. Thank you.', posts: 1, respond() {
            draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent. Thank you.</p>'; };
        } },
    ])('quotes the page after a send and claims nothing itself: $seen', async ({ words, posts, respond }) => {
        const { work, sent, heard } = draft;
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        respond();
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        try {
            await card.pressByTestIdAsync('voice-browser-work-send');
            await vi.waitFor(() => expect(heard).toHaveLength(1));
            expect(sent).toHaveLength(posts);
            const title = card.findByTestId('voice-browser-work-title')!;
            await vi.waitFor(() => expect(card.getTextContent(title)).toBe('The page answered'));
            expect(card.getTextContent()).toContain(words);
            expect(resolveVoiceBrowserWorkAnnouncement(work.read())).toBe(`The page answered. ${words}`);
            expect(heard[0]!.text).toContain(`"status":"page_answered","pageMessages":["${words}"]`);
            expect(heard[0]!.text).toContain('only if the page');
            // The form is settled: the same yes sends nothing again.
            expect(await work.decide(asked.artifactId, 'approve', 'tap')).toMatchObject({ ok: false });
            expect(sent).toHaveLength(posts);
        } finally {
            await card.unmount();
        }
    });

    it('says it cannot confirm the send when the page only empties the form', async () => {
        allowSpokenApproval(true);
        const { feature, sent, site, work } = draft;
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        draft.readOut();
        await draft.personSpeaks();
        let clicks = 0;
        document.querySelector('#send')!.addEventListener('click', () => { clicks += 1; });
        site.respond = () => { document.querySelector<HTMLInputElement>('#to')!.value = ''; };

        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void feature.controlSharedWork('stop'); }} />);
        try {
            let result: Awaited<ReturnType<typeof draft.tool>> | undefined;
            await act(async () => {
                result = await draft.tool('approval_request_decide', { artifactId: asked.artifactId, decision: 'approve' });
            });
            const outcome = t('voicePresence.browserWork.formEmptiedUnconfirmed');
            expect(result).toMatchObject({
                status: 'error', errorCode: 'outcome_unknown', summary: outcome,
            });
            expect(card.getTextContent()).toContain(outcome);
            expect(work.read()).toMatchObject({ phase: 'unconfirmed', review: null, messages: [outcome] });
            expect(clicks).toBe(1);
            expect(sent).toEqual(['nora@example.test']);
        } finally {
            await card.unmount();
        }
    });

    it.each([
        { source: 'Voice card', clicked: false, confirmed: false, lostActivationReply: false },
        { source: 'Voice card', clicked: true, confirmed: true, lostActivationReply: false },
        { source: 'Browser toolbar', clicked: true, confirmed: true, lostActivationReply: false },
        { source: 'Browser toolbar', clicked: true, confirmed: false, lostActivationReply: false },
        { source: 'Browser toolbar', clicked: true, confirmed: false, lostActivationReply: true },
    ])('$source takes over while the click is sending (clicked: $clicked, confirmed: $confirmed, activation reply lost: $lostActivationReply)',
        async ({ source, clicked, confirmed, lostActivationReply }) => {
        const { feature, machine, page, sent, site, work } = draft;
        const reached = createDeferred<void>();
        const release = createDeferred<void>();
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void feature.controlSharedWork('stop'); }} />);
        let deciding: ReturnType<typeof draft.tool> | undefined;
        let taking: Promise<unknown> | undefined;
        try {
            allowSpokenApproval(true);
            if (lostActivationReply) document.querySelector('form')!.method = 'post';
            await act(async () => { await draft.fill('#to', 'nora@example.test'); });
            let asked!: Awaited<ReturnType<typeof draft.askToSend>>;
            await act(async () => { asked = await draft.askToSend(); });
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-send')).not.toBeNull());
            draft.readOut();
            await draft.personSpeaks();
            if (confirmed) site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
            page.beforeReply(method => {
                if (clicked ? method !== 'Runtime.evaluate' || sent.length === 0 : method !== 'Page.createIsolatedWorld') return;
                page.beforeReply(undefined);
                reached.resolve();
                return release.promise.then(() => {
                    if (lostActivationReply) throw new Error('Chromium activation reply was lost');
                });
            });
            await act(async () => {
                deciding = draft.tool('approval_request_decide', { artifactId: asked.artifactId, decision: 'approve' });
                await reached.promise;
            });
            expect(work.read()?.phase).toBe('sending');
            expect(sent).toHaveLength(Number(clicked));
            if (source === 'Voice card') await card.pressByTestIdAsync('voice-browser-work-take');
            else taking = machine.recordHumanInput({ ...page, authority: 'present_user' });
            await vi.waitFor(() => expect(machine.getStatus(page)).toMatchObject({ controller: 'human', interruptionSettling: true }));
            await act(async () => {
                release.resolve();
                await deciding;
                await taking;
            });
            expect(await deciding).toMatchObject(confirmed
                ? { status: 'success', output: { status: 'page_answered' }, summary: 'The page answered: Message sent' }
                : { status: 'error', errorCode: clicked ? 'outcome_unknown' : 'human_interrupted',
                    ...(!lostActivationReply ? { summary: clicked ? `${t('browserTool.clickedPage')}. ${t('voicePresence.browserWork.unconfirmed')}`
                        : `${t('voicePresence.browserWork.notSent')}. ${t('errors.personHadControl')}` } : {}) });
            if (clicked && !lostActivationReply) expect(JSON.stringify(await deciding)).toContain('"interruptionCause":"human_interrupted"');
            if (lostActivationReply) {
                expect((await deciding)?.summary).not.toContain(t('voicePresence.browserWork.notSent'));
                const clickCalls = machineEffect.mock.calls.flatMap(([input], index) =>
                    BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'click' ? [machineEffect.mock.results[index]!] : []);
                expect(clickCalls).toHaveLength(1);
                const machineResult = BrowserAutomationActionResultV1Schema.parse(await clickCalls[0]!.value);
                expect(machineResult).toMatchObject({
                    status: 'canceled', errorCode: 'human_interrupted', resultSummary: { completion: 'uncertain' },
                });
                expect(await deciding).toMatchObject({
                    errorDetails: { status: 'unconfirmed', interruptionCause: machineResult.errorCode },
                });
            }
            const outcome = t(confirmed ? 'voicePresence.browserWork.pageAnswered'
                : clicked ? 'voicePresence.browserWork.unconfirmed' : 'voicePresence.browserWork.notSent');
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-hand-back')).not.toBeNull());
            expect(card.getTextContent()).toContain(outcome);
            expect(resolveVoiceBrowserWorkAnnouncement(work.read())).toContain(outcome);
            if (clicked && !confirmed) {
                if (lostActivationReply) expect(card.getTextContent()).not.toContain(t('voicePresence.browserWork.notSent'));
                else expect(card.getTextContent()).toContain(t('browserTool.clickedPage'));
            }
            expect(machine.getStatus(page)).toMatchObject({ controller: 'human', interruptionSettling: false, ...(!lostActivationReply ? { uncertain: false } : {}) });
            await card.pressByTestIdAsync('voice-browser-work-hand-back');
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-hand-back')).toBeNull());
            await draft.answer(asked.artifactId);
            expect(work.read()?.review).toBeNull();
            expect(sent).toHaveLength(Number(clicked));
            expect(draft.asks).toEqual([]);
        } finally {
            page.beforeReply(undefined);
            release.resolve();
            await deciding;
            await taking;
            await card.unmount();
        }
    });

    it('does not call a step done while its own approval is still open', async () => {
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true, kind: 'approval_request_created' });
        await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'working', steps: [{ status: 'asked' }] }));
        // The person's own Stop takes the request back; nothing is left to approve and nothing was filled.
        draft.work.cancel();
        const artifacts = home.artifacts(draft.serverId);
        await vi.waitFor(() => expect(JSON.parse(artifacts.readPlainBody(artifacts.list()[0]!.id)!).status).toBe('canceled'));
        expect(draft.heard).toEqual([]);
        expect(draft.work.read()).toMatchObject({ phase: 'cancelled', messages: [] });
        expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('');
        // The App asked with nothing sent; the Machine never saw the step.
        expect(setValueReachedTheMachine()).toBe(false);
        expect(draft.asks).toEqual([]);
    });

    it('goes on with what the person asks for after they stopped it between two steps', async () => {
        await draft.fill('#to', 'nora@example.test');
        await draft.feature.controlSharedWork('stop');
        // The reply that was stopped learns it from its next step.
        await draft.personSpeaks();
        expect(await draft.fill('#subject', 'Kickoff notes')).toMatchObject({ ok: true });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('Kickoff notes');
    });

    it('stops a pending Browser edit from the listening Glance and takes the next request', async () => {
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceReadAloud } = await import('@/components/voice/presence/VoiceReadAloud');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const { publishSharedVoiceSayState, readSharedVoiceSayState } = await import('../backends/tts/localVoiceSayStore');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const credentials = await TokenStorage.getCredentials();
        if (!credentials) throw new Error('Expected credentials for the shared Browser Home');
        await restoreConnectionToActiveServer(credentials);
        onTestFinished(() => disconnectActiveServerConnection());
        const action = 'browser.automation.setValue';
        await home.setActionPolicy(draft.serverId, action, 'voice', 'ask');
        draft.startListening();
        function Glance() {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            const readAloud = useVoiceReadAloud();
            return model ? <VoiceGlance model={model} readAloud={readAloud} presentation="companion" /> : null;
        }
        const subject = document.querySelector<HTMLInputElement>('#subject')!;
        const pageInput = vi.fn();
        subject.addEventListener('input', pageInput);
        const glance = await renderScreen(<Glance />);
        try {
            await act(async () => {
                expect(await draft.fill('#subject', 'Stopped draft')).toMatchObject({ ok: true, kind: 'approval_request_created' });
                publishSharedVoiceSayState('speaking');
            });
            const askedStep = 'voice-browser-work-step-asked';
            await vi.waitFor(() => expect(glance.findByTestId(askedStep)).not.toBeNull());
            await glance.pressByTestIdAsync('voice-glance-transport-read-aloud-stop');
            await vi.waitFor(() => expect(readSharedVoiceSayState()).toBe('idle'));
            expect(glance.findByTestId(askedStep)).not.toBeNull();

            await glance.pressByTestIdAsync('voice-browser-work-cancel');
            await vi.waitFor(() => expect(draft.work.read()?.phase).toBe('cancelled'));
            const artifacts = home.artifacts(draft.serverId);
            await vi.waitFor(() => expect(JSON.parse(artifacts.readPlainBody(artifacts.list()[0]!.id)!).status).toBe('canceled'));
            expect(subject.value).toBe('');
            expect(pageInput).not.toHaveBeenCalled();

            await home.setActionPolicy(draft.serverId, action, 'voice', 'allowed');
            await act(async () => {
                await draft.personSpeaks();
                expect(await draft.fill('#subject', 'New draft')).toMatchObject({ ok: true });
            });
            expect(subject.value).toBe('New draft');
            expect(pageInput).toHaveBeenCalled();
        } finally {
            await glance.unmount();
            publishSharedVoiceSayState('idle');
        }
    });

    const value = (id: string) => document.querySelector<HTMLInputElement>(id)!.value;
    const setValueReachedTheMachine = () => machineEffect.mock.calls.some(([input]) => (input as { actionKind?: string }).actionKind === 'setValue');

    describe.each(['Local', 'realtime'] as const)('%s prepared Browser answer', engine => {
        const action = (actionId: string, payload: Record<string, unknown> = {}) => ({
            t: 'action_execute', args: { actionId, input: { payload } },
        });
        const fill = (locator: string, text: string) => action('browser.automation.setValue', { locator, value: text });
        const look = action('browser.automation.semanticSnapshot');
        const destination = 'https://mail.example.test/replacement';
        const open = action('browser.automation.navigate', { url: destination });
        const replacePage = () => draft.page.commitPage(destination,
            '<label>New recipient <input id="to" value="new@example.test"></label>');
        let answerNumber = 0;
        let providerAnswer: string | undefined;
        let local: ReturnType<typeof beginLocalVoiceSpokenDecisionLedger> | undefined;

        afterEach(() => {
            local?.dispose();
            local = undefined;
        });

        async function answer(...actions: { t: string; args: Record<string, unknown>; callId?: string }[]) {
            if (engine === 'realtime') {
                const results = await draft.tools(actions);
                providerAnswer = draft.modelDelivery();
                return results.map(result => result.output ?? { ok: false, errorCode: result.errorCode });
            }
            const ledger = (local ??= beginLocalVoiceSpokenDecisionLedger()).ledger;
            const id = `draft-answer-${++answerNumber}`;
            const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
            sendTurn.mockResolvedValueOnce({ assistantText: '', actions: actions.map((call, index) =>
                attachVoiceAgentActionEffectId(call, call.callId ?? `${id}-${index}`)) }).mockResolvedValue({ assistantText: '' });
            const result = await runVoiceAgentTurnWithTools({
                sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Work in this draft', durableLocalId: id,
                voiceAgentSessions: { sendTurn },
                onAssistantTurn: () => ledger.markReadoutFinished(),
            });
            providerAnswer = sendTurn.mock.calls[1]?.[1];
            return result.toolResultBatches[0]?.map(entry => entry.result);
        }

        async function readSelector(name: string) {
            const result = await answer(look);
            expect(result).toMatchObject([{ ok: true, result: { resultSummary: { elements: expect.any(Array) } } }]);
            const snapshot = result?.[0] as { result: { resultSummary: { elements: readonly { name?: string; selector: string }[] } } };
            const { elements } = snapshot.result.resultSummary;
            const field = elements.find(element => element.name === name);
            expect(field?.selector).toBeTruthy();
            return field!.selector;
        }

        function commitOnNavigate() {
            draft.page.beforeReply(method => method === 'Page.navigate' ? replacePage() : undefined);
        }

        it.each(['approve', 'reject', 'navigate', 'take over'] as const)('reports the rest of the answer when the form review ends by %s', async decision => {
            allowSpokenApproval(true);
            const finish = fill('#subject', 'Follow-up');
            const prefix = 'nora@example.test';
            const send = action('browser.automation.click', { reviewedClick: { locator: '#send', field: { locator: '#to', value: prefix } } });
            const result = await answer(fill('#to', prefix), send, finish);
            expect(result).toMatchObject([
                { ok: true },
                { ok: true },
                { ok: false, errorCode: 'tool_cancelled' },
            ]);
            expect(providerAnswer).toContain('tool_cancelled');
            expect(value('#to')).toBe(prefix);
            expect(value('#subject')).toBe('');
            expect(draft.sent).toEqual([]);
            const review = draft.work.read()?.review;
            expect(review?.id).toBeTruthy();
            if (engine === 'realtime') draft.readOut();
            if (decision === 'navigate') {
                await replacePage();
                draft.shows({ title: 'Replacement', currentUrl: destination });
            } else if (decision === 'take over') {
                await draft.feature.controlSharedWork('take_over');
            }
            if (decision === 'approve') draft.site.respond = () => {
                document.body.insertAdjacentHTML('beforeend', '<p role="status">Message sent</p>');
            };
            await draft.personSpeaks();
            await answer({ t: 'action_execute', args: { actionId: 'approval.request.decide',
                input: { artifactId: review!.id, decision: decision === 'reject' ? 'reject' : 'approve' },
            } });
            const writes = () => draft.machine.getTimeline(draft.page).entries.filter(entry => entry.actionKind === 'setValue');
            expect(writes()).toHaveLength(1);
            expect(draft.sent).toEqual(decision === 'approve' ? [prefix] : []);
            if (decision === 'approve') {
                expect(value('#subject')).toBe('');
                expect(await answer(finish)).toMatchObject([{ ok: true }]);
                expect(value('#subject')).toBe('Follow-up');
                expect(writes()).toHaveLength(2);
                expect(draft.sent).toEqual([prefix]);
            }
        });

        it.each(['approve', 'decline'] as const)('leaves a following write unstarted when the person must %s the read', async decision => {
            await home.setActionPolicy(draft.serverId, 'browser.automation.queryElements', 'voice', 'ask');
            const query = action('browser.automation.queryElements', { locator: '#to' });
            const edit = fill('#subject', 'Follow-up');
            const results = await answer(query, edit);
            expect(value('#subject')).toBe('');
            expect(setValueReachedTheMachine()).toBe(false);
            expect(results).toMatchObject([
                { ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } },
                { ok: false, errorCode: 'tool_cancelled' },
            ]);
            const { artifactId } = (results?.[0] as { result: { artifactId: string } }).result;
            const settled = await createFrontDoorActionExecute()('approval.request.decide', {
                artifactId, decision: decision === 'approve' ? 'approve' : 'reject',
            }, { surface: 'ui', authority: 'present_user', serverId: draft.serverId });
            expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true });
            expect(value('#subject')).toBe('');
            expect(setValueReachedTheMachine()).toBe(false);
            expect(machineEffect.mock.calls.filter(([input]) =>
                BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'queryElements'))
                .toHaveLength(decision === 'approve' ? 1 : 0);
            if (decision === 'approve') {
                expect(await answer(edit)).toMatchObject([{ ok: true }]);
                expect(value('#subject')).toBe('Follow-up');
            }
        });

        it('refuses a group with changed operands on a retained call before a fresh write starts', async () => {
            const callId = 'original-edit';
            expect(await answer({ ...fill('#to', 'first@example.test'), callId })).toMatchObject([{ ok: true }]);
            expect(await answer({ ...fill('#to', 'changed@example.test'), callId }))
                .toMatchObject([{ ok: false, errorCode: 'tool_call_identity_conflict' }]);
            expect(await answer(fill('#subject', 'Must stay empty'), { ...fill('#to', 'changed@example.test'), callId }))
                .toMatchObject([
                    { ok: false, errorCode: 'tool_cancelled' },
                    { ok: false, errorCode: 'tool_call_identity_conflict' },
                ]);
            expect([value('#to'), value('#subject')]).toEqual(['first@example.test', '']);
            expect(draft.machine.getTimeline(draft.page).entries.filter(entry => entry.actionKind === 'setValue')).toHaveLength(1);
        });

        it('refuses an unknown wrapped Action before touching the page', async () => {
            expect(await answer(fill('#to', 'not-applied@example.test'), action('unknown.action')))
                .toMatchObject([
                    { ok: false, errorCode: 'tool_cancelled' },
                    { ok: false, errorCode: 'invalid_tool_call' },
                ]);
            expect(value('#to')).toBe('');
            expect(setValueReachedTheMachine()).toBe(false);
        });

        it('returns the look at the new page and leaves its edits for the next answer', async () => {
            commitOnNavigate();
            const result = await answer(open, look, fill('#to', 'wrong@example.test'));
            expect(value('#to'), JSON.stringify(result)).toBe('new@example.test');
            expect(result).toMatchObject([
                { ok: true },
                { ok: true, result: { resultSummary: { elements: [expect.objectContaining({ name: 'New recipient' })] } } },
                { ok: false, errorCode: 'tool_cancelled' },
            ]);
            expect(providerAnswer).toContain('New recipient');
            expect(providerAnswer).toContain('tool_cancelled');
            expect(setValueReachedTheMachine()).toBe(false);
            expect(await answer(fill('#to', 'fresh@example.test'))).toMatchObject([{ ok: true }]);
            expect(value('#to')).toBe('fresh@example.test');
            expect(draft.machine.getTimeline(draft.page).entries.filter(entry => entry.actionKind === 'setValue')).toHaveLength(1);
        });

        it('fills three fields in one answer on the same page', async () => {
            document.querySelector('form')!.insertAdjacentHTML('beforeend', '<label>Body <input id="body"></label>');
            const result = await answer(fill('#to', 'a@example.test'), fill('#subject', 'Hello'), fill('#body', 'See you'));
            expect(result, JSON.stringify(result))
                .toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
            expect(['#to', '#subject', '#body'].map(value)).toEqual(['a@example.test', 'Hello', 'See you']);
        });

        it('does not fill any field when the last operation cannot be prepared', async () => {
            const results = await answer(fill('#to', 'a@example.test'), fill('#subject', 'Hello'),
                action('browser.automation.setValue', { value: 'No target' }));
            expect(value('#to')).toBe('');
            expect(value('#subject')).toBe('');
            expect(setValueReachedTheMachine()).toBe(false);
            expect(results).toMatchObject([
                { ok: false, errorCode: 'tool_cancelled' },
                { ok: false, errorCode: 'tool_cancelled' },
                { ok: false, errorCode: 'invalid_tool_call' },
            ]);
        });

        it('reports an ambiguous second field and keeps only the completed prefix', async () => {
            document.querySelector('form')!.insertAdjacentHTML('beforeend', `
                <label>City <input id="city-a"></label><label>City <input id="city-b"></label>`);
            const group = [fill('#to', 'a@example.test'), fill('role=textbox[name="City"]', 'Oslo'),
                fill('#subject', 'Hello')].map((call, index) => ({ ...call, callId: `partly-executed-${index}` }));
            const results = await answer(...group);
            expect(results).toMatchObject([
                { ok: true }, { ok: false, errorCode: 'selector_ambiguous' }, { ok: false, errorCode: 'tool_cancelled' },
            ]);
            expect(providerAnswer).toContain('selector_ambiguous');
            expect(providerAnswer).toContain('tool_cancelled');
            expect(['#to', '#city-a', '#city-b', '#subject'].map(value)).toEqual(['a@example.test', '', '', '']);

            // Make the failed selector resolvable. Redelivery must still report the original outcome.
            document.querySelector('#city-b')!.closest('label')!.remove();
            expect(await answer(...group)).toMatchObject([
                { ok: true }, { ok: false, errorCode: 'selector_ambiguous' }, { ok: false, errorCode: 'tool_cancelled' },
            ]);
            expect(['#to', '#city-a', '#subject'].map(value)).toEqual(['a@example.test', '', '']);
            expect(machineEffect.mock.calls.filter(([input]) =>
                BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'setValue')).toHaveLength(2);
        });

        it('keeps an edit that ran before the field changed meaning and never retries the batch', async () => {
            document.querySelector('form')!.insertAdjacentHTML('beforeend', `
                <section><h2>Staging</h2><label>Replicas <input id="stage-count"></label></section>
                <section><h2>Production</h2><label>Replicas <input id="prod-count" value="4"></label></section>`);
            const staging = document.querySelector('#stage-count')!;
            const stageHeading = staging.closest('section')!.querySelector('h2')!;
            const prodHeading = document.querySelector('#prod-count')!.closest('section')!.querySelector('h2')!;
            const locator = 'role=textbox[name="Replicas"][context="Staging"]';
            let changes = 0;
            staging.addEventListener('change', () => { changes += 1; });
            staging.addEventListener('input', () => {
                stageHeading.textContent = 'Production';
                prodHeading.textContent = 'Staging';
            }, { once: true });
            const group = [fill('#to', 'a@example.test'), fill(locator, '7'), fill('#subject', 'Later')]
                .map((call, index) => ({ ...call, callId: `renamed-field-${index}` }));
            const expected = [
                { ok: true }, { ok: false, errorCode: 'selector_not_found' }, { ok: false, errorCode: 'tool_cancelled' },
            ];
            expect(await answer(...group)).toMatchObject(expected);
            expect(['#to', '#stage-count', '#prod-count', '#subject'].map(value)).toEqual(['a@example.test', '7', '4', '']);
            expect(changes).toBe(0);
            expect(await answer(...group)).toMatchObject(expected);
            expect(['#to', '#stage-count', '#prod-count', '#subject'].map(value)).toEqual(['a@example.test', '7', '4', '']);
        });

        it('reads the rebuilt form before choosing a dependent field', async () => {
            document.querySelector('form')!.insertAdjacentHTML('beforeend', '<label>City <input id="old-city"></label>');
            document.querySelector('#to')!.addEventListener('change', () => {
                document.querySelector('#old-city')!.closest('label')!.outerHTML = '<label>New city <input id="new-city"></label>';
            }, { once: true });
            expect(await answer(fill('#to', 'a@example.test'), fill('#old-city', 'Wrong'),
                fill('#subject', 'Hello'))).toMatchObject([
                { ok: true }, { ok: false, errorCode: 'selector_not_found' }, { ok: false, errorCode: 'tool_cancelled' },
            ]);
            expect(['#to', '#new-city', '#subject'].map(value)).toEqual(['a@example.test', '', '']);

            const selector = await readSelector('New city');
            expect(await answer(fill(selector, 'Oslo'), fill('#subject', 'Hello')))
                .toMatchObject([{ ok: true }, { ok: true }]);
            expect(['#to', '#new-city', '#subject'].map(value)).toEqual(['a@example.test', 'Oslo', 'Hello']);
        });

        it('keeps the first edit and stops the suffix when the person takes over', async () => {
            document.querySelector('form')!.insertAdjacentHTML('beforeend', '<label>City <input id="city"></label>');
            const dispatch = machineEffect.getMockImplementation()!;
            machineEffect.mockImplementationOnce(async (...args) => {
                const result = await dispatch(...args);
                await draft.feature.controlSharedWork('take_over');
                return result;
            });
            expect(await answer(fill('#to', 'a@example.test'), fill('#subject', 'Hello'), fill('#city', 'Oslo')))
                .toMatchObject([{ ok: true }, { ok: false, errorCode: 'human_interrupted' },
                    { ok: false, errorCode: 'tool_cancelled' }]);
            expect(['#to', '#subject', '#city'].map(value)).toEqual(['a@example.test', '', '']);
            expect(draft.machine.getTimeline(draft.page).entries.filter(entry => entry.actionKind === 'setValue')).toHaveLength(1);
        });

        it('refuses a direct write after opening a page that Voice has yet to see', async () => {
            commitOnNavigate();
            expect(await answer(open, fill('#to', 'wrong@example.test')))
                .toMatchObject([{ ok: true }, { ok: false, errorCode: 'stale_navigation' }]);
            expect(value('#to')).toBe('new@example.test');
        });

        it('refuses the second write when the person navigates between writes', async () => {
            const dispatch = machineEffect.getMockImplementation()!;
            machineEffect.mockImplementationOnce(async (...args) => {
                const result = await dispatch(...args);
                await replacePage();
                return result;
            });
            expect(await answer(fill('#to', 'first@example.test'), fill('#to', 'wrong@example.test')))
                .toMatchObject([{ ok: true }, { ok: false, errorCode: 'stale_navigation' }]);
            expect(value('#to')).toBe('new@example.test');
        });
    });

    it('fills every field of the shared tab without a question, asks once to send, and is recorded as the agent throughout', async () => {
        allowSpokenApproval(true);
        const { asks, machine, page, sent, site, work } = draft;
        document.querySelector('#subject')!.parentElement!.insertAdjacentHTML('afterend', '<label>Body <input id="body" name="body"></label>');
        for (const [id, text] of [['#to', 'nora@example.test'], ['#subject', 'Kickoff notes'], ['#body', 'See you there']] as const) {
            expect(await draft.fill(id, text)).toMatchObject({ ok: true });
            expect(value(id)).toBe(text);
        }
        expect(asks).toEqual([]);
        expect(home.artifacts(draft.serverId).list()).toEqual([]);

        const asked = await draft.askToSend();
        expect(work.read()).toMatchObject({ phase: 'review' });
        expect(sent).toEqual([]);
        site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: true, status: 'page_answered' });
        expect(sent).toEqual(['nora@example.test']);
        expect(asks).toEqual([]);
        const did = machine.getTimeline(page).entries.map(entry => [entry.actionKind, entry.requesterKind]);
        expect(did).toEqual([['setValue', 'agent'], ['setValue', 'agent'], ['setValue', 'agent'], ['queryElements', 'agent'], ['click', 'agent']]);
    });

    /** One step of each kind that sends nothing. */
    const STEPS = [
        ['browser.automation.setValue', { payload: { locator: '#to', value: 'nora@example.test' } }],
        ['browser.automation.tap', { payload: { locator: '#more' } }],
        ['browser.automation.type', { payload: { locator: '#subject', text: 'Kickoff' } }],
        ['browser.automation.press', { payload: { locator: '#subject', key: 'Tab' } }],
        ['browser.automation.drag', { payload: { from: '#to', to: '#subject' } }],
        ['browser.automation.scroll', { payload: { deltaY: 100 } }],
        ['browser.automation.navigate', { payload: { url: 'https://mail.example.test/drafts' } }],
    ] as const;

    it('refuses an ambiguous shared Browser field and only edits the visible match', async () => {
        document.querySelector('form')!.insertAdjacentHTML('beforeend', `
            <label id="production-row">Replicas <input id="production-replicas" value="1"></label>
            <label>Replicas <input id="staging-replicas" value="3"></label>`);
        const locator = 'role=textbox[name="Replicas"]';
        const values = () => [value('#production-replicas'), value('#staging-replicas')];
        const refused = await draft.fill(locator, '2');
        expect(refused).toMatchObject({ ok: false, errorCode: 'selector_ambiguous',
            error: t('errors.browserSelectorAmbiguous'), details: { errorCode: 'selector_ambiguous' } });
        expect(draft.work.read()?.messages).toEqual([t('errors.browserSelectorAmbiguous')]);
        expect(values()).toEqual(['1', '3']);

        document.querySelector('#production-row')!.before(document.querySelector('#staging-replicas')!.closest('label')!);
        expect(await draft.fill('#staging-replicas', '2')).toMatchObject({ ok: true });
        expect(values()).toEqual(['1', '2']);
    });

    it('says that the page did not accept a field\'s value, on the card and to Voice, without the value', async () => {
        const { heard, tool } = draft;
        const refused = '2026-02-31';
        const setValue = { actionId: 'browser.automation.setValue', input: { payload: { locator: '#due', value: refused } } };
        document.body.insertAdjacentHTML('beforeend', '<label>Due <input id="due" type="date" value="2026-12-27"></label>');
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            const result = await tool('action_execute', setValue);
            expect(result).toMatchObject({ status: 'error' });
            expect(value('#due')).toBe('2026-12-27');
            expect(JSON.stringify(result)).toContain('field_value_rejected');
            expect(JSON.stringify(result)).not.toContain(refused);
            await vi.waitFor(() => expect(card.getTextContent()).toContain(t('errors.browserFieldValueRejected')));
            expect(card.getTextContent()).not.toContain(t('common.requestFailed'));
            expect(draft.work.read()?.messages).toEqual([t('errors.browserFieldValueRejected')]);

            // Behind the person's own yes, the outcome is reported to Voice afterwards.
            await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
            await tool('action_execute', setValue);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
            await card.pressByTestIdAsync('voice-browser-work-approval-approve');
            await vi.waitFor(() => expect(heard).toHaveLength(1));
            expect(heard[0]!.text).toContain('field_value_rejected');
        } finally {
            await card.unmount();
        }
    });

    it('takes every kind of step in the shared tab without a question', async () => {
        document.body.insertAdjacentHTML('beforeend', '<button id="more" type="button">More</button>');
        const tapped = vi.fn();
        document.querySelector('#more')!.addEventListener('click', tapped);
        const questions: string[] = [];
        for (const [actionId, input] of STEPS) {
            const before = home.artifacts(draft.serverId).list().length;
            const step = draft.call(actionId, input);
            await vi.waitFor(() => expect(draft.work.read()?.steps.at(-1)).toMatchObject({ actionId, status: expect.not.stringMatching('running') }));
            if (home.artifacts(draft.serverId).list().length > before) questions.push(actionId);
            else expect(await step, actionId).toMatchObject({ ok: true });
        }
        expect(questions).toEqual([]);
        expect(draft.asks).toEqual([]);
        expect(tapped).toHaveBeenCalledOnce();
        expect(draft.sent).toEqual([]);
    });

    it.each([
        ['a tap on its button', 'browser.automation.tap', { locator: '#send' }],
        ['Enter in a field', 'browser.automation.press', { locator: '#to', key: 'Enter' }],
    ] as const)('shows the form before %s sends it, and sends it on the yes', async (_name, actionId, payload) => {
        allowSpokenApproval(true);
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.call(actionId, { payload });
        expect(asked).toMatchObject({ ok: true, kind: 'approval_request_created', browserForm: { control: 'Send' } });
        expect(draft.work.read()).toMatchObject({ phase: 'review', steps: [{ actionId: 'browser.automation.setValue', status: 'done' }],
            review: { form: { fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: '' }] } } });
        expect(draft.sent).toEqual([]);
        expect(home.artifacts(draft.serverId).list()).toEqual([]);

        draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        draft.readOut();
        await draft.personSpeaks();
        expect(await draft.answer(asked.artifactId)).toMatchObject({ ok: true, status: 'page_answered' });
        expect(draft.sent).toEqual(['nora@example.test']);
        expect(draft.asks).toEqual([]);
    });

    it.each([
        ['browser.automation.tap', { locator: '#send' }, 'card'],
        ['browser.automation.press', { locator: '#to', key: 'Enter' }, 'voice'],
        ['browser.automation.click', { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } }, 'voice'],
    ] as const)('binds Ask for %s to the reviewed draft (%j, %s)', async (actionId, payload, answerBy) => {
        allowSpokenApproval(true);
        await home.setActionPolicy(draft.serverId, actionId, 'voice', 'ask');
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.call(actionId, { payload, timeoutMs: 2_000 });
        expect(asked).toMatchObject({ kind: 'approval_request_created', browserForm: {
            fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: '' }],
        } });
        expect(home.artifacts(draft.serverId).list()).toEqual([]);
        document.querySelector<HTMLInputElement>('#to')!.value = 'updated@example.test';
        document.querySelector<HTMLInputElement>('#subject')!.value = 'Revised subject';
        draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        const card = answerBy === 'card' ? await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />) : null;
        const answer = async (id: string) => {
            if (card) {
                await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-send')).not.toBeNull());
                await card.pressByTestIdAsync('voice-browser-work-send');
            } else {
                draft.readOut();
                await draft.personSpeaks();
                return draft.answer(id);
            }
        };
        try {
            await answer(asked.artifactId);
            expect(draft.sent).toEqual([]);
            await vi.waitFor(() => expect(draft.work.read()?.review).toMatchObject({ changed: true, form: { fields: [
                { label: 'To', value: 'updated@example.test' }, { label: 'Subject', value: 'Revised subject' },
            ] } }));
            const revised = draft.work.read()?.review;
            expect(revised?.id).not.toBe(asked.artifactId);
            await answer(revised!.id);
            await vi.waitFor(() => expect(draft.work.read()?.phase).toBe('accepted'));
            expect(draft.sent).toEqual(['updated@example.test']);
            expect(home.artifacts(draft.serverId).list()).toEqual([]);
        } finally {
            await card?.unmount();
        }
    });

    it.each([
        ['which the person set to Ask', 'ask'],
        ['which the share allows', 'allowed'],
    ] as const)('shows the form that the first of two clicks uncovers, for a tap %s', async (_name, mode) => {
        if (mode === 'ask') await home.setActionPolicy(draft.serverId, 'browser.automation.tap', 'voice', 'ask');
        await draft.fill('#to', 'nora@example.test');
        const send = document.querySelector<HTMLButtonElement>('#send')!;
        send.type = 'button';
        send.textContent = 'Next';
        send.addEventListener('click', () => queueMicrotask(() => {
            send.type = 'submit';
            send.textContent = 'Send';
        }), { once: true });
        draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            const step = draft.call('browser.automation.tap', { payload: { locator: '#send', clickCount: 2 }, timeoutMs: 2_000 });
            if (mode === 'ask') {
                await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
                await card.pressByTestIdAsync('voice-browser-work-approval-approve');
            }
            await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'review', review: { form: {
                control: 'Send', fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: '' }],
            } } }));
            expect(draft.sent).toEqual([]);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-send')).not.toBeNull());
            await card.pressByTestIdAsync('voice-browser-work-send');
            await vi.waitFor(() => expect(draft.work.read()?.phase).toBe('accepted'));
            expect(draft.sent).toEqual(['nora@example.test']);
            expect(home.artifacts(draft.serverId).list()).toHaveLength(mode === 'ask' ? 1 : 0);
            await step;
        } finally {
            await card.unmount();
        }
    });

    it.each([
        ['a tap on Send', 'tap', { locator: '#send' }, false],
        ['Enter in a field', 'press', { locator: '#to', key: 'Enter' }, false],
        ['a tap on Send that is asked about itself', 'tap', { locator: '#send' }, true],
        ['an approved double click that uncovers Send', 'tap', { locator: '#send', clickCount: 2 }, true],
    ] as const)('asks about the form for %s, also when reading the page is on Ask', async (_name, kind, payload, asked) => {
        await draft.fill('#to', 'nora@example.test');
        await home.setActionPolicy(draft.serverId, 'browser.automation.queryElements', 'voice', 'ask');
        if (asked) await home.setActionPolicy(draft.serverId, `browser.automation.${kind}`, 'voice', 'ask');
        const covered = 'clickCount' in payload;
        if (covered) {
            const send = document.querySelector<HTMLButtonElement>('#send')!;
            send.type = 'button';
            send.textContent = 'Next';
            send.addEventListener('click', () => queueMicrotask(() => {
                send.type = 'submit';
                send.textContent = 'Send';
            }), { once: true });
        }
        draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            const step = draft.call(`browser.automation.${kind}`, { payload, timeoutMs: 2_000 });
            if (covered) {
                await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
                await card.pressByTestIdAsync('voice-browser-work-approval-approve');
            }
            await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'review', review: { form: {
                control: 'Send', fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: '' }],
            } } }));
            expect(draft.sent).toEqual([]);
            expect(home.artifacts(draft.serverId).list()).toHaveLength(covered ? 1 : 0);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-send')).not.toBeNull());
            await card.pressByTestIdAsync('voice-browser-work-send');
            await vi.waitFor(() => expect(draft.sent).toEqual(['nora@example.test']));
            await step;
        } finally {
            await card.unmount();
        }
    });

    it('continues a reviewed click after approving the page read and still asks separately to send', async () => {
        await draft.fill('#to', 'nora@example.test');
        await home.setActionPolicy(draft.serverId, 'browser.automation.queryElements', 'voice', 'ask');
        await home.setActionPolicy(draft.serverId, 'browser.automation.click', 'voice', 'ask');
        draft.site.respond = () => { document.body.innerHTML = '<p role="status">Message sent</p>'; };
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            const read = await draft.askToSend();
            expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: {
                kind: 'approval_request_created', actionId: 'browser.automation.queryElements',
            } });
            expect(draft.sent).toEqual([]);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
            await card.pressByTestIdAsync('voice-browser-work-approval-approve');
            await vi.waitFor(() => expect(draft.work.read()).toMatchObject({
                phase: 'review', review: { form: { fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: '' }] } },
            }));
            expect(draft.sent).toEqual([]);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-send')).not.toBeNull());
            await card.pressByTestIdAsync('voice-browser-work-send');
            await vi.waitFor(() => expect(draft.work.read()?.phase).toBe('accepted'));
            expect(draft.sent).toEqual(['nora@example.test']);
            expect(home.artifacts(draft.serverId).list()).toHaveLength(1);
        } finally {
            await card.unmount();
        }
    });

    it.each(['repeating the click', 'filling another field'] as const)('reviews one approved read after %s', async (step) => {
        await draft.fill('#to', 'nora@example.test');
        await home.setActionPolicy(draft.serverId, 'browser.automation.queryElements', 'voice', 'ask');
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            const first = await draft.askToSend();
            expect(first).toMatchObject({ ok: true, result: {
                kind: 'approval_request_created', actionId: 'browser.automation.queryElements',
            } });
            const subject = step === 'filling another field' ? 'Kickoff notes' : '';
            if (step === 'repeating the click') {
                expect(await draft.askToSend()).toMatchObject({ ok: true, result: { artifactId: first.result.artifactId } });
            } else {
                expect(await draft.fill('#subject', subject)).toMatchObject({ ok: true });
            }
            expect(home.artifacts(draft.serverId).list()).toHaveLength(1);
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
            await card.pressByTestIdAsync('voice-browser-work-approval-approve');
            await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'review', review: { form: {
                fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: subject }],
            } } }));
            expect(draft.sent).toEqual([]);
        } finally {
            await card.unmount();
        }
    });

    it.each(['stop', 'approve'] as const)('offers a new read on the card after Send finds a changed form (%s)', async (answer) => {
        await draft.fill('#to', 'nora@example.test');
        await home.setActionPolicy(draft.serverId, 'browser.automation.queryElements', 'voice', 'ask');
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => { void draft.feature.controlSharedWork('stop'); }} />);
        const press = async (control: string) => {
            const id = `voice-browser-work-${control}`;
            await vi.waitFor(() => expect(card.findByTestId(id)).not.toBeNull());
            await card.pressByTestIdAsync(id);
        };
        try {
            await draft.askToSend();
            await press('approval-approve');
            await vi.waitFor(() => expect(draft.work.read()?.phase).toBe('review'));
            document.querySelector<HTMLInputElement>('#subject')!.value = 'Revised subject';
            await press('send');
            await vi.waitFor(() => expect(home.artifacts(draft.serverId).list()).toHaveLength(2));
            await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'working', review: null }));
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
            if (answer === 'stop') {
                await press('cancel');
                await vi.waitFor(() => {
                    expect(draft.work.read()).toMatchObject({ phase: 'cancelled', review: null });
                    expect(card.findByTestId('voice-browser-work-approval-approve')).toBeNull();
                });
            } else {
                await press('approval-approve');
                await vi.waitFor(() => expect(draft.work.read()).toMatchObject({ phase: 'review', review: { changed: true, form: {
                    fields: [{ label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: 'Revised subject' }],
                } } }));
            }
            expect(draft.sent).toEqual([]);
        } finally {
            await card.unmount();
        }
    });

    it('reads the whole Use question again after an early yes and accepts a later yes', async () => {
        allowSpokenApproval(true);
        expect(draft.shareAgain('see')).toBe(true);
        await draft.personSpeaks();
        const edit = () => draft.tool('action_execute', { actionId: 'browser.automation.setValue',
            input: { payload: { locator: '#to', value: 'nora@example.test' } } });
        const send = () => draft.tool('action_execute', { actionId: 'browser.automation.click',
            input: { payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } } } });
        const asked = await edit();
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
        const { artifactId } = asked.output.result;
        const yes = () => draft.tool('approval_request_decide', { artifactId, decision: 'approve' });
        const question = draft.asksAloud();
        expect(question).toContain('Mail');
        expect(question).toContain(t('computerUse.picker.voiceShareUse'));
        draft.startsReading();
        await draft.personSpeaks();
        await yes();
        expect(draft.asksAloud()).toBe(question);
        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('see');
        expect(value('#to')).toBe('');
        expect(draft.sent).toEqual([]);
        expect(machineEffect).not.toHaveBeenCalled();
        expect(home.artifacts(draft.serverId).list()).toEqual([]);
        expect(draft.said).toEqual([]);
        expect(draft.announcements).toEqual([]);
        expect(draft.work.read()).toBeNull();

        draft.readOut();
        await draft.personSpeaks();
        expect(draft.feature.waitingRequests.read()).toMatchObject([{ artifactId }]);
        await draft.personSpeaks();
        expect(await yes()).toMatchObject({ status: 'success' });
        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('use');
        expect(value('#to')).toBe('');
        expect(await edit()).toMatchObject({ status: 'error', errorCode: 'observation_required' });
        expect(await draft.tool('action_execute', { actionId: 'browser.automation.semanticSnapshot', input: {} })).toMatchObject({ status: 'success' });
        expect(await edit()).toMatchObject({ status: 'success' });
        expect(value('#to')).toBe('nora@example.test');
        expect(home.artifacts(draft.serverId).list()).toEqual([]);
        expect(await send()).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
        expect(draft.sent).toEqual([]);
    });

    it.each([
        { words: 'And yes please', spoken: true, question: 'just heard', grants: true },
        { words: 'Oui', language: 'fr', spoken: true, question: 'just heard', grants: true },
        { words: 'Ja', language: 'de', spoken: true, question: 'just heard', grants: true },
        { words: 'Yes', spoken: true, question: 'unheard', grants: false },
        { words: 'Yes', spoken: false, question: 'just heard', grants: false },
        { words: 'S grant is for this shared tably', spoken: true, question: 'just heard', grants: false },
        { words: 'Yes', spoken: true, question: 'followed by a different question', grants: false },
        { words: 'Yes', spoken: true, question: 'heard alongside another request', grants: false },
    ] as const)('routes Local Voice’s "$words" with a Use question that was $question (spoken=$spoken)', async (scenario) => {
        const { words, spoken, question, grants } = scenario;
        if ('language' in scenario) {
            const previousLanguage = getPreferredLanguage();
            await preloadTranslations(scenario.language);
            setPreferredLanguageFromSettings(scenario.language);
            onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
            expect(t('common.yes')).toBe(words);
        }
        allowSpokenApproval(true);
        expect(draft.shareAgain('see')).toBe(true);
        const local = beginLocalVoiceSpokenDecisionLedger();
        onTestFinished(local.dispose);
        const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
        const caseId = JSON.stringify([words, spoken, question]);
        sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [attachVoiceAgentActionEffectId({
            t: 'action_execute', args: { actionId: 'browser.automation.setValue', input: { payload: { locator: '#to', value: 'nora@example.test' } } },
        }, `offer-use-from-local-voice:${caseId}`)] }).mockResolvedValue({ assistantText: '' });
        const personSays = (userText: string, durableLocalId: string, speechTurnSeq?: number) => runVoiceAgentTurnWithTools({
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText, durableLocalId, speechTurnSeq,
            voiceAgentSessions: { sendTurn },
        });
        await personSays('Fill in the recipient after you ask me', 'ask-for-use');
        expect(draft.feature.waitingRequests.read()).toMatchObject([{ guidance: 'spoken_decision' }]);
        if (question === 'heard alongside another request') {
            local.ledger.recordRequestObserved('user_action:another-session:another-question', { created: true, requiresCompletion: true });
        }
        const readout = local.ledger.snapshotPendingReadout();
        local.ledger.markReadoutBegun(readout);
        if (question !== 'unheard') local.ledger.markReadoutFinished(readout);
        if (question === 'followed by a different question') {
            sendTurn.mockResolvedValueOnce({ assistantText: 'The subject is empty. Shall I read you the whole page?' });
            expect(await personSays('What does the subject say?', 'ask-about-subject', local.ledger.beginPersonTurn())).toMatchObject({
                assistantTurns: ['The subject is empty. Shall I read you the whole page?'],
            });
        }
        sendTurn.mockClear();
        await personSays(words, `answer-use-question:${caseId}`, spoken ? local.ledger.beginPersonTurn() : undefined);
        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe(grants ? 'use' : 'see');
        expect(draft.feature.waitingRequests.read()).toHaveLength(grants ? 0 : 1);
        const modelPrompts = sendTurn.mock.calls.map(([, prompt]) => prompt);
        if (grants) expect(modelPrompts).not.toContain(words);
        else expect(modelPrompts).toContain(words);
        expect(value('#to')).toBe('');
    });

    it.each(['declines', 'taps'] as const)('repeats the open Use offer when asked again before the person %s', async (answer) => {
        allowSpokenApproval(answer !== 'taps');
        expect(draft.shareAgain('see')).toBe(true);
        await draft.personSpeaks();
        let card: Awaited<ReturnType<typeof renderScreen>> | null = null;
        try {
            const edit = () => draft.tool('action_execute', { actionId: 'browser.automation.setValue',
                input: { payload: { locator: '#to', value: 'nora@example.test' } } });
            const asked = await edit();
            expect(asked).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
            const { artifactId } = asked.output.result;
            const question = draft.asksAloud();
            expect(question).toContain(t(answer === 'taps' ? 'voiceSurface.approvalTapRequired' : 'computerUse.picker.voiceShareUse'));
            await draft.personSpeaks();
            expect(await edit()).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created', artifactId } } });
            expect(draft.asksAloud()).toBe(question);
            draft.readOut();
            await draft.personSpeaks();
            await draft.tool('approval_request_decide', { artifactId, decision: answer === 'declines' ? 'reject' : 'approve' });
            expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('see');
            expect(value('#to')).toBe('');
            if (answer === 'taps') {
                card = await renderScreen(<VoiceWaitingApprovals />);
                const approvalCard = card;
                await vi.waitFor(() => expect(approvalCard.findByTestId('voice-share-use-approve')).not.toBeNull());
                await card.pressByTestIdAsync('voice-share-use-approve');
                await vi.waitFor(() => expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('use'));
                expect(value('#to')).toBe('');
            }
        } finally {
            await card?.unmount();
        }
    });

    it('leaves the decision to widen the share to the request while Voice asks for it', async () => {
        allowSpokenApproval(true);
        expect(draft.shareAgain('see')).toBe(true);
        const controls = await renderScreen(<VoiceVisualControls canUseBrowserTools processor="Voice" />);
        try {
            expect(controls.findByTestId('voice-allow-control')).not.toBeNull();
            await draft.personSpeaks();
            let artifactId = '';
            await act(async () => {
                const asked = await draft.tool('action_execute', { actionId: 'browser.automation.setValue',
                    input: { payload: { locator: '#to', value: 'nora@example.test' } } });
                artifactId = asked.output.result.artifactId;
            });
            expect(draft.feature.waitingRequests.read()).toHaveLength(1);
            expect(controls.findByTestId('voice-allow-control')).toBeNull();
            expect(controls.findByTestId('voice-browser-stop-sharing')).not.toBeNull();

            draft.readOut();
            await draft.personSpeaks();
            await act(async () => { await draft.tool('approval_request_decide', { artifactId, decision: 'reject' }); });
            expect(draft.feature.waitingRequests.read()).toHaveLength(0);
            expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('see');
            expect(controls.findByTestId('voice-allow-control')).not.toBeNull();
        } finally { await controls.unmount(); }
    });

    it.each(['before', 'after'] as const)('offers Use for the live page when the tab changes %s the question', async (when) => {
        allowSpokenApproval(true);
        expect(draft.shareAgain('see')).toBe(true);
        const edit = () => draft.tool('action_execute', { actionId: 'browser.automation.setValue',
            input: { payload: { locator: '#to', value: 'nora@example.test' } } });
        const offer = async () => {
            await draft.personSpeaks();
            const asked = await edit();
            expect(asked).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
            draft.readOut();
            return asked.output.result.artifactId;
        };
        const yes = async (artifactId: string) => {
            await draft.personSpeaks();
            return draft.tool('approval_request_decide', { artifactId, decision: 'approve' });
        };
        const old = when === 'after' ? await offer() : undefined;
        const previousPage = draft.page.readGeneration();
        await draft.moveSharedTab('https://mail.example.test/new-draft');
        const currentPage = draft.page.readGeneration();
        expect(currentPage).not.toBe(previousPage);
        if (old) {
            expect(await yes(old)).toMatchObject({ status: 'error', errorCode: 'target_unavailable' });
            expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('see');
        }
        const current = await offer();
        expect(current).not.toBe(old);
        expect(await yes(current)).toMatchObject({ status: 'success' });
        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())).toMatchObject({ access: 'use',
            target: { navigationGeneration: currentPage } });
        expect(value('#to')).toBe('');
        expect(await edit()).toMatchObject({ status: 'error', errorCode: 'observation_required' });
        expect(await draft.tool('action_execute', { actionId: 'browser.automation.semanticSnapshot', input: {} })).toMatchObject({ status: 'success' });
        expect(await edit()).toMatchObject({ status: 'success' });
        expect(value('#to')).toBe('nora@example.test');
    });

    it.each(['the tap', 'sharing ends'] as const)('says the target is unavailable when yes comes after %s', async (when) => {
        allowSpokenApproval(true);
        expect(draft.shareAgain('see')).toBe(true);
        await draft.personSpeaks();
        const asked = await draft.tool('action_execute', { actionId: 'browser.automation.setValue',
            input: { payload: { locator: '#to', value: 'nora@example.test' } } });
        expect(asked).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
        const { artifactId } = asked.output.result;
        draft.readOut();
        if (when === 'the tap') {
            const card = await renderScreen(<VoiceWaitingApprovals />);
            try {
                await card.pressByTestIdAsync('voice-share-use-approve');
            } finally {
                await card.unmount();
            }
        } else {
            draft.stopSharing();
        }
        await draft.personSpeaks();
        const answer = await draft.tool('approval_request_decide', { artifactId, decision: 'approve' });
        expect(answer).toMatchObject({ status: 'error', errorCode: 'target_unavailable', summary: t('errors.actionTargetUnavailable') });
        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe(when === 'the tap' ? 'use' : undefined);
        expect(value('#to')).toBe('');
    });

    it.each(['succeeds', 'fails'] as const)('Local Voice tells the person what happened when the edit %s after Use', async (result) => {
        allowSpokenApproval(true);
        expect(draft.shareAgain('see')).toBe(true);
        const { ledger, dispose } = beginLocalVoiceSpokenDecisionLedger();
        onTestFinished(dispose);
        const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
        const voiceAgentSessions = { sendTurn };
        const step = (id: string, actionId: string, input: unknown) => attachVoiceAgentActionEffectId({
            t: 'action_execute', args: { actionId, input },
        }, `${id}-${result}`);
        const succeeds = result === 'succeeds';
        const edit = (id: string) => step(id, 'browser.automation.setValue', { timeoutMs: 2_000, payload: {
            locator: succeeds ? '#to' : '#missing', value: 'nora@example.test',
        } });
        sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [edit('before-use')] }).mockResolvedValue({ assistantText: '' });
        const ask = await runVoiceAgentTurnWithTools({
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Fill in the recipient', durableLocalId: `ask-use-${result}`, voiceAgentSessions,
            onAssistantTurn: () => ledger.markReadoutFinished(),
        });
        const asked = ask.toolResultBatches[0]?.[0]?.result;
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(ask.assistantTurns.join(' ')).toContain('Mail');
        expect(value('#to')).toBe('');
        const artifactId = (asked as { result: { artifactId: string } }).result.artifactId;
        const editReport = succeeds ? 'I filled in the recipient.' : 'I could not fill in the recipient.';
        sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [step('accept-use', 'approval.request.decide', { artifactId, decision: 'approve' })] })
            .mockResolvedValueOnce({ assistantText: '', actions: [step('look-after-use', 'browser.automation.semanticSnapshot', {})] })
            .mockResolvedValueOnce({ assistantText: '', actions: [edit('retry-in-use')] })
            .mockResolvedValueOnce({ assistantText: editReport });
        const heard: string[] = [];
        const finished = await runVoiceAgentTurnWithTools({
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Yes', durableLocalId: `answer-use-${result}`, voiceAgentSessions,
            onAssistantTurn: ({ assistantText }) => { heard.push(assistantText); },
        });
        expect(finished.toolResultBatches.map(batch => batch[0]?.result)).toMatchObject([
            { ok: true }, { ok: true }, { ok: succeeds },
        ]);
        expect(heard).toEqual([editReport]);
        expect(draft.feature.readVoiceVisualSelection(getVoiceSessionAttemptId())?.access).toBe('use');
        expect(value('#to')).toBe(succeeds ? 'nora@example.test' : '');
        expect(machineEffect.mock.calls.filter(([input]) => BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'setValue')).toHaveLength(1);
        expect(draft.sent).toEqual([]);
    });

    it('still asks for another tab', async () => {
        const actionId = 'browser.view.open';
        void draft.call(actionId, { url: 'https://mail.example.test/other' });
        await vi.waitFor(() => expect(draft.work.read()?.steps.at(-1)).toMatchObject({ actionId, status: 'asked' }));
        expect(home.artifacts(draft.serverId).list()).toHaveLength(1);
        // A step can't name a tab, so it can't reach one that isn't shared.
        expect(await draft.call('browser.automation.setValue', { payload: { locator: '#to', value: 'x' }, viewId: 'other' })).toMatchObject({ ok: false });
        expect(machineEffect).not.toHaveBeenCalled();
        expect(draft.sent).toEqual([]);
    });

    it('follows a saved Ask policy in Use and edits only after the tap', async () => {
        const { heard, work, tool } = draft;
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        expect(draft.feature.readSharedContext()).toContain('browser.automation.setValue');
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            for (const [count, decision, shown] of [[1, 'decline', ''], [2, 'approve', 'nora@example.test']] as const) {
                expect(await tool('action_execute', { actionId: 'browser.automation.setValue', input: { payload: { locator: '#to', value: 'nora@example.test' } } }))
                    .toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
                expect(work.read()?.steps.at(-1)).toMatchObject({ status: 'asked' });
                expect(value('#to')).toBe('');
                await vi.waitFor(() => expect(card.findByTestId(`voice-browser-work-approval-${decision}`)).not.toBeNull());
                // The call's status word above already says that Voice needs the person.
                expect(card.getTextContent()).not.toContain(t('voicePresence.captions.needsYou'));
                await card.pressByTestIdAsync(`voice-browser-work-approval-${decision}`);
                await vi.waitFor(() => expect(heard).toHaveLength(count));
                expect(value('#to')).toBe(shown);
            }
        } finally {
            await card.unmount();
        }
    });

    it.each(['stopped', 'stopped on the way'] as const)('fills nothing once the share is %s', async (share) => {
        if (share === 'stopped') draft.stopSharing();
        const unsubscribe = draft.work.subscribe(() => {
            if (share !== 'stopped on the way' || draft.work.read()?.steps[0]?.status !== 'running') return;
            unsubscribe();
            queueMicrotask(draft.stopSharing);
        });
        const filling = draft.fill('#to', 'nora@example.test');
        expect(await filling).toMatchObject({ ok: false });
        expect(value('#to')).toBe('');
        expect(setValueReachedTheMachine()).toBe(false);
    });

    it('asks for nothing any more once a step was approved, while the Machine still does it', async () => {
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        const machine = machineEffect.getMockImplementation()!;
        const reached = createDeferred<void>();
        const mayGoOn = createDeferred<void>();
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        try {
            await draft.tool('action_execute', { actionId: 'browser.automation.setValue', input: { payload: { locator: '#to', value: 'nora@example.test' } } });
            await vi.waitFor(() => expect(card.findByTestId('voice-browser-work-approval-approve')).not.toBeNull());
            machineEffect.mockImplementation(async (...args) => { reached.resolve(); await mayGoOn.promise; return machine(...args); });
            await card.pressByTestIdAsync('voice-browser-work-approval-approve');
            await reached.promise;
            await vi.waitFor(() => expect(draft.work.read()?.steps.at(-1)).toMatchObject({ status: 'running' }));
            await act(async () => { mayGoOn.resolve(); });
            await vi.waitFor(() => expect(draft.work.read()?.steps.at(-1)).toMatchObject({ status: 'done' }));
            expect(value('#to')).toBe('nora@example.test');
        } finally {
            mayGoOn.resolve();
            await card.unmount();
        }
    });

    it('shows one Stop while Voice works in the tab: the reply\'s own, or the card\'s where a reply can\'t be stopped', async () => {
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const Glance = ({ canCancelTurn }: Readonly<{ canCancelTurn: boolean }>) => {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? <VoiceGlance model={{ ...model, mode: 'thinking', canCancelTurn, canBargeIn: false }} presentation="popover" /> : null;
        };
        const { settings } = storage.getState();
        storage.setState({ settings: { ...settings, voice: { ...settings.voice, providerId: 'local_conversation' } } });
        await draft.fill('#to', 'nora@example.test');
        const glance = await renderScreen(<Glance canCancelTurn />);
        const stops = () => ['voice-glance-transport-cancel-reply', 'voice-browser-work-cancel', 'voice-glance-computer-stop-work']
            .filter(id => glance.findByTestId(id) !== null);
        try {
            await vi.waitFor(() => expect(glance.findByTestId('voice-browser-work-take')).not.toBeNull());
            expect(stops()).toEqual(['voice-glance-transport-cancel-reply']);
            await glance.update(<Glance canCancelTurn={false} />);
            expect(stops()).toEqual(['voice-browser-work-cancel']);
            // Cancel puts the form aside, which is something else than stopping a reply.
            await glance.update(<Glance canCancelTurn />);
            await act(async () => { await draft.askToSend(); });
            expect(stops()).toEqual(['voice-glance-transport-cancel-reply', 'voice-browser-work-cancel']);
        } finally {
            await glance.unmount();
        }
    });

    it('says nothing was sent when the page was still busy with another command', async () => {
        allowSpokenApproval(true);
        const { machine, page, sent, work } = draft;
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        draft.readOut();
        await draft.personSpeaks();
        const reached = createDeferred<void>();
        const release = createDeferred<void>();
        const other = machine.executeControlCommand({ kind: 'reload', commandId: 'other-agent',
            browserSessionId: page.browserSessionId, viewId: page.viewId }, 'account_automation', async () => {
            reached.resolve();
            await release.promise;
            return { v: 1, commandId: 'other-agent', status: 'dispatched', adapterKind: 'externalUrl', events: [] };
        });
        await reached.promise;
        try {
            const result = await draft.tool('approval_request_decide', { artifactId: asked.artifactId, decision: 'approve' });
            expect(result).toMatchObject({
                status: 'error', errorCode: 'automation_busy',
                summary: `${t('voicePresence.browserWork.notSent')}. ${t('errors.browserPageBusy')}`,
            });
            expect(work.read()).toMatchObject({ phase: 'refused', review: null });
            expect(sent).toEqual([]);
        } finally {
            release.resolve();
            await other;
        }
    });

    it('asks for the same step from a Session, a Workflow or a plugin, and for a tab nobody shared', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const { asks, page, scope, machineId } = draft;
        const shared = { surface: 'voice', authority: 'account_automation', voiceActionTransport: 'mounted_client', shareConsentGranted: true,
            serverId: scope.serverId, expectedAccountId: scope.accountId, externalActionTarget: { kind: 'machine', machineId }, defaultSessionId: null } as const;
        const step = (automationRequestId: string) => ({ v: 1, automationRequestId, browserSessionId: page.browserSessionId, viewId: page.viewId,
            navigationGeneration: page.readGeneration(), requestedBy: 'agent', requesterRef: { kind: 'account', id: scope.accountId },
            actionKind: 'setValue', payload: { locator: '#to', value: automationRequestId }, timeoutMs: 2_000 });
        const { shareConsentGranted: _share, ...unshared } = shared;
        const origins: Readonly<Record<string, ActionExecutorContext>> = {
            unshared,
            session: { ...shared, defaultSessionId: 'mail' },
            agent: { ...shared, surface: 'agent' },
            workflow: { ...shared, actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
            plugin: { ...shared, actionCaller: { kind: 'plugin', pluginId: 'acme.tools', contributionLocalId: 'fill' } },
        };
        const answers: Record<string, unknown> = {};
        for (const [origin, context] of Object.entries(origins)) {
            const result = await execute('browser.automation.setValue' satisfies ActionId, step(origin), context);
            answers[origin] = result.ok ? result.result : result.errorCode;
        }
        expect(answers).toEqual({
            unshared: expect.objectContaining({ kind: 'approval_request_created' }),
            session: 'action_interactive_review_required',
            agent: 'action_interactive_review_required',
            workflow: 'action_interactive_review_required',
            // A plugin that isn't mounted here is refused before anyone is asked.
            plugin: 'plugin_mounted_caller_unavailable',
        });
        expect(asks).toHaveLength(3);
        expect(machineEffect).not.toHaveBeenCalled();
        expect(await execute('browser.automation.setValue', step('voice'), shared)).toMatchObject({ ok: true });
        expect(value('#to')).toBe('voice');
    });

    it('offers to hand back the browser when the person takes control during review', async () => {
        const { machine, page, sent, work } = draft;
        const card = await renderScreen(<VoiceBrowserWorkCard onStop={() => {}} />);
        await act(async () => { await draft.fill('#to', 'nora@example.test'); });
        await act(async () => { await draft.askToSend(); });
        await act(async () => { await machine.recordHumanInput({ ...page, authority: 'present_user' }); });
        expect(work.read()).toMatchObject({ phase: 'review', hold: 'taken' });
        document.querySelector<HTMLInputElement>('#to')!.value = 'mine@example.test';
        expect(card.findByTestId('voice-browser-work-send')).toBeNull();
        await card.pressByTestIdAsync('voice-browser-work-hand-back');
        await vi.waitFor(() => expect(work.read()).toMatchObject({
            phase: 'review', hold: null, review: { form: { fields: [{ value: 'mine@example.test' }, { value: '' }] } },
        }));
        expect(sent).toEqual([]);
    });

    it.each(['has control', 'enters a password'] as const)('neither fills nor sends while the person %s', async (holds) => {
        allowSpokenApproval(true);
        const { machine, page, sent, work } = draft;
        await draft.fill('#to', 'nora@example.test');
        const asked = await draft.askToSend();
        if (holds === 'has control') await machine.recordHumanInput({ ...page, authority: 'present_user' });
        else await machine.getInputControl(page).beginConfidentialityHold();

        draft.readOut();
        await draft.personSpeaks();
        const refused = await draft.tool('approval_request_decide', { artifactId: asked.artifactId, decision: 'approve' });
        expect(refused).toMatchObject({ status: 'error', errorCode: holds === 'has control' ? 'human_interrupted' : 'policy_denied' });
        expect(sent).toEqual([]);
        // Nothing was clicked, so the card doesn't leave the outcome open.
        expect(work.read()).toMatchObject(holds === 'has control' ? { phase: 'working', hold: 'taken', review: null } : { phase: 'refused' });
        // Typing by hand took the page, which a person who looks away can't see: the call says so, and what gives it back.
        if (holds === 'has control') expect(draft.asksAloud()).toBe(t('voicePresence.browserWork.youHaveControl'));
        else expect(await draft.fill('#subject', 'Kickoff notes')).toMatchObject({ ok: false });
        expect(value('#subject')).toBe('');
        expect(draft.asks).toEqual([]);

        // Once the person is done, the form is read again for the review and that reading is enough to send it.
        if (holds === 'has control') {
            await draft.feature.controlSharedWork('continue');
            expect(work.read()).toMatchObject({ phase: 'review', hold: null });
        } else expect(machine.getInputControl(page).clearConfidentialityHold()).toBe(true);
        const again = await draft.askToSend();
        draft.readOut();
        await draft.personSpeaks();
        await draft.answer(again.artifactId);
        expect(sent).toEqual(['nora@example.test']);
    });

    /** The person types another address into the open tab; the Machine then holds it for them. */
    const visitByHand = async () => {
        const { machine, page } = draft;
        const command = { kind: 'navigate' as const, commandId: 'by-hand', browserSessionId: page.browserSessionId, viewId: page.viewId,
            url: 'https://mail.example.test/' };
        expect(await machine.executeControlCommand(command, 'present_user', async () => ({ v: 1, commandId: 'by-hand', status: 'dispatched',
            adapterKind: 'externalUrl', events: [] }))).toMatchObject({ ok: true });
        expect(machine.getStatus(page)).toMatchObject({ controller: 'human' });
    };

    it('works in a tab the person used before they shared it with "use", and stops again when they use it afterwards', async () => {
        const { machine, page, controls } = draft;
        await visitByHand();
        expect(await draft.fill('#to', 'held@example.test')).toMatchObject({ ok: false, errorCode: 'human_interrupted' });
        // Letting Voice look hands nothing over.
        expect(draft.shareAgain('see')).toBe(true);
        expect(controls).toEqual([]);
        expect(machine.getStatus(page)).toMatchObject({ controller: 'human' });

        expect(draft.shareAgain('use')).toBe(true);
        await vi.waitFor(() => expect(machine.getStatus(page)).toMatchObject({ controller: 'none' }));
        await draft.personSpeaks();
        expect(await draft.call('browser.automation.semanticSnapshot', {})).toMatchObject({ ok: true });
        expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true });

        await visitByHand();
        expect(await draft.fill('#to', 'late@example.test')).toMatchObject({ ok: false, errorCode: 'human_interrupted' });
        expect(value('#to')).toBe('nora@example.test');
        expect(controls).toEqual(['handBack']);
    });

    it('leaves a tab alone that nobody holds when it is shared', async () => {
        const { machine, page, controls } = draft;
        const { controlEpoch } = machine.getStatus(page);
        expect(draft.shareAgain('use')).toBe(true);
        await draft.personSpeaks();
        expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true });
        expect(machine.getStatus(page)).toMatchObject({ controller: 'none', controlEpoch });
        expect(controls).toEqual([]);
    });

    it.each(['status', 'waitFor', 'getInteractionState'] as const)('requires a page observation after Hand back even if Voice calls %s', async (read) => {
        const { page, tool, feature } = draft;
        const perform = (actionId: string, payload: Readonly<Record<string, unknown>> = {}) => tool('action_execute', { actionId, input: { payload } });
        expect(await draft.fill('#to', 'first@example.test')).toMatchObject({ ok: true });
        const requestAtMachine = () => BrowserAutomationActionRequestV1Schema.parse(machineEffect.mock.calls.at(-1)?.[0]);
        const observedGeneration = requestAtMachine().navigationGeneration;
        const dispatch = machineEffect.getMockImplementation()!;
        const awaitingDispatch = createDeferred<void>();
        const dispatchEdit = createDeferred<void>();
        machineEffect.mockImplementationOnce(async (...args) => {
            awaitingDispatch.resolve();
            await dispatchEdit.promise;
            return dispatch(...args);
        });
        const earlier = draft.fill('#to', 'earlier@example.test');
        try {
            await awaitingDispatch.promise;
            await feature.controlSharedWork('take_over');
            await page.commitPage('https://mail.example.test/new',
                '<form><label>New recipient <input id="to" value="second@example.test"></label></form>');
            await feature.controlSharedWork('continue');
        } finally {
            dispatchEdit.resolve();
        }

        expect(await earlier).toMatchObject({ ok: false, errorCode: 'stale_navigation' });
        expect(await draft.fill('#to', 'obsolete@example.test')).toMatchObject({ ok: false, errorCode: 'stale_navigation' });
        expect(value('#to')).toBe('second@example.test');
        expect(draft.work.read()?.messages).toEqual([t('voicePresence.browserWork.changed')]);
        const readsBefore = machineEffect.mock.calls.length;
        await perform(`browser.automation.${read}`, read === 'waitFor' ? { locator: '#to' } : {});
        expect(machineEffect.mock.calls.slice(readsBefore).map(([input]) => BrowserAutomationActionRequestV1Schema.parse(input).actionKind))
            .toContain(read === 'status' ? 'getStatus' : read);
        expect(await draft.fill('#to', 'still-obsolete@example.test')).toMatchObject({ ok: false, errorCode: 'stale_navigation' });
        expect(requestAtMachine()).toMatchObject({ navigationGeneration: observedGeneration });
        expect(value('#to')).toBe('second@example.test');
        const fresh = await perform('browser.automation.semanticSnapshot');
        expect(fresh.output.result.resultSummary.elements).toContainEqual(expect.objectContaining({ name: 'New recipient' }));
        expect(await draft.fill('#to', 'fresh@example.test')).toMatchObject({ ok: true });
        expect(value('#to')).toBe('fresh@example.test');
    });

    it('does not renew the old Send review on a different document after Hand back', async () => {
        expect(await draft.fill('#to', 'first@example.test')).toMatchObject({ ok: true });
        const review = await draft.askToSend();
        expect(review).toMatchObject({ ok: true, artifactId: expect.any(String) });
        await draft.work.takeOver();
        await draft.page.commitPage('https://mail.example.test/new', DRAFT);
        document.querySelector<HTMLInputElement>('#to')!.value = 'second@example.test';
        await draft.work.handBack();

        expect(draft.work.read()).toMatchObject({ phase: 'refused', review: null, messages: [t('voicePresence.browserWork.changed')] });
        expect(await draft.fill('#to', 'obsolete@example.test')).toMatchObject({ ok: false, errorCode: 'stale_navigation' });
        expect(value('#to')).toBe('second@example.test');
        expect(await draft.call('browser.automation.semanticSnapshot', {})).toMatchObject({ ok: true });
        expect(await draft.askToSend()).toMatchObject({ ok: true,
            browserForm: { fields: [expect.objectContaining({ value: 'second@example.test' }), expect.anything()] } });
        expect(draft.work.read()?.review?.id).not.toBe(review.artifactId);
    });

    it('reads back an explicitly asked field edit and takes one later spoken yes', async () => {
        allowSpokenApproval(true);
        await home.setActionPolicy(draft.serverId, 'browser.automation.setValue', 'voice', 'ask');
        const asked = await draft.tool('action_execute', { actionId: 'browser.automation.setValue',
            input: { payload: { locator: 'role=textbox[name="To"]', value: 'approved@example.test' } } });
        const { artifactId } = asked.output.result;
        expect(draft.asksAloud()).toContain('Fill in To · approved@example.test');
        const approve = () => draft.tool('approval_request_decide', { artifactId, decision: 'approve' });
        expect(await approve()).toMatchObject({ status: 'success', output: { artifactId, kind: 'approval_request_created' } });
        expect(value('#to')).not.toBe('approved@example.test');

        draft.startsReading();
        await draft.personSpeaks();
        expect(await approve()).toMatchObject({ status: 'success' });
        await vi.waitFor(() => expect(value('#to')).toBe('approved@example.test'));
        await approve();
        expect(home.artifacts(draft.serverId).list()).toHaveLength(1);
        expect(machineEffect.mock.calls.filter(([input]) => BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'setValue')).toHaveLength(1);
    });

    it.each(['Voice', 'Browser toolbar'] as const)('cancels the queued Browser edit on Take control from %s and keeps the person’s text after Hand back', async (source) => {
        const dispatch = machineEffect.getMockImplementation()!;
        const atMachine = createDeferred<void>();
        const release = createDeferred<void>();
        machineEffect.mockImplementationOnce(async (...args) => {
            atMachine.resolve();
            await release.promise;
            return dispatch(...args);
        });
        const firstReturned = vi.fn();
        const first = draft.fill('#to', 'interrupted@example.test').then(firstReturned);
        await atMachine.promise;
        draft.work.pause();
        const queuedReturned = vi.fn();
        const queued = draft.fill('#subject', 'Voice draft').then(queuedReturned);
        const writes = () => machineEffect.mock.calls.filter(([input]) => BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'setValue');
        try {
            // Let the mounted Action reach the paused step before the toolbar takes control.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(writes()).toHaveLength(1);
            if (source === 'Voice') await draft.work.takeOver();
            else await draft.machine.recordHumanInput({ ...draft.page, authority: 'present_user' });
            document.querySelector<HTMLInputElement>('#subject')!.value = 'Written by the person';
            await vi.waitFor(() => expect(queuedReturned).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, errorCode: 'tool_cancelled' })), { timeout: 500 });
            expect(firstReturned).not.toHaveBeenCalled();
            expect(writes()).toHaveLength(1);
            release.resolve();
            await vi.waitFor(() => expect(firstReturned).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: false, errorCode: 'human_interrupted' })), { timeout: 500 });
        } finally {
            release.resolve();
            await draft.work.handBack();
            await Promise.all([first, queued]);
        }
        expect(writes()).toHaveLength(1);
        expect(draft.work.read()?.steps).toHaveLength(1);
        expect(value('#subject')).toBe('Written by the person');
        expect(await draft.fill('#to', 'before-read@example.test')).toMatchObject({ ok: false, errorCode: 'stale_navigation' });
        expect(await draft.call('browser.automation.semanticSnapshot', {})).toMatchObject({ ok: true });
        expect(await draft.fill('#to', 'after-read@example.test')).toMatchObject({ ok: true });
        expect(value('#subject')).toBe('Written by the person');
    });

    const requestSend = () => draft.tool('action_execute', { actionId: 'browser.automation.click',
        input: { payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } } } });

    it('speaks the form refusal while the person holds the page', async () => {
        allowSpokenApproval(true);
        await draft.fill('#to', 'nora@example.test');
        await visitByHand();

        expect(await requestSend()).toMatchObject({ status: 'error', errorCode: 'human_interrupted',
            errorDetails: { explanation: t('voicePresence.browserWork.youHaveControl') } });
        expect(draft.asksAloud()).toBe(t('voicePresence.browserWork.youHaveControl'));
    });

    it('settles a repeated form request while the person holds the page', async () => {
        allowSpokenApproval(true);
        await draft.fill('#to', 'nora@example.test');
        await visitByHand();
        expect(await requestSend()).toMatchObject({ status: 'error', errorCode: 'human_interrupted' });

        let repeated: Awaited<ReturnType<typeof requestSend>> | undefined;
        void requestSend().then(result => { repeated = result; });
        await vi.waitFor(() => expect(repeated).toMatchObject({ status: 'error', errorCode: 'human_interrupted' }));
        expect(draft.asksAloud()).toBeUndefined();
        expect(draft.sent).toEqual([]);
    });

    it.each(['Browser toolbar', 'Voice continue'] as const)('reads and asks for the current form after %s hands back control', async (source) => {
        allowSpokenApproval(true);
        const { sent, work, machine, page } = draft;
        await draft.fill('#to', 'nora@example.test');
        await visitByHand();
        expect(await requestSend()).toMatchObject({ status: 'error', errorCode: 'human_interrupted' });
        expect(work.read()).toMatchObject({ phase: 'working', hold: 'taken', review: null });
        document.querySelector<HTMLInputElement>('#to')!.value = 'updated@example.test';
        machineEffect.mockClear();

        if (source === 'Voice continue') await draft.feature.controlSharedWork('continue');
        else await machine.handBack({ ...page, authority: 'present_user' });

        await vi.waitFor(() => expect(work.read()).toMatchObject({
            phase: 'review', hold: null, review: { form: { control: 'Send' } },
        }));
        const review = work.read()!.review!;
        expect(JSON.stringify(review.form)).toContain('updated@example.test');
        await draft.personSpeaks();
        expect(await requestSend()).toMatchObject({ status: 'success', output: { result: { artifactId: review.id } } });
        expect(draft.asksAloud()).toContain(t('voicePresence.browserWork.ready'));
        expect(machineEffect.mock.calls.filter(([input]) => BrowserAutomationActionRequestV1Schema.parse(input).actionKind === 'queryElements'))
            .toHaveLength(1);
        expect(sent).toEqual([]);
    });

    it('reads the form when Hand back reaches the mounted Browser before the refused call returns', async () => {
        const { machine, page, work } = draft;
        await draft.fill('#to', 'nora@example.test');
        await visitByHand();
        const dispatch = machineEffect.getMockImplementation()!;
        const refused = createDeferred<void>();
        const deliver = createDeferred<void>();
        machineEffect.mockImplementationOnce(async (...args) => {
            const result = await dispatch(...args);
            refused.resolve();
            await deliver.promise;
            return result;
        });
        const send = requestSend();
        try {
            await refused.promise;
            expect(await machine.handBack({ ...page, authority: 'present_user' })).toEqual({ ok: true });
        } finally {
            deliver.resolve();
        }
        expect(await send).toMatchObject({ status: 'error', errorCode: 'human_interrupted' });
        await vi.waitFor(() => expect(work.read()).toMatchObject({ phase: 'review', hold: null }));
    });

    it('repeats the current Browser review in Local Voice after the form was edited by hand', async () => {
        allowSpokenApproval(true);
        await draft.fill('#to', 'tuesday@example.test');
        const first = await draft.askToSend();
        await draft.work.takeOver();
        document.querySelector<HTMLInputElement>('#to')!.value = 'friday@example.test';
        await draft.work.handBack();
        expect(draft.work.read()?.review).toMatchObject({ id: first.artifactId, changed: true });
        await draft.askToSend(); // The current question has already been offered for readout.

        const local = beginLocalVoiceSpokenDecisionLedger();
        const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
        sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [attachVoiceAgentActionEffectId({
            t: 'action_execute', args: { actionId: 'browser.automation.click', input: { payload: {
                reviewedClick: { locator: '#send', field: { locator: '#to', value: 'tuesday@example.test' } },
            } } },
        }, 'repeat-form-review-click')] }).mockResolvedValue({ assistantText: 'Send to tuesday@example.test? The form now shows friday@example.test.' });
        const result = await runVoiceAgentTurnWithTools({
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Read the complete question aloud again',
            durableLocalId: 'repeat-form-review', voiceAgentSessions: { sendTurn },
        }).finally(local.dispose);
        expect.soft(draft.work.read()?.review).toMatchObject({ id: first.artifactId, changed: true });
        expect(result.assistantTurns).toHaveLength(1);
        expect.soft(result.assistantTurns[0]).toContain('friday@example.test');
        expect.soft(result.assistantTurns[0]).not.toContain('tuesday@example.test');
        expect(draft.sent).toEqual([]);
    });

    it.each([
        { view: 'mounted', approve: true, input: 'typed', early: false },
        { view: 'mounted', approve: true, input: 'spoken', early: false },
        { view: 'absent', approve: true, input: 'typed', early: false },
        { view: 'absent', approve: true, input: 'spoken', early: false },
        { view: 'mounted', approve: false, input: 'typed', early: false },
        { view: 'absent', approve: true, input: 'spoken', early: true },
    ] as const)('presents the silent Local Browser question with the card $view and approval=$approve ($input, early=$early)', async ({
        view, approve, input, early,
    }) => {
        const { sendVoiceTextTurn } = await import('../local/sendVoiceTextTurn');
        const { createVoicePlaybackController } = await import('../runtime/playback/VoicePlaybackController');
        const { voiceSessionBindingStore } = await import('../binding/voiceConversationBindingStore');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { reportVoiceCompanionSectionOnScreen } = await import('@/components/voice/presence/voiceCompanionSectionReveal');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const { setVoiceActivityFeedExpanded } = await import('@/components/voice/surface/voiceActivityFeedExpansionStore');
        const { useVoiceSurfaceConversationState } = await import('@/components/voice/surface/useVoiceSurfaceConversationState');
        const { selectVoiceTranscriptEntriesForConversationSession } = await import('../transcript/voiceTranscriptSelectors');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
        const { settings: previousSettings } = storage.getState();
        const voice = {
            ...previousSettings.voice, providerId: 'local_conversation', spokenReplies: 'off', canApproveRequests: approve,
            providers: { ...previousSettings.voice.providers, local_conversation: { schemaVersion: 1, config: { conversationMode: 'agent' } } },
        } as const;
        const settings = settingsParse({ ...previousSettings, ...normalizeVoiceSettingsLocalDelta({ voice }, previousSettings) });
        home.answer(draft.serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        const credentials = await TokenStorage.getCredentials();
        if (!credentials) throw new Error('Expected credentials for the shared Browser Home');
        await restoreConnectionToActiveServer(credentials);
        onTestFinished(() => disconnectActiveServerConnection());

        const { sessions, sessionMessages } = storage.getState();
        const sessionId = 'silent-browser-review';
        const session = createSessionFixture({ id: sessionId, serverId: draft.scope.serverId, active: true });
        storage.setState({ settings, sessions: { ...sessions, [sessionId]: session } });
        voiceSessionBindingStore.getState().bind({
            adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: sessionId, conversationSessionAddress: { serverId: draft.scope.serverId, sessionId },
            targetSessionAddress: null,
            transcriptMode: 'synthetic', updatedAt: 1,
        });
        const local = beginLocalVoiceSpokenDecisionLedger();
        onTestFinished(() => {
            local.dispose();
            voiceSessionBindingStore.getState().unbind(sessionId);
            storage.setState({ sessions, sessionMessages });
        });

        const questionWrite = createDeferred<void>();
        const acknowledgeQuestion = createDeferred<void>();
        let seq = 0;
        home.answer(draft.serverId, `POST /v2/sessions/${sessionId}/messages`, {
            async select(body) {
                if (!body || typeof body !== 'object' || !('localId' in body) || typeof body.localId !== 'string') {
                    throw new Error('Expected the App to write the Voice transcript');
                }
                const sequence = ++seq;
                if (sequence === 1 && early) {
                    questionWrite.resolve();
                    await acknowledgeQuestion.promise;
                }
                return { body: { didWrite: true, message: { id: body.localId, seq: sequence, localId: body.localId, createdAt: Date.now() } } };
            },
        });

        function Glance() {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            const shown = model !== null;
            React.useEffect(() => shown ? reportVoiceCompanionSectionOnScreen() : undefined, [shown]);
            return model ? <VoiceGlance model={model} presentation="companion" /> : null;
        }
        function ConversationWithoutCard() {
            const { visibleTranscriptEntries } = useVoiceSurfaceConversationState({
                providerId: 'local_conversation', activeControlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                surfaceSessionId: null, transcriptEnabled: true, voiceSettings: settings.voice,
            });
            return <>{visibleTranscriptEntries.map(entry => <React.Fragment key={entry.id}>{entry.text}</React.Fragment>)}</>;
        }
        const screen = await renderScreen(view === 'mounted' ? <Glance /> : <ConversationWithoutCard />);
        onTestFinished(() => screen.unmount());
        if (view === 'mounted') await act(async () => { setVoiceActivityFeedExpanded(true); });

        const playbackController = createVoicePlaybackController();
        const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
        const voiceAgentSessions = { sendTurn };
        let turn = 0;
        const send = (userText: string, actionId: string, actionInput: unknown) => {
            const localId = `silent-browser-${view}-${approve}-${input}-${early}-${++turn}`;
            sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [attachVoiceAgentActionEffectId({
                t: 'action_execute', args: { actionId, input: actionInput },
            }, localId)] }).mockResolvedValue({ assistantText: '' });
            return sendVoiceTextTurn({
                sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, settings, userText, playbackController, voiceAgentSessions,
                durableDispatch: { localId, deliveryCommand: 'interrupt_and_send' },
                ...(userText === 'Yes' && input === 'spoken' ? { turnOrigin: 'person' as const, speechTurnSeq: local.ledger.beginPersonTurn() } : {}),
            });
        };
        const recipient = 'nora@example.test';
        await act(async () => { expect(await draft.fill('#to', recipient)).toMatchObject({ ok: true }); });
        draft.site.respond = () => document.body.insertAdjacentHTML('beforeend', '<p role="status">Message sent</p>');
        const ask = () => send('Send this draft', 'browser.automation.click', {
            payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: recipient } } },
        });
        let artifactId: string | undefined;
        const captureRequest = () => {
            artifactId = draft.work.read()?.review?.id;
            expect(artifactId, sendTurn.mock.calls[1]?.[1]).toBeTruthy();
        };
        const yes = () => send('Yes', 'approval.request.decide', { artifactId, decision: 'approve' });
        if (early) {
            const pending = ask();
            try {
                await Promise.race([questionWrite.promise, pending]);
                captureRequest();
                expect(screen.getTextContent()).not.toContain(recipient);
                await act(yes);
                expect(draft.sent).toEqual([]);
            } finally {
                acknowledgeQuestion.resolve();
                await act(async () => { await pending; });
            }
        } else {
            await act(ask);
            captureRequest();
        }

        const instruction = t(approve ? 'voiceSurface.approvalAnswerRequired' : 'voiceSurface.approvalTapRequired');
        const question = selectVoiceTranscriptEntriesForConversationSession(storage.getState(), sessionId)
            .find(entry => entry.kind === 'assistant' && entry.text.includes(instruction))?.text;
        expect(question).toBeDefined();
        expect(screen.getTextContent()).toContain(question!);
        if (view === 'mounted') {
            expect(screen.findByTestId('voice-browser-work-send')).toBeTruthy();
            const facts = screen.findByTestId('voice-browser-work-facts');
            expect(facts).toBeTruthy();
            expect(screen.getTextContent(facts!)).toContain(recipient);
            expect.soft(question).toBe(instruction);
        } else {
            expect(screen.findByTestId('voice-browser-work-send')).toBeNull();
            expect(question).toContain(recipient);
        }
        // An early reply requests a fresh readout. Each normal request appears once.
        if (!early) expect.soft(screen.getTextContent().split(recipient), screen.getTextContent()).toHaveLength(2);
        if (approve && view === 'mounted') {
            await act(async () => { setVoiceActivityFeedExpanded(false); });
            expect(screen.getTextContent().split(recipient)).toHaveLength(2);
            await act(async () => { setVoiceActivityFeedExpanded(true); });
        }
        await act(yes);
        if (!approve) {
            expect(draft.sent).toEqual([]);
            await act(async () => { screen.pressByTestId('voice-browser-work-send'); });
            await vi.waitFor(() => expect(draft.sent).toEqual([recipient]));
        }
        expect(draft.sent).toEqual([recipient]);
        await act(yes);
        expect(draft.sent).toEqual([recipient]);
    });

    it('forgets the work when the share ends', async () => {
        const { work } = draft;
        await draft.fill('#to', 'nora@example.test');
        work.pause();
        const waiting = draft.fill('#subject', 'Never');
        draft.endVoice();
        expect(await waiting).toMatchObject({ ok: false });
        expect(work.read()).toBeNull();
    });

    it.each(['confirmed', 'unknown'] as const)('stops the next Browser step on spoken Stop with a %s in-flight result', async (outcome) => {
        const original = machineEffect.getMockImplementation()!;
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        machineEffect.mockImplementationOnce(async (input, signal) => {
            entered.resolve();
            await release.promise;
            return outcome === 'confirmed' ? original(input, signal) : { v: 1, status: 'interrupted', completion: 'unknown' };
        });
        const reply = vi.fn(async () => {});
        const speech = createRealtimeBargeInCoordinator({
            beginOutputInterruptionCandidate: () => 'retained',
            resolveOutputInterruptionCandidate: () => {},
            interrupt: async () => {},
            onStop: async () => { await draft.feature.controlSharedWork('stop'); },
            continueAfterConfirmedSpeech: reply,
            transitionToSpeaking: () => {},
            transitionToConnected: () => {},
            getControlSessionId: () => 'mail',
            getInterruptionPolicy: () => 'client_two_stage',
        });
        const running = draft.fill('#to', 'nora@example.test');
        try {
            await Promise.race([
                entered.promise,
                running.then(result => { throw new Error(`The Browser step did not enter the Machine: ${JSON.stringify(result)}`); }),
            ]);
            await speech.onTranscript({ role: 'user', type: 'voice.transcript.final', text: 'Stop.' });
        } finally {
            release.resolve();
            speech.reset();
        }
        if (outcome === 'confirmed') {
            expect(await running).toMatchObject({ ok: true });
            expect(document.querySelector<HTMLInputElement>('#to')!.value).toBe('nora@example.test');
        } else {
            expect(await running).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        }
        expect(await draft.fill('#subject', 'Later')).toMatchObject({ ok: false });
        expect(document.querySelector<HTMLInputElement>('#subject')!.value).toBe('');
        expect(draft.work.read()).toMatchObject({ phase: 'cancelled', steps: [{ status: outcome === 'confirmed' ? 'done' : 'failed' }] });
        expect(draft.work.read()?.messages).toHaveLength(outcome === 'confirmed' ? 0 : 1);
        expect(reply).not.toHaveBeenCalled();
    });
});

describe.runIf(existsSync(join(process.cwd(), '../../packages/voice-visual')) || existsSync(join(process.cwd(), 'packages/voice-visual')))("Voice filling a shared tab on another person's computer", () => {
    it('fills once as the person who shared the tab and presses a key without a question', async () => {
        await home.reset();
        draft = await shareDraft({ accountId: 'bob', displayName: 'Bob' });
        try {
            const recipient = document.querySelector<HTMLInputElement>('#to')!;
            const input = vi.fn();
            recipient.addEventListener('input', input);
            expect(await draft.fill('#to', 'nora@example.test')).toMatchObject({ ok: true });
            expect(recipient.value).toBe('nora@example.test');
            expect(input).toHaveBeenCalledOnce();
            const fills = machineEffect.mock.calls.map(([request]) => BrowserAutomationActionRequestV1Schema.parse(request))
                .filter(request => request.actionKind === 'setValue');
            expect(fills).toEqual([expect.objectContaining({ requestedBy: 'agent', requesterRef: { kind: 'account', id: 'alice' } })]);
            expect(draft.asks).toEqual([]);
            expect(await draft.call('browser.automation.press', { payload: { key: 'Tab' } })).toMatchObject({ ok: true });
            expect(draft.asks).toEqual([]);
            expect(home.artifacts(draft.serverId).list()).toEqual([]);

            allowSpokenApproval(true);
            const { artifactId } = await draft.askToSend();
            draft.readOut();
            await draft.personSpeaks();
            await draft.answer(artifactId);
            expect(draft.sent).toEqual(['nora@example.test']);
            const clicks = machineEffect.mock.calls.map(([request]) => BrowserAutomationActionRequestV1Schema.parse(request))
                .filter(request => request.actionKind === 'click');
            expect(clicks).toEqual([expect.objectContaining({ requestedBy: 'agent', requesterRef: { kind: 'account', id: 'alice' } })]);
        } finally {
            draft.endVoice();
            draft.page.dispose();
            resetVoiceSessionStoreForTests();
            storage.setState(initial);
            machineEffect.mockReset();
            document.body.innerHTML = '';
            await home.reset();
        }
    });
});

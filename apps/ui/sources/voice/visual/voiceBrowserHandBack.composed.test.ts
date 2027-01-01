// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-audio', async () => (await import('@/dev/testkit/mocks/expoAudio')).expoAudioModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/', params: {}, segments: [] }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web' } }));
vi.mock('@/voice/runtime/input/WebVadController', () => import('@/voice/runtime/input/WebVadController.web'));
vi.mock('@/voice/runtime/input/loadWebVad.web', () => ({
    loadWebVad: async () => ({
        assetBaseUrl: 'https://app.example/assets/voice-vad/',
        MicVAD: { new: async () => ({ start: async () => {}, pause: async () => {} }) },
    }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { loadBrowserAutomationMachineForTests } from '@/dev/testkit/harness/browserDaemonRuntime';
import { answerExternalActionAccountForHome, createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { BrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { createReviewedFormPage } from '../../../../cli/src/daemon/browser/automation/adapters/reviewedForm.testkit';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createDeferred } from '@/dev/testkit';
import { VoiceBrowserWorkCard } from '@/components/voice/presence/VoiceBrowserWorkCard';
import '@/sync/syncEngine';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { getVoiceSessionAttemptId, getVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { openHostedVoiceCall, settleHostedVoiceEvents } from './hostedVoiceCall.testkit';
import type { VoiceVisualFeatureRegistration } from './registerVoiceVisualFeature';

const voiceRequest = vi.fn<(path: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>>();
const sessionRpc = vi.fn<(method: string, params: unknown) => unknown>();
let environment: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>;
let restoreStorageLock: () => void;

beforeEach(async () => {
    restoreStorageLock = installBrowserStorageLockBoundary();
    voiceRequest.mockReset();
    sessionRpc.mockReset();
    environment = await createOpenAiVoiceRuntimeEnvironment({ voiceRequest, sessionRpc, serverIdentityId: 'srv_hosted_voice_fixture' });
    voiceRequest.mockImplementation(path => {
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            return Response.json({ features: { voice: { enabled: true, happierVoice: { enabled: true } } }, capabilities: {} });
        }
        if (path === '/v1/voice/token') return Response.json({ allowed: true, token: 'hosted-test-token',
            leaseId: 'hosted-test-lease', bindingNonce: 'hosted-test-binding', expiresAtMs: Date.now() + 55_000,
            endpointUrl: 'wss://hosted.example.test/v1/realtime', reservedSeconds: 55, purpose: 'conversation' });
        if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
    });
});
afterEach(async () => {
    try { await environment?.dispose(); } finally { restoreStorageLock(); }
});

/** One connected call: the provider socket and the speaker are the only test-owned parts. */
async function withCall(run: (call: Awaited<ReturnType<typeof openHostedVoiceCall>>) => Promise<void>, exactSpeech: boolean): Promise<void> {
    const call = await openHostedVoiceCall(environment, exactSpeech);
    try { await run(call); } finally { await call.close(); }
}

async function checkBrowserHold(
    call: Awaited<ReturnType<typeof openHostedVoiceCall>>,
    feature: Extract<VoiceVisualFeatureRegistration, { available: true }>,
    recipient: HTMLInputElement,
    control: 'pause' | 'take',
    phase: 'requested' | 'preparing' | 'speaking',
): Promise<void> {
    const fill = (words: string, value: string) => call.askFor(words, 'action_execute', {
        actionId: 'browser.automation.setValue', input: { payload: { locator: '#to', value } },
    });
    const before = call.replyRequests();
    expect(await fill('Fill in the recipient', 'first@example.test')).toMatchObject({ ok: true });
    expect(recipient.value).toBe('first@example.test');
    await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 2));
    if (phase !== 'requested') call.beginReply('draft-answer');
    if (phase === 'speaking') call.playReply('draft-answer');
    await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe(phase === 'speaking' ? 'speaking' : 'thinking'));
    const playing = call.speaker.sources.at(-1);
    const sources = call.speaker.sources.length;
    const cancels = () => call.sent().filter(({ type }) => type === 'response.cancel').length;
    const beforeCancel = cancels();
    const card = await renderScreen(createElement(VoiceBrowserWorkCard, { onStop: () => feature.browserWork.cancel() }));
    try {
        const press = async (id: string) => {
            const button = card.findByTestId(`voice-browser-work-${id}`);
            expect(button).not.toBeNull();
            await act(async () => button!.props.onPress({ nativeEvent: {} }));
        };
        await press(control);
        await vi.waitFor(() => expect(cancels()).toBe(beforeCancel + 1));
        if (phase === 'speaking') expect(playing?.stop).toHaveBeenCalledOnce();
        await act(async () => {
            if (phase === 'requested') call.beginReply('draft-answer');
            call.playReply('draft-answer'); // A frame already in flight at cancellation.
            call.emit({ type: 'response.done', response: { id: 'draft-answer', status: 'cancelled', output: [] } });
            await settleHostedVoiceEvents();
        });
        expect(call.speaker.sources).toHaveLength(sources);
        expect(call.replyRequests()).toBe(before + 2);

        await vi.waitFor(() => expect(feature.browserWork.read()?.hold).toBe(control === 'pause' ? 'paused' : 'taken'));
        await act(async () => {
            const newReply = call.personSays('Can you hear this fresh question?');
            await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 3));
            call.beginReply(newReply);
            call.playReply(newReply);
            call.endReply(newReply);
            await vi.waitFor(() => expect(call.speaker.sources).toHaveLength(sources + 1));
            call.speaker.sources.at(-1)?.onended?.();
        });
        await vi.waitFor(() => expect(getVoiceSessionSnapshot().mode).toBe('listening'));

        if (control === 'pause') {
            const nextEdit = fill('Change the recipient to the second address', 'second@example.test');
            try {
                await act(async () => {
                    await vi.waitFor(() => expect(call.replyRequests()).toBe(before + 4));
                    await settleHostedVoiceEvents();
                });
                expect(recipient.value).toBe('first@example.test');
            } finally { await press('continue'); }
            await act(async () => expect(await nextEdit).toMatchObject({ ok: true }));
            expect(recipient.value).toBe('second@example.test');
        } else {
            await press('hand-back');
            await vi.waitFor(() => expect(feature.browserWork.read()?.hold).toBeNull());
        }
    } finally { await card.unmount(); }
}

describe('shared Browser work in a Hosted call', () => {
    it('sends the replacement Browser watch report to Hosted Voice even when its confirmation reply fails', async () => {
        const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { serverUrl } = environment.accountConnection.home;
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the signed-in Home');
        const { serverId, accountId } = accountLifetime.scope;
        const features = FeaturesResponseSchema.parse({ features: {
            voice: { enabled: true, happierVoice: { enabled: true } },
            browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true },
                sidecar: { enabled: true }, automation: { enabled: true } },
        } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const page = await createReviewedFormPage();
        const machine = await loadBrowserAutomationMachineForTests(page.adapter);
        const machineId = 'browser-machine';
        const actionId = 'browser.automation.waitFor';
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: 'srv_hosted_voice_fixture',
            accountId, machineId, tokenEpoch: 0, actionId, requesterInvocation: 'none',
            async execute(input, { signal }) {
                const { payload } = BrowserAutomationActionRequestV1Schema.parse(input);
                if (payload.locator === '#crates' && typeof payload.condition === 'object'
                    && payload.condition?.kind === 'text_changed' && payload.condition.since === undefined) {
                    entered.resolve();
                    await release.promise;
                }
                return machine.routes.dispatch(actionId, input, { surface: 'ui', authority: 'present_user',
                    defaultSessionId: null, ...(signal ? { signal } : {}) });
            },
        });
        const fallback = voiceRequest.getMockImplementation()!;
        voiceRequest.mockImplementation(async (path, init) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            return await boundary.handle(new URL(path, serverUrl), init) ?? await fallback(path, init);
        });
        document.body.insertAdjacentHTML('beforeend', '<output id="boxes">12 boxes</output><output id="crates">5 crates</output>');
        const boxes = document.querySelector('#boxes')!;
        const crates = document.querySelector('#crates')!;
        try {
            await withCall(async call => {
                const feature = await getRegisteredVoiceVisualFeature();
                const row = { key: 'draft', browserSessionId: page.browserSessionId, viewId: page.viewId,
                    navigationGeneration: page.readGeneration(), url: 'https://mail.example.test/', title: 'Mail', platform: 'web' as const };
                const picker = feature?.mountVoiceBrowserPicker({ machineId, accountLifetime, processingDestination: 'Happier Voice',
                    listViews: () => [row], readView: () => row }, new AbortController().signal);
                expect(picker?.disclose({ key: row.key, access: 'see' })?.share()).toBe(true);
                const watch = (locator: string, subject: string) => call.askFor(`Tell me when the ${subject} change`, 'startVoiceWatch',
                    { target: { kind: 'browser', locator, mode: 'continuous' } });
                const confirm = (id: string) => { call.beginReply(id); call.endReply(id); };
                expect(await watch('#boxes', 'boxes')).toMatchObject({ status: 'completed' });
                confirm('boxes_confirmed');
                boxes.textContent = '23 boxes';
                const firstReport = t('voicePresence.browser.textChanged', { text: '23 boxes' });
                await vi.waitFor(() => expect(call.forcedWords()).toEqual([firstReport]));
                await call.playForcedWords();
                const outputs = () => call.sent().filter(event => event.item?.type === 'function_call_output').length;
                const answered = outputs();
                const replacement = watch('#crates', 'crates').then(result => {
                    call.beginReply('crates_confirmed');
                    call.emit({ type: 'response.done', response: { id: 'crates_confirmed', status: 'failed', output: [] } });
                    boxes.textContent = '24 boxes';
                    crates.textContent = '8 crates';
                    return result;
                });
                void replacement.catch(() => {});
                try {
                    await Promise.race([entered.promise, replacement.then(result => {
                        throw new Error(`The tool answered before the Machine received its first read: ${JSON.stringify(result)}`);
                    })]);
                    await settleHostedVoiceEvents();
                    expect(outputs()).toBe(answered);
                } finally {
                    release.resolve();
                }
                expect(await replacement).toMatchObject({ status: 'completed' });
                const replyFailure = t('settingsVoice.local.machineErrors.voice_response_incomplete');
                await vi.waitFor(() => expect(call.forcedWords()).toEqual([firstReport, replyFailure]));
                await call.playForcedWords();
                await vi.waitFor(() => expect(call.forcedWords()).toEqual([
                    firstReport, replyFailure, t('voicePresence.browser.textChanged', { text: '8 crates' }),
                ]));
                await call.playForcedWords();

                // The replacement watch is still reporting changes to #crates. Finish
                // its reply to the reset before asking the provider to start a new watch.
                crates.textContent = '5 crates';
                const resetReport = t('voicePresence.browser.textChanged', { text: '5 crates' });
                await vi.waitFor(() => expect(call.forcedWords().at(-1)).toBe(resetReport));
                await call.playForcedWords();

                for (const [locator, disappear] of [
                    ['#boxes', () => boxes.remove()],
                    ['text=5 crates', () => { crates.textContent = '6 crates'; }],
                ] as const) {
                    expect(await watch(locator, locator)).toMatchObject({ status: 'completed' });
                    confirm('disappearance_' + locator);
                    const endedReports = () => call.spokenTexts()
                        .filter(words => words.includes(t('voicePresence.browser.watchUnavailable')));
                    const before = endedReports().length;
                    disappear();
                    const selection = feature?.readVoiceVisualSelection(getVoiceSessionAttemptId());
                    if (!selection || !feature?.available) throw new Error('Expected the shared Browser');
                    await vi.waitFor(() => expect(feature.browserWatch.read(selection)).toMatchObject({
                        status: 'unavailable', code: 'selector_not_found',
                    }));
                    await vi.waitFor(() => expect(endedReports()).toHaveLength(before + 1));
                    confirm('disappearance_reported_' + locator);
                    expect(feature.browserWatch.isActive(selection)).toBe(false);
                }
            }, true);
        } finally {
            boxes.remove();
            crates.remove();
            machine.service.dispose();
            page.dispose();
        }
    });

    it.each([
        { source: 'Send tap during the question', alreadyHeld: false, answerWhileHeld: false, tapOnly: false, edited: false },
        { source: 'Browser toolbar', alreadyHeld: false, answerWhileHeld: true, tapOnly: false, edited: true },
        { source: 'Voice Continue button', alreadyHeld: false, answerWhileHeld: true, tapOnly: false, edited: true },
        { source: 'spoken Continue', alreadyHeld: true, answerWhileHeld: false, tapOnly: false, edited: true },
        { source: 'Browser toolbar before answering', alreadyHeld: false, answerWhileHeld: false, tapOnly: false, edited: true },
        { source: 'Browser toolbar with tap-only approval', alreadyHeld: false, answerWhileHeld: false, tapOnly: true, edited: true },
        { source: 'Browser toolbar without edits', alreadyHeld: false, answerWhileHeld: false, tapOnly: false, edited: false },
        { source: 'Browser toolbar without exact speech', alreadyHeld: true, answerWhileHeld: false, tapOnly: false, edited: true },
        { source: 'Pause while preparing', control: 'pause', phase: 'preparing' },
        { source: 'Pause before response acknowledgement', control: 'pause', phase: 'requested' },
        { source: 'Pause while speaking', control: 'pause', phase: 'speaking' },
        { source: 'Take control while preparing', control: 'take', phase: 'preparing' },
    ] as const)('handles $source', async scenario => {
        const { source } = scenario;
        const exactSpeech = source !== 'Browser toolbar without exact speech';
        const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishRegisteredBrowserViews, registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const home = environment.accountConnection.home;
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the signed-in Home');
        const { serverId, accountId } = accountLifetime.scope;
        const serverIdentityId = 'srv_hosted_voice_fixture';
        const answers = new Map<string, HomeDomainAnswer>();
        const otherRequests = voiceRequest.getMockImplementation()!;
        const features = FeaturesResponseSchema.parse({ features: {
            voice: { enabled: true, happierVoice: { enabled: true } },
            browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true }, automation: { enabled: true } },
        } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        voiceRequest.mockImplementation(async (path, init) => {
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            const method = init?.method ?? 'GET';
            const answer = answers.get(`${method} ${path}`);
            if (!answer?.select) return otherRequests(path, init);
            const url = new URL(path, home.serverUrl).href;
            const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            const result = await answer.select(body, { url, init });
            return result ? Response.json(result.body, { status: result.status, headers: result.headers }) : undefined;
        });
        const page = await createReviewedFormPage();
        document.body.innerHTML = '<form action="https://mail.example.test/send"><label>To <input id="to" name="to" value="before@example.test"></label><button id="send">Send</button></form>';
        const recipient = document.querySelector<HTMLInputElement>('#to')!;
        const submissions: string[] = [];
        document.querySelector('form')!.addEventListener('submit', event => {
            event.preventDefault();
            submissions.push(recipient.value);
            document.body.innerHTML = '<p role="status">Message sent</p>';
        });
        const machine = await loadBrowserAutomationMachineForTests(page.adapter);
        const machineId = 'browser-machine';
        const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
            runtimeActionExecute: ({ input, context }) => machine.routes.dispatch(
                `browser.automation.${BrowserAutomationActionRequestV1Schema.parse(input).actionKind}`, input, context),
        }));
        const fixture = { answer(_server: string, path: string, answer: HomeDomainAnswer) { answers.set(path, answer); } };
        for (const actionId of ['browser.automation.queryElements', 'browser.automation.click', 'browser.automation.setValue'] as const) {
            await answerExternalActionAccountForHome(fixture, serverId, {
                actionId, machineId, tokenEpoch: 0, requesterInvocation: 'none',
                failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
                async execute(input, request) {
                    const settled = await daemon.execute(actionId, input, { serverId, serverIdentityId, runtimeAccountId: accountId,
                        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }), actionCaller: { kind: 'host' },
                        actionRequestId: request.requestId, surface: 'ui', interactivePresentation: 'unavailable',
                        authority: request.requestHeaders.get(AUTHORITY_CEILING_HEADER_V1) === 'account_automation' ? 'account_automation' : 'present_user' });
                    return settled.ok ? settled.result : settled;
                },
            });
        }
        const person = { ...page, authority: 'present_user' } as const;
        await answerExternalActionAccountForHome(fixture, serverId, {
            actionId: 'browser.control.handBack', machineId, tokenEpoch: 0, requesterInvocation: 'none',
            async execute(input) {
                await machine.service.handBack(person);
                return { v: 1, commandId: (input as { commandId: string }).commandId, status: 'dispatched', adapterKind: 'externalUrl', events: [] };
            },
        });
        await answerExternalActionAccountForHome(fixture, serverId, {
            actionId: 'browser.control.takeControl', machineId, tokenEpoch: 0, requesterInvocation: 'none',
            async execute(input) {
                await machine.service.recordHumanInput(person);
                return { v: 1, commandId: (input as { commandId: string }).commandId, status: 'dispatched', adapterKind: 'externalUrl', events: [] };
            },
        });
        try {
            await withCall(async call => {
                const setSpokenApproval = (canApproveRequests: boolean) => {
                    const { settings } = storage.getState();
                    storage.setState({ settings: { ...settings, voice: { ...settings.voice, canApproveRequests } } });
                };
                setSpokenApproval(true);
                const feature = await getRegisteredVoiceVisualFeature();
                if (!feature?.available) throw new Error('Expected the connected visual attempt');
                const row = { key: 'draft', browserSessionId: page.browserSessionId, viewId: page.viewId,
                    navigationGeneration: page.readGeneration(), url: 'https://mail.example.test/', title: 'Mail', platform: 'web' as const };
                const picker = feature.mountVoiceBrowserPicker({ machineId, accountLifetime,
                    processingDestination: 'Voice', listViews: () => [row], readView: () => row }, new AbortController().signal);
                expect(picker?.disclose({ key: 'draft', access: 'use' })?.share()).toBe(true);
                let view: typeof row & { target: unknown; adapterKind: string; currentUrl: string; automationController?: unknown } = {
                    ...row, target: { kind: 'externalUrl' }, adapterKind: 'streamedBrowserSurface', currentUrl: row.url,
                };
                const unpublish = machine.service.subscribeBrowserEvents(event => {
                    if (event.kind !== 'controllerChanged') return;
                    view = { ...view, automationController: event.state };
                    publishRegisteredBrowserViews();
                });
                const unmount = registerBrowserRuntimeControlAdapter({ browserSessionId: page.browserSessionId, managedAutomationMachineId: machineId,
                    control: { accountLifetime, readState: () => ({ viewsById: { [page.viewId]: view } }) } as unknown as BrowserRuntimeControlAdapter });
                try {
                    if ('control' in scenario) return await checkBrowserHold(call, feature, recipient, scenario.control, scenario.phase);
                    const { alreadyHeld, answerWhileHeld, tapOnly, edited } = scenario;
                    const askToSend = () => call.askFor('Send the draft', 'action_execute', { actionId: 'browser.automation.click',
                        input: { payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'before@example.test' } } } } });
                    const heardBefore = alreadyHeld ? [] : [expect.stringContaining('before@example.test')];
                    let artifactId: string;
                    if (alreadyHeld) {
                        await machine.service.recordHumanInput(person);
                        const refused = await askToSend();
                        expect(refused).toMatchObject({ ok: false, errorCode: 'human_interrupted',
                            details: { artifactId: expect.any(String), nextStep: expect.stringContaining('approval_request_decide') } });
                        artifactId = refused.details.artifactId;
                    } else {
                        const asked = await askToSend();
                        expect(asked).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
                        artifactId = asked.result.artifactId;
                        await vi.waitFor(() => expect(call.forcedWords()).toEqual(heardBefore));
                        await call.playForcedWords();
                        if (source === 'Send tap during the question') {
                            const card = await renderScreen(createElement(VoiceBrowserWorkCard, { onStop: () => feature.browserWork.cancel() }));
                            try {
                                const question = 'asking-about-the-form';
                                const speakerStart = call.speaker.sources.length;
                                call.beginReply(question);
                                call.playReply(question);
                                call.endReply(question);
                                await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(speakerStart));
                                const beforeReport = call.replyRequests();
                                const reports = () => call.spokenTexts().filter(text => text?.includes('"status":"page_answered"'));
                                await card.pressByTestIdAsync('voice-browser-work-send');
                                await vi.waitFor(() => expect(feature.browserWork.read()?.phase).toBe('accepted'));
                                expect(submissions).toEqual(['before@example.test']);
                                expect(reports()).toEqual([]);
                                expect(call.replyRequests()).toBe(beforeReport);
                                for (const playback of call.speaker.sources.slice(speakerStart)) playback.onended?.();
                                await vi.waitFor(() => expect(reports()).toEqual([expect.stringContaining('Message sent')]));
                                expect(call.replyRequests()).toBe(beforeReport + 1);
                                call.beginReply('acknowledge-send');
                                call.endReply('acknowledge-send');
                                await settleHostedVoiceEvents();
                                expect(reports()).toHaveLength(1);
                                expect(call.replyRequests()).toBe(beforeReport + 1);
                            } finally {
                                await card.unmount();
                            }
                            return;
                        }
                        await machine.service.recordHumanInput(person);
                    }
                    const currentRecipient = edited ? 'after@example.test' : 'before@example.test';
                    recipient.value = currentRecipient;
                    const changed = edited && !alreadyHeld;
                    if (answerWhileHeld) {
                        expect(await call.askFor('Yes', 'approval_request_decide', { artifactId, decision: 'approve' }))
                            .toMatchObject({ ok: false, errorCode: 'human_interrupted' });
                    }
                    expect(submissions).toEqual([]);
                    const refusal = t('voicePresence.browserWork.youHaveControl');
                    const wordsBeforeHandBack = alreadyHeld || answerWhileHeld ? [...heardBefore, refusal] : heardBefore;
                    if (alreadyHeld || answerWhileHeld) {
                        if (exactSpeech) {
                            await vi.waitFor(() => expect(call.forcedWords()).toEqual(wordsBeforeHandBack));
                            await call.playForcedWords();
                        } else {
                            const continuation = 'refused-submit-continuation';
                            call.beginReply(continuation);
                            call.endReply(continuation);
                        }
                    }

                    if (tapOnly) setSpokenApproval(false);
                    if (source.startsWith('Browser toolbar')) await machine.service.handBack(person);
                    else if (source === 'Voice Continue button') await feature.controlSharedWork('continue');
                    else {
                        const replies = call.replyRequests();
                        const reply = call.personSays('Continue');
                        await vi.waitFor(() => expect(call.replyRequests()).toBe(replies + 1));
                        await vi.waitFor(() => expect(feature.browserWork.read()?.review).toMatchObject({ id: artifactId, spoken: false }));
                        // The open reply can end without saying a word. The form's question belongs to the Host.
                        call.beginReply(reply);
                        call.endReply(reply);
                    }
                    if (!exactSpeech) {
                        await vi.waitFor(() => expect(call.spokenTexts()).toEqual(expect.arrayContaining([
                            expect.stringContaining(currentRecipient),
                        ])));
                        expect(submissions).toEqual([]);
                        const readQuestion = async (question: string) => {
                            const before = call.speaker.sources.length;
                            call.beginReply(question);
                            call.playReply(question);
                            call.endReply(question);
                            await vi.waitFor(() => expect(call.speaker.sources.length).toBeGreaterThan(before));
                            return () => { for (const playback of call.speaker.sources.slice(before)) playback.onended?.(); };
                        };
                        // The person says yes over the question the model reads, past its first moment: it is asked again.
                        await readQuestion('review-question');
                        await new Promise(resolve => setTimeout(resolve, 1_200));
                        const asked = call.replyRequests();
                        await call.askFor('Yes, please send it now', 'approval_request_decide', { artifactId, decision: 'approve' });
                        expect(submissions).toEqual([]);
                        await vi.waitFor(() => expect(call.replyRequests()).toBe(asked + 2));
                        const finishQuestion = await readQuestion('review-question-again');
                        finishQuestion();
                        await settleHostedVoiceEvents();
                        expect(await call.askFor('Yes', 'approval_request_decide', { artifactId, decision: 'approve' })).toMatchObject({ ok: true });
                        expect(submissions).toEqual([currentRecipient]);
                        return;
                    }
                    if (tapOnly) {
                        const tapInstruction = t('voiceSurface.approvalTapRequired');
                        await vi.waitFor(() => expect(call.forcedWords()).toEqual([...wordsBeforeHandBack, tapInstruction]));
                        expect(feature.browserWork.read()?.review).toMatchObject({ id: artifactId, changed });
                        await call.playForcedWords();
                        setSpokenApproval(true);
                        await call.askFor('Yes', 'approval_request_decide', { artifactId, decision: 'approve' });
                        await vi.waitFor(() => expect(call.forcedWords()).toEqual([
                            ...wordsBeforeHandBack, tapInstruction, expect.stringContaining('after@example.test'),
                        ]));
                        expect(submissions).toEqual([]);
                        await call.playForcedWords();
                        return;
                    }
                    await vi.waitFor(() => expect(call.forcedWords()).toEqual([
                        ...wordsBeforeHandBack, expect.stringContaining(currentRecipient),
                    ]));
                    expect(call.forcedWords().at(-1)).toContain(t('voiceSurface.approvalAnswerRequired'));
                    expect(feature.browserWork.read()?.review).toMatchObject({ id: artifactId, spoken: false, changed });
                    const changedNotice = t('voicePresence.browserWork.changed');
                    expect(call.forcedWords().at(-1)?.includes(changedNotice)).toBe(changed);
                    expect(submissions).toEqual([]);
                    await call.playForcedWords();
                    await vi.waitFor(() => expect(feature.browserWork.read()?.review?.spoken).toBe(true));
                    expect(await call.askFor('Yes', 'approval_request_decide', { artifactId, decision: 'approve' }))
                        .toMatchObject({ ok: true });
                    expect(submissions).toEqual([currentRecipient]);
                    expect(call.forcedWords().slice(wordsBeforeHandBack.length).filter(words => words.includes(currentRecipient))).toHaveLength(1);
                } finally { unmount(); unpublish(); }
            }, exactSpeech);
        } finally {
            machine.service.dispose();
            page.dispose();
            document.body.innerHTML = '';
        }
    });
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { changeTextTestInstance, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    acknowledgeLocalVoicePendingEnqueue, emitSpeechRecEvent, expoSpeechSpeak, getStorage,
    localVoiceHomeId, localVoicePendingEnqueue, publishLocalVoiceAssistantMessage,
    publishLocalVoiceSubmittedUserMessage, registerLocalVoiceEngineHarnessHooks, setLocalVoiceHttpResponder, speechRecStart,
    speechRecStop, warmLocalVoiceEngineHarnessGraph,
} from '@/voice/local/localVoiceEngine.testHarness';

const restoreLoader = await warmLocalVoiceEngineHarnessGraph();
registerLocalVoiceEngineHarnessHooks();
afterAll(restoreLoader);
afterEach(standardCleanup);

const { VoiceSessionRuntime } = await import('@/voice/session/VoiceSessionRuntime');
const { getVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
const { readLocalConversationVoiceSettings, readLocalDirectVoiceSettings, voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
const { getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
const { setFocusedSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
const { readMountedSessionRealtimeTranscriptConsumerSessionIds } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
const { VoiceGlance } = await import('./VoiceGlance');
const { t } = await import('@/text');
const { sync } = await import('@/sync/sync');
const { resolveResumeFailurePresentation } = await import('@/sync/domains/session/resume/resolveResumeFailurePresentation');

async function renderDirectVoice(spokenReplies: 'automatic' | 'always' | 'off', hasTarget = true) {
    const storage = await getStorage();
    const settings = storage.getState().settings;
    const config = readLocalDirectVoiceSettings(settings.voice);
    const target = { serverId: localVoiceHomeId, sessionId: 's1' };
    storage.__setState({
        ...(hasTarget ? {} : { sessions: {} }),
        settings: { ...settings, voice: voiceSettingsParse({ ...settings.voice, providerId: 'local_direct',
            spokenReplies, executionMachine: { mode: 'fixed', machineId: 'machine-1' },
            providers: { ...settings.voice.providers, local_direct: { schemaVersion: 1, config: {
                ...config, stt: { ...config.stt, provider: 'device' }, tts: { ...config.tts, provider: 'device' },
            } } },
        }) },
    });
    const card = await renderVoiceCard(hasTarget ? target : undefined);
    return { ...card, target };
}

async function renderVoiceCard(target?: { serverId: string; sessionId: string }) {
    speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
    speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));

    let setCardOpen: React.Dispatch<React.SetStateAction<boolean>>;
    function PresentedVoice() {
        const [open, setOpen] = React.useState(true);
        setCardOpen = setOpen;
        return open ? <OpenVoice /> : null;
    }
    function OpenVoice() {
        const model = useVoiceSurfaceModel(target ? { variant: 'session', sessionAddress: target } : { variant: 'sidebar' });
        return model ? <VoiceGlance model={model} presentation="popover" /> : null;
    }
    const view = await renderScreen(<><VoiceSessionRuntime /><PresentedVoice /></>);
    const field = () => view.findAll(node => node.props?.accessibilityLabel === t('voicePresence.typeToVoice') &&
        (node.props.onChangeText || node.props.onComposerChange || node.props.onChange))[0];
    const sendButton = () => view.findAll(node => node.props?.accessibilityLabel === t('common.send') &&
        typeof node.props.onPress === 'function')[0];
    return { view, field, sendButton, controller: getVoiceSessionLifecycleController()!,
        setOpen: (open: boolean) => act(async () => { setCardOpen(open); }) };
}

describe('typing to Direct Voice', () => {
    it('reopens the Voice card with unsent words and keeps sent words cleared', async () => {
        const { view, field, sendButton, setOpen } = await renderDirectVoice('automatic');
        const words = 'Keep this while I check the Session';
        try {
            await act(async () => { changeTextTestInstance(field(), words); });
            expect(field()?.props.textSource.getPrompt()).toBe(words);
            await setOpen(false);
            expect(field()).toBeUndefined();
            await setOpen(true);
            expect(field()?.props.textSource.getPrompt()).toBe(words);
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(field()?.props.textSource.getPrompt()).toBe(''));
            await setOpen(false);
            await setOpen(true);
            expect(field()?.props.textSource.getPrompt()).toBe('');
        } finally {
            await view.unmount();
        }
    });

    it('keeps unsent words when a global call creates its conversation and then ends', async () => {
        const storage = await getStorage();
        const settings = storage.getState().settings;
        const voice = settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...settings, voice: voiceSettingsParse({
            ...voice, providerId: 'local_conversation', ui: { ...voice.ui, scopeDefault: 'global' },
            executionMachine: { mode: 'fixed', machineId: 'machine-1' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: {
                ...config, conversationMode: 'agent', stt: { ...config.stt, provider: 'device' },
                tts: { ...config.tts, provider: 'device' },
                agent: { ...config.agent, agentSource: 'agent', agentId: 'claude', prewarmOnConnect: false },
            } } },
        }) } });
        const { view, field, controller } = await renderVoiceCard();
        const beforeCall = 'Keep the words I typed before calling';
        const duringCall = 'Keep the words I typed during the call';
        try {
            await act(async () => { changeTextTestInstance(field(), beforeCall); });
            expect(field()?.props.textSource.getPrompt()).toBe(beforeCall);
            expect(getVoiceSessionPresentedBinding()?.conversationSessionAddress ?? null).toBeNull();
            await act(async () => { await controller.toggle(null); });
            expect(controller.getSnapshot().status).toBe('connected');
            expect(getVoiceSessionPresentedBinding()?.conversationSessionAddress).toBeTruthy();
            expect(field()?.props.textSource.getPrompt()).toBe(beforeCall);
            await act(async () => { changeTextTestInstance(field(), duringCall); });
            await act(async () => { await controller.toggle(null); });
            expect(controller.getSnapshot().canStop).toBe(false);
            expect(field()?.props.textSource.getPrompt()).toBe(duringCall);
        } finally {
            await view.unmount();
        }
    });

    const waitingForHome = (view: Awaited<ReturnType<typeof renderVoiceCard>>['view']) =>
        view.findAll(node => node.props?.text === t('session.pendingMessages.deliveryStatus.waitingForHome')
            && node.props?.testID?.endsWith('-composer-delivery-status'));

    it('clears and reads one turn that the Session received before the acknowledgement was lost', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('always');
        const storage = await getStorage();
        const reply = 'The Session received the message.';
        const words = 'Check the connection';
        let committed: Awaited<ReturnType<typeof publishLocalVoiceSubmittedUserMessage>> | undefined;
        try {
            await act(async () => { await controller.toggle(target); });
            localVoicePendingEnqueue.mockImplementation(async request => {
                if (committed) {
                    expect(request.body.localId).toBe(committed.localId);
                    return Response.json({
                        terminal: true, didWrite: false, requestedAction: request.body.requestedAction, message: committed,
                    });
                }
                committed = await publishLocalVoiceSubmittedUserMessage(request);
                await publishLocalVoiceAssistantMessage({ sessionId: target.sessionId, id: 'lost-ack-reply', text: reply });
                throw new TypeError('Failed to fetch');
            });
            await act(async () => { changeTextTestInstance(field(), words); });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(field()?.props.textSource.getPrompt()).toBe(''));
            await vi.waitFor(() => expect(expoSpeechSpeak).toHaveBeenCalledWith(reply, expect.anything()));
            expect(committed?.localId).toEqual(expect.any(String));
            const outbound = Object.values(storage.getState().sessionMessages[target.sessionId]?.messagesById ?? {})
                .filter(message => message.kind === 'user-text');
            expect(outbound).toEqual([expect.objectContaining({ localId: committed?.localId, text: words })]);
            expect(expoSpeechSpeak.mock.calls.filter(([text]) => text === reply)).toHaveLength(1);
        } finally {
            await view.unmount();
        }
    });

    it('shows that the saved Direct send is waiting for Home until its Session confirms it', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('always');
        const storage = await getStorage();
        const online = storage.getState().machines['machine-1'];
        const words = 'Keep this until the Session has it';
        try {
            await act(async () => { await controller.toggle(target); });
            localVoicePendingEnqueue.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
            await act(async () => { changeTextTestInstance(field(), words); });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(waitingForHome(view)).not.toHaveLength(0));
            const request = localVoicePendingEnqueue.mock.calls[0]?.[0];
            if (!request) throw new Error('Expected the original attempted send');
            expect(field()?.props.textSource.getPrompt()).toBe('');
            await act(async () => {
                storage.__setState({ machines: { ...storage.getState().machines,
                    'machine-1': { ...online, active: false, presenceProtocolVersion: 1 } } });
            });
            expect(waitingForHome(view)).not.toHaveLength(0);
            await act(async () => {
                await publishLocalVoiceSubmittedUserMessage(request);
                await publishLocalVoiceAssistantMessage({ sessionId: target.sessionId, id: 'late-ack-reply', text: 'Received.' });
            });
            await vi.waitFor(() => expect(waitingForHome(view)).toHaveLength(0));
            expect(field()?.props.textSource.getPrompt()).toBe('');
        } finally {
            await view.unmount();
        }
    });

    it('retries the saved Direct send from the card as the same message until the Home takes it', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('always');
        const words = 'Check once';
        const refusal = t('session.pendingMessages.errors.sendFailed');
        const refused = () => view.findAll(node => node.props?.text === refusal
            && node.props?.testID?.endsWith('-composer-refusal'));
        try {
            await act(async () => { await controller.toggle(target); });
            localVoicePendingEnqueue.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
            await act(async () => { changeTextTestInstance(field(), words); });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(waitingForHome(view)).not.toHaveLength(0));
            const first = localVoicePendingEnqueue.mock.calls[0]?.[0].body.localId;
            if (typeof first !== 'string') throw new Error('Expected the original attempted send');
            expect(field()?.props.textSource.getPrompt()).toBe('');

            // Still unreachable: the same line stays. Refused: the line says so and keeps the way on.
            const stillLost = vi.fn(async (): Promise<Response> => { throw new TypeError('Failed to fetch'); });
            localVoicePendingEnqueue.mockImplementation(stillLost);
            await view.pressByTestIdAsync('voice-glance-composer-retry');
            await vi.waitFor(() => expect(stillLost).toHaveBeenCalled());
            expect(waitingForHome(view)).not.toHaveLength(0);
            localVoicePendingEnqueue.mockImplementation(async () => Response.json({ error: 'refused' }, { status: 400 }));
            // The Home holds the message neither waiting nor in the Session, so its refusal is final.
            setLocalVoiceHttpResponder(({ path, method }) => method !== 'GET' ? undefined
                : path === '/v2/sessions/s1/pending' ? Response.json({ pendingVersion: 1, pending: [], discarded: [] })
                : path.startsWith('/v2/sessions/s1/messages/by-local-id/') ? Response.json({ error: 'Message not found' }, { status: 404 })
                : undefined);
            await view.pressByTestIdAsync('voice-glance-composer-retry');
            await vi.waitFor(() => expect(refused()).not.toHaveLength(0));
            expect(waitingForHome(view)).toHaveLength(0);

            setLocalVoiceHttpResponder(null);
            const retry = vi.fn(acknowledgeLocalVoicePendingEnqueue);
            localVoicePendingEnqueue.mockImplementation(async request => retry(request));
            await view.pressByTestIdAsync('voice-glance-composer-retry');
            await vi.waitFor(() => expect(retry).toHaveBeenCalled());
            expect(new Set(localVoicePendingEnqueue.mock.calls.map(([request]) => request.body.localId))).toEqual(new Set([first]));
            await vi.waitFor(() => expect(view.findAll(node => node.props?.testID === 'voice-glance-composer-retry')).toHaveLength(0));
            expect(waitingForHome(view)).toHaveLength(0);
            expect(refused()).toHaveLength(0);
            expect(field()?.props.textSource.getPrompt()).toBe('');
        } finally {
            setLocalVoiceHttpResponder(null);
            await view.unmount();
        }
    });

    it('shows the Session wake refusal even when the Home retained the typed words', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('automatic');
        const errorDetail = { kind: 'launch_error', code: 'no_eligible_member', message: 'Private launch diagnostic',
            connectedAccountPool: { serviceId: 'happier.agent.codex/openai-codex', excluded: [
                { profileId: 'private-profile', reason: 'auth_invalid' },
            ] } };
        const presentation = resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorDetail }, t('session.resumeFailed'));
        if (presentation.kind !== 'alert') throw new Error('Expected the Session pool refusal');
        try {
            await act(async () => { await controller.toggle(target); });
            localVoicePendingEnqueue.mockImplementationOnce(async ({ body }) => Response.json({
                status: 'failed', code: 'resume_failed', localId: body.localId,
                admissionResult: { status: 'accepted', localId: body.localId }, errorDetail,
            }, { status: 409 }));
            await act(async () => { changeTextTestInstance(field(), 'Keep my message for after recovery'); });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(view.findAll(node => node.props?.text === presentation.message
                && node.props?.testID?.endsWith('-composer-refusal')).length).toBeGreaterThan(0));
            expect(field()?.props.textSource.getPrompt()).toBe('');
        } finally {
            await view.unmount();
        }
    });

    it.each(['clears the stale refusal', 'keeps microphone mute'] as const)('Retry %s after the machine returns', async outcome => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('always');
        const storage = await getStorage();
        const online = storage.getState().machines['machine-1'];
        const words = 'Keep this question';
        const offlineMessage = t('settingsProviders.errors.machineOfflineTitle');
        const refusal = () => view.findAll(node => node.props?.text === offlineMessage &&
            node.props?.testID?.endsWith('-composer-refusal'));
        try {
            await act(async () => { await controller.toggle(target); });
            expect(speechRecStart).toHaveBeenCalledTimes(1);
            await act(async () => { await controller.setMuted(target.sessionId, true); });
            expect(controller.getSnapshot().micMuted).toBe(true);
            await act(async () => {
                storage.__setState({ machines: { ...storage.getState().machines,
                    'machine-1': { ...online, active: false, presenceProtocolVersion: 1 } } });
                changeTextTestInstance(field(), words);
            });
            localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({ code: 'session_input_target_update_required' }, { status: 409 }));
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(refusal().length).toBeGreaterThan(0));
            expect(controller.getSnapshot()).toMatchObject({ canStop: false, errorRecoveryAction: 'retry' });

            await act(async () => {
                storage.__setState({ machines: { ...storage.getState().machines, 'machine-1': online } });
                await controller.retry(target.sessionId);
            });
            expect(controller.getSnapshot()).toMatchObject({ status: 'connected' });
            expect(field()?.props.textSource.getPrompt()).toBe(words);
            if (outcome === 'clears the stale refusal') {
                expect(refusal()).toHaveLength(0);
            } else {
                expect(controller.getSnapshot().micMuted).toBe(true);
                expect(speechRecStart).toHaveBeenCalledTimes(1);
                await act(async () => { await controller.stop(target.sessionId); await controller.toggle(target); });
                expect(speechRecStart).toHaveBeenCalledTimes(2);
            }
        } finally {
            await view.unmount();
        }
    });

    it('shows the Session delivery refusal for a question typed while muted', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('automatic');
        const storage = await getStorage();
        const words = 'What changed?';
        const blockedReason = 'provider_unavailable_before_acceptance';
        const message = t('session.pendingMessages.deliveryBlockedReasons.providerUnavailableBeforeAcceptance');
        try {
            await act(async () => { changeTextTestInstance(field(), words); });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(field()?.props.textSource.getPrompt()).toBe(''));
            expect(controller.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
            const body = localVoicePendingEnqueue.mock.calls[0]![0].body;
            expect(body.content).toMatchObject({ t: 'plain', v: { content: { text: words } } });
            const nextDraft = 'What should I check next?';
            await act(async () => { changeTextTestInstance(field(), nextDraft); });
            setLocalVoiceHttpResponder(({ path, method }) => method === 'GET' && path === '/v2/sessions/s1/pending'
                ? Response.json({ pendingVersion: 1, discarded: [], pending: [{
                    localId: body.localId, content: body.content, requestedAction: body.requestedAction,
                    status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: blockedReason,
                    position: 0, createdAt: 1, updatedAt: 2, discardedAt: null, discardedReason: null,
                }] }) : undefined);
            await act(async () => { await sync.fetchPendingMessages(target.sessionId); });
            expect(storage.getState().sessionPending[target.sessionId]?.messages).toEqual(expect.arrayContaining([
                expect.objectContaining({ localId: body.localId, pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: blockedReason }),
            ]));
            expect(view.findAll(node => node.props?.text === message && node.props?.testID?.endsWith('-composer-refusal')).length)
                .toBeGreaterThan(0);
            expect(field()?.props.textSource.getPrompt()).toBe(nextDraft);
            expect(controller.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
        } finally {
            setLocalVoiceHttpResponder(null);
            await view.unmount();
        }
    });

    it('shows the call’s Home failure below a refused Direct send and preserves the draft through Retry', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('always');
        const words = 'Keep this question while Home is unreachable';
        const { projectExternalActionHttpError } = await import('@happier-dev/protocol/actions/externalActionHttpError');
        const { SESSION_MESSAGE_SEND_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { SERVER_UNREACHABLE_ERROR_CODE } = await import('@/sync/runtime/connectivity/transientConnectivityErrors');
        const reasons = () => [...new Set(view.findAll(node => node.props?.testID?.endsWith('-composer-refusal'))
            .map(node => node.props.text).filter(Boolean))];
        try {
            await act(async () => { await controller.toggle(target); });
            await act(async () => { changeTextTestInstance(field(), words); });
            setLocalVoiceHttpResponder(({ path }) => {
                if (path !== `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}/execution-authorization`) return;
                const refusal = projectExternalActionHttpError('target_unavailable', undefined, undefined,
                    undefined, undefined, undefined, {
                        phase: 'session.message.send', errorClass: 'TypeError', httpStatus: null,
                        errorCode: SERVER_UNREACHABLE_ERROR_CODE,
                    });
                return Response.json(refusal.payload, { status: refusal.statusCode });
            });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => {
                expect(controller.getSnapshot()).toMatchObject({ canStop: false, errorRecoveryAction: 'retry' });
                expect(reasons()).toHaveLength(1);
            });
            const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
            const { resolveHomeDisplayLabel } = await import('@/components/settings/server/homeDisplayName');
            const home = resolveHomeDisplayLabel(getServerProfileById(target.serverId), target.serverId, target.serverId);
            const homeFailure = t('sidebarFooter.homeUnreachableTitle', { home });
            expect(view.findAll(node => node.props?.children === homeFailure).length).toBeGreaterThan(0);
            expect(reasons()).toEqual([homeFailure]);
            expect(field()?.props.textSource.getPrompt()).toBe(words);
            setLocalVoiceHttpResponder(null);
            await act(async () => { await controller.retry(target.sessionId); });
            expect(controller.getSnapshot()).toMatchObject({ status: 'connected' });
            expect(field()?.props.textSource.getPrompt()).toBe(words);
            expect(reasons()).toEqual([]);
        } finally {
            setLocalVoiceHttpResponder(null);
            await view.unmount();
        }
    });

    it('names the offline computer under the field when that became known after the refusal', async () => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice('always');
        const storage = await getStorage();
        const refusals = () => view.findAll(node => node.props?.testID?.endsWith('-composer-refusal'))
            .map(node => node.props.text).filter(Boolean);
        try {
            await act(async () => { await controller.toggle(target); });
            await act(async () => { changeTextTestInstance(field(), 'Keep this question'); });
            localVoicePendingEnqueue.mockResolvedValueOnce(Response.json({ code: 'session_input_target_update_required' }, { status: 409 }));
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(refusals().length).toBeGreaterThan(0));
            expect(refusals()).not.toContain(t('settingsProviders.errors.machineOfflineTitle'));
            await act(async () => {
                storage.__setState({ machines: { ...storage.getState().machines,
                    'machine-1': { ...storage.getState().machines['machine-1'], active: false, presenceProtocolVersion: 1 } } });
            });
            expect(new Set(refusals())).toEqual(new Set([t('settingsProviders.errors.machineOfflineTitle')]));
        } finally {
            await view.unmount();
        }
    });

    it.each(['automatic', 'always'] as const)('sends one ordinary Session turn with Spoken replies %s', async spokenReplies => {
        const { view, target, field, sendButton, controller } = await renderDirectVoice(spokenReplies);
        const duringCall = spokenReplies === 'always';
        const words = 'Explain the change';
        const reply = 'The change is ready.';
        try {
            if (duringCall) {
                await act(async () => { await controller.toggle(target); });
                expect(speechRecStart).toHaveBeenCalledTimes(1);
            }
            localVoicePendingEnqueue.mockImplementationOnce(async request => {
                await publishLocalVoiceSubmittedUserMessage(request);
                return acknowledgeLocalVoicePendingEnqueue(request);
            });
            await act(async () => { changeTextTestInstance(field(), words); });
            expect(sendButton()?.props.accessibilityState?.disabled).toBe(false);
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1));
            expect(localVoicePendingEnqueue.mock.calls[0]?.[0]).toMatchObject({
                sessionId: target.sessionId,
                body: { content: { t: 'plain', v: { content: { text: words } } } },
            });
            await vi.waitFor(() => expect(field()?.props.textSource.getPrompt()).toBe(''));
            await act(async () => {
                await publishLocalVoiceAssistantMessage({ sessionId: target.sessionId, id: 'typed-reply', text: reply });
            });
            if (duringCall) {
                await vi.waitFor(() => expect(expoSpeechSpeak).toHaveBeenCalledWith(reply, expect.anything()));
            } else {
                expect(controller.getSnapshot()).toMatchObject({ status: 'connected', micMuted: true });
                expect(expoSpeechSpeak).not.toHaveBeenCalled();
                expect(speechRecStart).not.toHaveBeenCalled();
                await act(async () => { await controller.setMuted(target.sessionId, false); });
                expect(speechRecStart).toHaveBeenCalledTimes(1);
            }
            expect(localVoicePendingEnqueue).toHaveBeenCalledTimes(1);
        } finally {
            await view.unmount();
        }
    });

    it.each(['automatic', 'off'] as const)('shows submitted Direct turns in the expanded Glance with Spoken replies %s', async spokenReplies => {
        const { view, target, field, sendButton, setOpen } = await renderDirectVoice(spokenReplies);
        const storage = await getStorage();
        const words = 'Describe the latest edit';
        const reply = 'The edit updates the report.';
        try {
            localVoicePendingEnqueue.mockImplementationOnce(async request => {
                await publishLocalVoiceSubmittedUserMessage(request);
                return acknowledgeLocalVoicePendingEnqueue(request);
            });
            await act(async () => { changeTextTestInstance(field(), words); });
            await act(async () => { sendButton()?.props.onPress(); });
            await vi.waitFor(() => expect(field()?.props.textSource.getPrompt()).toBe(''));
            expect(getVoiceSessionPresentedBinding()).toBeNull();
            await vi.waitFor(() => expect(view.getTextContent()).toContain(`${t('voicePresence.you')} · ${words}`));
            expect(readMountedSessionRealtimeTranscriptConsumerSessionIds(target.serverId)).toContain(target.sessionId);

            await act(async () => {
                await publishLocalVoiceAssistantMessage({ sessionId: target.sessionId, id: 'glance-direct-reply', text: reply });
            });
            await vi.waitFor(() => expect(view.getTextContent()).toContain(reply));
            const otherHome = 'different-direct-home';
            await act(async () => { setFocusedSessionId(target.sessionId, otherHome); });
            expect(view.getTextContent()).toContain(reply);
            expect(readMountedSessionRealtimeTranscriptConsumerSessionIds(otherHome)).not.toContain(target.sessionId);
            const storedSession = storage.getState().sessions[target.sessionId];
            await act(async () => { storage.getState().applySessions([{ ...storedSession, serverId: otherHome }]); });
            expect(view.getTextContent()).not.toContain(reply);
            await act(async () => { storage.getState().applySessions([storedSession]); });
            expect(view.getTextContent()).toContain(reply);
            await act(async () => {
                await createFrontDoorUiActionExecutor()('ui.voice_global.transcript.set_visible', { visible: false });
            });
            expect(view.getTextContent()).not.toContain(reply);
            if (spokenReplies === 'off') {
                expect(readMountedSessionRealtimeTranscriptConsumerSessionIds(target.serverId)).not.toContain(target.sessionId);
            }
            await view.pressByTestIdAsync('voice-glance-show-transcript');
            await vi.waitFor(() => expect(view.getTextContent()).toContain(reply));
            await setOpen(false);
            expect(view.getTextContent()).not.toContain(reply);
            await setOpen(true);
            expect(view.getTextContent()).toContain(reply);
        } finally {
            await view.unmount();
            setFocusedSessionId(null);
        }
    });

    it('shows the spoken Start refusal when no Session can be targeted', async () => {
        const { view, sendButton } = await renderDirectVoice('automatic', false);
        try {
            expect(sendButton()?.props.accessibilityState?.disabled ?? true).toBe(true);
            expect(view.findAll(node => node.props?.children === t('commandPalette.commands.sessionRequiredBody')).length).toBeGreaterThan(0);
            expect(localVoicePendingEnqueue).not.toHaveBeenCalled();
        } finally {
            await view.unmount();
        }
    });
});

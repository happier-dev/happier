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
const { readLocalDirectVoiceSettings, voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
const { VoiceGlance } = await import('./VoiceGlance');
const { t } = await import('@/text');
const { sync } = await import('@/sync/sync');

async function renderDirectVoice(spokenReplies: 'automatic' | 'always', hasTarget = true) {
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
    speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
    speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));

    function PresentedVoice() {
        const model = useVoiceSurfaceModel(hasTarget ? { variant: 'session', sessionAddress: target } : { variant: 'sidebar' });
        return model && <VoiceGlance model={model} presentation="popover" />;
    }
    const view = await renderScreen(<><VoiceSessionRuntime /><PresentedVoice /></>);
    const field = () => view.findAll(node => node.props?.accessibilityLabel === t('voicePresence.typeToVoice') &&
        (node.props.onChangeText || node.props.onComposerChange || node.props.onChange))[0];
    const sendButton = () => view.findAll(node => node.props?.accessibilityLabel === t('common.send') &&
        typeof node.props.onPress === 'function')[0];
    return { view, target, field, sendButton, controller: getVoiceSessionLifecycleController()! };
}

describe('typing to Direct Voice', () => {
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

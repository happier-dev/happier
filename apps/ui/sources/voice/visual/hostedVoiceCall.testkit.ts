import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, vi } from 'vitest';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '@/dev/testkit/harness/voiceWebRtcHarness';
import { XaiVoiceWebSocket } from '@/dev/testkit/harness/xaiVoiceRuntime';
import type { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import * as realtimeMicSession from '@/voice/runtime/mic/createRealtimeMicSession';
import { VoiceSessionRuntime } from '@/voice/session/VoiceSessionRuntime';
import { getVoiceSessionLifecycleController, setVoiceSessionLifecycleController } from '@/voice/session/voiceSessionLifecycleControllerStore';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { getVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

class HostedVoiceSocket extends XaiVoiceWebSocket {
    private announcedSession = false;
    protected supportsExactSpeech = true;

    override send(frame: string) {
        super.send(frame);
        const event = JSON.parse(frame);
        if (event.type === 'conversation.item.create' && typeof event.event_id === 'string'
            && event.item?.type === 'message' && event.item.role === 'user'
            && event.item.content?.some((part: { type: string }) => part.type === 'input_image')) {
            this.emit('message', { data: JSON.stringify({ type: 'conversation.item.created', client_event_id: event.event_id }) });
        }
        if (this.announcedSession || event.type !== 'session.update') return;
        this.announcedSession = true;
        this.emit('message', { data: JSON.stringify({
            type: 'session.created', event_id: 'accepted', session: { id: 'sess_hosted', happier_image_tool_results: true, happier_exact_speech: this.supportsExactSpeech },
        }) });
    }
}

export async function openHostedVoiceCall(
    environment: Awaited<ReturnType<typeof createOpenAiVoiceRuntimeEnvironment>>,
    exactSpeech = true,
    socketType?: typeof XaiVoiceWebSocket,
    target?: import('@/sync/domains/session/sessionAddress').SessionAddress,
) {
    const speaker = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => speaker as unknown as AudioContext });
    const capture = vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
    vi.stubGlobal('WebSocket', socketType ?? class extends HostedVoiceSocket {
        protected override supportsExactSpeech = exactSpeech;
    });
    XaiVoiceWebSocket.instances.length = 0;
    const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
    await environment.configureVoice({ ...acceptHostedVoiceProcessing(voice), providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
        welcome: { ...voice.welcome, enabled: false } });
    const screen = await renderScreen(React.createElement(VoiceSessionRuntime));
    const lifecycle = getVoiceSessionLifecycleController();
    if (!lifecycle) throw new Error('Expected the mounted Voice lifecycle');
    await act(async () => { await lifecycle.toggle(target ?? null); });
    const snapshot = getVoiceSessionSnapshot();
    expect(snapshot.status, snapshot.errorProviderMessage ?? snapshot.errorMessage ?? snapshot.errorCode).toBe('connected');
    expect(snapshot.adapterId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    let socket = XaiVoiceWebSocket.instances.at(-1)!;
    let eventId = 0;
    const emit = (event: Readonly<Record<string, unknown>>) => XaiVoiceWebSocket.instances.at(-1)!.emit('message', {
        data: JSON.stringify({ event_id: `event_${eventId += 1}`, ...event }),
    });
    const sent = (): Array<Record<string, any>> => XaiVoiceWebSocket.instances.flatMap(connection => connection.sent.map(frame => JSON.parse(frame)));
    const replyRequests = () => sent().filter(event => event.type === 'response.create').length;
    const beginReply = (id: string, itemId?: string) => {
        emit({ type: 'response.created', response: { id, status: 'in_progress' } });
        if (itemId) emit({ type: 'response.output_item.added', response_id: id, output_index: 0,
            item: { type: 'message', id: itemId, role: 'assistant' } });
    };
    const personSays = (words: string) => {
        const id = `asked_${eventId}`;
        emit({ type: 'input_audio_buffer.speech_started', item_id: id });
        emit({ type: 'input_audio_buffer.speech_stopped', item_id: id });
        emit({ type: 'input_audio_buffer.committed', item_id: id });
        emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: words });
        return id;
    };
    return {
        speaker, emit, sent, personSays,
        async reconnect() {
            const previous = socket;
            previous.emit('close', { code: 1006, reason: '' });
            await vi.waitFor(() => {
                expect(XaiVoiceWebSocket.instances.at(-1)).not.toBe(previous);
                expect(getVoiceSessionSnapshot().status).toBe('connected');
            });
            socket = XaiVoiceWebSocket.instances.at(-1)!;
        },
        spokenTexts: () => sent().filter(event => event.type === 'conversation.item.create' && event.item?.role === 'user')
            .flatMap(event => event.item.content.map((part: { text?: string }) => part.text)),
        replyRequests,
        forcedWords: () => sent().filter(event => event.item?.type === 'force_message').map(event => String(event.item.content[0].text)),
        async playForcedWords() {
            const item = sent().filter(event => event.item?.type === 'force_message').at(-1)!.item;
            const id = `spoken_${item.id}`;
            const first = speaker.sources.length;
            beginReply(id, item.id);
            emit({ type: 'response.output_audio.delta', response_id: id, item_id: item.id,
                delta: Buffer.from(new Int16Array(24_000).fill(8_000).buffer).toString('base64') });
            emit({ type: 'response.output_audio_transcript.done', response_id: id, item_id: item.id, transcript: item.content[0].text });
            emit({ type: 'response.done', response: { id, status: 'completed', output: [] } });
            await vi.waitFor(() => expect(speaker.sources.length).toBeGreaterThan(first));
            for (const source of speaker.sources.slice(first)) source.onended?.();
            await settleHostedVoiceEvents();
        },
        beginReply,
        playReply(id: string) {
            emit({ type: 'response.output_audio.delta', response_id: id, item_id: `${id}_item`,
                delta: Buffer.from(new Int16Array(24_000).fill(8_000).buffer).toString('base64') });
        },
        endReply(id: string, output: readonly unknown[] = []) {
            emit({ type: 'response.done', response: { id, status: 'completed', output } });
        },
        /** The person asks for something, and Voice answers with one tool call. */
        async askFor(words: string, name: string, args: unknown): Promise<Record<string, any>> {
            const replies = replyRequests();
            const id = personSays(words);
            const call_id = `${id}_call`;
            await vi.waitFor(() => expect(replyRequests()).toBe(replies + 1));
            emit({ type: 'response.created', response: { id, status: 'in_progress' } });
            emit({ type: 'response.done', response: { id, status: 'completed',
                output: [{ type: 'function_call', call_id, name, arguments: JSON.stringify(args) }] } });
            const output = () => sent().find(event => event.item?.call_id === call_id)?.item.output;
            await vi.waitFor(() => expect(output(), `tool result for "${words}" (${id})`).toBeDefined());
            return JSON.parse(output());
        },
        async close() {
            for (const source of speaker.sources) source.onended?.();
            await screen.unmount();
            await lifecycle.dispose();
            setVoiceSessionLifecycleController(null);
            capture.mockRestore();
            browser.restore();
            vi.unstubAllGlobals();
        },
    };
}

/** Every already queued provider event has been handled once a later one has. */
export async function settleHostedVoiceEvents() {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
}

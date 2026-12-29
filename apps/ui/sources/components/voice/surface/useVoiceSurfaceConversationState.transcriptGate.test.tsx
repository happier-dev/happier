import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';

import { createSessionFixture, createSessionMessagesFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storage';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import type { VoiceAdapterController } from '@/voice/session/types';
import { useVoiceSurfaceConversationState, useVoiceSurfaceLatestTranscriptText } from './useVoiceSurfaceConversationState';
import { readVoiceSetupTryTurn } from '@/voice/settings/setup/voiceSetupFacts';
import { beginCanonicalVoiceTranscriptAttempt, deriveCanonicalVoiceTranscriptEntryId,
    projectCanonicalVoiceTranscriptEvent, releaseCanonicalVoiceTranscriptConversation } from '@/voice/transcript/voiceConversationTranscript';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';

const PROVIDER_ID = 'happier.voice.elevenlabs/realtime-elevenlabs';
const CONVERSATION_ID = 'carrier-s1';
const initialStorageState = getStorage().getState();
const initialBindingState = voiceSessionBindingStore.getState();

function messages(...texts: string[]) {
    const entries = texts.map((text, index): UserTextMessage => ({
        kind: 'user-text', id: `m${index + 1}`, localId: null, createdAt: index + 1, text,
    }));
    return createSessionMessagesFixture({
        messageIdsOldestFirst: entries.map((entry) => entry.id),
        messagesById: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
    });
}

function bindConversation(adapterId = PROVIDER_ID): void {
    voiceSessionBindingStore.getState().bind({
        adapterId,
        controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        conversationSessionId: CONVERSATION_ID,
        conversationSessionAddress: { serverId: 'server-active', sessionId: CONVERSATION_ID },
        transcriptMode: 'synthetic',
        targetSessionAddress: { serverId: 'server-active', sessionId: 's1' },
        updatedAt: 1,
    });
}

beforeEach(() => {
    getStorage().setState(initialStorageState, true);
    voiceSessionBindingStore.setState(initialBindingState, true);
    registerVoiceAdapters([]);
    getStorage().setState({
        sessions: { [CONVERSATION_ID]: createSessionFixture({ id: CONVERSATION_ID, serverId: 'server-active' }) },
        sessionMessages: { [CONVERSATION_ID]: messages('hello') },
    });
    bindConversation();
});

afterEach(() => {
    standardCleanup();
    registerVoiceAdapters([]);
    getStorage().setState(initialStorageState, true);
    voiceSessionBindingStore.setState(initialBindingState, true);
});

function surface(transcriptEnabled: boolean, activeControlSessionId: string | null = VOICE_AGENT_GLOBAL_SESSION_ID, providerId = PROVIDER_ID) {
    return useVoiceSurfaceConversationState({
        providerId, activeControlSessionId, surfaceSessionId: null, transcriptEnabled, voiceSettings: {},
    });
}

describe('useVoiceSurfaceConversationState transcript gating (L10.T4)', () => {
    it('keeps the latest 50 visible rows in owner event order', async () => {
        getStorage().setState({ sessionMessages: { [CONVERSATION_ID]: messages(...Array.from({ length: 51 }, (_, index) => `turn-${index + 1}`)) } });
        const hook = await renderHook(() => surface(true));
        expect(hook.getCurrent().transcriptEntries).toHaveLength(51);
        expect(hook.getCurrent().visibleTranscriptEntries.map((entry) => entry.id)).toEqual(
            Array.from({ length: 50 }, (_, index) => `m${index + 2}`),
        );
    });

    it('projects only the compact text while retaining the unbounded setup turn', async () => {
        let textReads = 0;
        const entries = Array.from({ length: 500 }, (_, index): UserTextMessage | AgentTextMessage => ({
            kind: index === 0 ? 'user-text' : 'agent-text', id: `cost-${index}`, localId: null,
            createdAt: index + 1,
            get text() { textReads += 1; return index === 0 ? 'First spoken input' : `Reply ${index}`; },
        }));
        const slice = createSessionMessagesFixture({
            messageIdsOldestFirst: entries.map(entry => entry.id),
            messagesById: Object.fromEntries(entries.map(entry => [entry.id, entry])),
        });
        getStorage().setState({ sessionMessages: { [CONVERSATION_ID]: slice } });
        textReads = 0;
        const params = { providerId: PROVIDER_ID, activeControlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            surfaceSessionId: null, transcriptEnabled: true, voiceSettings: {} };
        const compact = await renderHook(() => useVoiceSurfaceLatestTranscriptText(params));
        expect(compact.getCurrent()).toBe('Reply 499');
        // The text owner reads a projected row twice (type check + normalization).
        expect(textReads).toBe(2);
        await compact.unmount();
        textReads = 0;
        const detail = await renderHook(() => useVoiceSurfaceConversationState(params));
        expect(detail.getCurrent().visibleTranscriptEntries).toHaveLength(50);
        expect(textReads).toBe(1000);
        expect(detail.getCurrent().transcriptEntries).toHaveLength(500);
        expect(readVoiceSetupTryTurn({ messages: [], pending: [], since: null,
            transcriptEntries: detail.getCurrent().transcriptEntries })).toEqual({ said: 'First spoken input', reply: 'Reply 499' });
    });

    it('does not project transcript entries when the activity feed is disabled', async () => {
        // A disabled feed must never read message contents; the binding remains
        // navigable independently. This fails if projection happens then is hidden.
        const unreadableSlice = createSessionMessagesFixture();
        Object.defineProperty(unreadableSlice, 'messagesById', {
            get: () => { throw new Error('Disabled transcript read its message contents'); },
        });
        getStorage().setState({ sessionMessages: { [CONVERSATION_ID]: unreadableSlice } });
        const hook = await renderHook(() => surface(false));

        expect(hook.getCurrent().transcriptEntries).toHaveLength(0);
        expect(hook.getCurrent().visibleTranscriptEntries).toHaveLength(0);
        expect(hook.getCurrent().openConversationSessionId).toBe(CONVERSATION_ID);
    });

    it('keeps the persisted timestamp of an older canonical item when selecting the compact latest text', async () => {
        const attempt = beginCanonicalVoiceTranscriptAttempt({ conversationSessionId: CONVERSATION_ID });
        if (!attempt) throw new Error('Expected canonical attempt');
        const anchorId = deriveCanonicalVoiceTranscriptEntryId({ attemptIdentity: attempt.attemptIdentity,
            itemId: 'older', role: 'assistant' });
        projectCanonicalVoiceTranscriptEvent({ conversationSessionId: CONVERSATION_ID, event: {
            v: 1, type: 'voice.transcript.updated', epoch: attempt.epoch, sequence: 1, revision: 1,
            eventId: 'older-partial', itemId: 'older', role: 'assistant', text: 'Older corrected text', provenance: 'live',
        } });
        const original = { kind: 'agent-text' as const, id: anchorId, localId: null, createdAt: 1,
            text: 'Original old text', isThinking: false };
        const latest: UserTextMessage = { kind: 'user-text', id: 'latest', localId: null, createdAt: 2, text: 'Newest persisted' };
        const history = Array.from({ length: 40 }, (_, index): UserTextMessage => ({
            kind: 'user-text', id: `history-${String(index).padStart(3, '0')}`, localId: null, createdAt: 1, text: 'Previous turn',
        }));
        const stored = [...history, original, latest];
        getStorage().setState({ sessionMessages: { [CONVERSATION_ID]: createSessionMessagesFixture({
            messageIdsOldestFirst: stored.map(entry => entry.id),
            messagesById: Object.fromEntries(stored.map(entry => [entry.id, entry])),
        }) } });
        const params = { providerId: PROVIDER_ID, activeControlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            surfaceSessionId: null, transcriptEnabled: true, voiceSettings: {} };
        const hook = await renderHook(() => useVoiceSurfaceLatestTranscriptText(params));
        const compare = String.prototype.localeCompare;
        let historyComparisons = 0;
        const spy = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other) {
            if (this.includes('history-') && other.includes('history-')) historyComparisons += 1;
            return compare.call(this, other);
        });
        try {
            expect(hook.getCurrent()).toBe('Newest persisted');
            await act(async () => {
                projectCanonicalVoiceTranscriptEvent({ conversationSessionId: CONVERSATION_ID, event: {
                    v: 1, type: 'voice.transcript.updated', epoch: attempt.epoch, sequence: 2, revision: 2,
                    eventId: 'older-revised', itemId: 'older', role: 'assistant', text: 'Second correction', provenance: 'live',
                } });
            });
            expect(hook.getCurrent()).toBe('Newest persisted');
            expect(historyComparisons).toBe(0);
            await act(async () => {
                const previous = getStorage().getState().sessionMessages[CONVERSATION_ID]!;
                getStorage().setState({ sessionMessages: { [CONVERSATION_ID]: {
                    ...previous,
                    messagesById: { ...previous.messagesById, [latest.id]: { ...latest, text: 'Edited persisted' } },
                } } });
            });
            expect(hook.getCurrent()).toBe('Edited persisted');
        } finally {
            spy.mockRestore();
            await hook.unmount();
            await releaseCanonicalVoiceTranscriptConversation({ conversationSessionId: CONVERSATION_ID, attemptIdentity: attempt.attemptIdentity });
        }
    });

    it('projects transcript entries when the activity feed is enabled', async () => {
        const hook = await renderHook(() => surface(true));

        expect(hook.getCurrent().transcriptEntries).toEqual([{
            id: 'm1', createdAt: 1, kind: 'user', text: 'hello',
            transcriptState: 'final', announce: false, announcementId: 'voice-persisted:m1',
        }]);
        expect(hook.getCurrent().visibleTranscriptEntries).toMatchObject([{ id: 'm1', text: 'hello' }]);
    });

    it('ignores sessionMessages changes while the feed is disabled (no re-projection)', async () => {
        let renders = 0;
        const delivery = observeStorageSubscriptionDeliveries();
        const hook = await renderHook(({ enabled }) => { renders += 1; return surface(enabled); }, { initialProps: { enabled: false } });
        const before = hook.getCurrent();
        const rendersBeforeWrite = renders;
        delivery.reset();
        await act(async () => {
            getStorage().setState({ sessionMessages: { [CONVERSATION_ID]: messages('hello', 'world') } });
        });

        expect(renders).toBe(rendersBeforeWrite);
        expect(delivery.count).toBe(0);
        expect(hook.getCurrent().transcriptEntries).toBe(before.transcriptEntries);
        expect(hook.getCurrent().transcriptEntries).toHaveLength(0);
        await hook.rerender({ enabled: true });
        expect(hook.getCurrent().transcriptEntries).toHaveLength(2);
        await hook.unmount();
        delivery.restore();
    });

    it('uses a second realtime provider global control scope without host edits', async () => {
        registerVoiceAdapters([createSurfaceAdapter('realtime_second_provider', 'global')]);
        voiceSessionBindingStore.setState(initialBindingState, true);
        bindConversation('realtime_second_provider');
        const hook = await renderHook(() => surface(false, null, 'realtime_second_provider'));

        expect(hook.getCurrent().fallbackOpenConversationControlSessionId).toBe(VOICE_AGENT_GLOBAL_SESSION_ID);
        expect(hook.getCurrent().openConversationSessionId).toBe(CONVERSATION_ID);
    });

    it('does not invent a global control session for a disabled provider', async () => {
        const hook = await renderHook(() => surface(false, null));

        expect(hook.getCurrent().fallbackOpenConversationControlSessionId).toBeNull();
        expect(hook.getCurrent().openConversationSessionId).toBeNull();
    });
});

function createSurfaceAdapter(id: string, controlSessionScope: 'surface' | 'global'): VoiceAdapterController {
    return {
        id, engineKind: 'realtime', start: async () => {}, stop: async () => {}, toggle: async () => {},
        interrupt: async () => {}, setMuted: async () => {}, sendContextUpdate: () => {},
        getSnapshot: () => ({ adapterId: id, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false }),
        resolveSurfaceCapabilities: () => ({
            allowsGlobalStart: controlSessionScope === 'global', controlSessionScope,
            requiresVoiceAgentFeature: false, bargeInEnabled: false,
        }),
    };
}

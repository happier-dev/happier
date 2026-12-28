import { afterEach, describe, expect, it } from 'vitest';
import { createSessionFixture } from '@/dev/testkit';

const fixtureMetadata = (() => {
    const metadata = createSessionFixture().metadata;
    if (!metadata) throw new Error('Canonical Session fixture metadata missing');
    return metadata;
})();

import { getStorage } from '@/sync/domains/state/storage';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { writeVoiceConversationBindingMetadata } from './voiceConversationBindingMetadata';
import {
    bindVoiceRuntimeAttemptBinding,
    createVoiceRuntimeAttemptBindingOwner,
    createVoiceSessionBindingStore,
    unbindVoiceRuntimeAttemptBindingIfOwned,
    voiceSessionBindingStore,
} from './voiceConversationBindingStore';
import { resolveVoiceSessionComposerRouting } from './voiceSessionComposerRouting';

const initialStorageState = getStorage().getState();

function setCurrentConversationSession(conversationSessionId: string, metadata: unknown = {}): void {
    getStorage().setState((state) => ({
        ...state,
        sessions: {
            ...state.sessions,
            [conversationSessionId]: createSessionFixture({
                id: conversationSessionId,
                serverId: 'server-a',
                metadata: { ...fixtureMetadata,
                    ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}) },
            }),
        },
    }));
}

describe('resolveVoiceSessionComposerRouting', () => {
    afterEach(() => {
        voiceSessionBindingStore.getState().unbind('coding-session');
        voiceSessionBindingStore.getState().unbind('conversation-a');
        voiceSessionBindingStore.getState().unbind('conversation-b');
        resetVoiceSessionStoreForTests();
        getStorage().setState(initialStorageState, true);
    });

    it('returns a synthetic binding route for hidden voice conversation sessions backed by adapter text', () => {
        const store = createVoiceSessionBindingStore();
        setCurrentConversationSession('carrier-s1');
        store.getState().bind({
            adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
            controlSessionId: 'voice-global',
            conversationSessionId: 'carrier-s1',
            conversationSessionAddress: { serverId: 'server-a', sessionId: 'carrier-s1' },
            transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: 'server-a', sessionId: 's1' },
            updatedAt: 123,
        });

        expect(resolveVoiceSessionComposerRouting({ conversationSessionId: 'carrier-s1', store })).toEqual({
            kind: 'adapter_text',
            binding: {
                adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
                controlSessionId: 'voice-global',
                conversationSessionId: 'carrier-s1',
                conversationSessionAddress: { serverId: 'server-a', sessionId: 'carrier-s1' },
                transcriptMode: 'synthetic',
                targetSessionAddress: { serverId: 'server-a', sessionId: 's1' },
                updatedAt: 123,
            },
        });
    });

    it('routes native hidden voice sessions through the adapter text path', () => {
        const store = createVoiceSessionBindingStore();
        setCurrentConversationSession('carrier-s1');
        store.getState().bind({
            adapterId: 'local_conversation',
            controlSessionId: 'voice-global',
            conversationSessionId: 'carrier-s1',
            conversationSessionAddress: { serverId: 'server-a', sessionId: 'carrier-s1' },
            transcriptMode: 'native_session',
            targetSessionAddress: null,
            updatedAt: 123,
        });

        expect(resolveVoiceSessionComposerRouting({ conversationSessionId: 'carrier-s1', store })).toEqual({
            kind: 'adapter_text',
            binding: {
                adapterId: 'local_conversation',
                controlSessionId: 'voice-global',
                conversationSessionId: 'carrier-s1',
                conversationSessionAddress: { serverId: 'server-a', sessionId: 'carrier-s1' },
                transcriptMode: 'native_session',
                targetSessionAddress: null,
                updatedAt: 123,
            },
        });
    });

    it('rehydrates routing from persisted voice binding metadata when runtime bindings are empty', () => {
        const store = createVoiceSessionBindingStore();
        const sessionMetadata = writeVoiceConversationBindingMetadata(
            { systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
            {
                adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
                controlSessionId: 'voice-global',
                conversationSessionId: 'carrier-s1',
                conversationSessionAddress: { serverId: 'server-a', sessionId: 'carrier-s1' },
                transcriptMode: 'synthetic',
                targetSessionAddress: { serverId: 'server-a', sessionId: 's1' },
                updatedAt: 123,
            },
        );
        setCurrentConversationSession('carrier-s1', sessionMetadata);

        expect(
            resolveVoiceSessionComposerRouting({
                conversationSessionId: 'carrier-s1',
                store,
                sessionMetadata,
            }),
        ).toEqual({
            kind: 'adapter_text',
            binding: {
                adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs',
                controlSessionId: 'voice-global',
                conversationSessionId: 'carrier-s1',
                conversationSessionAddress: { serverId: 'server-a', sessionId: 'carrier-s1' },
                transcriptMode: 'synthetic',
                targetSessionAddress: { serverId: 'server-a', sessionId: 's1' },
                updatedAt: 123,
            },
        });
        const original = resolveVoiceSessionComposerRouting({ conversationSessionId: 'carrier-s1' });
        if (!original) throw new Error('Expected persisted Voice composer routing');
        const newTarget = { serverId: 'server-a', sessionId: 's2' };
        const changedMetadata = writeVoiceConversationBindingMetadata(sessionMetadata, {
            ...original.binding,
            targetSessionAddress: newTarget,
            updatedAt: 124,
        });
        setCurrentConversationSession('carrier-s1', changedMetadata);
        expect(resolveVoiceSessionComposerRouting({ conversationSessionId: 'carrier-s1' })?.binding.targetSessionAddress)
            .toEqual(newTarget);
    });

    it('returns null for ordinary sessions', () => {
        const store = createVoiceSessionBindingStore();
        expect(resolveVoiceSessionComposerRouting({ conversationSessionId: 's1', store })).toBeNull();
    });

    it('returns to ordinary composer routing after the live call ends with unchanged Session metadata', () => {
        const conversationSessionId = 'coding-session';
        setCurrentConversationSession(conversationSessionId);
        const sessionMetadata = getStorage().getState().sessions[conversationSessionId]?.metadata;
        const owner = createVoiceRuntimeAttemptBindingOwner();
        bindVoiceRuntimeAttemptBinding({ owner, binding: {
            adapterId: 'realtime',
            controlSessionId: conversationSessionId,
            conversationSessionId,
            conversationSessionAddress: { serverId: 'server-a', sessionId: conversationSessionId },
            lifetime: 'runtime_attempt',
            transcriptMode: 'synthetic',
            targetSessionAddress: null,
            updatedAt: 1,
        } });
        expect(resolveVoiceSessionComposerRouting({ conversationSessionId, sessionMetadata })?.kind).toBe('adapter_text');

        expect(unbindVoiceRuntimeAttemptBindingIfOwned({ conversationSessionId, owner })).toBe(true);

        expect(resolveVoiceSessionComposerRouting({ conversationSessionId, sessionMetadata })).toBeNull();
    });

    it('keeps the previous composer out of the new Voice conversation while its Session data remains unchanged', () => {
        const controlSessionId = VOICE_AGENT_GLOBAL_SESSION_ID;
        const bindingA = {
            adapterId: 'local_conversation',
            controlSessionId,
            conversationSessionId: 'conversation-a',
            conversationSessionAddress: { serverId: 'server-a', sessionId: 'conversation-a' },
            transcriptMode: 'native_session',
            targetSessionAddress: null,
            updatedAt: 1,
        } as const;
        const sessionMetadata = writeVoiceConversationBindingMetadata(
            { systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
            bindingA,
        );
        setCurrentConversationSession('conversation-a', sessionMetadata);
        const sessionA = getStorage().getState().sessions['conversation-a'];
        const routeA = { conversationSessionId: 'conversation-a', sessionMetadata: sessionA?.metadata };
        const ownerA = createVoiceRuntimeAttemptBindingOwner();
        bindVoiceRuntimeAttemptBinding({ owner: ownerA, binding: bindingA });
        const connected = { adapterId: bindingA.adapterId, sessionId: controlSessionId,
            status: 'connected', mode: 'listening', canStop: true } as const;
        setVoiceSessionSnapshot(connected);
        expect(resolveVoiceSessionComposerRouting(routeA)?.binding.conversationSessionId).toBe('conversation-a');

        expect(unbindVoiceRuntimeAttemptBindingIfOwned({ conversationSessionId: 'conversation-a', owner: ownerA })).toBe(true);
        setVoiceSessionSnapshot({ ...connected, status: 'disconnected', mode: 'idle', canStop: false });
        setCurrentConversationSession('conversation-b');
        bindVoiceRuntimeAttemptBinding({ owner: createVoiceRuntimeAttemptBindingOwner(), binding: {
            ...bindingA,
            conversationSessionId: 'conversation-b',
            conversationSessionAddress: { serverId: 'server-a', sessionId: 'conversation-b' },
            updatedAt: 2,
        } });
        setVoiceSessionSnapshot(connected);

        expect(getStorage().getState().sessions['conversation-a']).toBe(sessionA);
        expect(resolveVoiceSessionComposerRouting(routeA)).toBeNull();
        expect(resolveVoiceSessionComposerRouting({ conversationSessionId: 'conversation-b' })?.binding.conversationSessionId)
            .toBe('conversation-b');
    });
});

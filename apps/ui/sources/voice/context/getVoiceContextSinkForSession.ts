import { storage } from '@/sync/domains/state/storage';
import { getVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import {
    getVoiceAdapterRegistry,
    resolveVoiceAdapterContextChannel,
} from '@/voice/session/voiceAdapterRegistry';
import type { VoiceContextSink } from './VoiceContextSink';
import { resolveVoiceProviderIdFromSettings } from '@/voice/settings/resolveVoiceProviderId';

type ContextDelivery = 'explicit_or_ui' | 'automatic_session_update';

function createProjectedContextSink(adapterId: string, voiceSettings: unknown, delivery: ContextDelivery): VoiceContextSink | null {
    const channel = resolveVoiceAdapterContextChannel(adapterId, voiceSettings);
    if (!channel || (delivery === 'automatic_session_update' && channel.canReceiveAutomaticSessionUpdates?.() === false)) return null;
    return {
        hostAuthoredContext: channel.hostAuthoredContext,
        sendContextualUpdate: (_sessionId, update, contextClass) => channel.sendContextualUpdate(update, contextClass),
        sendTextMessage: (_sessionId, text, context, admit, continuesPersonTurn) => channel.sendTextMessage(text, context, admit, continuesPersonTurn),
        ...(channel.announceAssistantText
            ? { announceAssistantText: (_sessionId: string, text: string, admit?: () => boolean) => channel.announceAssistantText?.(text, admit) }
            : {}),
    };
}

function resolveActiveOwnerAdapterId(): string | null {
    const snapshot = getVoiceSessionSnapshot();
    if (snapshot.status !== 'connected' && snapshot.status !== 'connecting') {
        return null;
    }
    return snapshot.adapterId;
}

export function getVoiceContextSinkForSession(_sessionId: string, delivery: ContextDelivery = 'explicit_or_ui'): VoiceContextSink | null {
    // The settings owner already normalized this state at ingress.
    const voiceSettings = storage.getState().settings.voice;
    const activeOwnerAdapterId = resolveActiveOwnerAdapterId();
    if (activeOwnerAdapterId) {
        return createProjectedContextSink(activeOwnerAdapterId, voiceSettings, delivery);
    }

    const providerId = resolveVoiceProviderIdFromSettings(voiceSettings);
    if (!providerId) return null;
    // Local agent context can remain active through its canonical binding even
    // while the surface snapshot is disconnected. Realtime channels, however,
    // must never revive a stale SDK/session object from selected settings alone.
    const selectedAdapter = getVoiceAdapterRegistry().get(providerId);
    return selectedAdapter?.engineKind === 'local'
        ? createProjectedContextSink(providerId, voiceSettings, delivery)
        : null;
}

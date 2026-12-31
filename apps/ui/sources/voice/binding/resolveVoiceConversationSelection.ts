import { readLocalConversationVoiceSettings, voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { createUiSessionSpawnUserAttemptId } from '@/sync/domains/session/spawn/spawnSessionNonce';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveDisplayMachineIdForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { fetchSessionListQueryPageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { readVoiceConversationHistory } from '@/voice/history/voiceConversationHistory';
import { matchesVoiceConversationScope } from '@/voice/persistence/voiceConversationScopeMetadata';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { resolveVoiceExecutionMachineSelectionFromState } from '@/voice/settings/executionMachine';
import type { VoiceConversationSelection } from './voiceConversationBindingTypes';

function readLastVoiceConversation(machineId?: string, runningOnly?: boolean) {
    const scope = getActiveServerAccountScope();
    if (!scope) return null;
    const state = storage.getState();
    return readVoiceConversationHistory(state, { serverId: scope.serverId, nativeCarrierOnly: true, runningOnly })
        .conversations.find(conversation => conversation.canContinue !== false
            && (machineId === undefined
                // A row that was never on screen names its Machine only in its opened owner display.
                || (readVoiceSessionOwnerMetadataFromState(state, conversation.address)?.machineId
                    ?? resolveDisplayMachineIdForSessionFromState({ state, ...conversation.address })) === machineId)) ?? null;
}

/** Passive Global readers can display stopped conversations from the Account Session list. */
export function readLastVoiceConversationAddress(machineId?: string): SessionAddress | null {
    return readLastVoiceConversation(machineId)?.address ?? null;
}

/** The same conversation for a Start, which can come before the list or its Sessions are loaded, as after a page reload. */
async function loadLastVoiceConversationAddress(
    target: string | SessionAddress,
    { runningOnly, signal = new AbortController().signal }: Readonly<{ runningOnly?: boolean; signal?: AbortSignal }>,
): Promise<SessionAddress | null> {
    const scope = getActiveServerAccountScope();
    if (!scope) return null;
    if (typeof target !== 'string' && !areServerProfileIdentifiersEquivalent(target.serverId, scope.serverId)) return null;
    // A list row can omit the owner facts needed to decide whether to reuse it.
    const loaded = new Set<string>();
    const readLast = () => {
        if (typeof target === 'string') return readLastVoiceConversation(target, runningOnly);
        const state = storage.getState();
        return readVoiceConversationHistory(state, { serverId: target.serverId, nativeCarrierOnly: true }).conversations.find(conversation => {
            if (conversation.canContinue === false) return false;
            const metadata = readVoiceSessionOwnerMetadataFromState(state, conversation.address);
            return metadata
                ? matchesVoiceConversationScope(metadata, { kind: 'session_root', sessionRootId: target.sessionId })
                : !loaded.has(conversation.address.sessionId);
        }) ?? null;
    };
    let last = readLast();
    if (!last) {
        await fetchSessionListQueryPageForHome(scope.serverId, {
            source: { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true }, membership: 'rowOnly', signal,
        });
        signal.throwIfAborted();
        last = readLast();
    }
    while (last && !loaded.has(last.address.sessionId) && (typeof target === 'string'
        ? last.canContinue === null
        : !readVoiceSessionOwnerMetadataFromState(storage.getState(), last.address))) {
        loaded.add(last.address.sessionId);
        await sync.ensureSessionVisibleForMessageRoute(last.address.sessionId, { serverId: last.address.serverId, hydrateMessages: false });
        signal.throwIfAborted();
        last = readLast();
    }
    return last?.address ?? null;
}

/** One policy owner for ordinary binding and provider-owned Global acquisition. */
export async function resolveVoiceConversationSelection(input: Readonly<{
    settings: Readonly<{ voice?: unknown }>;
    conversationSelection?: VoiceConversationSelection;
    requestedConversationSessionAddress?: SessionAddress | null;
    requestedSessionRootAddress?: SessionAddress | null;
    runningHomeConversationOnly?: boolean;
    signal?: AbortSignal;
}>): Promise<VoiceConversationSelection> {
    if (input.conversationSelection) return input.conversationSelection;
    if (input.requestedConversationSessionAddress) {
        return { kind: 'continue', conversationSessionAddress: input.requestedConversationSessionAddress };
    }
    if (readLocalConversationVoiceSettings(voiceSettingsParse(input.settings.voice)).agent.rootSessionPolicy === 'continue') {
        // Implicit continuation consumes the same Machine as readiness and new
        // Home creation. An explicitly chosen conversation above keeps its owner.
        const executionMachine = input.requestedSessionRootAddress ? null : resolveVoiceExecutionMachineSelectionFromState({
            ...storage.getState(), settings: input.settings,
        });
        const target = input.requestedSessionRootAddress ?? (executionMachine?.kind === 'none' ? null : executionMachine?.machineId);
        const address = target ? await loadLastVoiceConversationAddress(target, {
            runningOnly: input.runningHomeConversationOnly, signal: input.signal,
        }) : null;
        if (address) return { kind: 'continue', conversationSessionAddress: address };
    }
    return { kind: 'new', creationKey: createUiSessionSpawnUserAttemptId() };
}

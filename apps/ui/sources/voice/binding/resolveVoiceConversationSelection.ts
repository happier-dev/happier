import { readLocalConversationVoiceSettings, voiceSettingsParse, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { createUiSessionSpawnUserAttemptId } from '@/sync/domains/session/spawn/spawnSessionNonce';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveDisplayMachineIdForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { fetchSessionListQueryPageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { readVoiceConversationHistory } from '@/voice/history/voiceConversationHistory';
import {
    readVoiceConversationMemory, shouldRememberVoiceConversation, voiceConversationMemoryKey,
    type VoiceConversationMemorySnapshot,
} from '@/voice/persistence/voiceTranscriptMemory';
import { matchesVoiceConversationScope } from '@/voice/persistence/voiceConversationScopeMetadata';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { resolveVoiceExecutionMachineSelectionFromState } from '@/voice/settings/executionMachine';
import type { ResolvedVoiceConversationSelection, VoiceConversationSelection } from './voiceConversationBindingTypes';

function matchesConversationMachine(state: ReturnType<typeof storage.getState>, address: SessionAddress, machineId: string) {
    // A row that was never on screen names its Machine only in its opened owner display.
    return (readVoiceSessionOwnerMetadataFromState(state, address)?.machineId
        ?? resolveDisplayMachineIdForSessionFromState({ state, ...address })) === machineId;
}

/** Passive Global readers can display stopped conversations from the Account Session list. */
export function readLastVoiceConversationAddress(machineId?: string): SessionAddress | null {
    const scope = getActiveServerAccountScope();
    if (!scope) return null;
    const state = storage.getState();
    return readVoiceConversationHistory(state, { serverId: scope.serverId, nativeCarrierOnly: true })
        .conversations.find(conversation => conversation.canContinue !== false
            && (machineId === undefined || matchesConversationMachine(state, conversation.address, machineId)))?.address ?? null;
}

/** Select from the current Home, including when its ordinary rows have not yet loaded. */
async function loadLastVoiceConversation(
    target: string | SessionAddress,
    { runningOnly, remember, signal = new AbortController().signal }: Readonly<{
        runningOnly?: boolean; remember: boolean; signal?: AbortSignal;
    }>,
): Promise<Readonly<{ address?: SessionAddress; memorySnapshot?: VoiceConversationMemorySnapshot }>> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) return {};
    const { serverId } = lifetime.scope;
    if (typeof target !== 'string' && !areServerProfileIdentifiersEquivalent(target.serverId, serverId)) return {};
    // A list row can omit the owner facts needed to decide whether to reuse it.
    const hydration = new Map<string, boolean>();
    const readLast = (rememberedId?: string) => {
        const state = storage.getState();
        return readVoiceConversationHistory(state, { serverId, nativeCarrierOnly: true, excludeArchived: true,
            runningOnly: typeof target === 'string' && runningOnly,
            ...(rememberedId ? { sessionIds: new Set([rememberedId]) } : {}),
        }).conversations.find(({ address, canContinue }) => {
            if (hydration.get(address.sessionId) === false || canContinue === false || (rememberedId && canContinue !== true)) return false;
            const metadata = readVoiceSessionOwnerMetadataFromState(state, address);
            if (typeof target === 'string') {
                return matchesConversationMachine(state, address, target)
                    && (!rememberedId || matchesVoiceConversationScope(metadata, { kind: 'voice_home' }));
            }
            return metadata
                ? matchesVoiceConversationScope(metadata, { kind: 'session_root', sessionRootId: target.sessionId })
                : !rememberedId && !hydration.has(address.sessionId);
        });
    };
    const hydrate = (sessionId: string) => sync.ensureSessionVisibleForMessageRoute(sessionId, {
        serverId, hydrateMessages: false, scopeCurrentness: lifetime.isCurrent,
    });
    const readLoaded = async () => {
        let last = readLast();
        while (last && !hydration.has(last.address.sessionId) && (typeof target === 'string'
            ? last.canContinue === null
            : !readVoiceSessionOwnerMetadataFromState(storage.getState(), last.address))) {
            const id = last.address.sessionId;
            hydration.set(id, (await hydrate(id)).kind === 'available');
            signal.throwIfAborted();
            last = readLast();
        }
        return last?.address;
    };
    const memorySnapshot = remember ? await readVoiceConversationMemory(lifetime, signal).catch(() => undefined) : undefined;
    signal.throwIfAborted();
    if (memorySnapshot) {
        const key = typeof target === 'string'
            ? voiceConversationMemoryKey({ kind: 'voice_home' }, target)
            : voiceConversationMemoryKey({ kind: 'session_root', sessionRootId: target.sessionId });
        const id = key ? memorySnapshot.memory.lastConversationIds?.[key] : undefined;
        if (id) {
            let remembered = readLast(id);
            if (!remembered) {
                const result = await hydrate(id).catch(() => undefined);
                signal.throwIfAborted();
                if (result?.kind === 'available') remembered = readLast(id);
            }
            if (remembered) return { address: remembered.address, memorySnapshot };
        }
    }

    const loadedAddress = await readLoaded();
    if (loadedAddress) return { address: loadedAddress };
    await fetchSessionListQueryPageForHome(serverId, {
        source: { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true }, membership: 'rowOnly', signal,
    });
    signal.throwIfAborted();
    const listedAddress = await readLoaded();
    return listedAddress ? { address: listedAddress } : { memorySnapshot };
}

/** One policy owner for ordinary binding and provider-owned Global acquisition. */
export async function resolveVoiceConversationSelection(input: Readonly<{
    settings: Readonly<{ voice?: unknown }>;
    voiceSettings?: VoiceSettings;
    conversationSelection?: VoiceConversationSelection;
    requestedConversationSessionAddress?: SessionAddress | null;
    requestedSessionRootAddress?: SessionAddress | null;
    runningHomeConversationOnly?: boolean;
    signal?: AbortSignal;
}>): Promise<ResolvedVoiceConversationSelection> {
    if (input.conversationSelection) return input.conversationSelection;
    if (input.requestedConversationSessionAddress) {
        return { kind: 'continue', conversationSessionAddress: input.requestedConversationSessionAddress };
    }
    const settings = input.voiceSettings ?? voiceSettingsParse(input.settings.voice);
    if (readLocalConversationVoiceSettings(settings).agent.rootSessionPolicy === 'continue') {
        // Implicit continuation consumes the same Machine as readiness and new
        // Home creation. An explicitly chosen conversation above keeps its owner.
        const executionMachine = input.requestedSessionRootAddress ? null : resolveVoiceExecutionMachineSelectionFromState({
            ...storage.getState(), settings: input.settings,
        });
        const target = input.requestedSessionRootAddress ?? (executionMachine?.kind === 'none' ? null : executionMachine?.machineId);
        if (target) {
            const { address, memorySnapshot } = await loadLastVoiceConversation(target, {
                runningOnly: input.runningHomeConversationOnly, signal: input.signal,
                remember: shouldRememberVoiceConversation(settings),
            });
            const observed = memorySnapshot ? { memorySnapshot } : {};
            if (address) return { kind: 'continue', conversationSessionAddress: address, ...observed };
            return { kind: 'new', creationKey: createUiSessionSpawnUserAttemptId(), ...observed };
        }
    }
    return { kind: 'new', creationKey: createUiSessionSpawnUserAttemptId() };
}

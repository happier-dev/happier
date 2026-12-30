import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { create } from 'zustand';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { getStorage } from '@/sync/domains/state/storage';
import { subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { createMachinePresenceSummarySource } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
    resolveDisplayIdentityForSessionFromState,
    resolveMachineTargetForSessionFromState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { isHomeKnownUnreachable } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';

import { createVoiceMachineError } from './voiceMachineError';
import type { VoiceConversationRuntimeSnapshot, VoiceMachineError } from './voiceConversationRuntimeTypes';

type VoiceConversationRuntimeStoreState = Readonly<{
    snapshot: VoiceConversationRuntimeSnapshot;
    setSnapshot: (
        next:
            | VoiceConversationRuntimeSnapshot
            | ((current: VoiceConversationRuntimeSnapshot) => VoiceConversationRuntimeSnapshot),
    ) => void;
}>;

export const DEFAULT_VOICE_CONVERSATION_RUNTIME_SNAPSHOT: VoiceConversationRuntimeSnapshot = {
    adapterId: null,
    controlSessionId: null,
    state: 'disconnected',
    reconnecting: false,
    micMuted: false,
    error: null,
};

function areVoiceMachineErrorsEqual(
    a: VoiceConversationRuntimeSnapshot['error'],
    b: VoiceConversationRuntimeSnapshot['error'],
): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    return a.kind === b.kind
        && a.reason === b.reason
        && retainDeep(a.failureCause, b.failureCause) === a.failureCause
        && a.effectAttempted === b.effectAttempted
        && a.preserveDuringMachineOutage === b.preserveDuringMachineOutage
        && a.phase === b.phase
        && a.retryPolicy === b.retryPolicy
        && a.recoveryAction === b.recoveryAction
        && a.presentation === b.presentation;
}

function areVoiceConversationRuntimeSnapshotsEqual(
    a: VoiceConversationRuntimeSnapshot,
    b: VoiceConversationRuntimeSnapshot,
): boolean {
    return (
        a.adapterId === b.adapterId
        && a.controlSessionId === b.controlSessionId
        && a.state === b.state
        && a.reconnecting === b.reconnecting
        && a.reconnectRetryAvailable === b.reconnectRetryAvailable
        && a.micMuted === b.micMuted
        && a.silentSince === b.silentSince
        && a.preparedInstructionsFor?.serverId === b.preparedInstructionsFor?.serverId
        && a.preparedInstructionsFor?.sessionId === b.preparedInstructionsFor?.sessionId
        && retainDeep(a.agentRuntime, b.agentRuntime) === a.agentRuntime
        && a.hostedLeaseWarningMinutes === b.hostedLeaseWarningMinutes
        && (a.inUseVoice === b.inUseVoice || (a.inUseVoice !== undefined && b.inUseVoice !== undefined
            && a.inUseVoice.providerContributionId === b.inUseVoice.providerContributionId
            && a.inUseVoice.settingFieldPath === b.inUseVoice.settingFieldPath
            && a.inUseVoice.displayName === b.inUseVoice.displayName
            && (a.inUseVoice.value === b.inUseVoice.value || sameStrictJsonValue(a.inUseVoice.value, b.inUseVoice.value, { omitUndefinedObjectMembers: true }))))
        && areVoiceMachineErrorsEqual(a.error, b.error)
    );
}

export const useVoiceConversationRuntimeStore = create<VoiceConversationRuntimeStoreState>((set) => ({
    snapshot: DEFAULT_VOICE_CONVERSATION_RUNTIME_SNAPSHOT,
    setSnapshot: (next) =>
        set((state) => {
            const nextSnapshot = typeof next === 'function' ? next(state.snapshot) : next;
            if (areVoiceConversationRuntimeSnapshotsEqual(state.snapshot, nextSnapshot)) {
                return state;
            }
            return { snapshot: nextSnapshot };
        }),
}));

export function getVoiceConversationRuntimeSnapshot(): VoiceConversationRuntimeSnapshot {
    return useVoiceConversationRuntimeStore.getState().snapshot;
}

type LocalVoiceCall = {
    controlSessionId: string;
    account: ServerAccountScopeLifetime;
    machineIds: Set<string>;
    offlineError?: VoiceMachineError;
    stopPresence?: () => void;
    stopRetirement?: () => void;
};

let localCall: LocalVoiceCall | undefined;

function clearLocalVoiceCall(): void {
    const call = localCall;
    localCall = undefined;
    call?.stopPresence?.();
    call?.stopRetirement?.();
}

export function beginLocalVoiceCall(
    controlSessionId: string,
    target: SessionAddress | null,
    speechMachineId: string | null,
): void {
    clearLocalVoiceCall();
    const account = captureActiveServerAccountScopeLifetime();
    if (!account?.isCurrent()) return;
    const state = getStorage().getState();
    const sessionMachineId = target && areServerProfileIdentifiersEquivalent(target.serverId, account.scope.serverId)
        ? resolveMachineTargetForSessionFromState(state, target)?.machineId
            ?? resolveDisplayIdentityForSessionFromState({ state, ...target }).machineId
        : null;
    const call: LocalVoiceCall = { account, controlSessionId, machineIds: new Set([speechMachineId, sessionMachineId].filter((id): id is string => Boolean(id))) };
    localCall = call;
    const retirement = account.onRetire(clearLocalVoiceCall);
    if (localCall === call) call.stopRetirement = () => retirement.dispose();
}

export function setVoiceConversationRuntimeSnapshot(
    next:
        | VoiceConversationRuntimeSnapshot
        | ((current: VoiceConversationRuntimeSnapshot) => VoiceConversationRuntimeSnapshot),
): void {
    const state = useVoiceConversationRuntimeStore.getState();
    const snapshot = typeof next === 'function' ? next(state.snapshot) : next;
    if (snapshot === state.snapshot) return;
    const call = localCall;
    if (!call || snapshot.adapterId !== null || snapshot.controlSessionId !== call.controlSessionId
        || (snapshot.state === 'disconnected' && !snapshot.error)) {
        clearLocalVoiceCall();
        state.setSnapshot(snapshot);
        return;
    }
    const agent = snapshot.agentRuntime;
    if (agent?.machineId && areServerProfileIdentifiersEquivalent(agent.serverId, call.account.scope.serverId)) {
        call.machineIds.add(agent.machineId);
    }
    const { error } = snapshot;
    if (!error || error.preserveDuringMachineOutage
        || (snapshot.state !== 'disconnected' && snapshot.state !== 'error' && snapshot.state !== 'mic_error')) {
        call.stopPresence?.();
        call.stopPresence = undefined;
        state.setSnapshot(snapshot);
        return;
    }
    if (error.reason === 'machine_offline') call.offlineError = error;
    if (call.offlineError || call.stopPresence) {
        state.setSnapshot(call.offlineError ? { ...snapshot, error: call.offlineError } : snapshot);
        return;
    }
    const { scope } = call.account;
    const sources = [...call.machineIds].map(id => createMachinePresenceSummarySource(getStorage(), scope.serverId, id, scope));
    const settle = (current: VoiceConversationRuntimeSnapshot): VoiceConversationRuntimeSnapshot => {
        if (localCall !== call) return current;
        const reason = isHomeKnownUnreachable(scope.serverId) ? SERVER_UNREACHABLE_ERROR_CODE
            : sources.some(source => source.getSnapshot().reachability === 'unreachable') ? 'machine_offline' : null;
        if (!reason) return current;
        call.stopPresence?.();
        call.stopPresence = undefined;
        call.offlineError = createVoiceMachineError({ kind: 'provider_error', reason });
        return { ...current, error: call.offlineError };
    };
    const settled = settle(snapshot);
    state.setSnapshot(settled);
    if (settled !== snapshot || localCall !== call) return;
    const resettle = () => {
        if (call.stopPresence) state.setSnapshot(settle);
    };
    const subscriptions = [...sources.map(source => source.subscribe(resettle)),
        subscribeRegisteredStorageState(resettle, { endpointStatus: true })];
    call.stopPresence = () => subscriptions.forEach(stop => stop());
    state.setSnapshot(settle);
}

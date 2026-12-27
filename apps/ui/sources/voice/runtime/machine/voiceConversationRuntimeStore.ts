import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { create } from 'zustand';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { getStorage } from '@/sync/domains/state/storage';
import { createMachinePresenceSummarySource } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import type { VoiceConversationRuntimeSnapshot, VoiceSpeechFailureTarget } from './voiceConversationRuntimeTypes';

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
        && a.speechFailureTarget === b.speechFailureTarget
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

let observedSpeechFailure: Readonly<{ target: VoiceSpeechFailureTarget; stop: () => void }> | null = null;

export function setVoiceConversationRuntimeSnapshot(
    next:
        | VoiceConversationRuntimeSnapshot
        | ((current: VoiceConversationRuntimeSnapshot) => VoiceConversationRuntimeSnapshot),
): void {
    const state = useVoiceConversationRuntimeStore.getState();
    const snapshot = typeof next === 'function' ? next(state.snapshot) : next;
    const target = snapshot.error?.speechFailureTarget;
    if (observedSpeechFailure && target === observedSpeechFailure.target) {
        state.setSnapshot(snapshot);
        return;
    }
    observedSpeechFailure?.stop();
    observedSpeechFailure = null;
    if (!target?.account.isCurrent()) {
        state.setSnapshot(snapshot);
        return;
    }

    const presence = createMachinePresenceSummarySource(
        getStorage(), target.account.scope.serverId, target.machineId, target.account.scope,
    );
    // Once the computer is known to be offline the cause is settled: its return does not change it.
    const settle = (current: VoiceConversationRuntimeSnapshot): VoiceConversationRuntimeSnapshot => {
        if (current.error?.speechFailureTarget !== target || !target.account.isCurrent()
            || presence.getSnapshot().reachability !== 'unreachable') return current;
        const { speechFailureTarget: _target, ...error } = current.error;
        return { ...current, error: { ...error, reason: 'machine_offline' } };
    };
    const settled = settle(snapshot);
    state.setSnapshot(settled);
    if (settled !== snapshot) return;
    const stopPresence = presence.subscribe(() => state.setSnapshot(settle));
    const retirement = target.account.onRetire(stopPresence);
    observedSpeechFailure = { target, stop: () => { retirement.dispose(); stopPresence(); } };
}

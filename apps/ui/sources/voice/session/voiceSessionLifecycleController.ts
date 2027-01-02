import { isPrivateEntryOpen, subscribeToPrivateEntry } from '@/components/ui/forms/privateEntry';
import { getCurrentAppShellVoiceProviderActivation } from '@/components/appShell/plugins/committedPluginUiProjection';
import { getVoiceAdapterRegistry, resolveVoiceAdapterSurfaceCapabilities } from './voiceAdapterRegistry';
import type { VoiceConversationSelection } from '@/voice/binding/voiceConversationBindingTypes';
import { resolveVoiceBindingBySessionId } from '@/voice/binding/resolveVoiceBindingBySessionId';
import { storage } from '@/sync/domains/state/storage';
import { captureVoiceAttemptRecoveryTarget } from './voiceAttemptRecoveryTarget';
import { isVoiceSessionSnapshotEqual, canDismissVoiceSessionFailedAttempt, getVoiceSessionSnapshot, recordVoiceSessionEndReason, retireVoiceSessionAttempt, type VoiceSessionEndReason } from './voiceSessionStore';
import type { VoiceAdapterController, VoiceAdapterId, VoiceSessionSnapshot } from './types';
import type { VoiceCaptureHold } from '@/voice/runtime/controller/VoiceConversationController';
import type { Message } from '@happier-dev/session-core/messages';
import type {
    VoiceOutputFocusApplication,
    VoiceOutputFocusState,
} from '@happier-dev/plugin-sdk/voice/client';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import {
    VoiceCaptureBusyError,
    voiceCaptureAdmissionController,
    type VoiceCaptureAdmissionController,
    type VoiceCaptureAdmissionLease,
} from '@/voice/runtime/input/VoiceCaptureAdmissionController';
import {
    readSafeVoiceRuntimeFailureCode,
    readSafeVoiceRuntimeFailureFacts,
    recordVoiceRuntimeFailure,
} from '@/voice/runtime/voiceRuntimeFailureCode';
import { createVoiceMachineError, type VoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { resolveVoiceExecutionRoot } from '@/voice/agent/voiceAgentRunState';
import { resolveConversationCredentialSourceKind } from '@/voice/credentials/accountVoiceCredential';
import { getConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getBundledVoiceProviderEntry, isBundledAgentSessionRealtimeProvider } from '@/voice/registry/internalContributions';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { isVoiceProviderSettingsProjectionCurrent, projectVoiceProviderSettings } from '@/voice/registry/providerRegistry';
import { resolveVoiceConversationAdapterMachineReadiness } from '@/voice/registry/readiness';
import { projectVoiceExecutionMachineReadiness, resolveVoiceExecutionMachineSelectionFromState } from '@/voice/settings/executionMachine';
import { recoverVoiceExecutionMachine } from '@/voice/runtime/execution/recoverVoiceExecutionMachine';
import { VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE, type ResolvedVoiceConfiguredAgentTarget } from '@/voice/agent/projectVoiceConfiguredAgentTarget';
import { createVoicePlaybackController } from '@/voice/runtime/playback/VoicePlaybackController';
import { playWaitingCue } from '@/voice/output/playWaitingCue';
import { resolveVoiceSurfaceState } from '@/components/voice/surface/resolveVoiceSurfaceState';
import {
    areSessionAddressesEqual,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';
import { isAbortError } from '@/sync/http/abortError';

export type VoiceSessionLifecycleController = Readonly<{
    observeSyncedConversationMessages: (address: SessionAddress, messages: readonly Message[]) => void;
    bargeIn: (sessionId: string) => Promise<void>;
    dispose: (signal?: AbortSignal) => Promise<void>;
    getConfiguredProviderId: () => VoiceAdapterId | 'off' | null;
    getSnapshot: () => VoiceSessionSnapshot;
    getAttemptTargetSessionAddress: () => SessionAddress | null;
    interrupt: (sessionId: string) => Promise<void>;
    commitInput: (sessionId: string) => Promise<void>;
    beginHoldToTalk: (sessionId: string) => VoiceCaptureHold | null;
    closeHoldCapture: (expected?: VoiceCaptureHold) => VoiceCaptureHold | null;
    rearmAfterCredentialAuthorityChange: (options?: Readonly<{
        exactSessionAccountScopeChanged?: boolean;
        globalBindingAuthorityChanged?: boolean;
        agentDefaultAuthorityChanged?: boolean;
        configuredAgentTarget?: ResolvedVoiceConfiguredAgentTarget | null;
        /** False for a default-only change: speech/provider credentials are independent. */
        providerCredentialAuthorityChanged?: boolean;
    }>) => void;
    sendContextUpdate: (sessionId: string, update: string) => void;
    setConfiguredProviderId: (providerId: VoiceAdapterId | 'off' | null) => void;
    setCurrentUiContextToolSetEnabled: (enabled: boolean) => void;
    setMuted: (sessionId: string, muted: boolean) => Promise<void>;
    suspendInput: (sessionId: string) => Promise<Readonly<{
        release(): Promise<void>;
    }> | null>;
    retry: (sessionId: string) => Promise<void>;
    dismissFailedAttempt: (sessionId: string | null) => Promise<void>;
    setOutputFocusState?: (
        sessionId: string,
        state: VoiceOutputFocusState,
    ) => Promise<VoiceOutputFocusApplication>;
    stop: (sessionId: string, reason?: Exclude<VoiceSessionEndReason, { kind: 'disconnected' }>) => Promise<void>;
    subscribe: (listener: () => void) => () => void;
    toggle: (targetSessionAddress: SessionAddress | null, conversationSelection?: VoiceConversationSelection, startMuted?: boolean) => Promise<void>;
}>;

type PendingAdapterSwitch = Readonly<{
    muteChoice: MuteChoice;
    conversationSelection?: VoiceConversationSelection;
    sourceAdapterId: string;
    sessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    targetAdapterId: string | null;
    startRequested: boolean;
    sourceDisconnectObserved: boolean;
    restartForCurrentUiContextTools: boolean;
    startedCurrentUiContextToolSetEnabled: boolean | null;
}>;

type StartingAdapter = {
    adapter: VoiceAdapterController;
    sessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    expectedSnapshotSessionId: string;
    observedActiveTransition: boolean;
    muteOwner?: MuteAttemptOwner;
};

type FailedAdapterSwitch = Readonly<{
    adapter: VoiceAdapterController;
    pending: PendingAdapterSwitch;
}>;

type VoiceRecoveryBinding = Readonly<{
    conversationSelection?: VoiceConversationSelection;
    startMuted?: boolean;
    providerId: VoiceAdapterId;
    sessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    recoveryTarget?: VoiceSessionSnapshot['recoveryTarget'];
    failure?: VoiceMachineError;
    stopRefusal?: Readonly<{ failure: VoiceMachineError; failedSwitch?: FailedAdapterSwitch }>;
}>;

type MuteChoice = {
    userMuted: boolean;
    userRevision: number;
};

type MuteAttemptOwner = {
    adapter: VoiceAdapterController;
    sessionId: string;
    choice: MuteChoice;
    appliedMuted: boolean;
    suspensions: Set<object>;
    tail: Promise<void>;
};

function createMuteAttemptOwner(
    adapter: VoiceAdapterController,
    sessionId: string,
    choice: MuteChoice,
    appliedMuted: boolean,
): MuteAttemptOwner {
    return { adapter, sessionId, choice, appliedMuted, suspensions: new Set(), tail: Promise.resolve() };
}

function createDisconnectedSnapshot(micMuted?: boolean): VoiceSessionSnapshot {
    return {
        adapterId: null,
        sessionId: null,
        status: 'disconnected',
        mode: 'idle',
        canStop: false,
        ...(micMuted === true ? { micMuted: true } : {}),
    };
}

function createUnavailableConfiguredProviderSnapshot(
    providerId: VoiceAdapterId,
    sessionId: string,
    failure = createVoiceMachineError({
        kind: 'service_temporarily_unavailable',
        reason: 'voice_provider_adapter_not_registered',
    }),
): VoiceSessionSnapshot {
    return {
        adapterId: providerId,
        sessionId,
        status: 'error',
        mode: 'idle',
        canStop: false,
        errorCode: failure.kind,
        errorMessage: failure.reason,
        errorRecoveryAction: failure.recoveryAction,
        errorPresentation: failure.presentation,
        ...(failure.failureCause ? { errorFailureCause: failure.failureCause } : {}),
    };
}

function matchesCurrentOwner(current: VoiceSessionSnapshot, candidate: VoiceSessionSnapshot): boolean {
    if (current.canStop !== true || !current.adapterId) return false;
    if (candidate.canStop !== true) return false;
    if (candidate.adapterId !== current.adapterId) return false;
    if (current.sessionId) {
        return candidate.sessionId === current.sessionId;
    }
    return true;
}

function isTerminalProviderAuthFailure(snapshot: VoiceSessionSnapshot): boolean {
    return (snapshot.status === 'disconnected' || snapshot.status === 'error')
        && snapshot.canStop === false
        && snapshot.errorCode === 'provider_auth_invalid';
}

function isTerminalRetryableRecovery(snapshot: VoiceSessionSnapshot): boolean {
    return (snapshot.status === 'disconnected' || snapshot.status === 'error')
        && snapshot.canStop === false
        && (snapshot.errorRecoveryAction === 'retry' || snapshot.errorRecoveryAction === 'reconnect');
}


function requiresCurrentUiContextToolSetReplacement(adapter: VoiceAdapterController): boolean {
    // Realtime tool definitions are frozen for a connection. Local Agent Voice
    // seeds its model session once, so either tool-catalog boundary needs to
    // replace it. Local direct lacks the Agent text-turn capability, hence no
    // model-session tool catalog to retire.
    return adapter.engineKind === 'realtime' || typeof adapter.prepareTextTurn === 'function';
}

export function createVoiceSessionLifecycleController(deps?: Readonly<{
    onSyncedConversationMessages?: (address: SessionAddress, messages: readonly Message[]) => void;
    captureAdmission?: VoiceCaptureAdmissionController;
    acquireConnectivityLease?: () => () => void;
    activateProvider?: (providerId: string) => Promise<void>;
    getRegistry?: () => ReturnType<typeof getVoiceAdapterRegistry>;
    retiringAttempt?: Promise<void>;
    cancelRetiringAttempt?: () => void;
}>): VoiceSessionLifecycleController {
    const getRegistry = deps?.getRegistry ?? getVoiceAdapterRegistry;
    const captureAdmissionOwner =
        deps?.captureAdmission ?? voiceCaptureAdmissionController;
    const acquireConnectivityLease = deps?.acquireConnectivityLease ?? (() => () => {});
    let configuredProviderId: VoiceAdapterId | 'off' | null = null;
    let currentUiContextToolSetEnabled: boolean | null = null;
    // Recovery intent outlives capture/connectivity, but never its Account or
    // explicit End/provider-selection authority. Home cannot be rebuilt from
    // a session id, including when two Homes contain that same id.
    let recoveryBinding: VoiceRecoveryBinding | null = null;
    let pendingStart: (VoiceRecoveryBinding & (
        | { waitingFor: 'activation'; muteChoice?: MuteChoice }
        | { waitingFor: 'retirement'; muteChoice?: never }
    )) | null = null;
    let retiringAttempt = deps?.retiringAttempt ?? null;
    let publishedSnapshot = retiringAttempt ? createDisconnectedSnapshot() : getVoiceSessionSnapshot();
    let pendingAdapterSwitch: PendingAdapterSwitch | null = null;
    let suppressedTerminalFailureAdapterId: string | null = null;
    let startingAdapter: StartingAdapter | null = null;
    let realtimeCaptureAdmission: Readonly<{
        adapter: VoiceAdapterController;
        adapterId: string;
        sessionId: string;
        lease: VoiceCaptureAdmissionLease;
    }> | null = null;
    let attemptConnectivityLease: Readonly<{
        adapter: VoiceAdapterController;
        sessionId: string;
        requestedTargetSessionAddress: SessionAddress | null;
        release: () => void;
    }> | null = null;
    let retiredAttemptStopStarted = false;
    let muteAttemptOwner: MuteAttemptOwner | null = null;
    let heldInput: Readonly<{ sessionId: string; adapter: VoiceAdapterController; handle: VoiceCaptureHold }> | null = null;
    let disposed = false;
    let disposePromise: Promise<void> | null = null;
    let attemptTargetSnapshot: SessionAddress | null = null;
    const listeners = new Set<() => void>();
    const adapterUnsubs = new Map<VoiceAdapterController, () => void>();
    const adapterStopPromises = new Map<string, {
        adapter: VoiceAdapterController;
        sessionId: string;
        reason?: 'continued_elsewhere';
        completion: Promise<void>;
        retireAttempt: boolean;
        controller: AbortController;
        failed: boolean;
    }>();

    const waitingPlayback = createVoicePlaybackController();
    const reconcileWaitingCue = () => {
        // It fills the silence while Voice works, from when the person stopped until Voice's first sound.
        const { silentSince } = publishedSnapshot;
        const providerId = publishedSnapshot.adapterId ?? 'voice';
        void waitingPlayback.setWaitingCue(!disposed && silentSince !== undefined
            && storage.getState().settings.voice.audibleWaitingCue
            && resolveVoiceSurfaceState(publishedSnapshot) === 'thinking' ? silentSince : null, playWaitingCue).catch((error) => {
                recordVoiceRuntimeFailure(providerId, 'provider_error', 'tts_failed', 'audio_playback_failed',
                    undefined, undefined, readSafeVoiceRuntimeFailureFacts(error).failureCause);
            });
    };

    const releaseRealtimeCaptureAdmission = (match?: Readonly<{
        adapterId?: string;
        sessionId?: string;
    }>): void => {
        const admission = realtimeCaptureAdmission;
        if (!admission) return;
        if (match?.adapterId && match.adapterId !== admission.adapterId) return;
        if (match?.sessionId && match.sessionId !== admission.sessionId) return;
        realtimeCaptureAdmission = null;
        retiredAttemptStopStarted = false;
        admission.lease.release();
        if (!disposed) {
            refreshAdapterSubscriptions();
        }
    };

    const releaseAttemptConnectivityLease = (match?: Readonly<{
        adapter?: VoiceAdapterController;
        sessionId?: string;
    }>): void => {
        const lease = attemptConnectivityLease;
        if (!lease) return;
        if (match?.adapter && match.adapter !== lease.adapter) return;
        if (match?.sessionId && match.sessionId !== lease.sessionId) return;
        attemptConnectivityLease = null;
        lease.release();
    };

    const ensureAttemptConnectivityLease = (
        adapter: VoiceAdapterController,
        sessionId: string,
        requestedTargetSessionAddress: SessionAddress | null,
    ): void => {
        const current = attemptConnectivityLease;
        if (current?.adapter === adapter && current.sessionId === sessionId) return;
        releaseAttemptConnectivityLease();
        attemptConnectivityLease = {
            adapter,
            sessionId,
            requestedTargetSessionAddress,
            release: acquireConnectivityLease(),
        };
    };

    /*
     * Withdrawing a provider's registration removes it from SELECTION; it does
     * not terminalize the media the retired adapter is still running, and it
     * does not move Stop authority. The admitted attempt is therefore resolved
     * from the exact adapter this owner started, not from current registry
     * membership — otherwise a withdrawal publishes idle and hands global
     * capture admission to another product while the old microphone is live.
     */
    const resolveAttemptAdapter = (adapterId: string): VoiceAdapterController | null => {
        const admitted = realtimeCaptureAdmission?.adapter ?? null;
        if (admitted && admitted.id === adapterId) return admitted;
        return getRegistry().get(adapterId);
    };

    /** Registered adapters plus the admitted attempt owner they may no longer list. */
    const listAttemptAdapters = (): ReadonlyArray<VoiceAdapterController> => {
        const adapters = getRegistry().list();
        const admitted = realtimeCaptureAdmission?.adapter ?? null;
        if (!admitted || adapters.includes(admitted)) return adapters;
        return [...adapters, admitted];
    };

    const createStartingAdapter = (
        adapter: VoiceAdapterController,
        sessionId: string,
        requestedTargetSessionAddress: SessionAddress | null,
    ): StartingAdapter => {
        const ownedSessionId = sessionId.trim() ? sessionId : VOICE_AGENT_GLOBAL_SESSION_ID;
        return {
            adapter,
            sessionId: ownedSessionId,
            requestedTargetSessionAddress,
            expectedSnapshotSessionId: ownedSessionId,
            observedActiveTransition: false,
        };
    };

    const startAdapter = async (
        adapter: VoiceAdapterController,
        sessionId: string,
        requestedTargetSessionAddress: SessionAddress | null,
        startAttempt = createStartingAdapter(adapter, sessionId, requestedTargetSessionAddress),
        conversationSelection?: VoiceConversationSelection,
        startMuted?: boolean,
        muteChoice?: MuteChoice,
    ): Promise<void> => {
        heldInput = null;
        if (isPrivateEntryOpen()) {
            if (muteChoice) muteChoice.userMuted = true;
            else startMuted = true;
        }
        const ownedSessionId = startAttempt.expectedSnapshotSessionId;
        const replacementMuteOwner = muteChoice
            ? createMuteAttemptOwner(adapter, ownedSessionId, muteChoice, muteChoice.userMuted)
            : null;
        if (replacementMuteOwner) startAttempt.muteOwner = replacementMuteOwner;
        const recoveryTarget = captureVoiceAttemptRecoveryTarget(
            resolveVoiceAdapterSurfaceCapabilities(adapter.id, storage.getState().settings.voice),
            requestedTargetSessionAddress,
        );
        let attemptBinding: VoiceRecoveryBinding = {
            providerId: adapter.id, sessionId: ownedSessionId,
            requestedTargetSessionAddress, recoveryTarget, conversationSelection, startMuted: muteChoice?.userMuted ?? startMuted,
        };
        const canUpdateAttemptBinding = () => !disposed && startingAdapter === startAttempt
            && recoveryBinding === attemptBinding && configuredProviderId === adapter.id
            && getRegistry().get(adapter.id) === adapter;
        const onAgentSelection: NonNullable<Parameters<VoiceAdapterController['start']>[0]['onAgentSelection']> = (selection) => {
            if (!canUpdateAttemptBinding()) return;
            attemptBinding = { ...attemptBinding,
                recoveryTarget: captureVoiceAttemptRecoveryTarget(null, null, selection) };
            recoveryBinding = attemptBinding;
        };
        const onConversationSelection = (selection: VoiceConversationSelection): void => {
            // Binding admission alone chooses policy and exact identity. Late
            // results cannot restore recovery after End or an authority change.
            if (!canUpdateAttemptBinding()) return;
            attemptBinding = { ...attemptBinding, conversationSelection: selection };
            recoveryBinding = attemptBinding;
            const pending = pendingAdapterSwitch;
            if (pending?.restartForCurrentUiContextTools
                && !pending.startRequested
                && pending.sourceAdapterId === adapter.id
                && pending.sessionId === ownedSessionId) {
                pendingAdapterSwitch = { ...pending, conversationSelection: selection };
            }
        };
        const startInput = {
            sessionId, requestedTargetSessionAddress, onConversationSelection,
            ...(conversationSelection ? { conversationSelection } : {}),
            ...(adapter.engineKind !== 'realtime' ? { onAgentSelection } : {}),
            get startMuted() {
                if (!replacementMuteOwner) return startMuted;
                const muted = replacementMuteOwner.choice.userMuted || replacementMuteOwner.suspensions.size > 0;
                replacementMuteOwner.appliedMuted = muted;
                return muted;
            },
        };
        if (adapter.engineKind !== 'realtime') {
            recoveryBinding = attemptBinding;
            ensureAttemptConnectivityLease(adapter, ownedSessionId, requestedTargetSessionAddress);
            startingAdapter = startAttempt;
            try {
                await adapter.start(startInput);
                if (getRegistry().get(adapter.id) !== adapter) {
                    // Registration withdrawal is a synchronous authority
                    // boundary. A provider that finishes setup afterwards
                    // must be terminalized again so late Start settlement
                    // cannot regain media or tool authority.
                    await stopAdapter(adapter, ownedSessionId);
                }
                if (adapter.getSnapshot().status === 'disconnected') {
                    releaseAttemptConnectivityLease({ adapter, sessionId: ownedSessionId });
                }
            } catch (error) {
                releaseAttemptConnectivityLease({ adapter, sessionId: ownedSessionId });
                throw error;
            } finally {
                if (startingAdapter === startAttempt) {
                    startingAdapter = null;
                }
            }
            return;
        }
        /*
         * Capture admission is refused before any provider runtime exists, so no
         * machine port can name it: the Start simply never happens while the
         * surface keeps whatever label it already had. Name it here — this owner
         * is the only place that observes the refusal.
         */
        if (realtimeCaptureAdmission) {
            recordVoiceRuntimeFailure(adapter.id, 'unstarted', 'capture_busy', 'voice_capture_busy_conversation');
            throw new VoiceCaptureBusyError('conversation');
        }
        const admission = captureAdmissionOwner.acquire('conversation');
        if (admission.status === 'busy') {
            const busy = new VoiceCaptureBusyError(admission.activeOwner);
            recordVoiceRuntimeFailure(adapter.id, 'unstarted', 'capture_busy', busy.code);
            throw busy;
        }
        ensureAttemptConnectivityLease(adapter, ownedSessionId, requestedTargetSessionAddress);
        recoveryBinding = attemptBinding;
        realtimeCaptureAdmission = {
            adapter,
            adapterId: adapter.id,
            sessionId: ownedSessionId,
            lease: admission.lease,
        };
        retiredAttemptStopStarted = false;
        startingAdapter = startAttempt;
        try {
            await adapter.start(startInput);
            if (getRegistry().get(adapter.id) !== adapter) {
                await stopAdapter(adapter, ownedSessionId);
                return;
            }
            if (adapter.getSnapshot().status === 'disconnected') {
                releaseRealtimeCaptureAdmission({
                    adapterId: adapter.id,
                    sessionId: ownedSessionId,
                });
                releaseAttemptConnectivityLease({ adapter, sessionId: ownedSessionId });
            }
        } catch (error) {
            releaseRealtimeCaptureAdmission({
                adapterId: adapter.id,
                sessionId: ownedSessionId,
            });
            releaseAttemptConnectivityLease({ adapter, sessionId: ownedSessionId });
            throw error;
        } finally {
            if (startingAdapter === startAttempt) {
                startingAdapter = null;
            }
        }
    };

    const adapterStopKey = (adapterId: string, sessionId: string): string => (
        `${adapterId}\u0000${sessionId}`
    );

    const stopAdapter = async (
        adapter: VoiceAdapterController,
        sessionId: string,
        retireAttempt = false,
        reason?: 'continued_elsewhere',
    ): Promise<void> => {
        const stopKey = adapterStopKey(adapter.id, sessionId);
        const existingStop = adapterStopPromises.get(stopKey);
        if (existingStop && !existingStop.failed) {
            if (retireAttempt && !existingStop.retireAttempt) {
                existingStop.retireAttempt = true;
                retireVoiceSessionAttempt(adapter.id, sessionId);
                publishSnapshot();
            }
            await existingStop.completion;
            return;
        }
        let resolveStop!: () => void;
        let rejectStop!: (error: unknown) => void;
        const completion = new Promise<void>((resolve, reject) => {
            resolveStop = resolve;
            rejectStop = reject;
        });
        const stop = { adapter, sessionId, reason, completion, retireAttempt, controller: new AbortController(), failed: false };
        // Explicit End/Dismiss owns the coalesced teardown and queues a later
        // Start behind it. The adapter still owns the physical release fact;
        // keep its Stop control until it publishes terminal cleanup.
        adapterStopPromises.set(stopKey, stop);
        if (retireAttempt) {
            retireVoiceSessionAttempt(adapter.id, sessionId);
            publishSnapshot();
        }
        const switchSource = pendingAdapterSwitch;
        const retainFailedCleanup = !retireAttempt && switchSource?.sourceAdapterId === adapter.id
            && switchSource.sessionId === sessionId && !switchSource.startRequested;
        void (async () => {
            try {
                await adapter.stop({
                    sessionId,
                    signal: stop.controller.signal,
                    ...(reason ? { reason } : {}),
                    ...(retainFailedCleanup ? { retainFailedCleanup } : {}),
                });
            } finally {
                if (heldInput?.adapter === adapter && heldInput.sessionId === sessionId) heldInput = null;
                releaseRealtimeCaptureAdmission({
                    adapterId: adapter.id,
                    sessionId,
                });
                releaseAttemptConnectivityLease({ adapter, sessionId });
            }
        })().then(resolveStop, rejectStop);
        try {
            await completion;
        } catch (error) {
            stop.failed = true;
            throw error;
        } finally {
            if (adapterStopPromises.get(stopKey) === stop) {
                if (!stop.failed || !stop.retireAttempt) adapterStopPromises.delete(stopKey);
                if (stop.retireAttempt) publishSnapshot();
            }
        }
    };

    const endAdapterAttempt = async (
        adapter: VoiceAdapterController,
        sessionId: string,
        reason?: 'continued_elsewhere',
    ): Promise<void> => {
        const beforeEnd = adapter.getSnapshot();
        const endedBinding = recoveryBinding;
        // A disconnected attempt still owns its admitted recovery target while
        // End checks its retained Run. Authority changes can withdraw it.
        if (beforeEnd.canStop) recoveryBinding = null;
        const bindingDuringEnd = recoveryBinding;
        const settleRecovery = (binding: VoiceRecoveryBinding | null) => {
            if (disposed || recoveryBinding !== bindingDuringEnd) return;
            recoveryBinding = binding;
            publishSnapshot();
        };
        try {
            await stopAdapter(adapter, sessionId, true, reason);
        } catch (error) {
            settleRecovery(null);
            throw error;
        }
        const snapshot = adapter.getSnapshot();
        const canRecover = endedBinding?.providerId === adapter.id
            && configuredProviderId === adapter.id && snapshot.sessionId === sessionId
            && isTerminalRetryableRecovery(snapshot)
            // Successful End can preserve the earlier turn error for display.
            && (beforeEnd.canStop || snapshot.errorFailureCause !== beforeEnd.errorFailureCause);
        settleRecovery(canRecover ? endedBinding : null);
    };

    const emitChange = () => {
        if (disposed) {
            return;
        }
        for (const listener of listeners) {
            listener();
        }
    };

    const resolveConfiguredAdapter = (): VoiceAdapterController | null => {
        if (disposed) {
            return null;
        }
        if (configuredProviderId === null || configuredProviderId === 'off') {
            return null;
        }
        return getRegistry().get(configuredProviderId);
    };

    const resolveOwnedAdapter = (): Readonly<{
        adapter: VoiceAdapterController;
        snapshot: VoiceSessionSnapshot;
    }> | null => {
        if (disposed || pendingStart) {
            return null;
        }
        const snapshot = publishedSnapshot;
        if (snapshot.status === 'disconnected' || snapshot.canStop !== true || !snapshot.adapterId) {
            return null;
        }

        const adapter = resolveAttemptAdapter(snapshot.adapterId);
        if (!adapter) {
            return null;
        }

        return {
            adapter,
            snapshot,
        };
    };

    const resolveMuteAttemptOwner = (
        owned: NonNullable<ReturnType<typeof resolveOwnedAdapter>>,
    ): MuteAttemptOwner => {
        const sessionId = owned.snapshot.sessionId ?? '';
        const current = muteAttemptOwner;
        if (current?.adapter === owned.adapter && current.sessionId === sessionId) {
            return current;
        }
        const muted = owned.snapshot.micMuted === true;
        const startingMuteOwner = startingAdapter?.muteOwner;
        const replacement = startingMuteOwner?.adapter === owned.adapter && startingMuteOwner.sessionId === sessionId
            ? startingMuteOwner
            : createMuteAttemptOwner(owned.adapter, sessionId, { userMuted: muted, userRevision: 0 }, muted);
        muteAttemptOwner = replacement;
        return replacement;
    };

    const applyMuteAttemptOwner = (owner: MuteAttemptOwner): Promise<boolean> => {
        const operation = owner.tail.then(async () => {
            if (disposed || muteAttemptOwner !== owner) return false;
            const owned = resolveOwnedAdapter();
            if (
                owned?.adapter !== owner.adapter
                || (owned.snapshot.sessionId ?? '') !== owner.sessionId
            ) {
                return false;
            }
            const effectiveMuted = owner.choice.userMuted || owner.suspensions.size > 0;
            // A hold can temporarily open capture even while user Mute remains true.
            // Retire that admission before the unchanged-policy fast path as well.
            if (effectiveMuted) {
                await owner.adapter.cancelHoldToTalk?.({ sessionId: owner.sessionId });
                if (muteAttemptOwner !== owner) return false;
            }
            if (effectiveMuted === owner.appliedMuted) return true;
            await owner.adapter.setMuted({ sessionId: owner.sessionId, muted: effectiveMuted });
            if (muteAttemptOwner !== owner) return false;
            owner.appliedMuted = effectiveMuted;
            return true;
        });
        owner.tail = operation.then(() => undefined, () => undefined);
        return operation;
    };

    const resolveConfiguredRecoveryBinding = (): VoiceRecoveryBinding | null => (
        recoveryBinding?.providerId === configuredProviderId ? recoveryBinding : null
    );

    const computeSnapshot = (): VoiceSessionSnapshot => {
        if (disposed) {
            return publishedSnapshot;
        }
        if (pendingStart) {
            return {
                adapterId: pendingStart.providerId,
                sessionId: pendingStart.sessionId,
                status: 'connecting',
                mode: 'idle',
                canStop: true,
            };
        }
        // A remounted controller has not admitted the preceding controller's
        // shared machine state. Its existing Stop still owns physical cleanup.
        if (retiringAttempt) return createDisconnectedSnapshot();
        const adapters = listAttemptAdapters();
        const snapshots = adapters.map((adapter) => adapter.getSnapshot());
        const pending = pendingAdapterSwitch;
        if (pending) {
            const sourceSnapshot = snapshots.find((snapshot) => snapshot.adapterId === pending.sourceAdapterId) ?? null;
            const targetSnapshot =
                pending.targetAdapterId !== null
                    ? snapshots.find((snapshot) => snapshot.adapterId === pending.targetAdapterId) ?? null
                    : null;

            if (pending.startRequested) {
                if (targetSnapshot && targetSnapshot.status !== 'disconnected') {
                    return targetSnapshot;
                }
                return createDisconnectedSnapshot();
            }

            if (!pending.sourceDisconnectObserved) {
                if (sourceSnapshot && sourceSnapshot.status !== 'disconnected') {
                    return sourceSnapshot;
                }
                pendingAdapterSwitch = {
                    ...pending,
                    sourceDisconnectObserved: true,
                };
            }

            return targetSnapshot ?? createDisconnectedSnapshot();
        }

        const owned = snapshots.find((snapshot) => matchesCurrentOwner(publishedSnapshot, snapshot)) ?? null;
        if (owned?.canStop) return owned;
        const binding = resolveConfiguredRecoveryBinding();
        if (binding?.stopRefusal && binding.providerId !== suppressedTerminalFailureAdapterId) {
            return createUnavailableConfiguredProviderSnapshot(binding.providerId, binding.sessionId, binding.stopRefusal.failure);
        }
        if (owned) return owned;

        if (configuredProviderId === null || configuredProviderId === 'off') {
            return createDisconnectedSnapshot();
        }

        if (binding && !getRegistry().get(binding.providerId)) {
            return createUnavailableConfiguredProviderSnapshot(binding.providerId, binding.sessionId, binding.failure);
        }

        // Only the configured provider may surface as active or terminal. The machine now
        // carries its owning adapterId, so non-owning adapters already project a
        // disconnected snapshot; a blind `find(status !== 'disconnected')`
        // fallback would let a stale/non-configured adapter snapshot (or a
        // lingering error) hijack the published session. Keep the configured
        // provider's error-bearing disconnected projection so recoverable
        // failures such as microphone denial remain visible after teardown.
        const configured = snapshots.find(
            (snapshot) => snapshot.adapterId === configuredProviderId
                && !(
                    snapshot.adapterId === suppressedTerminalFailureAdapterId
                    && canDismissVoiceSessionFailedAttempt(snapshot)
                ),
        );
        if (!configured || (configured.status === 'disconnected' && !configured.errorCode?.trim())) {
            // End releases the adapter and controls while preserving the
            // runtime's final mute readback. A fresh Start owns its own mute.
            return createDisconnectedSnapshot(configured?.micMuted);
        }
        return configured;
    };

    const publishStopRefusal = (binding: VoiceRecoveryBinding, error: unknown, failedSwitch?: FailedAdapterSwitch) => {
        const failureCode = readSafeVoiceRuntimeFailureCode(error);
        if (isAbortError(error) && failureCode === null) return;
        const failure = createVoiceMachineError({ kind: 'service_temporarily_unavailable',
            reason: 'voice_previous_session_stop_failed', cause: error });
        recoveryBinding = { ...binding, stopRefusal: { failure, failedSwitch } };
        recordVoiceRuntimeFailure(binding.providerId, 'unstarted', 'service_temporarily_unavailable',
            failureCode ?? 'voice_previous_session_stop_failed', undefined, undefined, failure.failureCause);
    };

    const settleSwitchStop = (adapter: VoiceAdapterController, sessionId: string, stopping: Promise<void>): Promise<void> => {
        return stopping.catch(error => {
            const pending = pendingAdapterSwitch;
            if (disposed || pending?.sourceAdapterId !== adapter.id || pending.sessionId !== sessionId || pending.startRequested) return;
            pendingAdapterSwitch = null;
            publishStopRefusal({
                providerId: configuredProviderId ?? adapter.id,
                sessionId,
                requestedTargetSessionAddress: pending.requestedTargetSessionAddress,
            }, error, { adapter, pending });
        }).finally(() => { publishSnapshot(); });
    };

    const reconcilePendingSwitch = () => {
        if (disposed) {
            pendingAdapterSwitch = null;
            return;
        }
        const pending = pendingAdapterSwitch;
        if (pending) {
            if (
                pending.targetAdapterId
                && pending.startRequested
                && publishedSnapshot.adapterId === pending.targetAdapterId
                && publishedSnapshot.status !== 'disconnected'
            ) {
                const targetAdapter = resolveAttemptAdapter(pending.targetAdapterId);
                if (!targetAdapter) {
                    pendingAdapterSwitch = null;
                    return;
                }
                const toolSetChangedDuringRestart = pending.restartForCurrentUiContextTools
                    && pending.startedCurrentUiContextToolSetEnabled !== null
                    && currentUiContextToolSetEnabled !== null
                    && pending.startedCurrentUiContextToolSetEnabled !== currentUiContextToolSetEnabled
                    && requiresCurrentUiContextToolSetReplacement(targetAdapter);
                if (!toolSetChangedDuringRestart) {
                    pendingAdapterSwitch = null;
                    return;
                }
                pendingAdapterSwitch = {
                    muteChoice: pending.muteChoice,
                    sourceAdapterId: targetAdapter.id,
                    conversationSelection: recoveryBinding?.conversationSelection,
                    sessionId: pending.sessionId,
                    requestedTargetSessionAddress: pending.requestedTargetSessionAddress,
                    targetAdapterId: targetAdapter.id,
                    startRequested: false,
                    sourceDisconnectObserved: false,
                    restartForCurrentUiContextTools: true,
                    startedCurrentUiContextToolSetEnabled: null,
                };
                void settleSwitchStop(targetAdapter, pending.sessionId, stopAdapter(targetAdapter, pending.sessionId));
                return;
            }

            const sourceStillOwnsSession =
                publishedSnapshot.adapterId === pending.sourceAdapterId && publishedSnapshot.status !== 'disconnected';
            if (sourceStillOwnsSession) {
                return;
            }

            if (pending.startRequested) {
                return;
            }

            // Adapters may publish `disconnected` before their Stop promise
            // settles. Keep this existing serialized hand-off behind that
            // exact Stop so capture/connectivity admission is released before
            // the replacement attempt starts.
            if (adapterStopPromises.has(adapterStopKey(pending.sourceAdapterId, pending.sessionId))) {
                return;
            }

            const targetAdapterId = configuredProviderId === 'off' ? null : configuredProviderId;
            if (
                !targetAdapterId
                || (
                    targetAdapterId === pending.sourceAdapterId
                    && !pending.restartForCurrentUiContextTools
                )
            ) {
                pendingAdapterSwitch = null;
                return;
            }

            const targetAdapter = getRegistry().get(targetAdapterId);
            if (!targetAdapter) {
                pendingAdapterSwitch = null;
                // The source has completed Stop. Admit the missing handoff leaf
                // through the same activation and connecting projection as Start.
                void startConfiguredAdapter(
                    pending.requestedTargetSessionAddress,
                    targetAdapterId === pending.sourceAdapterId ? pending.conversationSelection : undefined,
                    undefined,
                    pending.muteChoice,
                ).catch(() => {}).finally(() => { publishSnapshot(); });
                return;
            }

            const startedSwitch: PendingAdapterSwitch = {
                ...pending,
                targetAdapterId,
                startRequested: true,
                startedCurrentUiContextToolSetEnabled:
                    pending.restartForCurrentUiContextTools
                        ? currentUiContextToolSetEnabled
                        : null,
            };
            pendingAdapterSwitch = startedSwitch;
            void startAdapter(
                targetAdapter,
                pending.sessionId,
                pending.requestedTargetSessionAddress,
                undefined,
                targetAdapterId === pending.sourceAdapterId ? pending.conversationSelection : undefined,
                undefined,
                pending.muteChoice,
            )
                .catch(() => {
                    // A failed target start must not leave a dangling pending
                    // switch pinning the published snapshot to `disconnected`
                    // forever; clear it if it is still ours.
                    if (pendingAdapterSwitch === startedSwitch) {
                        pendingAdapterSwitch = null;
                    }
                })
                .finally(() => {
                    publishSnapshot();
                    // If the target start settled without ever reaching a
                    // connected snapshot (rejected, or resolved without
                    // connecting), drop the dangling switch and republish a
                    // clean disconnected snapshot. A successful connect already
                    // cleared `pendingAdapterSwitch` via reconcilePendingSwitch.
                    if (pendingAdapterSwitch === startedSwitch && publishedSnapshot.status === 'disconnected') {
                        pendingAdapterSwitch = null;
                        publishSnapshot();
                    }
                });
            return;
        }

        if (
            recoveryBinding?.stopRefusal
            || publishedSnapshot.status === 'disconnected'
            || !publishedSnapshot.adapterId
            || publishedSnapshot.adapterId === configuredProviderId
            || !publishedSnapshot.sessionId
        ) {
            return;
        }

        const sourceAdapter = resolveAttemptAdapter(publishedSnapshot.adapterId);
        if (!sourceAdapter) {
            return;
        }
        // End cancels replacement intent while the source still owns input.
        // Keeping Stop visible must not recreate the cancelled provider switch.
        if (adapterStopPromises.get(adapterStopKey(sourceAdapter.id, publishedSnapshot.sessionId))?.retireAttempt) {
            return;
        }

        pendingAdapterSwitch = {
            muteChoice: resolveMuteAttemptOwner({ adapter: sourceAdapter, snapshot: publishedSnapshot }).choice,
            sourceAdapterId: publishedSnapshot.adapterId,
            sessionId: publishedSnapshot.sessionId,
            requestedTargetSessionAddress:
                attemptConnectivityLease?.adapter === sourceAdapter
                && attemptConnectivityLease.sessionId === publishedSnapshot.sessionId
                    ? attemptConnectivityLease.requestedTargetSessionAddress
                    : null,
            targetAdapterId: null,
            startRequested: false,
            sourceDisconnectObserved: false,
            restartForCurrentUiContextTools: false,
            startedCurrentUiContextToolSetEnabled: null,
        };

        void settleSwitchStop(sourceAdapter, publishedSnapshot.sessionId, stopAdapter(sourceAdapter, publishedSnapshot.sessionId));
    };

    const publishSnapshot = () => {
        if (disposed) {
            return publishedSnapshot;
        }
        const previousSnapshot = publishedSnapshot;
        publishedSnapshot = computeSnapshot();
        if (publishedSnapshot.errorRecoveryAction === 'retry'
            && !resolveConfiguredRecoveryBinding() && !resolveOwnedAdapter()) {
            // Terminal adapter errors can outlive the authority to retry their attempt.
            publishedSnapshot = { ...publishedSnapshot, errorRecoveryAction: 'none' };
        }
        const startAttempt = startingAdapter;
        const replacementMuteOwner = startAttempt?.muteOwner;
        if (publishedSnapshot.status === 'connecting' && publishedSnapshot.canStop) {
            const choice = pendingStart?.muteChoice ?? (
                replacementMuteOwner && replacementMuteOwner.adapter.id === publishedSnapshot.adapterId
                && replacementMuteOwner.sessionId === publishedSnapshot.sessionId
                    ? replacementMuteOwner.choice : undefined
            );
            if (choice) {
                publishedSnapshot = { ...publishedSnapshot, canMuteWhileConnecting: true, micMuted: choice.userMuted };
            }
        }
        if (recoveryBinding?.providerId === publishedSnapshot.adapterId
            && recoveryBinding.sessionId === publishedSnapshot.sessionId
            && (publishedSnapshot.canStop || canDismissVoiceSessionFailedAttempt(publishedSnapshot))) {
            publishedSnapshot = { ...publishedSnapshot, recoveryTarget: recoveryBinding.recoveryTarget ?? null };
        } else if (publishedSnapshot.canStop && previousSnapshot.adapterId === publishedSnapshot.adapterId
            && previousSnapshot.sessionId === publishedSnapshot.sessionId
            && previousSnapshot.recoveryTarget !== undefined) {
            // Next-provider selection retires retry intent before physical Stop
            // settles. The still-owned attempt keeps its admitted context.
            publishedSnapshot = { ...publishedSnapshot, recoveryTarget: previousSnapshot.recoveryTarget };
        }
        if (publishedSnapshot.status === 'disconnected' || publishedSnapshot.canStop !== true) {
            if (muteAttemptOwner && recoveryBinding?.providerId === muteAttemptOwner.adapter.id
                && recoveryBinding.sessionId === muteAttemptOwner.sessionId) {
                recoveryBinding = { ...recoveryBinding, startMuted: muteAttemptOwner.choice.userMuted };
            }
            // Retry keeps the person's mute choice. Native suspension leases end with this attempt.
            muteAttemptOwner = null;
            // A Start owns connectivity before the adapter has an active
            // snapshot. Initial/retiring snapshot emissions during that
            // interval must not tear the lease out from under the pending
            // provider watch. Start failure/settlement owns that release.
            if (!startingAdapter && adapterStopPromises.size === 0) {
                releaseAttemptConnectivityLease();
            }
        }
        if (
            startAttempt
            && publishedSnapshot.adapterId === startAttempt.adapter.id
            && publishedSnapshot.sessionId === startAttempt.expectedSnapshotSessionId
            && publishedSnapshot.canStop === true
        ) {
            startAttempt.observedActiveTransition = true;
            if (replacementMuteOwner) muteAttemptOwner = replacementMuteOwner;
        }
        const admission = realtimeCaptureAdmission;
        if (admission) {
            const snapshot = admission.adapter.getSnapshot();
            if (snapshot.status === 'disconnected' || snapshot.canStop !== true) {
                releaseRealtimeCaptureAdmission({
                    adapterId: admission.adapterId,
                    sessionId: admission.sessionId,
                });
            } else if (
                !retiredAttemptStopStarted
                && getRegistry().get(admission.adapterId) !== admission.adapter
            ) {
                /*
                 * The projection that owned this adapter has withdrawn it, so
                 * nothing will ask it to stop through selection any more. Retire
                 * the attempt through the same coalesced Stop the surface uses:
                 * its settlement — not registry absence — is what releases
                 * capture admission and lets this owner publish idle.
                 */
                retiredAttemptStopStarted = true;
                void stopAdapter(admission.adapter, admission.sessionId).finally(() => {
                    publishSnapshot();
                });
            }
        }
        if (isVoiceSessionSnapshotEqual(previousSnapshot, publishedSnapshot)) {
            publishedSnapshot = previousSnapshot;
        } else {
            reconcileWaitingCue();
            emitChange();
        }
        reconcilePendingSwitch();
        return publishedSnapshot;
    };

    function refreshAdapterSubscriptions(): void {
        const adapters = listAttemptAdapters();
        const currentAdapters = new Set(adapters);
        for (const [adapter, unsubscribe] of adapterUnsubs) {
            if (currentAdapters.has(adapter)) continue;
            adapterUnsubs.delete(adapter);
            try { unsubscribe(); } catch { /* ignore teardown failures */ }
        }
        for (const adapter of adapters) {
            if (adapterUnsubs.has(adapter)) continue;
            const unsubscribe = adapter.subscribe?.(() => publishSnapshot());
            if (typeof unsubscribe === 'function') adapterUnsubs.set(adapter, unsubscribe);
        }
    }

    const stopForCurrentUiContextToolSetRestart = (
        adapter: VoiceAdapterController,
        sessionId: string,
    ): Promise<void> => {
        const stopping = (async () => {
            await stopAdapter(adapter, sessionId);
            const pending = pendingAdapterSwitch;
            if (
                pending?.restartForCurrentUiContextTools
                && pending.sourceAdapterId === adapter.id
                && pending.sessionId === sessionId
                && !pending.startRequested
                && adapter.getSnapshot().status !== 'disconnected'
            ) {
                // A prior stop may have been coalesced while its replacement
                // reached connected. Retire that now-current attachment rather
                // than leaving this newer disclosure transition stranded.
                await stopAdapter(adapter, sessionId);
            }
        })();
        return settleSwitchStop(adapter, sessionId, stopping);
    };

    const cancelPendingAdapterSwitch = (): StartingAdapter | null => {
        const pending = pendingAdapterSwitch;
        if (!pending) {
            return null;
        }
        pendingAdapterSwitch = null;
        const startAttempt = startingAdapter;
        if (
            startAttempt
            && startAttempt.adapter.id === pending.targetAdapterId
            && startAttempt.sessionId === pending.sessionId
        ) {
            return startAttempt;
        }
        return null;
    };

    const startConfiguredAdapter = async (
        requestedTargetSessionAddress: SessionAddress | null,
        conversationSelection?: VoiceConversationSelection,
        startMuted?: boolean,
        muteChoice?: MuteChoice,
    ): Promise<void> => {
        const sessionId = requestedTargetSessionAddress?.sessionId ?? '';
        let adapter = resolveConfiguredAdapter();
        const providerId = configuredProviderId;
        const bundledNative = !!providerId && isBundledAgentSessionRealtimeProvider(providerId);
        const exactSession = bundledNative && resolveVoiceExecutionRoot(requestedTargetSessionAddress) !== null;
        const state = storage.getState();
        const machine = !adapter && !exactSession ? resolveVoiceExecutionMachineSelectionFromState(state) : null;
        const catalogEntry = providerId && providerId !== 'off' && (bundledNative || machine)
            ? createDefaultVoiceProviderRegistry().get(providerId) : null;
        const entry = machine && providerId && providerId !== 'off'
            ? catalogEntry ?? getBundledVoiceProviderEntry(providerId) : null;
        const projectedSettings = entry
            ? projectVoiceProviderSettings(entry, voiceSettingsParse(state.settings.voiceSettingsV1).providers[entry.providerId] ?? null)
            : null;
        const settings = isVoiceProviderSettingsProjectionCurrent(projectedSettings) ? projectedSettings : null;
        let credentialSourceKind: ReturnType<typeof resolveConversationCredentialSourceKind> = null;
        if (entry?.kind === 'voice.conversation-provider.v1' && entry.declaration?.credentials
            && settings?.requirements?.includes('credential') !== false) {
            const scope = selectActiveServerAccountScopeForServer(state.settingsScope, getAppliedActiveServerSnapshot().serverId);
            const purposes = getConnectedAccountCatalogValue(scope, 'purposes');
            try {
                credentialSourceKind = resolveConversationCredentialSourceKind(
                    entry, state.settings, purposes.status === 'ready' && !purposes.stale ? purposes.value : null,
                );
            } catch {
                // Acquisition owns the typed credential refusal; allow no route exemption here.
            }
        }
        const readiness = machine && entry
            ? resolveVoiceConversationAdapterMachineReadiness({
                entry,
                credentialSourceKind,
                modeId: settings?.modeId,
                settingsRequirements: settings?.requirements,
                role: 'realtime_conversation',
                executionMachine: projectVoiceExecutionMachineReadiness(machine.kind, machine.kind === 'none' ? null : machine.machineId),
            }) : null;
        // A warm bundled executable does not re-admit a service the catalog withdrew.
        let failure = bundledNative && !catalogEntry ? createVoiceMachineError({
            kind: 'service_temporarily_unavailable',
            reason: 'provider_unavailable',
        }) : readiness ? createVoiceMachineError({
            kind: readiness.recoveryAction === 'select_execution_machine' ? 'execution_machine_unavailable' : 'service_temporarily_unavailable',
            reason: readiness.code,
        }) : undefined;
        const useBundledKey = credentialSourceKind === 'savedSecret' && machine?.kind !== 'resolved';
        const projectedActivation = !failure && !adapter && providerId && providerId !== 'off' && !bundledNative && !useBundledKey
            ? getCurrentAppShellVoiceProviderActivation(providerId) : null;
        if (!failure && !adapter && providerId && providerId !== 'off' && (projectedActivation || deps?.activateProvider)) {
            const request = { waitingFor: 'activation' as const, providerId, conversationSelection, startMuted, muteChoice,
                sessionId: sessionId.trim() || VOICE_AGENT_GLOBAL_SESSION_ID, requestedTargetSessionAddress };
            pendingStart = request;
            publishSnapshot();
            try {
                await (projectedActivation ?? deps?.activateProvider?.(providerId));
            } catch (error) {
                failure = createVoiceMachineError({
                    kind: 'service_temporarily_unavailable',
                    reason: readSafeVoiceRuntimeFailureCode(error) ?? 'voice_provider_adapter_not_registered',
                    cause: error,
                });
            }
            if (disposed || pendingStart !== request || configuredProviderId !== providerId) return;
            pendingStart = null;
            adapter = resolveConfiguredAdapter();
        }
        startMuted = muteChoice?.userMuted ?? startMuted;
        if (failure || !adapter) {
            /*
             * A selected provider whose adapter is absent from the registry —
             * withdrawn while its plugin projection re-installs, or never
             * registered — must refuse Start before capture admission and name
             * that refusal through this lifecycle owner.
             */
            if (configuredProviderId !== null && configuredProviderId !== 'off') {
                const unavailable: VoiceRecoveryBinding = {
                    conversationSelection,
                    startMuted,
                    providerId: configuredProviderId,
                    sessionId: sessionId.trim() || VOICE_AGENT_GLOBAL_SESSION_ID,
                    requestedTargetSessionAddress,
                    failure,
                };
                if (
                    recoveryBinding?.providerId === unavailable.providerId
                    && recoveryBinding.failure?.reason === failure?.reason
                    && recoveryBinding.conversationSelection === conversationSelection
                    && recoveryBinding.startMuted === startMuted
                    && recoveryBinding.sessionId === unavailable.sessionId
                    && (
                        recoveryBinding.requestedTargetSessionAddress
                            === unavailable.requestedTargetSessionAddress
                        || areSessionAddressesEqual(
                            recoveryBinding.requestedTargetSessionAddress,
                            unavailable.requestedTargetSessionAddress,
                        )
                    )
                ) {
                    return;
                }
                recoveryBinding = unavailable;
                recordVoiceRuntimeFailure(
                    configuredProviderId,
                    'unstarted',
                    failure?.kind ?? 'adapter_unavailable',
                    failure?.reason ?? 'voice_provider_adapter_not_registered',
                );
                publishSnapshot();
            }
            return;
        }
        if (suppressedTerminalFailureAdapterId === adapter.id) {
            suppressedTerminalFailureAdapterId = null;
        }
        const startAttempt = createStartingAdapter(adapter, sessionId, requestedTargetSessionAddress);
        try {
            await startAdapter(adapter, sessionId, requestedTargetSessionAddress, startAttempt, conversationSelection, startMuted, muteChoice);
        } catch (error) {
            const settledSnapshot = publishedSnapshot;
            const isCurrentPublishedFailure = configuredProviderId === adapter.id
                && startAttempt.observedActiveTransition
                && settledSnapshot.adapterId === adapter.id
                && settledSnapshot.sessionId === startAttempt.expectedSnapshotSessionId
                && isTerminalRetryableRecovery(settledSnapshot);
            /*
             * Realtime adapters publish their terminal recovery before
             * rejecting the Start. That is an expected, already-visible
             * attempt outcome: consumers recover from the snapshot, while
             * surfacing the rejection again through fire-and-forget makes
             * Expo hide that recovery behind its development error overlay.
             *
             * The terminal snapshot must follow this Start's own active
             * transition for its exact control session and name the same
             * safe error code. Every other rejection remains observable:
             * a prior error republished by the registry, a provider
             * switch, cancellation, a non-retryable recovery, an
             * unexpected rejection after a recovery snapshot, and a
             * failure that never entered this current attempt.
             */
            if (
                !isAbortError(error)
                && isCurrentPublishedFailure
                && settledSnapshot.errorCode === readSafeVoiceRuntimeFailureCode(error)
            ) {
                return;
            }
            throw error;
        }
    };

    const cancelPendingStart = (): boolean => {
        if (!pendingStart) return false;
        const request = pendingStart;
        pendingStart = null;
        // A preceding Stop can still report a refusal after the queued Start is cancelled.
        recoveryBinding = request.waitingFor === 'retirement' ? request : null;
        deps?.cancelRetiringAttempt?.();
        for (const stop of adapterStopPromises.values()) {
            if (stop.retireAttempt) stop.controller.abort();
        }
        publishSnapshot();
        return true;
    };

    const toggle = async (requestedTargetSessionAddress: SessionAddress | null, conversationSelection?: VoiceConversationSelection, startMuted?: boolean): Promise<void> => {
        if (disposed) return;
        const pending = pendingStart;
        if (pending && cancelPendingStart() && (pending.requestedTargetSessionAddress === requestedTargetSessionAddress
            || areSessionAddressesEqual(pending.requestedTargetSessionAddress, requestedTargetSessionAddress))) return;
        if (recoveryBinding?.stopRefusal) recoveryBinding = null;
        if (startingAdapter && publishedSnapshot.status === 'connecting' && requestedTargetSessionAddress
            && !areSessionAddressesEqual(startingAdapter.requestedTargetSessionAddress, requestedTargetSessionAddress)) {
            void endAdapterAttempt(startingAdapter.adapter, startingAdapter.sessionId).catch(() => undefined);
        }
        // A provider can publish disconnected before its physical Stop settles.
        // The Stop record stays authoritative even if the person cancels a waiting Start.
        const startingFromIdle = publishedSnapshot.status === 'disconnected' && !startingAdapter;
        const retiringStops = [...adapterStopPromises.values()]
            .filter((stop) => stop.retireAttempt || (startingFromIdle && !stop.failed))
            .map((stop) => stop.failed
                ? stopAdapter(stop.adapter, stop.sessionId, true, stop.reason)
                : stop.completion);
        if (retiringAttempt) retiringStops.push(retiringAttempt);
        if (retiringStops.length > 0) {
            if (configuredProviderId === null || configuredProviderId === 'off') return;
            if (startingFromIdle) cancelPendingAdapterSwitch();
            const request = {
                waitingFor: 'retirement' as const,
                conversationSelection,
                startMuted,
                providerId: configuredProviderId,
                sessionId: requestedTargetSessionAddress?.sessionId.trim() || VOICE_AGENT_GLOBAL_SESSION_ID,
                requestedTargetSessionAddress,
            };
            pendingStart = request;
            publishSnapshot();
            try {
                // Acknowledgement owns no capture: the same retiring Stop must settle first.
                await Promise.all(retiringStops);
                if (disposed || pendingStart !== request) return;
                pendingStart = null;
                // The queued Connecting snapshot hid the retiring adapter's terminal state.
                // Publish that state so the store ends its lifetime before the new Start.
                publishSnapshot();
                await startConfiguredAdapter(request.requestedTargetSessionAddress, request.conversationSelection, request.startMuted);
            } catch (error) {
                if (disposed || configuredProviderId !== request.providerId
                    || (pendingStart !== request && recoveryBinding !== request)) return;
                if (pendingStart === request) cancelPendingStart();
                publishStopRefusal(request, error);
            } finally {
                if (pendingStart === request) pendingStart = null;
                publishSnapshot();
            }
            return;
        }
        const sessionId = requestedTargetSessionAddress?.sessionId ?? '';
        const cancelledSwitchStart = cancelPendingAdapterSwitch();
        const owned = resolveOwnedAdapter();
        if (owned) {
            recordVoiceSessionEndReason(owned.adapter.id, owned.snapshot.sessionId ?? sessionId, { kind: 'stopped' });
            await endAdapterAttempt(owned.adapter, owned.snapshot.sessionId ?? sessionId);
            return;
        }
        if (cancelledSwitchStart) {
            await endAdapterAttempt(cancelledSwitchStart.adapter, cancelledSwitchStart.sessionId);
            return;
        }
        const pendingStartAttempt = startingAdapter;
        if (pendingStartAttempt) {
            // A failure can show while its Start still waits for an answer: this press then asks for a new one.
            const startAgain = isTerminalRetryableRecovery(publishedSnapshot);
            await endAdapterAttempt(pendingStartAttempt.adapter, pendingStartAttempt.sessionId);
            if (!startAgain) return;
        }
        await startConfiguredAdapter(requestedTargetSessionAddress, conversationSelection, startMuted);
    };
    refreshAdapterSubscriptions();
    const unsubscribeWaitingPreference = storage.subscribe(reconcileWaitingCue, { settings: ['voice'] });
    const unsubscribeRegistry = getRegistry().subscribe?.(() => {
        refreshAdapterSubscriptions();
        const withdrawnStart = startingAdapter;
        if (
            withdrawnStart
            && getRegistry().get(withdrawnStart.adapter.id) !== withdrawnStart.adapter
        ) {
            // Stop immediately at withdrawal. The post-Start currentness check
            // above repeats Stop after a late successful settlement, which is
            // necessary when the provider's first cancellation settles before
            // its pending setup promise does.
            void stopAdapter(withdrawnStart.adapter, withdrawnStart.sessionId).finally(() => {
                publishSnapshot();
            });
        }
        publishSnapshot();
    });
    if (retiringAttempt) {
        const finishRetirement = () => {
            retiringAttempt = null;
            publishSnapshot();
        };
        void retiringAttempt.then(finishRetirement, finishRetirement);
    }

    const bindDisposalCancellation = (completion: Promise<void>, signal?: AbortSignal): Promise<void> => {
        if (!signal) return completion;
        const abort = () => {
            deps?.cancelRetiringAttempt?.();
            for (const stop of adapterStopPromises.values()) stop.controller.abort();
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        const release = () => signal.removeEventListener('abort', abort);
        void completion.then(release, release);
        return completion;
    };

    const controller: VoiceSessionLifecycleController = {
        observeSyncedConversationMessages: (address, messages) => {
            if (!disposed) deps?.onSyncedConversationMessages?.(address, messages);
        },
        bargeIn: async (sessionId) => {
            if (disposed) return;
            const owned = resolveOwnedAdapter();
            if (!owned?.adapter.bargeIn) return;
            await owned.adapter.bargeIn({ sessionId: owned.snapshot.sessionId ?? sessionId });
        },
        dispose: (signal) => {
            if (disposePromise) return bindDisposalCancellation(disposePromise, signal);
            cancelPendingStart();
            const owned = resolveOwnedAdapter();
            const disposalTargets = new Map<string, Readonly<{
                adapter: VoiceAdapterController;
                sessionId: string;
            }>>();
            if (owned) {
                const sessionId = owned.snapshot.sessionId ?? publishedSnapshot.sessionId ?? '';
                disposalTargets.set(`${owned.adapter.id}\u0000${sessionId}`, {
                    adapter: owned.adapter,
                    sessionId,
                });
            }
            if (startingAdapter) {
                disposalTargets.set(
                    `${startingAdapter.adapter.id}\u0000${startingAdapter.sessionId}`,
                    startingAdapter,
                );
            }
            const admission = realtimeCaptureAdmission;
            if (admission) {
                disposalTargets.set(`${admission.adapter.id}\u0000${admission.sessionId}`, {
                    adapter: admission.adapter,
                    sessionId: admission.sessionId,
                });
            }
            disposed = true;
            unsubscribePrivateEntry();
            unsubscribeWaitingPreference();
            waitingPlayback.interrupt();
            recoveryBinding = null;
            muteAttemptOwner = null;
            heldInput = null;
            pendingAdapterSwitch = null;
            unsubscribeRegistry?.();
            for (const unsub of adapterUnsubs.values()) {
                try {
                    unsub();
                } catch {
                    // ignore unsubscribe failures during teardown
                }
            }
            adapterUnsubs.clear();
            listeners.clear();
            const disposal = (async () => {
                const pendingStops = [...adapterStopPromises.values()].map((stop) => stop.completion);
                if (retiringAttempt) pendingStops.push(retiringAttempt);
                if (disposalTargets.size === 0) {
                    await Promise.allSettled(pendingStops);
                    releaseRealtimeCaptureAdmission();
                    releaseAttemptConnectivityLease();
                    return;
                }
                await Promise.allSettled(
                    [...pendingStops, ...[...disposalTargets.values()].map(
                        async (target) => await stopAdapter(target.adapter, target.sessionId),
                    )],
                );
                releaseRealtimeCaptureAdmission();
                releaseAttemptConnectivityLease();
            })();
            disposePromise = disposal;
            return bindDisposalCancellation(disposal, signal);
        },
        getSnapshot: () => publishedSnapshot,
        getAttemptTargetSessionAddress: () => {
            const binding = publishedSnapshot.sessionId ? resolveVoiceBindingBySessionId({
                sessionId: publishedSnapshot.sessionId,
                adapterId: publishedSnapshot.adapterId,
            }) : null;
            const target = pendingStart ? pendingStart.requestedTargetSessionAddress
                : binding ? binding.targetSessionAddress
                : startingAdapter?.requestedTargetSessionAddress
                ?? attemptConnectivityLease?.requestedTargetSessionAddress
                ?? recoveryBinding?.requestedTargetSessionAddress ?? null;
            // Binding resolution normalizes addresses; external-store readers need a stable snapshot.
            if (!areSessionAddressesEqual(attemptTargetSnapshot, target)) attemptTargetSnapshot = target;
            return attemptTargetSnapshot;
        },
        getConfiguredProviderId: () => configuredProviderId,
        interrupt: async (sessionId) => {
            if (disposed) return;
            const owned = resolveOwnedAdapter();
            if (!owned) return;
            await owned.adapter.interrupt({ sessionId: owned.snapshot.sessionId ?? sessionId });
        },
        commitInput: async (sessionId) => {
            if (disposed) return;
            const owned = resolveOwnedAdapter();
            if (!owned || owned.snapshot.sessionId !== sessionId
                || owned.snapshot.status !== 'connected'
                || owned.snapshot.canCommitInput !== true) return;
            await owned.adapter.commitInput?.({ sessionId });
        },
        beginHoldToTalk: (sessionId) => {
            if (disposed) return null;
            const owned = resolveOwnedAdapter();
            if (!owned || owned.snapshot.sessionId !== sessionId
                || owned.snapshot.status !== 'connected' || owned.snapshot.canHoldToTalk !== true
                || resolveMuteAttemptOwner(owned).suspensions.size > 0) return null;
            const handle = owned.adapter.beginHoldToTalk?.({ sessionId }) ?? null;
            if (!handle) return null;
            const finish = async (outcome: 'release' | 'cancel') => {
                try { await handle[outcome](); }
                finally {
                    if (heldInput?.handle === wrapper) {
                        heldInput = null;
                        publishSnapshot();
                    }
                }
            };
            const wrapper: VoiceCaptureHold = Object.freeze({ ready: handle.ready, closeCapture: handle.closeCapture,
                release: () => finish('release'), cancel: () => finish('cancel') });
            heldInput = { sessionId, adapter: owned.adapter, handle: wrapper };
            // The adapter says when the held microphone is open; opening it is no event of its machine.
            void handle.ready.then(publishSnapshot, () => undefined);
            return wrapper;
        },
        closeHoldCapture: (expected) => {
            const held = heldInput;
            const owned = resolveOwnedAdapter();
            if (!held || (expected && held.handle !== expected)
                || owned?.adapter !== held.adapter || owned.snapshot.sessionId !== held.sessionId) return null;
            // Settlement observes any failure. The track closes before provider work settles.
            void held.handle.closeCapture().catch(() => undefined);
            publishSnapshot();
            return held.handle;
        },
        rearmAfterCredentialAuthorityChange: (options) => {
            if (disposed) return;
            const cancelledPendingStart = pendingStart !== null && (options?.exactSessionAccountScopeChanged === true
                || (options?.globalBindingAuthorityChanged === true && pendingStart.sessionId === VOICE_AGENT_GLOBAL_SESSION_ID));
            if (cancelledPendingStart) cancelPendingStart();
            if (options?.exactSessionAccountScopeChanged === true) {
                // A queued provider/tool-set transition belongs to the Account
                // authority that admitted it. Retire that intent before an
                // in-flight source stop can settle and reconcile the target.
                pendingAdapterSwitch = null;
            }
            const invalidatedGlobalRecovery = options?.globalBindingAuthorityChanged === true
                && recoveryBinding?.sessionId === VOICE_AGENT_GLOBAL_SESSION_ID;
            if (options?.exactSessionAccountScopeChanged === true || invalidatedGlobalRecovery) {
                const hadStopRefusal = recoveryBinding?.stopRefusal !== undefined;
                recoveryBinding = null;
                if (hadStopRefusal || options?.exactSessionAccountScopeChanged === true) publishSnapshot();
            } else if (cancelledPendingStart) {
                publishSnapshot();
            }
            const owned = resolveOwnedAdapter();
            const stopTargets = new Map<string, Readonly<{
                adapter: VoiceAdapterController;
                sessionId: string;
            }>>();
            // Credential/settings revisions only rearm a terminal auth
            // presentation for a later explicit Start, so an ordinary provider
            // keeps its admitted attempt. A server-Account scope change is not
            // credential currentness: it retires every starting or attached
            // attempt, whatever provider owns it. Global-binding changes stay
            // specific to the global Agent session, which this owner
            // classifies from its start/attachment session id.
            const fencesSession = (sessionId: string): boolean => (
                options?.exactSessionAccountScopeChanged === true
                || (
                    options?.globalBindingAuthorityChanged === true
                    && sessionId === VOICE_AGENT_GLOBAL_SESSION_ID
                )
            );
            if (startingAdapter && fencesSession(startingAdapter.sessionId)) {
                stopTargets.set(
                    `${startingAdapter.adapter.id}\u0000${startingAdapter.sessionId}`,
                    startingAdapter,
                );
            }
            if (owned) {
                const sessionId = owned.snapshot.sessionId ?? publishedSnapshot.sessionId ?? '';
                if (fencesSession(sessionId)) {
                    stopTargets.set(`${owned.adapter.id}\u0000${sessionId}`, {
                        adapter: owned.adapter,
                        sessionId,
                    });
                }
            }
            if (stopTargets.size > 0) {
                void Promise.allSettled(
                    [...stopTargets.values()].map(
                        async (target) => await stopAdapter(target.adapter, target.sessionId),
                    ),
                ).then(() => {
                    publishSnapshot();
                });
                return;
            }
            const fixedAgentAuthRepaired = options?.agentDefaultAuthorityChanged === true
                && canDismissVoiceSessionFailedAttempt(publishedSnapshot)
                && publishedSnapshot.errorCode === 'authentication_required'
                && publishedSnapshot.errorMessage === 'agent_signed_out';
            const providerAuthRepaired = options?.providerCredentialAuthorityChanged !== false
                && isTerminalProviderAuthFailure(publishedSnapshot);
            const agentSelectionRepaired = options?.configuredAgentTarget?.ok === true
                && publishedSnapshot.adapterId === 'local_conversation'
                && canDismissVoiceSessionFailedAttempt(publishedSnapshot)
                && publishedSnapshot.errorCode === 'provider_setup_required'
                && publishedSnapshot.errorMessage?.toLowerCase() === VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE;
            if (!providerAuthRepaired && !fixedAgentAuthRepaired && !agentSelectionRepaired) return;
            suppressedTerminalFailureAdapterId = publishedSnapshot.adapterId;
            publishSnapshot();
        },
        sendContextUpdate: (sessionId, update) => {
            if (disposed) return;
            const owned = resolveOwnedAdapter();
            if (owned) {
                owned.adapter.sendContextUpdate({ sessionId: owned.snapshot.sessionId ?? sessionId, update });
                return;
            }

            const adapter = resolveConfiguredAdapter();
            if (!adapter) return;
            adapter.sendContextUpdate({ sessionId, update });
        },
        setConfiguredProviderId: (providerId) => {
            if (disposed || providerId === configuredProviderId) return;
            cancelPendingStart();
            if (canDismissVoiceSessionFailedAttempt(publishedSnapshot)) {
                suppressedTerminalFailureAdapterId = publishedSnapshot.adapterId;
            }
            recoveryBinding = null;
            configuredProviderId = providerId;
            if (publishedSnapshot.adapterId !== providerId) {
                retireVoiceSessionAttempt(publishedSnapshot.adapterId, publishedSnapshot.sessionId);
            }
            publishSnapshot();
        },
        setCurrentUiContextToolSetEnabled: (enabled) => {
            if (disposed || currentUiContextToolSetEnabled === enabled) return;
            const previous = currentUiContextToolSetEnabled;
            currentUiContextToolSetEnabled = enabled;
            if (previous === null) return;

            const pending = pendingAdapterSwitch;
            if (pending) {
                if (pending.restartForCurrentUiContextTools) {
                    // Keep this serialized transition current. Realtime and
                    // Local Agent both retire a started stale tool catalog.
                    publishSnapshot();
                }
                if (!pending.restartForCurrentUiContextTools) {
                    const pendingTargetAdapterId = pending.targetAdapterId
                        ?? (configuredProviderId === 'off' ? null : configuredProviderId);
                    const pendingTargetAdapter = pendingTargetAdapterId
                        ? getRegistry().get(pendingTargetAdapterId)
                        : null;
                    if (
                        pendingTargetAdapter
                        && requiresCurrentUiContextToolSetReplacement(pendingTargetAdapter)
                    ) {
                        // A normal provider hand-off has already chosen its
                        // target, but it may have captured the old tool-set
                        // boundary before disclosure became restrictive. Fold
                        // that replacement into this serialized hand-off.
                        pendingAdapterSwitch = {
                            ...pending,
                            restartForCurrentUiContextTools: true,
                            startedCurrentUiContextToolSetEnabled:
                                pending.startRequested ? previous : null,
                        };
                        publishSnapshot();
                    }
                }
                return;
            }

            const owned = resolveOwnedAdapter();
            if (
                !owned
                || !owned.snapshot.sessionId
                || !requiresCurrentUiContextToolSetReplacement(owned.adapter)
            ) {
                return;
            }

            /*
             * Reuse this owner's serialized switch path so a disclosure change
             * that freezes into an active provider/model session retires the
             * exact attempt before constructing its replacement.
             */
            pendingAdapterSwitch = {
                muteChoice: resolveMuteAttemptOwner(owned).choice,
                sourceAdapterId: owned.adapter.id,
                conversationSelection: recoveryBinding?.conversationSelection,
                sessionId: owned.snapshot.sessionId,
                requestedTargetSessionAddress:
                    attemptConnectivityLease?.adapter === owned.adapter
                    && attemptConnectivityLease.sessionId === owned.snapshot.sessionId
                        ? attemptConnectivityLease.requestedTargetSessionAddress
                        : null,
                targetAdapterId: owned.adapter.id,
                startRequested: false,
                sourceDisconnectObserved: false,
                restartForCurrentUiContextTools: true,
                startedCurrentUiContextToolSetEnabled: null,
            };
            void stopForCurrentUiContextToolSetRestart(owned.adapter, owned.snapshot.sessionId);
        },
        setMuted: async (sessionId, muted) => {
            if (disposed || (!muted && isPrivateEntryOpen())) return;
            const owned = resolveOwnedAdapter();
            if (!owned || owned.snapshot.sessionId !== sessionId) {
                const choice = pendingStart?.sessionId === sessionId ? pendingStart.muteChoice
                    : startingAdapter?.expectedSnapshotSessionId === sessionId ? startingAdapter.muteOwner?.choice
                    : pendingAdapterSwitch?.sessionId === sessionId ? pendingAdapterSwitch.muteChoice : undefined;
                if (choice) {
                    choice.userRevision++;
                    choice.userMuted = muted;
                    publishSnapshot();
                }
                return;
            }
            const owner = resolveMuteAttemptOwner(owned);
            const { choice } = owner;
            const previousMuted = choice.userMuted;
            const revision = ++choice.userRevision;
            choice.userMuted = muted;
            if (publishedSnapshot.canMuteWhileConnecting) publishSnapshot();
            try {
                await applyMuteAttemptOwner(owner);
            } catch (error) {
                // A rejected request must not become latent desired state that
                // a later reconnect silently applies. Preserve a newer user
                // choice and otherwise restore the last acknowledged intent.
                if (muteAttemptOwner === owner && choice.userRevision === revision) {
                    choice.userMuted = previousMuted;
                    if (publishedSnapshot.canMuteWhileConnecting) publishSnapshot();
                }
                throw error;
            }
        },
        suspendInput: async (sessionId) => {
            if (disposed) return null;
            const owned = resolveOwnedAdapter();
            if (!owned || owned.snapshot.sessionId !== sessionId) return null;
            const owner = resolveMuteAttemptOwner(owned);
            const token = Object.freeze({});
            owner.suspensions.add(token);
            try {
                const current = await applyMuteAttemptOwner(owner);
                if (!current) {
                    owner.suspensions.delete(token);
                    return null;
                }
            } catch {
                owner.suspensions.delete(token);
                await stopAdapter(owner.adapter, owner.sessionId || sessionId).catch(() => undefined);
                return null;
            }
            let released = false;
            return Object.freeze({
                async release(): Promise<void> {
                    if (released) return;
                    released = true;
                    owner.suspensions.delete(token);
                    if (muteAttemptOwner !== owner) return;
                    try {
                        await applyMuteAttemptOwner(owner);
                    } catch {
                        await stopAdapter(owner.adapter, owner.sessionId || sessionId).catch(() => undefined);
                    }
                },
            });
        },
        dismissFailedAttempt: async (sessionId) => {
            if (disposed || startingAdapter || pendingAdapterSwitch) return;
            const failed = publishedSnapshot;
            if (!canDismissVoiceSessionFailedAttempt(failed) || failed.sessionId !== sessionId || !failed.adapterId) return;
            const adapter = resolveAttemptAdapter(failed.adapterId);
            const failedBinding = recoveryBinding;
            // Reuse terminal rearming and Stop cleanup; acknowledgement does not fabricate a clean End.
            if (adapter) await stopAdapter(adapter, sessionId ?? '', true);
            // A later Start or authority change owns its own recovery; old cleanup cannot acknowledge it.
            if (disposed || recoveryBinding !== failedBinding) return;
            recoveryBinding = null;
            suppressedTerminalFailureAdapterId = failed.adapterId;
            publishSnapshot();
        },
        retry: async (sessionId) => {
            if (disposed) return;
            const owned = resolveOwnedAdapter();
            if (owned) {
                const ownedSessionId = owned.snapshot.sessionId ?? sessionId;
                const requestedTargetSessionAddress =
                    attemptConnectivityLease?.adapter === owned.adapter
                    && attemptConnectivityLease.sessionId === ownedSessionId
                        ? attemptConnectivityLease.requestedTargetSessionAddress
                        : null;
                if (owned.adapter.retry) {
                    await owned.adapter.retry({ sessionId: ownedSessionId, requestedTargetSessionAddress });
                    return;
                }
                await toggle(requestedTargetSessionAddress);
                return;
            }
            const binding = resolveConfiguredRecoveryBinding();
            if (!binding) return;
            const failedSwitch = binding.stopRefusal?.failedSwitch;
            if (failedSwitch) {
                const { adapter, pending } = failedSwitch;
                recoveryBinding = null;
                pendingAdapterSwitch = pending;
                const stopping = pending.restartForCurrentUiContextTools
                    ? stopForCurrentUiContextToolSetRestart(adapter, pending.sessionId)
                    : settleSwitchStop(adapter, pending.sessionId, stopAdapter(adapter, pending.sessionId));
                publishSnapshot();
                await stopping;
                return;
            }
            // Only Machine admission failures populate this binding's failure;
            // provider/adapter retries keep their own recovery path.
            if (binding.failure?.recoveryAction === 'retry') {
                await recoverVoiceExecutionMachine();
                if (disposed || recoveryBinding !== binding) return;
            }
            // The recovery surface's session id is a navigation hint, not
            // authority to retarget the failed attempt or change its Home.
            await toggle(binding.requestedTargetSessionAddress, binding.conversationSelection, binding.startMuted);
        },
        setOutputFocusState: async (sessionId, state) => {
            if (disposed) return 'unsupported';
            const owned = resolveOwnedAdapter();
            if (!owned) return 'unsupported';
            const ownedSessionId = owned.snapshot.sessionId ?? sessionId;
            const attemptAdmission =
                realtimeCaptureAdmission?.adapter === owned.adapter
                && realtimeCaptureAdmission.sessionId === ownedSessionId
                    ? realtimeCaptureAdmission
                    : null;
            if (!owned.adapter.setOutputFocusState) {
                // Local Voice output is not a realtime connection transport;
                // preserve its existing native playback ownership instead of
                // treating a connection-only capability as a second owner.
                if (owned.adapter.engineKind === 'local') return 'applied';
                await stopAdapter(owned.adapter, ownedSessionId).catch(() => undefined);
                return 'unsupported';
            }
            let application: VoiceOutputFocusApplication;
            try {
                application = await owned.adapter.setOutputFocusState({
                    sessionId: ownedSessionId,
                    state,
                });
            } catch {
                application = 'unsupported';
            }
            // A session id is reusable. The captured adapter object is the
            // lifecycle owner's exact incumbent, and capture admission is the
            // attempt identity when the same adapter object starts again. Never
            // let a stale focus result stop either kind of replacement.
            if (
                resolveOwnedAdapter()?.adapter !== owned.adapter
                || (attemptAdmission && realtimeCaptureAdmission !== attemptAdmission)
            ) return 'unsupported';
            if (application === 'applied') return 'applied';
            await stopAdapter(owned.adapter, ownedSessionId).catch(() => undefined);
            return 'unsupported';
        },
        stop: async (sessionId, reason = { kind: 'stopped' }) => {
            if (disposed) return;
            if (cancelPendingStart()) return;
            const cancelledSwitchStart = cancelPendingAdapterSwitch();
            let owned = resolveOwnedAdapter();
            if (!owned) {
                if (cancelledSwitchStart) {
                    await endAdapterAttempt(cancelledSwitchStart.adapter, cancelledSwitchStart.sessionId);
                    return;
                }
                const startAttempt = startingAdapter;
                if (startAttempt) {
                    await endAdapterAttempt(startAttempt.adapter, startAttempt.sessionId);
                    return;
                }
                // A failed turn has already released capture and projects
                // disconnected, but its adapter may still retain execution
                // custody. Explicit End retires that same attempt so the next
                // Start reaches initialization instead of its terminal handle.
                const failed = publishedSnapshot;
                const failedAdapter = canDismissVoiceSessionFailedAttempt(failed) && failed.adapterId
                    ? resolveAttemptAdapter(failed.adapterId)
                    : null;
                if (!failedAdapter) {
                    recoveryBinding = null;
                    return;
                }
                owned = { adapter: failedAdapter, snapshot: failed };
            }
            const ownedSessionId = owned.snapshot.sessionId ?? sessionId;
            recordVoiceSessionEndReason(owned.adapter.id, ownedSessionId, reason);
            try {
                await endAdapterAttempt(owned.adapter, ownedSessionId, reason.kind === 'continued_elsewhere' ? reason.kind : undefined);
            } catch (error) {
                recordVoiceSessionEndReason(owned.adapter.id, ownedSessionId, null);
                throw error;
            }
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        toggle,
    };
    const unsubscribePrivateEntry = subscribeToPrivateEntry(() => {
        const { sessionId } = publishedSnapshot;
        if (sessionId) void controller.setMuted(sessionId, true).catch(() => undefined);
    });
    return controller;
}

import { listVoiceCredentialSavedSecretReferences } from '@/voice/credentials/accountVoiceCredential';
import * as React from 'react';
import type { Href } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Platform } from 'react-native';

import { resolveVoiceConnectRecoveryTarget } from '@/components/voice/surface/resolveVoiceConnectRecoveryTarget';
import {
    resolveCurrentVoiceRuntimePlatform,
    resolveVoiceStartAdmission,
} from '@/components/voice/surface/resolveVoiceStartAdmission';
import { resolveVoiceSnapshotRecoveryAction, resolveVoiceSurfaceRecovery, type VoiceRecoveryIcon } from '@/components/voice/surface/resolveVoiceSurfaceRecovery';
import type { VoiceSurfaceState } from '@/components/voice/surface/resolveVoiceSurfaceState';
import { resolveVoiceSurfaceStatusPresentation } from '@/components/voice/surface/resolveVoiceSurfaceStatusPresentation';
import { useVoiceInputSourceActive } from '@/components/voice/light/VoiceEnergyAppProvider';
import { useVoiceCardStatus } from '@/components/voice/presence/useVoiceWaitingRequests';
import { voiceSurfaceHaptics } from '@/components/voice/surface/voiceSurfaceHaptics';
import { useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { resolveHomeNameOrHost } from '@/components/settings/server/homeDisplayName';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    deriveLatestPendingRequestObservedAtFromSession,
    derivePendingRequestFlagsFromSession,
} from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readSessionRuntimeObservation } from '@/sync/domains/session/sessionRuntimeObservation';
import { areSessionAddressesEqual, normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useDaemonVoiceModelCatalogObservation } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage, useStorage, useActiveServerAccountScope, useSessionSelector, useSetting } from '@/sync/domains/state/storage';
import { EMPTY_STORAGE_SCOPE, type StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { Settings } from '@/sync/domains/settings/settings';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readLocalConversationVoiceSettings, readVoiceProviderSettingsConfig, voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { getSessionStatus, useSessionStatus, type SessionStatus } from '@/utils/sessions/sessionUtils';
import {
    canDismissVoiceSessionFailedAttempt,
    getVoiceSessionAttemptStartedAt,
    getVoiceSessionPresentedAttemptId,
    projectVoiceSnapshotForSession,
    getVoiceSessionFirstSuccessAttemptId,
    getVoiceSessionArrivedAttemptId,
    getVoiceSessionEndedAttempt,
    subscribeToVoiceSessionEndedAttempt,
    getVoiceSessionRestartTarget,
    getVoiceSessionSnapshot,
    subscribeToVoiceSessionSnapshot,
    type VoiceSessionEndedAttempt,
} from '@/voice/session/voiceSessionStore';
import { useNavigationFocusReturn } from '@/utils/navigation/useNavigationFocusReturn';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t, tLoose } from '@/text';
import { resolveVoiceServiceTitle } from '@/voice/registry/voiceProviderPresentation';
import { useVoiceExecutionMachinePresentation } from '@/voice/credentials/useExecutionMachinePresentation';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import { resolveVoiceBindingBySessionId } from '@/voice/binding/resolveVoiceBindingBySessionId';
import { resolveVoiceConversationNavigationAddress } from '@/voice/binding/resolveVoiceConversationNavigationAddress';
import { isVoiceConversationCustodySessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { resolveVoiceSettingsRecoveryTarget } from '@/voice/settings/voiceSettingsRouteFocus';
import { translateVoiceReadiness } from '@/voice/settings/panels/voiceProviderReadinessPresentation';
import { useVoiceSetupDismissed } from '@/voice/settings/setup/useVoiceSetupItem';
import { resolveVoiceMarkEvent, type VoiceMarkEvent } from '@/components/voice/presence/resolveVoiceMarkPose';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceProviderRegistryRevision } from '@/voice/registry/useVoiceProviderRegistryRevision';
import { resolveVoicePresentedProviderId } from '@/voice/settings/resolveVoiceProviderId';
import { resolveVoiceMicCaptureActive } from '@/voice/session/resolveVoiceMicCaptureActive';
import { voiceSessionManager } from '@/voice/session/voiceSession';
import { canVoiceAdapterStartNewConversation, getVoiceAdapterRegistry, resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';
import type { VoiceCaptureHold, VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';
import { useFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { getFocusedDesktopAppWindowSurface, subscribeFocusedDesktopAppWindowSurface } from '@/desktop/window/appWindowSurface';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { resolveVoiceIdleTarget, useVoiceTargetStore, type VoiceStartIntent } from '@/voice/runtime/voiceTargetStore';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { Modal } from '@/modal';
import { HappyError } from '@/utils/errors/errors';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { VoiceConversationActionOutputSchemas, type VoiceConversationActionId } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { createFrontDoorActionExecute, createFrontDoorUiActionExecutor, requireActionSuccess, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { projectVoiceAttemptPresentation } from './projectVoiceAttemptPresentation';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import { resolveVoiceMachineErrorKind } from '@/voice/runtime/machine/voiceMachineError';
import type { VoiceAttemptPresentation } from '@happier-dev/protocol/voice/attemptPresentation';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { useHostedVoiceBalance, type HostedVoiceBalanceEntry } from '@/sync/domains/voice/hostedVoiceBalanceResource';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import type { ConnectedAccountCatalogValueSnapshot } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { useSavedSecretReferenceResolver } from '@/components/secrets/useSavedSecretCatalog';

import {
    resolveVoiceSessionNeedsYou,
    type VoiceAttemptControl,
} from './resolveVoiceAttemptControl';
import { projectVoiceAttemptControlSnapshot } from './projectVoiceAttemptControlSnapshot';
import {
    executeVoiceAttemptRecovery,
    readRetainedVoiceQuotaAttempt,
    resolveVoiceAttemptRecoveryAvailable,
    resolveVoiceAttemptRecoveryRuntimeTarget,
    resolveVoiceMicrophoneRecovery,
    type VoiceAttemptRecoveryRuntimeTarget,
    VOICE_MOVE_HERE_FAILED_CODE,
} from './voiceAttemptRecovery';

type OpenConversationTarget = Readonly<{ address: SessionAddress | null; requestAddress: SessionAddress | null }>;

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();
const selectRunningConversation = (entry: HostedVoiceBalanceEntry) =>
    entry.status === 'ready' && entry.data?.hasRunningConversation === true
    && (entry.data.maxConcurrentSessions ?? 1) <= 1;
const selectPurposeValue = (snapshot: ConnectedAccountCatalogValueSnapshot<'purposes'>) => snapshot.value;

function selectIsVoiceCustodySession(session: Session | null): boolean {
    return session !== null
        && isVoiceConversationCustodySessionMetadata(readSessionOwnerMetadataView(session));
}

type VoiceAttemptStatusSessionKey = Readonly<{
    id: string;
    serverId: string | undefined;
    state: SessionStatus['state'];
    statusText: string;
    actionRequiredReason: SessionStatus['actionRequiredReason'];
    thinkingAt: number;
    optimisticThinkingAt: number | null | undefined;
    resumingAt: number | null | undefined;
    activeAtWhenOffline: number | null;
    active: boolean;
    archivedAt: number | null | undefined;
    agentState: Session['agentState'];
    pendingPermissionRequestCount: number | undefined;
    pendingUserActionRequestCount: number | undefined;
    pendingRequestObservedAt: number | null | undefined;
    pendingCountPositive: boolean;
}>;

function readVoiceAttemptStatusSessionKey(session: Session): VoiceAttemptStatusSessionKey {
    const resolved = readSessionRuntimeObservation(session);
    const pendingFlags = derivePendingRequestFlagsFromSession(resolved, []);
    const pendingRequests = {
        hasPendingPermissionRequests: pendingFlags.hasPendingPermissionRequests,
        hasPendingUserActionRequests: pendingFlags.hasPendingUserActionRequests,
        pendingRequestObservedAt: pendingFlags.hasPendingPermissionRequests || pendingFlags.hasPendingUserActionRequests
            ? deriveLatestPendingRequestObservedAtFromSession(resolved, [])
            : null,
    };
    const status = getSessionStatus(resolved, Date.now(), { pendingRequests });
    return {
        id: resolved.id,
        serverId: resolved.serverId,
        state: status.state,
        statusText: status.statusText,
        actionRequiredReason: status.actionRequiredReason,
        thinkingAt: resolved.thinkingAt,
        optimisticThinkingAt: resolved.optimisticThinkingAt,
        resumingAt: resolved.resumingAt,
        activeAtWhenOffline: resolved.presence === 'online' ? null : resolved.activeAt,
        active: resolved.active,
        archivedAt: resolved.archivedAt,
        agentState: resolved.agentState,
        pendingPermissionRequestCount: resolved.pendingPermissionRequestCount,
        pendingUserActionRequestCount: resolved.pendingUserActionRequestCount,
        pendingRequestObservedAt: resolved.pendingRequestObservedAt,
        pendingCountPositive: (resolved.pendingCount ?? 0) > 0,
    };
}

function areVoiceAttemptStatusSessionKeysEqual(
    left: VoiceAttemptStatusSessionKey,
    right: VoiceAttemptStatusSessionKey,
): boolean {
    return left.id === right.id
        && left.serverId === right.serverId
        && left.state === right.state
        && left.statusText === right.statusText
        && left.actionRequiredReason === right.actionRequiredReason
        && left.thinkingAt === right.thinkingAt
        && left.optimisticThinkingAt === right.optimisticThinkingAt
        && left.resumingAt === right.resumingAt
        && left.activeAtWhenOffline === right.activeAtWhenOffline
        && left.active === right.active
        && left.archivedAt === right.archivedAt
        && left.agentState === right.agentState
        && left.pendingPermissionRequestCount === right.pendingPermissionRequestCount
        && left.pendingUserActionRequestCount === right.pendingUserActionRequestCount
        && left.pendingRequestObservedAt === right.pendingRequestObservedAt
        && left.pendingCountPositive === right.pendingCountPositive;
}

function useVoiceAttemptStatusSession(
    sessionId: string,
    serverId: string | null | undefined,
): Session | null {
    const retainedRef = React.useRef<Readonly<{
        key: VoiceAttemptStatusSessionKey;
        session: Session;
    }> | null>(null);
    const selectSession = React.useCallback((session: Session | null): Session | null => {
        if (!session) {
            retainedRef.current = null;
            return null;
        }
        const key = readVoiceAttemptStatusSessionKey(session);
        if (retainedRef.current && areVoiceAttemptStatusSessionKeysEqual(retainedRef.current.key, key)) {
            return retainedRef.current.session;
        }
        retainedRef.current = { key, session };
        return session;
    }, []);
    return useSessionSelector(sessionId, serverId?.trim() || undefined, selectSession);
}

/**
 * The conversation a surface creates when **nothing is running** (§2.5).
 *
 * Shell/shortcut consumers use the default policy; Home/New Session and existing-session composers
 * state their explicit intent. It is *only* about starting.
 * Once an attempt exists every surface mirrors and settles that attempt; its binding owns any
 * later working-target selection, so this value never reaches a stop, a mute, or a recovery.
 */
export type VoiceAttemptIdleTarget = VoiceStartIntent;

/** The app-level target: no surface session, started through the canonical hidden owner. */
const VOICE_CONVERSING_SURFACE_STATES: ReadonlySet<VoiceSurfaceState> = new Set<VoiceSurfaceState>([
    'live',
    'listening',
    'transcribing',
    'thinking',
    'speaking',
    'interrupted',
]);

export const VOICE_ATTEMPT_IDLE_TARGET_GLOBAL: VoiceAttemptIdleTarget = Object.freeze({ kind: 'global' });
export const VOICE_ATTEMPT_IDLE_TARGET_DEFAULT: VoiceAttemptIdleTarget = Object.freeze({ kind: 'default' });

/** The controls of the reply being made or said, apart from the call's own Mute and End. */
export type VoiceTurnControls = Readonly<{
    canBargeIn: boolean;
    canCancelTurn: boolean;
    onBargeIn: () => void | Promise<boolean>;
    onCancelTurn: () => void | Promise<boolean>;
}>;

export type VoiceAttemptControlProjection = VoiceAttemptControl & Partial<VoiceTurnControls> & Readonly<{
    canUseBrowserTools?: boolean;
    quotaRecovery?: ReturnType<typeof getVoiceSessionSnapshot>['hostedQuotaRecovery'];
    /** Idle Start refusal and remedy, projected from the admission owner. */
    startRefusal?: Readonly<{ reason: string; actionLabel: string; onRecover: () => void }> | null;
    runningElsewhere?: boolean;
    /** Sanitized read-only public seam, produced from this exact host model. */
    publicPresentation?: VoiceAttemptPresentation;
    /** False when talking over a reply is not heard. Omitted by static previews. */
    hearsWhileSpeaking?: boolean;
    statusWord: string;
    statusLabel: string;
    elapsedStartedAt: number | null;
    canHoldToTalk: boolean;
    beginHoldToTalk: () => VoiceHeldInput | null;
    /**
     * The conversation that just ended cleanly (the lifecycle's own active → disconnected fact), while
     * nothing runs; presenters show "Voice ended" from it until the next start or a dismiss.
     */
    ended?: VoiceSessionEndedAttempt | null;
    /** Puts the ended conversation away (never touches a running attempt). */
    onDismissEnded?: () => void;
    /** The attempt's one-shot continuation event for the mark (leave / arrive). Omitted by static previews. */
    markEvent?: VoiceMarkEvent | null;
    /** The same genuine completion fact drives setup art and the composer mark. */
    firstSuccessEvent?: VoiceMarkEvent | null;
    /** Acknowledges a terminal failure through the lifecycle owner and releases its media. */
    onDismissFailedAttempt?: () => void;
    /** Truthful transport semantics and copy, selected once for every placement. */
    primaryActionLabel: string | null;
    primaryActionHint: string | null;
    /**
     * The recovery's one label (lab ST: Allow · Retry · Set up), drawn and announced the same way in
     * every placement — the pill, the island, the glance and the sheet never name one action twice.
     */
    recoveryLabel: string | null;
    /** The recovery's glyph, chosen with its label: microphone to allow, gear to set up, arrow to retry. */
    recoveryIcon: VoiceRecoveryIcon | null;
    /** The same cause's second remedy ("Choose a machine"), drawn only where two actions fit (glance, sheet). */
    alternateRecoveryLabel?: string | null;
    alternateRecoveryIcon?: VoiceRecoveryIcon | null;
    onAlternateRecovery?: () => void | Promise<boolean>;
    /** Display-only label of the active input track, when known by capture. */
    inputDeviceLabel?: string;
    /** Placement-neutral, privacy-safe microphone status copy. */
    micStateLabel: string;
    /** The sheet caption selected from recovery and microphone status facts. */
    captionLabel: string;
    /**
     * The one sentence for a machine error, whatever its presentation: the caption of a failed
     * attempt and the glance subtitle read it, never their own translation. Omitted by static previews.
     */
    failureMessage?: string | null;
    presentedAttemptId?: string | null;
    /** "Can't reach Studio" while the call is connecting and its Home doesn't answer. Omitted by static previews. */
    homeUnreachable?: string | null;
    /** The presented service, including an active attempt that outlives a settings selection. Omitted by static previews. */
    serviceTitle?: string;
    /**
     * The person-facing admitted Session target, retained for the same Account's clean ended moment.
     * Global mode and hidden Voice carriers have no displayed target; request/navigation addresses
     * keep their exact custody independently. Never substitutes the caller's next idle target.
     */
    targetSessionAddress?: SessionAddress | null;
    /** Exact request owner, independent of whether navigation exposes a conversation or History. */
    pendingRequestSessionAddress?: SessionAddress | null;
    /** Exact admitted transcript owner, retained through End independently of its working target. */
    conversationSessionAddress?: SessionAddress | null;
    /** Applied voice from the current admitted attempt; never the next saved preference. */
    inUseVoice?: import('@happier-dev/protocol/actions/voiceConversationActionFamily').VoiceConversationInUseVoice | null;
    /** Render Speaks from only for this admitted carrier fact, using its exact Session's display name. */
    preparedInstructionsFor?: SessionAddress | null;
    onPrimaryAction: () => void | Promise<boolean>;
    /**
     * Starts a fresh conversation at the caller's idle target. Present only while Start is admitted,
     * the conversation is executable, and Start would otherwise continue the last one. Omitted by
     * static previews.
     */
    onNewConversation?: () => Promise<boolean>;
    /** Starts the caller's idle target when idle; ends the running attempt otherwise. Never re-targets. */
    onToggle: () => void | Promise<boolean>;
    /** Starts the caller's idle target with the microphone closed, for words typed before any call runs. */
    onStartMuted?: () => Promise<string | null>;
    onToggleMute: () => void;
    commitInputLabel?: string | null;
    onCommitInput?: () => void;
    /** The canonical recovery dispatch shared by every container and glance. */
    onRecover: () => void | Promise<boolean>;
    /** The paid receipt can recover the stopped attempt even after its dock closes. */
    onResumeAfterTopUp?: (scope: ServerAccountScope) => void;
    /**
     * The exact session destination read from the canonical binding. A targetless runtime
     * attempt opens Voice History instead, so its address/id are null but canOpenConversation is true.
     */
    openConversationSessionId: string | null;
    openConversationSessionAddress: SessionAddress | null;
    canOpenConversation: boolean;
    /**
     * Opens exactly that conversation.
     *
     * Read-and-navigate only: the binding owner decides what an attempt is bound to and the
     * lifecycle owner holds it immutable, so opening a conversation must not rebind, retarget, or
     * start anything.
     */
    onOpenConversation: () => void;
}>;

/**
 * The single projection over the canonical Voice lifecycle that placement-free surfaces consume
 * (§2.5): shell containers, composer, glance, shortcut and announcer. Placement never controls
 * lifecycle. Explicit composer/Home intents stay exact; default starts use the shared idle policy.
 */
/** Visual preferences are consumed by the mounted visual surfaces, outside attempt control. */
const selectVoiceAttemptSettings = ({ voice }: Pick<Settings, 'voice'>) => {
    const { visual: _visual, ...attempt } = voice;
    return attempt;
};

export function useVoiceAttemptControl(idleTarget: VoiceAttemptIdleTarget): VoiceAttemptControlProjection & VoiceTurnControls {
    const ownsVoiceRuntime = resolveDesktopWindowContext().role === 'primary';
    const router = useRouter();
    const navigateWithFocusReturn = useNavigationFocusReturn();
    const readAttempt = useShallow((_state: void) => {
        const snapshot = projectVoiceSnapshotForSession(getVoiceSessionSnapshot(),
            idleTarget.kind === 'session' ? idleTarget.sessionAddress : null, voiceSessionManager.getAttemptTargetSessionAddress());
        const { hostedLeaseWarningMinutes: _warning, errorEffectAttempted: _effect, agentRuntime: _runtime, ...controls } = snapshot;
        return { ...controls, expectedAttempt: getVoiceSessionPresentedAttemptId() };
    });
    const snap = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    const { expectedAttempt } = snap;
    const inputSourceActive = useVoiceInputSourceActive();
    const voice = useSettingsSelector(selectVoiceAttemptSettings, ['voice']);
    const canonicalVoice = React.useMemo(() => voiceSettingsParse(voice), [voice]);
    const providerRegistryRevision = useVoiceProviderRegistryRevision(voiceProviderRegistry);
    const providerId = resolveVoicePresentedProviderId(snap, canonicalVoice, voiceProviderRegistry) ?? 'off';
    // Adapter replacement and provider activation invalidate the same projection as settings.
    const adapter = getVoiceAdapterRegistry().get(providerId);
    const capabilities = React.useMemo(
        () => resolveVoiceAdapterSurfaceCapabilities(providerId, voice),
        [adapter, providerId, providerRegistryRevision, voice],
    );
    const voiceAgentFeatureEnabled = useFeatureEnabled('voice.agent');
    const ended = React.useSyncExternalStore(
        subscribeToVoiceSessionEndedAttempt,
        getVoiceSessionEndedAttempt,
        getVoiceSessionEndedAttempt,
    );
    const presentedEnded = snap.status === 'disconnected' ? ended : null;
    const currentAccountScope = useActiveServerAccountScope();
    const voiceSettingsV1 = useSetting('voiceSettingsV1');
    const credentialEntry = voiceProviderRegistry.get(providerId);
    const hasCredentialSlot = credentialEntry?.kind === 'voice.conversation-provider.v1' && Boolean(credentialEntry.declaration?.credentials);
    const secrets = useSettingsSelector(settings => hasCredentialSlot ? settings.secrets : null, hasCredentialSlot ? ['secrets'] : []);
    const connectedPurposes = useConnectedAccountCatalog('purposes', currentAccountScope,
        { enabled: hasCredentialSlot }, selectPurposeValue);
    const savedSecretReferences = useSavedSecretReferenceResolver({
        scope: hasCredentialSlot ? currentAccountScope : null, includeMaterial: false,
        refs: credentialEntry && secrets ? listVoiceCredentialSavedSecretReferences({ entries: [credentialEntry],
            settings: { voiceSettingsV1, secrets: secrets ?? [] }, connectedPurposes }) : [],
    });
    const { executeValue, isCurrent } = useMountedActionExecution(currentAccountScope);
    const commandBridge = useCurrentUiContextCommandBridge();
    const offerControlRetry = React.useCallback((code: string | undefined, onRetry: () => Promise<unknown>) => {
        const copy = code === VOICE_MOVE_HERE_FAILED_CODE
            ? [t('voice.readiness.short.voiceInUse'), t('voicePresence.recovery.moveHereFailed')] as const
            : code === SERVER_UNREACHABLE_ERROR_CODE
                ? [t('voiceAssistant.connectionError'), t('settingsPlugins.targetSelection.unreachableThisHome')] as const
                : null;
        if (!copy) return false;
        if (isCurrent()) Modal.alert(copy[0], copy[1], [
            { text: t('common.close'), style: 'cancel' },
            { text: t('common.retry'), onPress: onRetry },
        ], { commandBridge });
        return true;
    }, [commandBridge, isCurrent]);
    const runControlWithFeedback = React.useCallback(async function runVoiceControl<T>(
        run: (retry: () => Promise<unknown>) => Promise<T>, tag: string,
    ): Promise<T | null> {
        const retry = () => runVoiceControl(run, tag);
        try {
            return await run(retry);
        } catch (error) {
            const code = error instanceof HappyError
                && (error.code !== SERVER_UNREACHABLE_ERROR_CODE || error.effectAttempted === false) ? error.code : undefined;
            if (!offerControlRetry(code, retry)) fireAndForget(Promise.reject(error), { tag });
            return null;
        }
    }, [offerControlRetry]);
    const executeControlForOutput = React.useCallback((
        actionId: VoiceConversationActionId, input: unknown, tag: string, operation?: Parameters<typeof executeValue>[2],
    ): Promise<unknown> => runControlWithFeedback(async retry => {
        // Approval can await: retain the originating tab and focus-return target, not the then-focused destination.
        const navigation = actionId === 'ui.voice_global.recover' || actionId === 'ui.voice_global.open_conversation'
            ? navigateWithFocusReturn.capture() : null;
        const result = await executeValue(actionId, input, {
            ...operation,
            ...(navigation ? { openRoute: (route: string) => navigation.navigate(() => router.push(route as never)) } : {}),
        });
        const output = VoiceConversationActionOutputSchemas[actionId].parse(result);
        if ('status' in output && output.status === 'unavailable' && 'code' in output && output.code === VOICE_MOVE_HERE_FAILED_CODE) {
            offerControlRetry(output.code, retry);
        }
        return 'status' in output && output.status === 'completed' ? output : null;
    }, tag), [executeValue, navigateWithFocusReturn, offerControlRetry, router, runControlWithFeedback]);
    const executeControl = React.useCallback(async (
        actionId: VoiceConversationActionId, input: unknown, tag: string, operation?: UiActionOperation,
    ): Promise<boolean> => await executeControlForOutput(actionId, input, tag, operation) !== null, [executeControlForOutput]);
    const recoveryAction = resolveVoiceSnapshotRecoveryAction(snap);
    const recovery = React.useMemo(
        () => resolveVoiceSurfaceRecovery(recoveryAction, snap.errorMessage),
        [recoveryAction, snap.errorMessage],
    );
    /*
     * The caller's stated target, normalized once (§2.5).
     *
     * A blank session id is a caller mistake, not an instruction to fall back to Global: it keeps
     * the session scope and simply fails admission, because silently starting a *different*
     * conversation from the one the surface named is exactly the retarget this contract forbids.
     */
    const explicitIntent = React.useMemo<VoiceStartIntent>(
        () => idleTarget.kind === 'session'
            ? { kind: 'session', sessionAddress: normalizeSessionAddress(
                idleTarget.sessionAddress?.serverId,
                idleTarget.sessionAddress?.sessionId,
            ) }
            : idleTarget,
        [idleTarget],
    );
    const focusedSessionAddress = useFocusedSessionAddress();
    const focusedWindowSurface = React.useSyncExternalStore(subscribeFocusedDesktopAppWindowSurface,
        getFocusedDesktopAppWindowSurface, getFocusedDesktopAppWindowSurface);
    const lastFocusedSessionAddress = useVoiceTargetStore((state) => explicitIntent.kind === 'default' ? state.lastFocusedSessionAddress : null);
    const resolvedIdleTarget = React.useMemo(() => resolveVoiceIdleTarget({
        intent: explicitIntent,
        restartTarget: getVoiceSessionRestartTarget(providerId, currentAccountScope),
        scopeDefault: canonicalVoice.ui.scopeDefault,
        allowsGlobalStart: capabilities?.allowsGlobalStart === true,
        focusedSessionAddress,
        focusedWindowSurface,
        currentAccountId: currentAccountScope?.accountId,
        lastFocusedSessionAddress,
    }), [explicitIntent, presentedEnded, expectedAttempt, snap, providerId, currentAccountScope, canonicalVoice.ui.scopeDefault, capabilities?.allowsGlobalStart, focusedSessionAddress, focusedWindowSurface, lastFocusedSessionAddress]);
    const bindingScope = resolvedIdleTarget.kind;
    const startSessionAddress = resolvedIdleTarget.kind === 'session' ? resolvedIdleTarget.sessionAddress : null;
    const startSessionId = startSessionAddress?.sessionId ?? null;
    const runtimePlatform = resolveCurrentVoiceRuntimePlatform(Platform.OS);
    const providerSettings = credentialEntry?.providerSettings ?? null;
    const needsExecutionMachine = providerId === 'local_conversation'
        || (!expectedAttempt && capabilities?.agentRuntime != null);
    const voiceExecutionMachine = useVoiceExecutionMachinePresentation(needsExecutionMachine);
    const capturedAccount = providerId === 'local_conversation' ? captureActiveServerAccountScopeLifetime() : null;
    const catalogAccount = capturedAccount && areServerAccountScopesEqual(currentAccountScope, capturedAccount.scope)
        ? capturedAccount : null;
    const { observed: daemonModelCatalog } = useDaemonVoiceModelCatalogObservation(
        catalogAccount, catalogAccount ? voiceExecutionMachine.machineId : null, catalogAccount?.scope.serverId ?? null,
    );
    const startAdmission = React.useMemo(() => resolveVoiceStartAdmission({
        bindingScope,
        // Start admission and recovery consume canonical capabilities, independent of container.
        daemonLocalVoiceUnavailable:
            capabilities?.requiresVoiceAgentFeature === true && voiceAgentFeatureEnabled !== true,
        globalStartAuthorized: bindingScope === 'global' && capabilities?.allowsGlobalStart === true,
        platform: runtimePlatform,
        providerId,
        providerSettings,
        registry: voiceProviderRegistry,
        // `null` for the global target: a global start binds no surface session by definition.
        startSessionId,
        voiceSettings: canonicalVoice,
        daemonModelCatalog,
        credentialContext: { settings: { voiceSettingsV1, secrets: secrets ?? [] }, connectedPurposes,
            resolveSavedSecret: savedSecretReferences.resolve },
    }), [bindingScope, capabilities?.requiresVoiceAgentFeature, capabilities?.allowsGlobalStart,
        voiceAgentFeatureEnabled, runtimePlatform, providerId, providerSettings, providerRegistryRevision,
        startSessionId, canonicalVoice, daemonModelCatalog, voiceSettingsV1, secrets, connectedPurposes, savedSecretReferences.resolve]);
    /*
     * §2.2's middle rung. A provider the user selected but has not finished connecting refuses the
     * start and publishes no `errorRecoveryAction` — nothing failed, because nothing was ever
     * attempted. Reading that as terminally unavailable removes the transport *and* the only
     * affordance that would fix it, which is how the orb came to vanish on a half-configured
     * provider instead of offering setup.
     *
     * The fact is read, not re-derived: `resolveVoiceProviderIdForSurface` deliberately keeps such
     * a provider visible for remediation, and `resolveVoiceStartAdmission` already returns the
     * unfinished connected-services binding as its own answer precisely because it is the one
     * refusal a surface acts on. A refusal with no declared setup behind it — a server feature the
     * settings screen cannot switch on — is not a setup the user can finish, and stays terminal.
     */
    const setupIncomplete = !startAdmission.connectedServicesBindingReady || !startAdmission.credentialReady;
    const setupDismissed = useVoiceSetupDismissed();
    const capturing = resolveVoiceMicCaptureActive({
        status: snap.status,
        inputSourceActive,
    });

    /*
     * Where a failure is actually repaired — the exact Connected Account, the exact Agent runtime
     * on the exact machine, the platform microphone settings — derived here so every placement
     * offers the same remedy. Horizon used to own this and the orb fell back to a generic jump to
     * Voice settings, which made the same failure offer different help depending on the surface.
     */
    const activeServerSnapshot = useActiveServerSnapshot();
    const connectedServicesRegistry = useProjectedConnectedServicesRegistry();
    const agentRuntime = expectedAttempt ? snap.recoveryTarget?.agentRuntime ?? null : capabilities?.agentRuntime ?? null;
    // The recovery target consumes only these two ids, including from live attempt snapshots.
    const agentRuntimeIdentity = React.useMemo(
        () => (agentRuntime ? { localId: agentRuntime.localId, pluginId: agentRuntime.pluginId } : null),
        [agentRuntime?.localId, agentRuntime?.pluginId],
    );
    const readAttemptTarget = React.useCallback(
        () => expectedAttempt ? voiceSessionManager.getAttemptTargetSessionAddress() : null,
        [expectedAttempt, snap.sessionId, snap.adapterId],
    );
    const capturedAttemptTarget = React.useSyncExternalStore(voiceSessionBindingStore.subscribe, readAttemptTarget, readAttemptTarget);
    const recoveryBindingScope = expectedAttempt ? capturedAttemptTarget ? 'session' : 'global' : bindingScope;
    /*
     * The session a recovery is about: the running attempt's control session, or — when nothing is
     * running — the conversation this caller would start. Never a third session.
     */
    const recoverySessionId = capturedAttemptTarget?.sessionId ?? normalizeNonEmptyString(snap.sessionId) ?? startSessionId;
    const readRecoverySession = React.useCallback(
        (state: ReturnType<typeof storage.getState>) => {
            const session = recoverySessionId ? state.sessions[recoverySessionId] ?? null : null;
            const address = capturedAttemptTarget ?? startSessionAddress;
            return address && session?.serverId !== address.serverId ? null : session;
        },
        [capturedAttemptTarget, startSessionAddress, recoverySessionId],
    );
    const providerEntry = credentialEntry;
    const providerConnectedServicesBinding =
        providerEntry?.providerSettings?.connectedServicesBinding ?? null;
    // Recovery reads the Session's Home, machineId, and (only when the provider declares a
    // connected-services binding) connected-service bindings; unrelated metadata churn such as
    // summary updates must not re-render Voice chrome.
    const selectRecoverySessionServerId = React.useCallback(
        (state: ReturnType<typeof storage.getState>) => readRecoverySession(state)?.serverId,
        [readRecoverySession],
    );
    const selectRecoverySessionMachineId = React.useCallback(
        (state: ReturnType<typeof storage.getState>) => {
            const session = readRecoverySession(state);
            return session ? readSessionOwnerMetadataView(session)?.machineId ?? null : null;
        },
        [readRecoverySession],
    );
    const needsRecoverySessionConnectMetadata = recoveryBindingScope === 'session'
        && providerConnectedServicesBinding !== null
        && !(snap.errorConnectedServiceDiagnostic?.serviceId && snap.errorConnectedServiceDiagnostic.profileId)
        && agentRuntimeIdentity !== null;
    const retainedConnectMetadataRef = React.useRef<Readonly<{
        agentId: string;
        signature: string | null;
        metadata: ReturnType<typeof readSessionOwnerMetadataView>;
    }> | null>(null);
    const selectRecoverySessionConnectMetadata = React.useCallback(
        (state: ReturnType<typeof storage.getState>) => {
            if (!needsRecoverySessionConnectMetadata || !agentRuntimeIdentity) {
                retainedConnectMetadataRef.current = null;
                return null;
            }
            const session = readRecoverySession(state);
            const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
            if (!ownerMetadata) {
                retainedConnectMetadataRef.current = null;
                return null;
            }
            const bindings = readSessionConnectedServiceBindings({
                metadata: ownerMetadata,
                agentId: agentRuntimeIdentity.localId,
            });
            const signature = bindings ? JSON.stringify(bindings) : null;
            const prev = retainedConnectMetadataRef.current;
            if (prev && prev.agentId === agentRuntimeIdentity.localId && prev.signature === signature) {
                return prev.metadata;
            }
            retainedConnectMetadataRef.current = {
                agentId: agentRuntimeIdentity.localId,
                signature,
                metadata: ownerMetadata,
            };
            return ownerMetadata;
        },
        [agentRuntimeIdentity, needsRecoverySessionConnectMetadata, readRecoverySession],
    );
    const recoverySessionScope = React.useMemo<StorageSubscriptionScope>(
        () => (recoverySessionId ? { sessions: [recoverySessionId] } : EMPTY_STORAGE_SCOPE),
        [recoverySessionId],
    );
    const recoverySessionMachineId = useStorage(selectRecoverySessionMachineId, recoverySessionScope);
    const recoverySessionConnectMetadata = useStorage(
        selectRecoverySessionConnectMetadata,
        needsRecoverySessionConnectMetadata ? recoverySessionScope : EMPTY_STORAGE_SCOPE,
    );
    const recoverySessionServerId = normalizeNonEmptyString(useStorage(selectRecoverySessionServerId, recoverySessionScope));
    const runtimeRecoveryTarget = React.useMemo<VoiceAttemptRecoveryRuntimeTarget | null>(() => {
        if (expectedAttempt) return resolveVoiceAttemptRecoveryRuntimeTarget({
            agentRuntime: snap.recoveryTarget?.agentRuntime ?? null,
            serverId: snap.recoveryTarget?.serverId,
            machineId: snap.recoveryTarget?.machineId,
        });
        return resolveVoiceAttemptRecoveryRuntimeTarget({ agentRuntime: agentRuntimeIdentity,
            serverId: recoveryBindingScope === 'session' ? capturedAttemptTarget?.serverId ?? recoverySessionServerId : activeServerSnapshot.serverId,
            machineId: recoveryBindingScope === 'session' ? recoverySessionMachineId : voiceExecutionMachine.machineId });
    }, [
        activeServerSnapshot.serverId,
        agentRuntimeIdentity,
        recoveryBindingScope,
        capturedAttemptTarget,
        recoverySessionMachineId,
        recoverySessionServerId,
        voiceExecutionMachine.machineId,
        snap.recoveryTarget,
        expectedAttempt,
    ]);
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const serviceTitle = providerEntry ? resolveVoiceServiceTitle(providerEntry, tLoose, localizePluginText) : t('voicePresence.title');
    const providerSourcePluginId = providerEntry?.source.kind === 'bundled'
        || providerEntry?.source.kind === 'external'
        ? providerEntry.source.pluginId
        : null;
    const connectRecoveryTarget = React.useMemo(() => resolveVoiceConnectRecoveryTarget({
        uxDiagnostic: snap.errorConnectedServiceDiagnostic,
        agentRuntime: agentRuntimeIdentity,
        bindingScope: recoveryBindingScope,
        runtimeTarget: runtimeRecoveryTarget,
        provider: providerEntry
            ? {
                sourcePluginId: providerSourcePluginId,
                connectedServicesBinding: providerConnectedServicesBinding,
            }
            : null,
        providerConfig: recoveryBindingScope === 'session'
            ? null
            : readVoiceProviderSettingsConfig(canonicalVoice, providerId),
        sessionMetadata: recoveryBindingScope === 'session' ? recoverySessionConnectMetadata : null,
        connectedServiceEntries: connectedServicesRegistry.entries,
    }), [
        snap.errorConnectedServiceDiagnostic,
        agentRuntimeIdentity,
        recoveryBindingScope,
        canonicalVoice,
        connectedServicesRegistry.entries,
        providerConnectedServicesBinding,
        providerEntry,
        providerId,
        providerSourcePluginId,
        recoverySessionConnectMetadata,
        runtimeRecoveryTarget,
    ]);
    const globalStartAuthorized = recoveryBindingScope === 'global';
    const recoveryContext = React.useMemo(() => ({
        providerError: snap.errorProviderError,
        microphone: resolveVoiceMicrophoneRecovery(snap.errorCode),
        connectRecoveryTarget,
        runtimeRecoveryTarget,
        attemptSessionId: snap.sessionId ?? null,
        startSessionId,
        globalStartAuthorized,
    }), [
        connectRecoveryTarget,
        globalStartAuthorized,
        runtimeRecoveryTarget,
        snap.sessionId,
        snap.errorCode,
        snap.errorProviderError,
        startSessionId,
    ]);
    const recoveryAvailable = resolveVoiceAttemptRecoveryAvailable(recovery, recoveryContext, setupIncomplete);
    const snapSessionId = snap.sessionId ?? null;
    /*
     * Which conversation a running attempt belongs to.
     *
     * The binding owner ingests Session changes and publishes binding changes, including runtime
     * `bind()` calls. The same canonical reader Horizon uses (`resolveVoiceBindingBySessionId`)
     * derives the destination; its snapshot stays cached until that owner or the attempt changes.
     */
    const snapAdapterId = snap.adapterId ?? null;
    const arrivedAttemptId = React.useSyncExternalStore(
        subscribeToVoiceSessionEndedAttempt,
        getVoiceSessionArrivedAttemptId,
        getVoiceSessionArrivedAttemptId,
    );
    const presentedTarget = presentedEnded
        ? areServerAccountScopesEqual(presentedEnded.accountScope, currentAccountScope)
            ? presentedEnded.targetSessionAddress : null
        : capturedAttemptTarget;
    const targetServerId = presentedTarget?.serverId ?? null;
    const targetSessionId = presentedTarget?.sessionId ?? null;
    const hiddenTarget = useSessionSelector(
        targetSessionId ?? '',
        targetServerId ?? undefined,
        selectIsVoiceCustodySession,
    );
    const targetSessionAddress = React.useMemo<SessionAddress | null>(
        () => !hiddenTarget && targetSessionId && targetServerId ? { serverId: targetServerId, sessionId: targetSessionId } : null,
        [hiddenTarget, targetServerId, targetSessionId],
    );
    // The conversation the user can return to, with the Home its binding named.
    const bindingCacheRef = React.useRef<Readonly<{
        bindings: unknown;
        controlSessionId: string;
        adapterId: string | null;
        value: OpenConversationTarget | null;
    }> | null>(null);
    // The binding already names the conversation carrier's Home. Cached whole so the
    // external-store snapshot keeps one identity while the inputs are unchanged.
    const readOpenConversationTarget = React.useCallback((): OpenConversationTarget | null => {
        const controlSessionId = snapSessionId?.trim() ?? '';
        const bindings = voiceSessionBindingStore.getState();
        const cached = bindingCacheRef.current;
        if (
            cached
            && cached.bindings === bindings
            && cached.controlSessionId === controlSessionId
            && cached.adapterId === snapAdapterId
        ) {
            return cached.value;
        }
        const binding = controlSessionId
            ? resolveVoiceBindingBySessionId({ sessionId: controlSessionId, adapterId: snapAdapterId })
            : null;
        const address = binding ? resolveVoiceConversationNavigationAddress(binding) : null;
        const requestAddress = binding?.conversationSessionAddress ?? binding?.targetSessionAddress ?? null;
        const previous = cached?.value;
        const value = binding
            ? previous && previous.address?.sessionId === address?.sessionId
                && previous.address?.serverId === address?.serverId
                && previous.requestAddress?.sessionId === requestAddress?.sessionId
                && previous.requestAddress?.serverId === requestAddress?.serverId
                ? previous
                : { address, requestAddress }
            : null;
        bindingCacheRef.current = {
            bindings,
            controlSessionId,
            adapterId: snapAdapterId,
            value,
        };
        return value;
    }, [snapAdapterId, snapSessionId]);
    const activeOpenConversationTarget = React.useSyncExternalStore(
        voiceSessionBindingStore.subscribe,
        readOpenConversationTarget,
        readOpenConversationTarget,
    );
    // End can retire the live binding. Its captured addresses and policy remain authoritative;
    // a control id or a later visible session must never reconstruct this destination.
    const endedOpenConversationTarget = React.useMemo<OpenConversationTarget | null>(() => {
        if (!presentedEnded || !areServerAccountScopesEqual(presentedEnded.accountScope, currentAccountScope)) return null;
        const conversationSessionAddress = presentedEnded.conversationSessionAddress;
        if (!conversationSessionAddress) return null;
        return { address: resolveVoiceConversationNavigationAddress({ ...presentedEnded, conversationSessionAddress }),
            requestAddress: presentedEnded.targetSessionAddress ?? conversationSessionAddress };
    }, [currentAccountScope, presentedEnded]);
    const openConversationTarget = presentedEnded ? endedOpenConversationTarget : activeOpenConversationTarget;
    const conversationSessionAddress = presentedEnded
        ? endedOpenConversationTarget ? presentedEnded.conversationSessionAddress : null
        : activeOpenConversationTarget?.requestAddress ?? null;
    const openConversationSessionAddress = openConversationTarget?.address ?? null;
    const openConversationSessionId = openConversationSessionAddress?.sessionId ?? null;
    const canOpenConversation = openConversationTarget !== null;
    const primaryRequestSessionAddress = presentedTarget ?? activeOpenConversationTarget?.requestAddress ?? null;

    const firstSuccessAttemptId = React.useSyncExternalStore(
        subscribeToVoiceSessionEndedAttempt,
        getVoiceSessionFirstSuccessAttemptId,
        getVoiceSessionFirstSuccessAttemptId,
    );
    const firstSuccessEvent = React.useMemo<VoiceMarkEvent | null>(() => firstSuccessAttemptId
        ? { kind: 'gather', id: `${firstSuccessAttemptId}:first-success` } : null, [firstSuccessAttemptId]);
    const markEvent = React.useMemo(
        () => resolveVoiceMarkEvent({ ended: presentedEnded, arrivedAttemptId, firstSuccess: firstSuccessEvent }),
        [arrivedAttemptId, presentedEnded, firstSuccessEvent],
    );

    const onOpenConversation = React.useCallback(() => {
        if (!openConversationTarget || !expectedAttempt) return;
        return executeControl('ui.voice_global.open_conversation', { expectedAttempt }, 'VoiceAttemptControl.openConversation');
    }, [executeControl, expectedAttempt, openConversationTarget]);


    const primarySession = useVoiceAttemptStatusSession(
        primaryRequestSessionAddress?.sessionId ?? openConversationSessionId ?? snapSessionId ?? '',
        primaryRequestSessionAddress?.serverId ?? openConversationSessionAddress?.serverId ?? recoverySessionServerId,
    );
    const primaryStatus = useSessionStatus(primarySession, { subscribeToSession: false });
    // A native Voice Agent raises approvals on its own conversation Session,
    // independently of the coding target. Both retain ordinary Session custody.
    const conversationRequestAddress = activeOpenConversationTarget?.requestAddress ?? null;
    const otherRequestAddress = areSessionAddressesEqual(primaryRequestSessionAddress, conversationRequestAddress)
        ? null : conversationRequestAddress;
    const conversationSession = useVoiceAttemptStatusSession(
        otherRequestAddress?.sessionId ?? '',
        otherRequestAddress?.serverId,
    );
    const conversationStatus = useSessionStatus(conversationSession, { subscribeToSession: false });
    const presentConversationRequest = resolveVoiceSessionNeedsYou(conversationStatus)
        && !resolveVoiceSessionNeedsYou(primaryStatus);
    const pendingRequestSessionAddress = presentConversationRequest ? otherRequestAddress : primaryRequestSessionAddress;
    const sessionStatus = presentConversationRequest ? conversationStatus : primaryStatus;
    const elapsedStartedAt = getVoiceSessionAttemptStartedAt();
    // Hold is not inferred from commitInput or mute: a running call's capture owner admits the gesture,
    // and at rest the configured service says whether its call can. It stays offered while that call connects.
    const homeUnavailable = useActiveHomeUnavailable();
    const expiredHostedAttempt = snap.errorMessage === 'voice_lease_expired' && canDismissVoiceSessionFailedAttempt(snap);
    const observeHostedConversation = ownsVoiceRuntime && providerId === HAPPIER_HOSTED_VOICE_PROVIDER_ID
        && (expiredHostedAttempt || (!expectedAttempt && snap.status === 'disconnected' && !presentedEnded));
    const runningElsewhere = useHostedVoiceBalance(selectRunningConversation, observeHostedConversation) && !homeUnavailable;
    const canMoveHere = runningElsewhere && startAdmission.canStart;
    const surfaceRecoveryAction = canMoveHere ? 'retry' : runningElsewhere ? null : recoveryAction;
    const surfaceRecoveryReason = runningElsewhere ? 'too_many_sessions' : snap.errorMessage;
    const canHoldToTalk = snap.status === 'connected' ? snap.canHoldToTalk === true
        : capabilities?.holdToTalk === true && (snap.status === 'connecting'
            || (snap.status === 'disconnected' && ownsVoiceRuntime && startAdmission.canStart && !runningElsewhere));
    // One identity for the whole gesture: the call it starts must not look like a new control to the finger holding it.
    const beginHoldToTalk = useEventCallback((): VoiceHeldInput | null => {
        const running = snap.status === 'connected';
        if (!canHoldToTalk || (running ? !snapSessionId || !expectedAttempt : snap.status !== 'disconnected' || snap.canStop)
            || !voiceSessionManager.matchesAttempt(expectedAttempt)) return null;
        const admission = new AbortController();
        let capturedHold: VoiceCaptureHold | null = null;
        let heldAttempt: string | null = null;
        let finishing: Promise<void> | null = null;
        const ready = executeControlForOutput('ui.voice_global.hold_begin',
            running ? { expectedAttempt } : { expectedAttempt: null, target: resolvedIdleTarget }, 'VoiceAttemptControl.holdBegin',
            { signal: admission.signal, executorOptions: { voiceHold: { admit: (held) => { capturedHold = held; } } } }).then(result => {
            const output = VoiceConversationActionOutputSchemas['ui.voice_global.hold_begin'].safeParse(result);
            heldAttempt = output.success ? output.data.voice.attemptId : null;
            return heldAttempt !== null && capturedHold !== null;
        });
        const finish = (outcome: 'release' | 'cancel'): Promise<void> => {
            if (finishing) return finishing;
            // Releasing before admission must never open capture later, including while Ask first is pending.
            if (heldAttempt === null) admission.abort();
            finishing = (async () => {
                if (!await ready || heldAttempt === null || !capturedHold) return;
                const held = voiceSessionManager.closeHoldCapture(heldAttempt, capturedHold);
                if (!held) return;
                const execute = createFrontDoorActionExecute(undefined, { voiceHold: { settle: held } });
                const action = outcome === 'release' ? 'ui.voice_global.hold_release' : 'ui.voice_global.hold_cancel';
                try {
                    const result = await execute(action, { expectedAttempt: heldAttempt }, { surface: 'ui',
                        serverId: currentAccountScope?.serverId, expectedAccountId: currentAccountScope?.accountId });
                    requireActionSuccess(result, action);
                } finally {
                    try { await held.cancel(); }
                    catch { console.info('[VoiceConversation] held turn cleanup failed'); }
                }
            })();
            return finishing;
        };
        return { ready, release: () => finish('release'), cancel: () => finish('cancel') };
    });
    const cardStatus = useVoiceCardStatus(currentAccountScope);
    const control = React.useMemo(() => projectVoiceAttemptControlSnapshot({
        snapshot: snap,
        capturing,
        startAdmitted: ownsVoiceRuntime && startAdmission.canStart && !runningElsewhere,
        hasRecovery: runningElsewhere ? canMoveHere : ownsVoiceRuntime && recoveryAction !== 'none' && recoveryAvailable,
        /*
         * Every mount of this projection is already behind the Voice feature gate (the global off
         * switch), so an idle Voice that cannot start offers its setup and the rest mic stays
         * discoverable — until the person dismisses "Set up voice" (the same dismissal Home uses;
         * Settings → Voice stays reachable). A missing Session refuses Start but still offers the
         * admission owner's remedy: the person can open a Session rather than lose the control.
         */
        setupOffered: ownsVoiceRuntime && !setupDismissed,
        sessionStatus,
        cardStatus,
    }), [
        canMoveHere,
        cardStatus,
        ownsVoiceRuntime,
        setupDismissed,
        recoveryAvailable,
        recoveryAction,
        runningElsewhere,
        sessionStatus?.state,
        sessionStatus?.statusText,
        sessionStatus?.actionRequiredReason,
        snap.canStop,
        snap.canMuteWhileConnecting,
        snap.canCommitInput,
        snap.inputEndsOnSilence,
        snap.inputToComposer,
        snap.micMuted,
        snap.inputHeld,
        snap.sessionId,
        snap.status,
        snap.adapterId,
        snap.errorCode,
        snap.errorPresentation,
        snap.mode,
        snap.presentationState,
        startAdmission.canStart,
        capturing,
    ]);
    const surfaceState = control.surfaceState;

    const canStop = control.canStop;
    const canStart = control.canStart;
    const canMute = control.canMute;
    const muted = control.muted;
    const hasTurnSession = Boolean(snapSessionId?.trim());
    const canBargeIn = hasTurnSession && capabilities?.bargeInEnabled === true && surfaceState === 'speaking' && !muted;
    const canCancelTurn = hasTurnSession && capabilities?.cancelResponse === 'immediate'
        && snap.status === 'connected' && (snap.mode === 'thinking' || snap.mode === 'speaking');
    const onBargeIn = React.useCallback(() => {
        if (!canBargeIn || !expectedAttempt) return;
        return executeControl('ui.voice_global.turn_control', { expectedAttempt, control: 'interrupt' }, 'VoiceAttemptControl.interrupt');
    }, [canBargeIn, executeControl, expectedAttempt]);
    const onCancelTurn = React.useCallback(() => {
        if (!expectedAttempt) return;
        return executeControl('ui.voice_global.turn_control', { expectedAttempt, control: 'cancel' }, 'VoiceAttemptControl.cancel');
    }, [executeControl, expectedAttempt]);
    const refusalReasonKey = startAdmission.refusal?.reasonKey;
    const refusalRecoveryAction = startAdmission.refusal?.recoveryAction;
    const recoverStart = React.useCallback(() => {
        if (!refusalRecoveryAction) return;
        let target: Href | null = null;
        if (refusalRecoveryAction === 'open_session') target = '/new';
        else if (refusalRecoveryAction === 'open_setup') target = SETTINGS_ROUTES.voice;
        else target = resolveVoiceSettingsRecoveryTarget(refusalRecoveryAction, providerId);
        if (target) navigateWithFocusReturn(() => router.push(target as never));
    }, [navigateWithFocusReturn, refusalRecoveryAction, router, providerId]);
    const refusalReason = refusalReasonKey ? translateVoiceReadiness(refusalReasonKey) : null;
    const refusalActionLabel = refusalRecoveryAction === 'open_session' ? t('commandPalette.commands.newSessionTitle')
        : refusalRecoveryAction === 'open_setup' ? t('voicePresence.setUp')
            : refusalRecoveryAction ? tLoose(`voice.readiness.actions.${refusalRecoveryAction}`) : null;
    const startRefusal = React.useMemo(() => refusalReason && refusalActionLabel ? {
        reason: refusalReason,
        actionLabel: refusalActionLabel,
        onRecover: recoverStart,
    } : null, [refusalReason, refusalActionLabel, recoverStart]);

    const startVoice = React.useCallback(async () => {
        // The caller's stated target. The empty session id is the canonical global/hidden-owner start.
        voiceSurfaceHaptics.notify('start_stop');
        return await executeControl('ui.voice_global.start', { target: resolvedIdleTarget, expectedAttempt: null }, 'VoiceAttemptControl.toggle');
    }, [executeControl, resolvedIdleTarget]);
    const onToggle = React.useCallback(async () => {
        if (!voiceSessionManager.matchesAttempt(expectedAttempt)) return false;
        if (canStop) {
            /*
             * The **running attempt's** session, never the idle target: a surface that stopped its
             * own target would leave a conversation it does not own still listening, and settle a
             * second one that never started.
             */
            const sessionId = snapSessionId?.trim() ?? '';
            if (!sessionId || !expectedAttempt) return false;
            voiceSurfaceHaptics.notify('start_stop');
            return await executeControl('ui.voice_global.end', { expectedAttempt }, 'VoiceAttemptControl.stop');
        }
        if (control.primaryAction === 'setup' && refusalRecoveryAction === 'open_setup') {
            recoverStart();
            return true;
        }
        return canStart && await startVoice();
    }, [canStart, canStop, control.primaryAction, executeControl, expectedAttempt, recoverStart, refusalRecoveryAction, snapSessionId, startVoice]);

    const onStartMuted = React.useCallback(async () => {
        if (!canStart || !voiceSessionManager.matchesAttempt(expectedAttempt)) return null;
        const output = VoiceConversationActionOutputSchemas['ui.voice_global.start'].safeParse(await executeControlForOutput(
            'ui.voice_global.start', { target: resolvedIdleTarget, expectedAttempt: null, muted: true }, 'VoiceAttemptControl.startMuted'));
        // A declined start completes with its failure on the attempt; only an open call can take what was typed.
        return output.success && output.data.voice.status === 'connected' ? output.data.voice.attemptId : null;
    }, [canStart, executeControlForOutput, expectedAttempt, resolvedIdleTarget]);

    // New differs from Start only for an executable conversation whose Start continues the last one.
    const newConversationOffered = canStart && canVoiceAdapterStartNewConversation(capabilities, resolvedIdleTarget.kind)
        && readLocalConversationVoiceSettings(canonicalVoice).agent.rootSessionPolicy !== 'new';
    const onNewConversation = React.useCallback(async () => {
        if (!voiceSessionManager.matchesAttempt(expectedAttempt) || !canStart) return false;
        voiceSurfaceHaptics.notify('start_stop');
        return await executeControl('ui.voice_global.new_conversation', { target: resolvedIdleTarget, expectedAttempt: null }, 'VoiceAttemptControl.newConversation');
    }, [canStart, executeControl, expectedAttempt, resolvedIdleTarget]);

    const onToggleMute = React.useCallback(() => {
        const sessionId = snapSessionId?.trim() ?? '';
        if (!canMute || !sessionId || !voiceSessionManager.matchesAttempt(expectedAttempt)) return;
        return executeControl('ui.voice_global.set_muted', { expectedAttempt, muted: !muted }, 'VoiceAttemptControl.mute');
    }, [canMute, executeControl, expectedAttempt, muted, snapSessionId]);

    const onDismissFailedAttempt = React.useCallback(() => {
        if (control.canDismissFailedAttempt !== true || !voiceSessionManager.matchesAttempt(expectedAttempt)) return;
        return executeControl('ui.voice_global.dismiss', { expectedAttempt, kind: 'failed' }, 'VoiceAttemptControl.dismissFailedAttempt');
    }, [control.canDismissFailedAttempt, executeControl, expectedAttempt]);

    const onCommitInput = React.useCallback(() => {
        if (control.canCommitInput !== true || !snapSessionId || !voiceSessionManager.matchesAttempt(expectedAttempt)) return;
        return executeControl('ui.voice_global.turn_control', { expectedAttempt, control: 'commit_input' }, 'VoiceAttemptControl.commitInput');
    }, [control.canCommitInput, executeControl, expectedAttempt, snapSessionId]);
    const commitInputLabel = control.canCommitInput !== true ? null
        : t(control.inputToComposer ? 'promptLibrary.templateBehaviorInsert' : 'common.send');

    const recoverFromSurface = React.useCallback(async () => await runControlWithFeedback(() => executeVoiceAttemptRecovery({
        expectedAttempt,
        recoveryAction: surfaceRecoveryAction,
        errorReason: surfaceRecoveryReason,
        ...(canMoveHere ? { isCurrent, startAfterMove: startVoice } : {}),
        setupIncomplete,
        context: recoveryContext,
        navigate: (href: unknown) => navigateWithFocusReturn(() => router.push(href as never)),
    }), 'VoiceAttemptControl.recover') === true, [
        canMoveHere, expectedAttempt, isCurrent, navigateWithFocusReturn, recoveryContext, router, runControlWithFeedback,
        setupIncomplete, startVoice, surfaceRecoveryAction, surfaceRecoveryReason,
    ]);
    const onAlternateRecovery = React.useCallback(() =>
        executeControl('ui.voice_global.recover', { expectedAttempt, choice: 'alternate' }, 'VoiceAttemptControl.alternateRecovery'),
    [executeControl, expectedAttempt]);
    const onRecover = React.useCallback(() => canMoveHere || !expectedAttempt
        ? recoverFromSurface()
        : executeControl('ui.voice_global.recover', { expectedAttempt }, 'VoiceAttemptControl.recover'),
    [canMoveHere, executeControl, expectedAttempt, recoverFromSurface]);
    const quotaAttempt = readRetainedVoiceQuotaAttempt(currentAccountScope)?.attemptId;
    const resumeAfterTopUp = React.useCallback((scope: ServerAccountScope) => {
        if (!quotaAttempt || !areServerAccountScopesEqual(scope, currentAccountScope)) return;
        const execute = createFrontDoorUiActionExecutor(undefined, { serverId: scope.serverId, expectedAccountId: scope.accountId });
        fireAndForget(execute('ui.voice_global.recover', { expectedAttempt: quotaAttempt }), { tag: 'VoiceAttemptControl.recoverAfterTopUp' });
    }, [currentAccountScope, quotaAttempt]);
    const onResumeAfterTopUp = quotaAttempt ? resumeAfterTopUp : undefined;
    const quotaRecovery = snap.hostedQuotaRecovery;
    const onDismissEnded = React.useCallback(() => {
        if (expectedAttempt) return executeControl('ui.voice_global.dismiss', { expectedAttempt, kind: 'ended' }, 'VoiceAttemptControl.dismissEnded');
    }, [executeControl, expectedAttempt]);

    /*
     * A signed-out Agent names itself and the machine it is signed out on only when both are exact:
     * the recovery target already derives them, so the sentence and its Set up CTA agree. Anywhere
     * else the kind's generic sentence and the Connect label stand.
     */
    const agentTitle = React.useMemo(
        () => agentRuntimeIdentity ? resolveAgentCatalogTitle(agentRuntimeIdentity.localId) : null,
        [agentRuntimeIdentity],
    );
    // A start refused before its target was captured (its Session's machine offline) still names that
    // machine, through the machine-label owner; nothing is read unless that is the failure.
    const unreachableSessionMachineId = expectedAttempt && !snap.recoveryTarget?.machineLabel && snap.errorCode
        && resolveVoiceMachineErrorKind(snap.errorCode) === 'execution_machine_unavailable'
        ? recoverySessionMachineId : null;
    const unreachableSessionMachineLabel = useServerScopedMachineLabel(
        unreachableSessionMachineId ? recoverySessionServerId : null, unreachableSessionMachineId);
    const agentMachineLabel = expectedAttempt ? snap.recoveryTarget?.machineLabel ?? unreachableSessionMachineLabel : runtimeRecoveryTarget?.machineId === voiceExecutionMachine.machineId
        ? voiceExecutionMachine.machineLabel
        : null;
    /*
     * One label per recovery action for every placement (R12b), owned by the recovery resolver. A
     * blocked microphone is always "Allow"; setup still owed with no runtime recovery is "Set up";
     * a Connect that opens the exact Agent's own settings is "Set up <Agent>".
     */
    const publicPresentation = React.useMemo(() => projectVoiceAttemptPresentation({
        control, attemptId: expectedAttempt, ended: presentedEnded !== null,
        errorCode: snap.errorCode, errorMessage: snap.errorMessage, runningElsewhere, recoveryAction: surfaceRecoveryAction,
        recoveryReason: surfaceRecoveryReason, recoveryContext,
        errorConnectedServiceDiagnostic: snap.errorConnectedServiceDiagnostic,
        errorProviderMessage: snap.errorProviderMessage,
        errorProviderError: snap.errorProviderError,
        errorUsageLimit: snap.errorUsageLimit,
        errorFailureCause: snap.errorFailureCause,
        serviceTitle, agentTitle, agentMachineLabel,
        homeServerId: snap.recoveryTarget?.serverId ?? activeServerSnapshot.serverId,
    }), [activeServerSnapshot.serverId, snap.recoveryTarget?.serverId, control, expectedAttempt, presentedEnded, snap.errorCode, snap.errorMessage, snap.errorProviderMessage, snap.errorProviderError, snap.errorUsageLimit, snap.errorFailureCause, snap.errorConnectedServiceDiagnostic,
        runningElsewhere, surfaceRecoveryAction, surfaceRecoveryReason, recoveryContext, serviceTitle, agentTitle, agentMachineLabel]);
    const statusPresentation = resolveVoiceSurfaceStatusPresentation(surfaceState);
    const statusOverride = presentedEnded
        ? t('voicePresence.ended')
        : runningElsewhere ? publicPresentation.failureTitle
        // A muted conversation says so: its mode may still read "Listening", which would invite talking.
        : control.muted && VOICE_CONVERSING_SURFACE_STATES.has(surfaceState)
        ? t('voicePresence.muted')
        : null;
    const failureStatusWord = surfaceState === 'error'
        ? publicPresentation.failureTitle ?? t(statusPresentation.wordKey ?? statusPresentation.labelKey)
        : null;
    const elsewhereReason = runningElsewhere ? publicPresentation.failureMessage : null;
    const statusLabel = elsewhereReason ?? statusOverride
        ?? (surfaceState === 'error' ? publicPresentation.failureMessage : null) ?? t(statusPresentation.labelKey);
    const statusWord = presentedEnded ? t('voicePresence.ended') : failureStatusWord ?? (
        control.statusCell === 'working' || control.statusCell === 'needs_you'
            ? t(`workStatus.buckets.${control.statusCell}`)
            : statusOverride ?? t(statusPresentation.wordKey ?? statusPresentation.labelKey)
    );
    const recoveryLabel = publicPresentation.recovery?.label ?? null;
    const recoveryIcon = publicPresentation.recovery?.icon ?? null;
    // Offered only beside the cause's own leading remedy, never under a provider's or permission's.
    const alternate = recoveryLabel !== null && publicPresentation.recovery?.action === recoveryAction
        && control.surfaceState !== 'permission_required' && !publicPresentation.providerError
        ? recovery?.alternate ?? null : null;
    const alternateRecoveryLabel = alternate ? t(alternate.labelKey) : null;
    const alternateRecoveryIcon = alternate?.icon ?? null;
    const micStateLabel = surfaceState === 'permission_required' ? statusLabel : t(
        control.muted
            ? 'voiceSurface.a11y.microphoneMuted'
            : control.capturing
                ? 'voiceSurface.a11y.microphoneActive'
                : 'voiceSurface.a11y.microphoneInactive',
    );
    /*
     * A failure's caption is what to do about it or why it happened, never the status word again:
     * a blocked microphone says how to unblock it, a failed attempt names the runtime's own reason
     * (the same machine-error copy the Voice section shows), so no presenter falls back to the
     * last line said as if the call were fine.
     */
    const failureMessage = publicPresentation.failureMessage;
    const failureReason = surfaceState === 'error' ? failureMessage : null;
    const homeUnreachable = homeUnavailable && surfaceState === 'connecting'
        ? t('sidebarFooter.homeUnreachableTitle', { home: resolveHomeNameOrHost(getServerProfileById(activeServerSnapshot.serverId)) }) : null;
    const captionLabel = elsewhereReason ?? (!control.live && startRefusal ? startRefusal.reason : surfaceState === 'permission_required'
        ? failureMessage ?? t('voicePresence.captions.blocked')
        : surfaceState === 'error'
            ? failureReason ?? t('voicePresence.captions.failed')
            : recoveryLabel ?? micStateLabel);
    const primaryActionLabel = control.primaryAction === 'recover'
        ? recoveryLabel
        : control.primaryAction === 'end'
            ? t('voiceAssistant.endVoice')
            : control.primaryAction === 'start'
                ? t('voiceAssistant.startVoice')
                : control.primaryAction === 'setup'
                    ? startRefusal?.actionLabel ?? t('voicePresence.setUp')
                    : null;
    const primaryActionHint = control.primaryAction === 'recover'
        ? elsewhereReason ?? primaryActionLabel
        : control.primaryAction === 'end'
            ? t('voiceSurface.orbEndHint')
            : control.primaryAction === 'start'
                ? t('voiceSurface.orbStartHint')
                : control.primaryAction === 'setup'
                    ? startRefusal?.reason ?? t('voicePresence.setUpHint')
                    : null;
    const onPrimaryAction = React.useCallback(() => {
        if (control.primaryAction === 'recover') {
            return onRecover();
        }
        if (control.primaryAction === 'setup') {
            if (startRefusal) return startRefusal.onRecover();
            navigateWithFocusReturn(() => router.push(SETTINGS_ROUTES.voice as never));
            return;
        }
        if (control.primaryAction === 'start' || control.primaryAction === 'end') return onToggle();
    }, [control.primaryAction, navigateWithFocusReturn, onRecover, onToggle, router, startRefusal]);

    return React.useMemo(
        () => ({
            ...control,
            canBargeIn,
            canCancelTurn,
            onBargeIn,
            onCancelTurn,
            runningElsewhere,
            startRefusal,
            quotaRecovery,
            publicPresentation,
            hearsWhileSpeaking: capabilities?.hearsWhileSpeaking !== false,
            statusWord,
            statusLabel,
            elapsedStartedAt,
            canHoldToTalk,
            beginHoldToTalk,
            ended: presentedEnded,
            markEvent,
            firstSuccessEvent,
            conversationSessionAddress,
            onDismissEnded,
            onDismissFailedAttempt,
            onToggle,
            onStartMuted,
            onToggleMute,
            onCommitInput,
            commitInputLabel,
            onRecover,
            ...(onResumeAfterTopUp ? { onResumeAfterTopUp } : {}),
            primaryActionLabel,
            primaryActionHint,
            recoveryLabel,
            recoveryIcon,
            ...(alternateRecoveryLabel ? { alternateRecoveryLabel, alternateRecoveryIcon, onAlternateRecovery } : {}),
            micStateLabel,
            inputDeviceLabel: snap.inputDeviceLabel,
            captionLabel,
            failureMessage,
            presentedAttemptId: expectedAttempt,
            homeUnreachable,
            onPrimaryAction,
            ...(newConversationOffered ? { onNewConversation } : {}),
            serviceTitle,
            canUseBrowserTools: snap.status === 'connected' && capabilities?.canUseBrowserTools === true,
            inUseVoice: snap.status === 'connected' ? snap.inUseVoice ?? null : null,
            preparedInstructionsFor: snap.status === 'connected' ? snap.preparedInstructionsFor ?? null : null,
            targetSessionAddress,
            pendingRequestSessionAddress,
            openConversationSessionId,
            openConversationSessionAddress,
            canOpenConversation,
            onOpenConversation,
        }),
        [
            control,
            canBargeIn,
            canCancelTurn,
            onBargeIn,
            onCancelTurn,
            runningElsewhere,
            startRefusal,
            quotaRecovery,
            publicPresentation,
            statusWord,
            serviceTitle,
            capabilities?.canUseBrowserTools,
            capabilities?.hearsWhileSpeaking,
            snap.status,
            snap.inUseVoice,
            snap.inputDeviceLabel,
            snap.preparedInstructionsFor,
            targetSessionAddress,
            pendingRequestSessionAddress,
            statusLabel,
            conversationSessionAddress,
            elapsedStartedAt,
            canHoldToTalk,
            beginHoldToTalk,
            presentedEnded,
            markEvent,
            firstSuccessEvent,
            onDismissEnded,
            onDismissFailedAttempt,
            onCommitInput,
            commitInputLabel,
            onOpenConversation,
            onPrimaryAction,
            newConversationOffered,
            onNewConversation,
            onRecover,
            onResumeAfterTopUp,
            onToggle,
            onStartMuted,
            onToggleMute,
            openConversationSessionId,
            openConversationSessionAddress,
            canOpenConversation,
            primaryActionHint,
            primaryActionLabel,
            recoveryLabel,
            recoveryIcon,
            alternateRecoveryLabel,
            alternateRecoveryIcon,
            onAlternateRecovery,
            micStateLabel,
            captionLabel,
            failureMessage,
            expectedAttempt,
            homeUnreachable,
        ],
    );
}

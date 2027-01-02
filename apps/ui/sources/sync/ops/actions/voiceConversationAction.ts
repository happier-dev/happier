import {
    BUNDLED_VOICE_HOME_COLD_RESUME_EFFECTIVE, readVoiceHomeColdResumeRefusal,
} from '@/voice/persistence/voiceConversationScopeMetadata';
import { usesBundledNativeVoiceHome } from '@/voice/settings/resolveVoiceProviderId';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { VOICE_WATCH_GET_ACTION_ID_V1, VOICE_WATCH_START_ACTION_ID_V1, VOICE_WATCH_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { VoiceConversationActionInputSchemas, type VoiceAfterCallNotification, type VoiceConversationActionId, type VoiceConversationStatus, type VoiceWatchSummary } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { Platform } from 'react-native';
import { readMicrophonePermissionState, requestMicrophonePermission, resolveMicrophoneSettingsOpener, type MicrophonePermissionState } from '@/utils/platform/microphonePermissions';
import { storage } from '@/sync/domains/state/storage';
import { voiceSettingsParse, readVoiceProviderSettingsConfig } from '@/sync/domains/settings/voiceSettings';
import { getFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { getFocusedDesktopAppWindowSurface } from '@/desktop/window/appWindowSurface';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { resolveVoiceIdleTarget, useVoiceTargetStore, type VoiceStartIntent, type VoiceIdleTarget } from '@/voice/runtime/voiceTargetStore';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { resolveVoicePresentedProviderId } from '@/voice/settings/resolveVoiceProviderId';
import { canVoiceAdapterStartNewConversation, resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';
import { voiceSessionManager } from '@/voice/session/voiceSession';
import type { VoiceCaptureHold } from '@/voice/runtime/controller/VoiceConversationController';
import { dismissVoiceSessionEndedAttempt, getVoiceSessionEndedAttempt,
    projectVoiceSnapshotForSession, getRegisteredVoiceVisualFeature, getVoiceSessionAttemptId, getVoiceSessionPresentedAttemptId, getVoiceSessionPresentedBinding, getVoiceSessionRestartTarget } from '@/voice/session/voiceSessionStore';
import { resolveVoiceBindingBySessionId } from '@/voice/binding/resolveVoiceBindingBySessionId';
import { resolveVoiceExecutionMachinePresentationFromState } from '@/voice/credentials/useExecutionMachinePresentation';
import { resolveVoiceStartAdmission, resolveCurrentVoiceRuntimePlatform, type VoiceStartRefusal } from '@/components/voice/surface/resolveVoiceStartAdmission';
import { resolveVoiceSnapshotRecoveryAction, resolveVoiceSurfaceRecovery } from '@/components/voice/surface/resolveVoiceSurfaceRecovery';
import { resolveVoiceConnectRecoveryTarget } from '@/components/voice/surface/resolveVoiceConnectRecoveryTarget';
import { projectVoiceAttemptControlSnapshot } from '@/components/voice/attempt/projectVoiceAttemptControlSnapshot';
import { projectVoiceAttemptPresentation } from '@/components/voice/attempt/projectVoiceAttemptPresentation';
import { presentVoiceStartRefusal } from '@/components/voice/attempt/presentVoiceStartRefusal';
import { resolveVoiceMachineErrorKind } from '@/voice/runtime/machine/voiceMachineError';
import { resolveVoiceMachineErrorTranslationKey } from '@/voice/runtime/machine/voiceMachineErrorCopy';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { appendVoiceServiceContinuationNotice } from '@/voice/transcript/voiceConversationTranscript';
import { resolveVoiceServiceTitle } from '@/voice/registry/voiceProviderPresentation';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { t, tLoose } from '@/text';
import { executeVoiceAttemptRecovery, readRetainedVoiceQuotaAttempt, resolveVoiceAttemptRecoveryAvailable, resolveVoiceAttemptRecoveryRuntimeTarget,
    resolveVoiceMicrophoneRecovery,
    VOICE_MOVE_HERE_FAILED_CODE, type VoiceAttemptRecoveryContext } from '@/components/voice/attempt/voiceAttemptRecovery';
import { HappyError } from '@/utils/errors/errors';
import type { VoiceAdapterSurfaceCapabilities } from '@/voice/session/types';
import type { VoiceMachineRecoveryAction } from '@/voice/runtime/machine/voiceConversationRuntimeTypes';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getDaemonVoiceModelCatalogObservation } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';
import { resolveVoiceExecutionMachineIdFromState } from '@/voice/settings/executionMachine';
import { resolveVoiceConversationNavigationAddress } from '@/voice/binding/resolveVoiceConversationNavigationAddress';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { resolveSessionRoutePathForSurface } from '@/components/workspaceCockpit/session/sessionCockpitState';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { revealVoiceCompanionSection, setVoiceGlanceOpen, setVoiceSetupOpen, setVoicePresencePosition } from '@/components/voice/presence/voiceCompanionSectionReveal';
import { areVoiceTurnsShown, setVoiceActivityFeedExpanded } from '@/components/voice/surface/voiceActivityFeedExpansionStore';
import { createUiSessionSpawnUserAttemptId } from '@/sync/domains/session/spawn/spawnSessionNonce';
import { resolveHiddenCarrierLogicalTarget } from '@/voice/binding/resolveVoiceConversationBindingResolution';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { isVoiceConversationCustodySessionMetadata, isVoiceConversationSystemSessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { readVoiceConversationScopeMetadata, VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED } from '@/voice/persistence/voiceConversationScopeMetadata';
import { isVoiceTranscriptHistorySession } from '@/voice/persistence/voiceTranscriptHistorySession';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sync } from '@/sync/sync';
import type { VoiceConversationSelection } from '@/voice/binding/voiceConversationBindingTypes';
import { readSafeVoiceRuntimeFailureCode } from '@/voice/runtime/voiceRuntimeFailureCode';
import { getConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { isSessionRetiredForServer } from '@/sync/store/domains/sessions';
import { shouldRememberVoiceConversation } from '@/voice/persistence/voiceTranscriptMemory';

const registry = createDefaultVoiceProviderRegistry();

function readSnapshot(target: VoiceStartIntent | VoiceIdleTarget, snapshot = voiceSessionManager.getSnapshot()) {
    return projectVoiceSnapshotForSession(snapshot,
        target.kind === 'session' ? target.sessionAddress : null, voiceSessionManager.getAttemptTargetSessionAddress());
}

async function readConversation(ownsVoiceRuntime: boolean, target: VoiceStartIntent = { kind: 'default' }, presentUser = false): Promise<Readonly<{
    voice: VoiceConversationStatus;
    ended: ReturnType<typeof getVoiceSessionEndedAttempt>;
    providerId: string;
    serviceTitle: string;
    idleTarget: VoiceIdleTarget;
    context: VoiceAttemptRecoveryContext;
    recoveryAction: VoiceMachineRecoveryAction | null;
    errorReason: string | null | undefined;
    setupIncomplete: boolean;
    startRefusal: VoiceStartRefusal | null;
    capabilities: VoiceAdapterSurfaceCapabilities | null;
    navigation: Readonly<{ href: unknown }> | null;
}>> {
    let state = storage.getState();
    let voiceSettings = voiceSettingsParse(state.settings.voice);
    let snapshot = readSnapshot(target);
    let providerId = resolveVoicePresentedProviderId(snapshot, voiceSettings, registry) ?? 'off';
    let capabilities = resolveVoiceAdapterSurfaceCapabilities(providerId, voiceSettings);
    let voiceAgentEnabled = true;
    let voiceEnabled = true;
    // A probe can await a changed selection. Reload its actual inputs without recursive calls or a second cache.
    for (;;) {
        voiceEnabled = snapshot.status !== 'disconnected' || providerId === 'off'
            || await isRuntimeFeatureEnabled({ featureId: 'voice' });
        voiceAgentEnabled = snapshot.status !== 'disconnected' || capabilities?.requiresVoiceAgentFeature !== true
            || await isRuntimeFeatureEnabled({ featureId: 'voice.agent' });
        const latestState = storage.getState();
        const latestSnapshot = readSnapshot(target);
        if (latestState.settings.voice === state.settings.voice && latestSnapshot.adapterId === snapshot.adapterId) {
            state = latestState;
            break;
        }
        state = latestState;
        voiceSettings = voiceSettingsParse(state.settings.voice);
        snapshot = latestSnapshot;
        providerId = resolveVoicePresentedProviderId(snapshot, voiceSettings, registry) ?? 'off';
        capabilities = resolveVoiceAdapterSurfaceCapabilities(providerId, voiceSettings);
    }
    const idleTarget = resolveVoiceIdleTarget({ intent: target, scopeDefault: voiceSettings.ui.scopeDefault,
        restartTarget: getVoiceSessionRestartTarget(providerId, state.profileScope),
        allowsGlobalStart: capabilities?.allowsGlobalStart === true, focusedSessionAddress: getFocusedSessionAddress(),
        focusedWindowSurface: getFocusedDesktopAppWindowSurface(), currentAccountId: state.profileScope?.accountId,
        lastFocusedSessionAddress: useVoiceTargetStore.getState().lastFocusedSessionAddress });
    const account = providerId === 'local_conversation' ? captureActiveServerAccountScopeLifetime() : null;
    const catalogMachineId = account && areServerAccountScopesEqual(account.scope, state.profileScope)
        ? resolveVoiceExecutionMachineIdFromState(state) : null;
    const daemonModelCatalog = account && catalogMachineId
        ? getDaemonVoiceModelCatalogObservation(account, catalogMachineId).getSnapshot() : undefined;
    const admission = resolveVoiceStartAdmission({ bindingScope: idleTarget.kind,
        daemonLocalVoiceUnavailable: !voiceAgentEnabled, globalStartAuthorized: idleTarget.kind === 'global' && capabilities?.allowsGlobalStart === true,
        providerId, platform: resolveCurrentVoiceRuntimePlatform(Platform.OS), providerSettings: registry.get(providerId)?.providerSettings ?? null,
        registry, startSessionId: idleTarget.kind === 'session' ? idleTarget.sessionAddress?.sessionId ?? null : null, voiceSettings,
        daemonModelCatalog,
        credentialContext: { settings: state.settings,
            connectedPurposes: getConnectedAccountCatalogValue(state.profileScope, 'purposes').value,
            resolveSavedSecret: ref => resolveSavedSecretReference(state.profileScope, state.settings.secrets, ref, { includeMaterial: false }) } });
    // Feature probes can await: read the incumbent again before any command is offered or dispatched.
    const incumbent = voiceSessionManager.getSnapshot();
    snapshot = readSnapshot(idleTarget, incumbent);
    const attemptId = getVoiceSessionPresentedAttemptId();
    const presentedAttemptId = snapshot === incumbent ? attemptId : null;
    const capturedTarget = presentedAttemptId ? voiceSessionManager.getAttemptTargetSessionAddress() : null;
    const binding = (presentedAttemptId ? getVoiceSessionPresentedBinding() : null)
        ?? (snapshot.sessionId ? resolveVoiceBindingBySessionId({ sessionId: snapshot.sessionId, adapterId: snapshot.adapterId }) : null);
    const ended = presentedAttemptId && snapshot.status === 'disconnected' ? getVoiceSessionEndedAttempt() : null;
    const visibleEnded = ended && areServerAccountScopesEqual(ended.accountScope, state.profileScope) ? ended : null;
    const bindingScope = presentedAttemptId ? (capturedTarget ? 'session' : 'global') : idleTarget.kind;
    const startAddress = idleTarget.kind === 'session' ? idleTarget.sessionAddress : null;
    const recoveryAddress = capturedTarget ?? (presentedAttemptId ? null : startAddress);
    const recoverySession = recoveryAddress ? state.sessions[recoveryAddress.sessionId] : null;
    const metadata = recoverySession?.serverId === recoveryAddress?.serverId && recoverySession ? readSessionOwnerMetadataView(recoverySession) : null;
    const executionMachine = presentedAttemptId ? null : resolveVoiceExecutionMachinePresentationFromState(state);
    const admittedRecovery = snapshot.recoveryTarget;
    const agent = presentedAttemptId ? admittedRecovery?.agentRuntime : capabilities?.agentRuntime;
    const machineId = presentedAttemptId ? admittedRecovery?.machineId
        : bindingScope === 'session' ? metadata?.machineId : executionMachine?.machineId;
    const runtimeRecoveryTarget = resolveVoiceAttemptRecoveryRuntimeTarget({ agentRuntime: agent ?? null, machineId,
        serverId: presentedAttemptId ? admittedRecovery?.serverId
            : bindingScope === 'session' ? recoveryAddress?.serverId : state.profileScope?.serverId });
    const entry = registry.get(providerId);
    const context = { attemptSessionId: snapshot.sessionId, startSessionId: startAddress?.sessionId ?? null,
        providerError: snapshot.errorProviderError,
        microphone: resolveVoiceMicrophoneRecovery(snapshot.errorCode),
        globalStartAuthorized: bindingScope === 'global', runtimeRecoveryTarget,
        connectRecoveryTarget: resolveVoiceConnectRecoveryTarget({ uxDiagnostic: snapshot.errorConnectedServiceDiagnostic,
            agentRuntime: agent ?? null, bindingScope, runtimeTarget: runtimeRecoveryTarget,
            provider: entry ? { sourcePluginId: entry.source.kind === 'bundled' || entry.source.kind === 'external' ? entry.source.pluginId : null,
                connectedServicesBinding: entry.providerSettings?.connectedServicesBinding ?? null } : null,
            providerConfig: bindingScope === 'session' ? null : readVoiceProviderSettingsConfig(voiceSettings, providerId),
            sessionMetadata: metadata, connectedServiceEntries: getConnectedServiceRegistrySnapshot().entries }) };
    const recoveryAction = resolveVoiceSnapshotRecoveryAction(snapshot);
    const recovery = resolveVoiceSurfaceRecovery(recoveryAction, snapshot.errorMessage);
    const setupIncomplete = !admission.connectedServicesBindingReady || !admission.credentialReady;
    const setupRemedy = admission.refusal?.recoveryAction;
    const control = projectVoiceAttemptControlSnapshot({ snapshot, capturing: false,
        startAdmitted: ownsVoiceRuntime && voiceEnabled && admission.canStart,
        hasRecovery: ownsVoiceRuntime && recoveryAction !== 'none' && resolveVoiceAttemptRecoveryAvailable(recovery, context, setupIncomplete),
        setupOffered: ownsVoiceRuntime && (idleTarget.kind === 'global' || startAddress !== null
            || setupRemedy === 'open_setup' || setupRemedy === 'open_provider_settings') });
    const serviceTitle = entry ? resolveVoiceServiceTitle(entry, tLoose, createPluginLocalizedTextResolver({ projection: null })) : t('voicePresence.title');
    const voice: VoiceConversationStatus = { attemptId, adapterId: snapshot.adapterId, sessionId: snapshot.sessionId,
        status: snapshot.status, mode: snapshot.mode, target: presentedAttemptId
            ? (visibleEnded?.targetSessionAddress ?? capturedTarget) ? { kind: 'session', sessionAddress: visibleEnded?.targetSessionAddress ?? capturedTarget } : { kind: 'global' }
            : idleTarget,
        conversationSessionAddress: ended ? visibleEnded?.conversationSessionAddress ?? null
            : binding?.conversationSessionAddress ?? null,
        targetSessionAddress: ended ? visibleEnded?.targetSessionAddress ?? null
            : binding?.targetSessionAddress ?? capturedTarget,
        canStart: control.canStart, canStop: control.canStop, canMute: control.canMute,
        canCommitInput: control.canCommitInput === true, canHoldToTalk: (presentUser || state.localSettings.voiceHoldToTalkEnabled === true)
            && (snapshot.status === 'connected' ? snapshot.canHoldToTalk === true
                : control.canStart && capabilities?.holdToTalk === true),
        muted: control.muted, canDismissFailedAttempt: control.canDismissFailedAttempt === true,
        canDismissEnded: ended !== null, recoveryAction, availability: control.availability,
        inUseVoice: snapshot.status === 'connected' ? snapshot.inUseVoice ?? null : null,
        presentation: projectVoiceAttemptPresentation({
            control, attemptId: presentedAttemptId, ended: visibleEnded !== null, errorCode: snapshot.errorCode, errorMessage: snapshot.errorMessage,
            errorConnectedServiceDiagnostic: snapshot.errorConnectedServiceDiagnostic,
            errorProviderMessage: snapshot.errorProviderMessage,
            errorProviderError: snapshot.errorProviderError,
            errorUsageLimit: snapshot.errorUsageLimit,
            errorFailureCause: snapshot.errorFailureCause,
            recoveryAction, recoveryContext: context,
            serviceTitle,
            agentTitle: agent ? resolveAgentCatalogTitle(agent.localId) : null,
            agentMachineLabel: presentedAttemptId ? admittedRecovery?.machineLabel ?? null
                : runtimeRecoveryTarget?.machineId === executionMachine?.machineId ? executionMachine?.machineLabel ?? null : null,
        }) };
    const navigationBinding = ended ? visibleEnded : binding;
    const navigationAddress = navigationBinding && navigationBinding.conversationSessionAddress
        ? resolveVoiceConversationNavigationAddress({ ...navigationBinding, conversationSessionAddress: navigationBinding.conversationSessionAddress }) : null;
    const navigation = navigationBinding ? { href: navigationAddress
        ? buildScopedSessionRouteHref({ sessionId: navigationAddress.sessionId, serverId: navigationAddress.serverId })
        : SETTINGS_ROUTES.voiceHistory } : null;
    return { voice, ended: visibleEnded, idleTarget, context, recoveryAction, errorReason: snapshot.errorMessage, setupIncomplete, startRefusal: voiceEnabled ? admission.refusal : null, capabilities, navigation, providerId, serviceTitle };
}

/** Resume the hidden conversation when Start returns to its working target. */
function resolveVoiceRestartSelection(current: Pick<Awaited<ReturnType<typeof readConversation>>, 'ended' | 'providerId' | 'idleTarget'>): VoiceConversationSelection | undefined {
    const { ended } = current;
    const address = ended?.conversationSessionAddress;
    // "Start a new conversation each time" and a call that isn't kept both begin afresh.
    if (!shouldRememberVoiceConversation(storage.getState().settings.voice)) return;
    if (!ended || !address || ended.adapterId !== current.providerId
        || ended.lifetime !== 'runtime_attempt' || ended.transcriptMode !== 'synthetic'
        || ended.reason.kind === 'continued_elsewhere'
        || isSessionRetiredForServer(storage.getState().deletedSessionIds, address.sessionId, address.serverId)) return;
    const { idleTarget } = current;
    const matchesTarget = idleTarget.kind === 'global'
        ? ended.conversationScope?.kind === 'voice_home' && ended.targetSessionAddress === null
        : idleTarget.sessionAddress !== null && !areSessionAddressesEqual(address, idleTarget.sessionAddress)
            && areSessionAddressesEqual(ended.targetSessionAddress, idleTarget.sessionAddress);
    return matchesTarget ? { kind: 'continue', conversationSessionAddress: address } : undefined;
}

async function resolveHistoryConversation(
    address: SessionAddress | undefined,
    open: boolean,
    isCurrent?: () => boolean,
): Promise<Readonly<{ code: string } | { address: SessionAddress; target: VoiceIdleTarget | null; kind: 'conversation' | 'transcript_history' }>> {
    if (!address) return { code: 'invalid_voice_action_input' };
    if (isCurrent?.() === false) return { code: 'voice_action_account_changed' };
    if (!areServerProfileIdentifiersEquivalent(address.serverId, getActiveServerSnapshot().serverId)) {
        return { code: 'voice_conversation_home_not_mounted' };
    }
    await sync.ensureSessionVisibleForMessageRoute(address.sessionId, { serverId: address.serverId, hydrateMessages: false });
    if (isCurrent?.() === false) return { code: 'voice_action_account_changed' };
    const state = storage.getState();
    const metadata = readVoiceSessionOwnerMetadataFromState(state, address);
    const isConversation = isVoiceConversationCustodySessionMetadata(metadata);
    if (isVoiceTranscriptHistorySession({ active: state.sessions[address.sessionId]?.active, metadata })) {
        return { address, target: open ? null : { kind: 'global' }, kind: 'transcript_history' };
    }
    if (open && isConversation) return { address, target: null, kind: 'conversation' };
    if (!isConversation) return { code: 'session_unavailable' };
    if (!isVoiceConversationSystemSessionMetadata(metadata)) return { code: 'voice_conversation_retired' };
    try {
        const target = resolveHiddenCarrierLogicalTarget(address, metadata);
        if (target) return { address, target: { kind: 'session', sessionAddress: target }, kind: 'conversation' };
        if (readVoiceConversationScopeMetadata(metadata)?.kind === 'session_root') return { code: 'session_unavailable' };
        if (readVoiceConversationScopeMetadata(metadata)?.kind === 'voice_home'
            && usesBundledNativeVoiceHome(state.settings.voice)) {
            const refusal = readVoiceHomeColdResumeRefusal(state.sessions[address.sessionId]?.active === false, BUNDLED_VOICE_HOME_COLD_RESUME_EFFECTIVE);
            if (refusal) return { code: refusal };
        }
        return { address, target: { kind: 'global' }, kind: 'conversation' };
    } catch (error) {
        const code = readSafeVoiceRuntimeFailureCode(error);
        if (!code) throw error;
        return { code };
    }
}

function readVoiceContinueRefusal(code: string): VoiceStartRefusal | undefined {
    if (code !== VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED) return;
    return {
        reasonKey: resolveVoiceMachineErrorTranslationKey(resolveVoiceMachineErrorKind(code), code),
        recoveryAction: 'open_provider_settings',
    };
}

function withVoiceStartRefusal(voice: VoiceConversationStatus, refusal: VoiceStartRefusal | undefined): VoiceConversationStatus {
    if (!refusal || !voice.presentation) return voice;
    const { reason, actionLabel } = presentVoiceStartRefusal(refusal);
    return {
        ...voice,
        recoveryAction: refusal.recoveryAction,
        presentation: { ...voice.presentation, failureMessage: reason,
            recovery: { action: null, label: actionLabel, icon: 'gear', runtimeTarget: null } },
    };
}

export type VoiceHoldActionPort = Readonly<{ admit: (hold: VoiceCaptureHold) => void }>
    | Readonly<{ settle: VoiceCaptureHold }>;

export async function executeVoiceConversationAction(
    actionId: Exclude<VoiceConversationActionId, 'ui.voice_global.conversations.list'>,
    input: unknown,
    deps: Readonly<{ navigate: (href: unknown) => void | Promise<void>; isCurrent?: () => boolean; signal?: AbortSignal;
        /** Where a Run named without its Session is looked up. */
        run?: Readonly<{ scope: ServerAccountScope; sessionId: string | null }>;
        /** The person's controls decide whether to offer a hold, including a configured desktop shortcut. */
        presentUser?: boolean; voiceHold?: VoiceHoldActionPort }>,
): Promise<Readonly<{ status: 'completed'; voice: VoiceConversationStatus; permission?: MicrophonePermissionState; notification?: VoiceAfterCallNotification; watchingInCall?: true; watches?: VoiceWatchSummary[] }>
    | Readonly<{ status: 'unavailable'; code: string; voice: VoiceConversationStatus; permission?: MicrophonePermissionState; failure?: ActionExecuteFailure }>> {
    const parsed = VoiceConversationActionInputSchemas[actionId].safeParse(input);
    const requested = parsed.success && 'target' in parsed.data ? parsed.data.target : undefined;
    const ownsVoiceRuntime = resolveDesktopWindowContext().role === 'primary';
    const opensHistory = actionId === 'ui.voice_global.conversations.open';
    const history = parsed.success && (opensHistory || (ownsVoiceRuntime && actionId === 'ui.voice_global.continue_conversation'))
        ? await resolveHistoryConversation('conversationSessionAddress' in parsed.data ? parsed.data.conversationSessionAddress : undefined,
            opensHistory, deps.isCurrent)
        : null;
    // What to watch is not where a call starts.
    const requestedStart = !requested || requested.kind === 'run' || requested.kind === 'marked_region' || requested.kind === 'browser' || 'sessionId' in requested
        ? undefined : requested;
    const current = await readConversation(ownsVoiceRuntime, history && 'target' in history && history.target ? history.target : requestedStart, deps.presentUser);
    const unavailable = (code: string, refusal?: VoiceStartRefusal) => {
        return { status: 'unavailable' as const, code, voice: withVoiceStartRefusal(current.voice, refusal),
            ...(actionId === 'ui.voice_global.setup.microphone.permission.request' ? { permission: 'unknown' as const } : {}) };
    };
    if (deps.isCurrent?.() === false) return unavailable('voice_action_account_changed');
    if (!parsed.success) return unavailable('invalid_voice_action_input');
    // History is ordinary local navigation. The retained primary owns every Voice runtime effect.
    if (!ownsVoiceRuntime && !opensHistory) return unavailable('voice_presentation_unavailable');
    const value = parsed.data;
    const continueTranscriptInLocal = history && 'kind' in history && history.kind === 'transcript_history'
        && current.providerId === 'local_conversation';
    let conversationSelection: VoiceConversationSelection | undefined;
    if (history) {
        if ('code' in history) {
            return unavailable(history.code, readVoiceContinueRefusal(history.code));
        }
        if (!history.target) {
            const { sessionId, serverId } = history.address;
            await deps.navigate(buildScopedSessionRouteHref({ sessionId, serverId }));
            return { status: 'completed', voice: current.voice };
        }
        // Local runs an Agent. Its fresh carrier starts from the selected history without passing its words to the Agent.
        conversationSelection = continueTranscriptInLocal ? { kind: 'new', creationKey: createUiSessionSpawnUserAttemptId() }
            : { kind: 'continue', conversationSessionAddress: history.address };
    }
    if (actionId === 'ui.voice_global.get') return { status: 'completed', voice: current.voice };
    if (actionId === 'ui.voice_global.setup.microphone.permission.request') {
        const permission = readMicrophonePermissionState(await requestMicrophonePermission());
        return permission === 'granted' ? { status: 'completed', permission, voice: current.voice }
            : { status: 'unavailable', permission, code: permission === 'denied' ? 'voice_microphone_permission_denied'
                : permission === 'unavailable' ? 'voice_microphone_unavailable' : 'voice_microphone_permission_unavailable', voice: current.voice };
    }
    if (actionId === 'ui.voice_global.setup.system_settings.open') {
        const openSettings = resolveMicrophoneSettingsOpener();
        if (!openSettings) return unavailable('voice_system_settings_unavailable');
        try { await openSettings(); }
        catch { return unavailable('voice_system_settings_unavailable'); }
        return { status: 'completed', voice: current.voice };
    }
    if (actionId === VOICE_WATCH_GET_ACTION_ID_V1 || actionId === VOICE_WATCH_STOP_ACTION_ID_V1) {
        const { attemptId, status } = current.voice;
        if (actionId === VOICE_WATCH_STOP_ACTION_ID_V1 &&
            (!('expectedAttempt' in value) || value.expectedAttempt !== attemptId || !('watchId' in value))) {
            return unavailable('stale_voice_attempt');
        }
        const feature = attemptId && status === 'connected' ? await getRegisteredVoiceVisualFeature(attemptId) : null;
        if (deps.isCurrent?.() === false) return unavailable('voice_action_account_changed');
        if (attemptId && !voiceSessionManager.matchesAttempt(attemptId)) return unavailable('stale_voice_attempt');
        if (actionId === VOICE_WATCH_GET_ACTION_ID_V1) {
            return { status: 'completed', voice: current.voice, watches: feature?.available ? feature.readWatches() : [] };
        }
        if (!feature?.available || !('watchId' in value) || !feature.stopWatch(value.watchId)) return unavailable('voice_watch_unavailable');
        return { status: 'completed', voice: current.voice };
    }
    if (actionId === VOICE_WATCH_START_ACTION_ID_V1) {
        if (!('target' in value) || !value.target || !('kind' in value.target)) return unavailable('invalid_voice_action_input');
        const target = value.target;
        const { attemptId } = current.voice;
        let notification: VoiceAfterCallNotification | undefined;
        if ('afterCall' in target && target.afterCall) {
            if (!attemptId || current.voice.status !== 'connected' || !voiceSessionManager.matchesAttempt(attemptId)) return unavailable('voice_watch_unavailable');
            const sessionId = target.sessionId ?? deps.run?.sessionId;
            if (!deps.run || !sessionId) return unavailable('session_unavailable');
            const { armVoiceAfterCallFollow } = await import('@/voice/context/armVoiceAfterCallFollow');
            const outcome = await armVoiceAfterCallFollow({ scope: deps.run.scope, sessionId,
                runId: target.kind === 'run' ? target.runId : undefined, event: target.afterCall, signal: deps.signal });
            if (!('notification' in outcome)) return { ...unavailable(outcome.errorCode), failure: outcome };
            notification = outcome.notification;
            if (target.afterCall !== 'finished' || (notification !== 'notifications_off' && notification !== 'no_device')) {
                return { status: 'completed', voice: current.voice, notification };
            }
        }
        const feature = attemptId && current.voice.status === 'connected' ? await getRegisteredVoiceVisualFeature(attemptId) : null;
        if (!voiceSessionManager.matchesAttempt(attemptId) || !feature?.available) {
            return notification ? { status: 'completed', voice: current.voice, notification } : unavailable('voice_watch_unavailable');
        }
        let refused: string | null = 'invalid_voice_action_input';
        if (target.kind === 'marked_region') {
            refused = await feature.regionWatch.startShared(target.mode === undefined ? undefined : target.mode === 'continuous');
        }
        else if (target.kind === 'browser') refused = await feature.browserWatch.startShared(target.locator, target.mode === 'continuous');
        else if (target.kind === 'run' || (target.kind === 'session' && 'sessionId' in target)) {
            const sessionId = target.sessionId ?? deps.run?.sessionId;
            if (!deps.run || !sessionId) return unavailable('session_unavailable');
            const { startNamedRunWatch, startNamedSessionWatch } = await import('@/voice/visual/voiceRunWatch');
            refused = target.kind === 'session' ? await startNamedSessionWatch(feature.runWatch, deps.run.scope, sessionId, deps.signal)
                : await startNamedRunWatch(feature.runWatch, { scope: deps.run.scope, sessionId, runId: target.runId }, deps.signal);
        }
        if (notification) return { status: 'completed', voice: current.voice, notification, ...(!refused ? { watchingInCall: true as const } : {}) };
        return refused ? unavailable(refused) : { status: 'completed', voice: current.voice };
    }
    const openCompanion = async () => {
        const address = getFocusedSessionAddress() ?? current.voice.targetSessionAddress ?? current.voice.conversationSessionAddress;
        if (!address) return false;
        await deps.navigate(resolveSessionRoutePathForSurface(address.sessionId, 'companion', { serverId: address.serverId }));
        return true;
    };
    let presented: boolean | null = null;
    switch (actionId) {
        case 'ui.voice_global.glance.open': presented = setVoiceGlanceOpen(true); break;
        case 'ui.voice_global.glance.close': presented = setVoiceGlanceOpen(false); break;
        case 'ui.voice_global.companion.reveal': presented = revealVoiceCompanionSection() || await openCompanion(); break;
        case 'ui.voice_global.setup.open': presented = setVoiceSetupOpen(true); break;
        case 'ui.voice_global.setup.close': presented = setVoiceSetupOpen(false); break;
        case 'ui.voice_global.position.set':
            presented = 'x' in value && 'y' in value && setVoicePresencePosition({ x: value.x, y: value.y }); break;
        case 'ui.voice_global.transcript.set_visible':
            if (!('visible' in value)) return unavailable('invalid_voice_action_input');
            if (value.visible && current.voice.canDismissEnded) {
                if (!current.navigation) return unavailable('voice_conversation_navigation_unavailable');
                await deps.navigate(current.navigation.href);
                presented = true;
            } else {
                if (value.visible && !areVoiceTurnsShown(voiceSettingsParse(storage.getState().settings.voice), getVoiceSessionAttemptId())) return unavailable('voice_transcript_unavailable');
                presented = !value.visible || revealVoiceCompanionSection() || (current.voice.canStop && setVoiceGlanceOpen(true)) || await openCompanion();
            }
            if (presented) setVoiceActivityFeedExpanded(value.visible);
            break;
    }
    if (presented !== null) return presented ? { status: 'completed', voice: current.voice } : unavailable('voice_presentation_unavailable');
    // Preparation can await feature availability. A start admitted at rest must never become
    // toggle's End command for an attempt another surface started while this caller was waiting.
    if (!voiceSessionManager.matchesAttempt(current.voice.attemptId)) return unavailable('stale_voice_attempt');
    let startFailureCode: string | null = null;
    let started: ReturnType<typeof voiceSessionManager.start> | null = null;
    const continuationNoticeLifetime = continueTranscriptInLocal ? captureActiveServerAccountScopeLifetime() : null;
    const startConversation = async (startMuted?: boolean, signal?: AbortSignal) => {
        const selection = conversationSelection ?? resolveVoiceRestartSelection(current);
        const admitted = voiceSessionManager.start(current.idleTarget.kind === 'session' ? current.idleTarget.sessionAddress : null,
            selection, startMuted, signal);
        try {
            await admitted.ready;
        } catch (error) {
            if (isPluginError(error)) throw error;
            startFailureCode = readSafeVoiceRuntimeFailureCode(error);
            if (!startFailureCode) throw error;
        }
        return admitted;
    };
    let admittedHold: VoiceCaptureHold | null = null;
    let holdAttemptId: string | null = null;
    const holdInput = async (sessionId: string): Promise<VoiceCaptureHold | null> => {
        const held = voiceSessionManager.beginHoldToTalk(sessionId);
        if (!held) return null;
        // Retire a pending capture immediately; waiting for ready before cancel can reopen the mic after release.
        const cancel = () => { void held.cancel().catch(() => undefined); };
        deps.signal?.addEventListener('abort', cancel, { once: true });
        try {
            if (deps.signal?.aborted) cancel();
            if (await held.ready && deps.isCurrent?.() !== false && !deps.signal?.aborted) return held;
            await held.cancel();
            return null;
        } finally { deps.signal?.removeEventListener('abort', cancel); }
    };
    if (actionId === 'ui.voice_global.start' || actionId === 'ui.voice_global.new_conversation' || actionId === 'ui.voice_global.continue_conversation') {
        const latest = readSnapshot(current.idleTarget);
        if (latest.status !== 'disconnected' || latest.canStop) return unavailable('voice_start_unavailable');
        if (!current.voice.canStart) {
            const refusal = current.startRefusal;
            return unavailable(refusal?.reasonKey ?? 'voice_start_unavailable', refusal ?? undefined);
        }
        if (actionId === 'ui.voice_global.new_conversation') {
            if (!canVoiceAdapterStartNewConversation(current.capabilities, current.idleTarget.kind)) {
                return unavailable('voice_new_conversation_unavailable');
            }
            conversationSelection = { kind: 'new', creationKey: createUiSessionSpawnUserAttemptId() };
        }
        started = await startConversation('muted' in value && value.muted === true);
    } else if (actionId === 'ui.voice_global.hold_begin' && 'expectedAttempt' in value && value.expectedAttempt === null) {
        const latest = readSnapshot(current.idleTarget);
        if (!current.voice.canHoldToTalk || latest.status !== 'disconnected' || latest.canStop) return unavailable('voice_hold_unavailable');
        // Letting go while it connects ends only the Start that belongs to this gesture.
        started = await startConversation(true, deps.signal);
        if (deps.signal?.aborted) return unavailable('voice_hold_unavailable');
        const startedAttemptId = started.getAttemptId();
        if (started.wasCancelled() || (startedAttemptId && !voiceSessionManager.matchesAttempt(startedAttemptId))) {
            return unavailable('stale_voice_attempt');
        }
        const snapshot = voiceSessionManager.getSnapshot();
        if (!startFailureCode) {
            if (!startedAttemptId || snapshot.status !== 'connected' || !snapshot.sessionId) return unavailable('voice_hold_unavailable');
            holdAttemptId = startedAttemptId;
            admittedHold = await holdInput(snapshot.sessionId);
            if (!admittedHold) return unavailable('voice_hold_unavailable');
        }
    } else {
        if (!('expectedAttempt' in value) || typeof value.expectedAttempt !== 'string'
            || !voiceSessionManager.matchesAttempt(value.expectedAttempt)) return unavailable('stale_voice_attempt');
        const sessionId = current.voice.sessionId;
        switch (actionId) {
            case 'ui.voice_global.open_conversation':
                if (!current.navigation) return unavailable('voice_conversation_navigation_unavailable');
                await deps.navigate(current.navigation.href); break;
            case 'ui.voice_global.end':
                if ((!current.voice.canStop && !current.voice.canDismissFailedAttempt) || !sessionId) return unavailable('voice_end_unavailable');
                await voiceSessionManager.stop(sessionId); break;
            case 'ui.voice_global.set_muted':
                if (!current.voice.canMute || !sessionId || !('muted' in value) || typeof value.muted !== 'boolean') return unavailable('voice_mute_unavailable');
                await voiceSessionManager.setMuted(sessionId, value.muted); break;
            case 'ui.voice_global.dismiss':
                if (!('kind' in value)) return unavailable('voice_dismiss_unavailable');
                if (value.kind === 'ended' && current.voice.canDismissEnded) dismissVoiceSessionEndedAttempt();
                else if (value.kind === 'failed' && current.voice.canDismissFailedAttempt) await voiceSessionManager.dismissFailedAttempt(sessionId);
                else return unavailable('voice_dismiss_unavailable');
                break;
            case 'ui.voice_global.recover': {
                const retained = readRetainedVoiceQuotaAttempt(getActiveServerAccountScope());
                const quotaBinding = retained?.attemptId === value.expectedAttempt ? retained.binding : undefined;
                try {
                    if (!await executeVoiceAttemptRecovery({ ...current, expectedAttempt: value.expectedAttempt,
                        ...(quotaBinding ? { quotaBinding } : {}),
                        ...('choice' in value ? { choice: value.choice } : {}),
                        isCurrent: deps.isCurrent, navigate: deps.navigate })) return unavailable('voice_recovery_unavailable');
                } catch (error) {
                    if (error instanceof HappyError && error.code === VOICE_MOVE_HERE_FAILED_CODE) return unavailable(error.code);
                    if (!quotaBinding || isPluginError(error)) throw error;
                    startFailureCode = readSafeVoiceRuntimeFailureCode(error);
                    if (!startFailureCode) throw error;
                }
                break;
            }
            case 'ui.voice_global.turn_control':
                if (!sessionId || !('control' in value)) return unavailable('voice_turn_control_unavailable');
                if (value.control === 'commit_input') {
                    if (!current.voice.canCommitInput) return unavailable('voice_commit_unavailable');
                    await voiceSessionManager.commitInput(sessionId);
                } else if (value.control === 'interrupt') {
                    if (current.capabilities?.bargeInEnabled !== true || current.voice.mode !== 'speaking' || current.voice.muted) return unavailable('voice_interrupt_unavailable');
                    await voiceSessionManager.bargeIn(sessionId);
                } else {
                    if (current.voice.status !== 'connected') return unavailable('voice_cancel_unavailable');
                    const canCancelReply = current.capabilities?.cancelResponse === 'immediate'
                        && (current.voice.mode === 'thinking' || current.voice.mode === 'speaking');
                    if (canCancelReply) {
                        await voiceSessionManager.interrupt(sessionId);
                    } else {
                        const attemptId = current.voice.attemptId;
                        const feature = attemptId ? await getRegisteredVoiceVisualFeature(attemptId) : null;
                        if (!voiceSessionManager.matchesAttempt(attemptId) || !feature?.available || !feature.canStopSharedWork()) {
                            return unavailable('voice_cancel_unavailable');
                        }
                        await feature.controlSharedWork('stop');
                    }
                }
                break;
            case 'ui.voice_global.hold_begin':
                if (!current.voice.canHoldToTalk || !sessionId) return unavailable('voice_hold_unavailable');
                holdAttemptId = value.expectedAttempt;
                admittedHold = await holdInput(sessionId);
                if (!admittedHold) return unavailable('voice_hold_unavailable');
                break;
            case 'ui.voice_global.hold_release':
            case 'ui.voice_global.hold_cancel': {
                const hold = deps.voiceHold;
                const held = hold && 'settle' in hold ? hold.settle : voiceSessionManager.closeHoldCapture(value.expectedAttempt);
                if (!held) return unavailable('voice_hold_unavailable');
                if (actionId === 'ui.voice_global.hold_release') await held.release();
                else await held.cancel();
                break;
            }
            default: return unavailable('voice_action_unsupported');
        }
    }
    let keepHold = false;
    try {
        if (deps.isCurrent?.() === false) return unavailable('voice_action_account_changed');
        const resultVoice = (await readConversation(ownsVoiceRuntime, current.idleTarget, deps.presentUser)).voice;
        if (deps.isCurrent?.() === false) return unavailable('voice_action_account_changed');
        if (admittedHold && deps.signal?.aborted) return unavailable('voice_hold_unavailable');
        if ((started && (started.wasCancelled()
            || (resultVoice.status === 'connected' && started.getAttemptId() !== resultVoice.attemptId)))
            || (holdAttemptId && holdAttemptId !== resultVoice.attemptId)) return unavailable('stale_voice_attempt');
        if (admittedHold && deps.voiceHold && 'admit' in deps.voiceHold) deps.voiceHold.admit(admittedHold);
        keepHold = true;
        if (started && resultVoice.status === 'connected' && resultVoice.conversationSessionAddress
            && continuationNoticeLifetime?.isCurrent()
            && areServerProfileIdentifiersEquivalent(continuationNoticeLifetime.scope.serverId, resultVoice.conversationSessionAddress.serverId)) {
            appendVoiceServiceContinuationNotice(resultVoice.conversationSessionAddress.sessionId, current.serviceTitle, continuationNoticeLifetime);
        }
        return startFailureCode
            ? { status: 'unavailable', code: startFailureCode, voice: withVoiceStartRefusal(resultVoice,
                actionId === 'ui.voice_global.continue_conversation' ? readVoiceContinueRefusal(startFailureCode) : undefined) }
            : { status: 'completed', voice: resultVoice };
    } finally {
        if (!keepHold && admittedHold) await admittedHold.cancel().catch(() => undefined);
    }
}

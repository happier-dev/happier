import { Linking, Platform } from 'react-native';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE } from '@/voice/agent/projectVoiceConfiguredAgentTarget';
import type { VoiceConnectRecoveryTarget } from '@/components/voice/surface/resolveVoiceConnectRecoveryTarget';
import { resolveVoiceSurfaceRecovery, type VoiceSurfaceRecovery } from '@/components/voice/surface/resolveVoiceSurfaceRecovery';
import { voiceSessionManager } from '@/voice/session/voiceSession';
import { getVoiceSessionFailedAttempt, getVoiceSessionPresentedAttemptId, getVoiceSessionPresentedBinding } from '@/voice/session/voiceSessionStore';
import type { VoiceSessionBinding } from '@/voice/binding/voiceConversationBindingTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import type { VoiceMachineRecoveryAction } from '@/voice/runtime/machine/voiceConversationRuntimeTypes';
import {
    VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET,
    VOICE_SETTINGS_PROVIDER_FOCUS_TARGET,
    resolveVoiceSettingsRecoveryTarget,
} from '@/voice/settings/voiceSettingsRouteFocus';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { releaseHappierVoiceSession } from '@/sync/api/voice/apiVoice';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveMicrophonePermissionRecovery } from '@/utils/platform/microphonePermissions';
import type { VoiceAttemptRecoveryRuntimeTarget } from '@/voice/agent/voiceAgentRecoveryTarget';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { canDispatchProviderRecoveryAction, dispatchProviderRecoveryAction } from '@/providers/connection/recovery';

export { resolveVoiceAttemptRecoveryRuntimeTarget, type VoiceAttemptRecoveryRuntimeTarget } from '@/voice/agent/voiceAgentRecoveryTarget';

/** The person's call on another device could not be ended, so it goes on there and none starts here. */
export const VOICE_MOVE_HERE_FAILED_CODE = 'voice_move_here_failed';

async function endVoiceCallElsewhere(isCurrent: () => boolean): Promise<boolean> {
    try {
        const credentials = await TokenStorage.getCredentials();
        if (!isCurrent()) return false;
        if (!credentials) throw new Error('voice_move_here_requires_sign_in');
        await releaseHappierVoiceSession(credentials, { endRunning: true });
        return true;
    } catch (cause) {
        // A Home that was never reached keeps its own words.
        if (cause instanceof HappyError && cause.code === SERVER_UNREACHABLE_ERROR_CODE && cause.effectAttempted === false) throw cause;
        throw new HappyError(VOICE_MOVE_HERE_FAILED_CODE, true, { code: VOICE_MOVE_HERE_FAILED_CODE, cause });
    }
}

export type VoiceAttemptRecoveryContext = Readonly<{
    connectRecoveryTarget: VoiceConnectRecoveryTarget;
    runtimeRecoveryTarget: VoiceAttemptRecoveryRuntimeTarget | null;
    /** The running attempt's control session, when one exists. */
    attemptSessionId: string | null;
    /** The conversation the caller would start when nothing is running. */
    startSessionId: string | null;
    globalStartAuthorized: boolean;
    providerError?: ProviderErrorV1;
    microphone?: ReturnType<typeof resolveVoiceMicrophoneRecovery>;
}>;

export function resolveVoiceMicrophoneRecovery(errorCode: string | null | undefined) {
    return errorCode === 'mic_permission_denied' || errorCode === 'mic_permission_revoked'
        ? resolveMicrophonePermissionRecovery() : null;
}

/** Checkout can resume the conversation bound to the stopped attempt in this Account. */
export function readRetainedVoiceQuotaAttempt(scope: ServerAccountScope | null): Readonly<{
    attemptId: string;
    binding: VoiceSessionBinding;
}> | null {
    const attemptId = getVoiceSessionPresentedAttemptId();
    const binding = getVoiceSessionPresentedBinding();
    if (!scope || !attemptId || !binding) return null;
    const failure = getVoiceSessionFailedAttempt(binding.adapterId, scope);
    return failure?.hostedQuotaRecovery === 'stopped' ? { attemptId, binding } : null;
}

/**
 * Whether the offered recovery can actually reach somewhere that fixes the
 * failure.
 *
 * A recovery affordance that resolves to nothing is worse than none: it reads
 * as help and does nothing. `connect_agent` needs a resolvable Connected
 * Account, the Agent-runtime recoveries need the exact agent/machine identity,
 * and a retry needs some conversation to retry.
 */
export function resolveVoiceAttemptRecoveryAvailable(
    recovery: VoiceSurfaceRecovery | null,
    context: VoiceAttemptRecoveryContext,
    setupIncomplete = false,
): boolean {
    if (context.microphone) return context.microphone.openSettings !== null;
    if (setupIncomplete) return true;
    if (recovery === null) return false;
    // Connected Services already chose Connect; provider metadata does not replace that remedy.
    if (context.providerError && recovery.kind !== 'connect_agent') return canDispatchProviderRecoveryAction(context.providerError, {
        retry: resolveVoiceAttemptRetrySessionId(context) !== null,
    });
    switch (recovery.kind) {
        case 'connect_agent':
            return context.connectRecoveryTarget.kind !== 'unavailable';
        case 'install_agent_runtime':
        case 'update_agent_runtime':
            return context.runtimeRecoveryTarget !== null;
        case 'retry':
        case 'move_here':
        case 'reconnect':
        case 'select_execution_machine':
            return normalizeNonEmptyString(context.attemptSessionId) !== null
                || normalizeNonEmptyString(context.startSessionId) !== null
                || context.globalStartAuthorized;
        default:
            return true;
    }
}

/**
 * Whether Connect is repaired on the exact Agent's own settings page, on the machine that refused
 * it. Dispatch and the recovery's label read this one answer.
 */
export function opensAgentRuntimeSettings(
    recoveryAction: VoiceMachineRecoveryAction | null,
    context: VoiceAttemptRecoveryContext,
): boolean {
    return recoveryAction === 'connect_agent'
        && context.connectRecoveryTarget.kind === 'default'
        && context.runtimeRecoveryTarget !== null;
}

/**
 * The one recovery dispatch every Voice surface fires.
 *
 * Horizon, the orb and the composer planet all reach the *same* remedy for the
 * same failure: the exact Connected Account route, the exact Agent runtime
 * install screen, the platform microphone settings, or a retry of the exact
 * conversation. Placement decides where the affordance is drawn, never what it
 * does.
 */
export async function executeVoiceAttemptRecovery(params: Readonly<{
    expectedAttempt?: string | null;
    isCurrent?: () => boolean;
    recoveryAction: VoiceMachineRecoveryAction | null;
    errorReason?: string | null;
    quotaBinding?: VoiceSessionBinding;
    /** The ordinary Start action for the surface moving a Hosted call. */
    startAfterMove?: () => Promise<boolean>;
    /** The cause's second remedy (its `alternate`), not its leading one. */
    choice?: 'primary' | 'alternate';
    /**
     * A provider the user selected but has not finished connecting: the same
     * problem as a failed attempt, before it has had a chance to fail. Voice
     * settings is where it is finished.
     */
    setupIncomplete: boolean;
    context: VoiceAttemptRecoveryContext;
    navigate: (href: unknown) => void | Promise<void>;
}>): Promise<boolean> {
    const { context, quotaBinding, setupIncomplete } = params;
    const recoveryAction = quotaBinding ? 'retry' : params.recoveryAction;
    const isCurrent = () => params.isCurrent?.() !== false
        && (!('expectedAttempt' in params) || voiceSessionManager.matchesAttempt(params.expectedAttempt ?? null));
    if (!isCurrent()) return false;
    const openPage = async (open: () => void | boolean | Promise<void | boolean>): Promise<boolean> => {
        if (!isCurrent() || await open() === false) return false;
        // A settings visit acknowledges the failure so the next Start can check the repaired setup.
        if (params.expectedAttempt && isCurrent()) {
            await voiceSessionManager.dismissFailedAttempt(context.attemptSessionId).catch(error => {
                fireAndForget(Promise.reject(error), { tag: 'VoiceAttemptRecovery.dismissFailedAttempt' });
            });
        }
        return true;
    };
    const navigate = (href: unknown) => openPage(() => params.navigate(href));
    const retrySessionId = quotaBinding?.controlSessionId ?? resolveVoiceAttemptRetrySessionId(context);
    const retry = retrySessionId === null ? undefined : async () => {
        if (quotaBinding) await voiceSessionManager.retry(retrySessionId, quotaBinding);
        else await voiceSessionManager.retry(retrySessionId);
    };
    if (params.choice === 'alternate') {
        if (recoveryAction !== 'select_execution_machine') return false;
        return navigate(VOICE_SETTINGS_EXECUTION_MACHINE_FOCUS_TARGET);
    }
    if (context.microphone && !quotaBinding) {
        const { openSettings } = context.microphone;
        if (!openSettings) return false;
        return openPage(() => openSettings().then(() => true, () => false));
    }
    const providerError = context.providerError;
    if (providerError && !quotaBinding && recoveryAction !== 'connect_agent') {
        let openProviderPage: (() => Promise<boolean>) | undefined;
        const machine = context.runtimeRecoveryTarget;
        const handled = await dispatchProviderRecoveryAction({
            error: providerError,
            machine: machine && machine.machineId === (providerError.machineId ?? machine.machineId)
                ? { serverIdentityId: machine.serverIdentityId, machineId: machine.machineId } : null,
            router: { push: href => { openProviderPage = () => navigate(href); } },
            ...(retry ? { retry } : {}),
        });
        return openProviderPage ? openProviderPage() : handled;
    }
        const connectAgentRuntime = opensAgentRuntimeSettings(recoveryAction, context);
        if (recoveryAction === 'connect_agent' && !connectAgentRuntime) {
            if (context.connectRecoveryTarget.kind === 'unavailable') return false;
            return navigate(
                context.connectRecoveryTarget.kind === 'exact'
                    ? context.connectRecoveryTarget.route
                    : context.connectRecoveryTarget.kind === 'provider_settings'
                        ? VOICE_SETTINGS_PROVIDER_FOCUS_TARGET
                        : SETTINGS_ROUTES.agents,
            );
        }
        if (connectAgentRuntime || recoveryAction === 'install_agent_runtime' || recoveryAction === 'update_agent_runtime') {
            const runtimeRecoveryTarget = context.runtimeRecoveryTarget;
            if (!runtimeRecoveryTarget) return false;
            return navigate({
                pathname: '/(app)/settings/agents/[agentId]',
                params: {
                    agentId: runtimeRecoveryTarget.agentId,
                    pluginId: runtimeRecoveryTarget.pluginId,
                    machineId: runtimeRecoveryTarget.machineId,
                    serverIdentityId: runtimeRecoveryTarget.serverIdentityId,
                    ...(!connectAgentRuntime
                        ? { installIntent: recoveryAction === 'update_agent_runtime' ? 'update' : 'install' }
                        : {}),
                },
            });
        }
        if (recoveryAction === 'review_credentials') {
            return navigate(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET);
        }
        if (recoveryAction === 'select_speech_engine') {
            const recovery = resolveVoiceSurfaceRecovery(recoveryAction, params.errorReason);
            if (recovery?.kind === 'install_model') {
                return navigate(resolveVoiceSettingsRecoveryTarget('install_model'));
            }
            return navigate(buildSettingHref(SETTINGS_ROUTES.voiceConversations, VOICE_CONVERSATIONS_SETTINGS.settings.sttProvider));
        }
        if (recoveryAction === 'open_settings' || recoveryAction === 'open_settings_then_reconnect') {
            if (params.errorReason?.toLowerCase() === VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE) {
                return navigate(buildSettingHref(SETTINGS_ROUTES.voiceConversations, VOICE_CONVERSATIONS_SETTINGS.settings.agent));
            }
            if (Platform.OS === 'web') {
                return navigate(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET);
            }
            return openPage(() => Linking.openSettings().catch(() => {
                if (!isCurrent()) return false;
                return params.navigate(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET);
            }));
        }
        if (recoveryAction === 'retry' || recoveryAction === 'reconnect' || recoveryAction === 'select_execution_machine') {
            /*
             * The running attempt first, then the caller's stated target. A retry
             * that fell back to the global start whenever no attempt was running
             * would start a *different* conversation from the one the surface
             * named — the retarget the attempt contract forbids.
             */
            const moveHere = !quotaBinding && resolveVoiceSurfaceRecovery(recoveryAction, params.errorReason)?.kind === 'move_here';
            const start = moveHere ? params.startAfterMove ?? retry : retry;
            if (!start) return false;
            if (moveHere && (!await endVoiceCallElsewhere(isCurrent) || !isCurrent())) return false;
            if (moveHere && params.startAfterMove && params.expectedAttempt) {
                await voiceSessionManager.dismissFailedAttempt(context.attemptSessionId);
                if (params.isCurrent?.() === false || !voiceSessionManager.matchesAttempt(null)) return false;
            }
            return (await start()) !== false;
        }
        if (setupIncomplete) {
            return navigate(VOICE_SETTINGS_PROVIDER_FOCUS_TARGET);
        }
        return false;
}

function resolveVoiceAttemptRetrySessionId(context: VoiceAttemptRecoveryContext): string | null {
    return normalizeNonEmptyString(context.attemptSessionId)
        ?? normalizeNonEmptyString(context.startSessionId)
        ?? (context.globalStartAuthorized ? '' : null);
}

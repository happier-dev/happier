import type { VoiceLocalTtsSettings } from '@/sync/domains/settings/voiceLocalTtsSettings';
import type { Settings } from '@/sync/domains/settings/settings';
import { readLocalNeuralVoiceCatalog } from '@/voice/kokoro/assets/readLocalNeuralVoiceCatalog';
import { resolveSessionVoicePreference } from '@/voice/settings/resolveSessionVoicePreference';
import { resolveLocalNeuralTtsOptions } from '@/voice/local/localVoiceSettings';
import { resolveKokoroDaemonTtsPackId } from '@/voice/kokoro/assets/resolveKokoroDaemonTtsPackId';
import { resolveKokoroOperationTimeoutMs } from '@/voice/kokoro/config/kokoroConfig';
import { speakDeviceText } from '@/voice/local/speakDeviceText';
import { speakKokoroText } from '@/voice/output/KokoroTtsController';
import { DaemonTtsController } from '@/voice/runtime/daemonInference/DaemonTtsController';
import { resolveDaemonVoiceInferenceExecution } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { createVoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import { VoiceMachineFailure } from '@/voice/runtime/machine/VoiceMachineFailure';
import { normalizeVoiceFailureCode } from '@happier-dev/protocol/voice/providerOperations';
import type { VoiceMachineError } from '@/voice/runtime/machine/voiceMachineError';
import type { VoicePlaybackController, VoicePlaybackStopperRegistrar } from '@/voice/runtime/playback/VoicePlaybackController';
import { readVoiceProviderSettingsConfig, voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { areSessionAddressesEqual } from '@/sync/domains/session/sessionAddress';
import { resolveSessionAddressFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { voiceConversationBindingResolver } from '@/voice/binding/VoiceConversationBindingResolver';
import { readVoiceTargetOwnerPart } from '@/voice/agent/voiceAgentRunState';
import { BUILT_IN_LOCAL_NEURAL_VOICE_DECLARATION, BUILT_IN_LOCAL_NEURAL_VOICE_PROVIDER_ID, readSessionVoicePreferenceV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import { getVoiceSessionAttemptId } from '@/voice/session/voiceSessionStore';
import { voiceConversationRuntimeMachine } from '@/voice/runtime/machine/VoiceConversationRuntimeMachine';
import { isCapturedVoiceExecutionMachineCurrent, resolveVoiceExecutionMachineId } from '@/voice/settings/executionMachine';
import type { BundledSpeechPreparation } from '@/voice/runtime/bundledSpeech/bundledSpeechRuntime';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { playAudioBytesWithStopper } from '@/voice/output/playAudioBytesWithStopper';
import type { VoiceReadAloudAdmission } from './voiceReadAloudAdmission';
import { isAbortError } from '@/sync/http/abortError';

/** Ephemeral presentation identity; never included in synthesis or Action payloads. */
export type VoiceReadAloudSource = Readonly<{ sessionAddress: SessionAddress; routeMessageId: string }>;

export type LocalVoiceTtsRequest = Readonly<{
    sessionId?: string | null;
    text: string;
    readAloudChunkChars?: number;
    readAloud?: VoiceReadAloudAdmission;
    settings: Readonly<Pick<Settings, 'voice'>>;
    preparation?: BundledSpeechPreparation;
    tts: VoiceLocalTtsSettings;
    networkTimeoutMs: number;
    registerPlaybackStopper: VoicePlaybackStopperRegistrar;
    onSpeaking: () => void;
    onPlaybackCancelled?: () => void;
    /** Prepared speech holds audio at the existing playback boundary. */
    playback?: typeof playAudioBytesWithStopper;
    waitForPlayback?: () => Promise<boolean>;
    /**
     * Surface a non-fallback TTS synthesis/playback failure to the runtime as a
     * recoverable machine error. Callers that omit the callback
     * receive the same typed fields on the rejected error.
     */
    onTtsFailed?: (error: VoiceMachineError) => void;
}>;

/** True when an error is an abort/interrupt rather than a genuine synth failure. */
function isTtsAbortError(error: unknown): boolean {
    const candidate = error as { code?: unknown; name?: unknown; message?: unknown } | null;
    if (candidate?.code === 'cancelled') return true;
    if (isAbortError(error)) return true;
    const message = typeof candidate?.message === 'string'
        ? candidate.message
        : typeof error === 'string'
            ? error
            : '';
    return message.includes('aborted') || message.includes('turn_aborted');
}

/** Report a genuine (non-abort) TTS failure as a recoverable machine error. */
export function reportTtsFailure(ctx: LocalVoiceTtsRequest, error: unknown): void {
    if (isTtsAbortError(error)) {
        return;
    }
    const typed = error instanceof VoiceMachineFailure ? error : null;
    if (typed && !ctx.onTtsFailed) throw typed;
    const machineError = createVoiceMachineError({
        kind: typed?.kind ?? 'tts_failed',
        reason: typed?.code ?? (error instanceof Error && error.message ? error.message : 'tts_failed'),
        cause: error,
    });
    if (ctx.onTtsFailed) {
        ctx.onTtsFailed(machineError);
        return;
    }
    throw Object.assign(new VoiceMachineFailure(machineError.kind,
        normalizeVoiceFailureCode(machineError.reason) ?? 'tts_failed', error), machineError);
}

export type LocalVoiceTtsProviderId = VoiceLocalTtsSettings['provider'];

export type LocalVoiceTtsProviderController = Readonly<{
    speak: (ctx: LocalVoiceTtsRequest) => Promise<void>;
    supportsPrefetch?: boolean;
    sessionVoiceProviderId?: string;
}>;

export type LocalVoiceTtsController = Readonly<{
    speak: (ctx: LocalVoiceTtsRequest) => Promise<void>;
    prepare: (ctx: LocalVoiceTtsRequest, onPlaybackReady?: () => void) => PreparedLocalVoiceSpeech;
    say: (ctx: Pick<LocalVoiceTtsRequest, 'text' | 'onSpeaking'> & { signal?: AbortSignal; source?: VoiceReadAloudSource; readAloud?: VoiceReadAloudAdmission }) => Promise<Readonly<{ status: 'completed' | 'cancelled' }>>;
    stopSay: () => boolean;
    readSay: () => import('@happier-dev/plugin-ui').VoiceReadAloudPhase;
    readSaySource: () => VoiceReadAloudSource | null;
    subscribeSay: (listener: () => void) => () => void;
}>;

export type PreparedLocalVoiceSpeech = Readonly<{
    /** Release audio and surface the original synthesis/playback failure. */
    play: () => Promise<void>;
    /** Stops synthesis and playback; the caller owns interruption registration. */
    cancel: () => void;
    /** Holds this speech while the person may be talking, and lets it go on after a false alarm. */
    beginInterruptionCandidate: VoicePlaybackController['beginInterruptionCandidate'];
    resolveInterruptionCandidate: VoicePlaybackController['resolveInterruptionCandidate'];
    /** Cancellation/cleanup settlement, including synthesis that was never played. */
    done: Promise<void>;
}>;

async function speakWithDeviceSpeech(ctx: LocalVoiceTtsRequest): Promise<void> {
    // Bridge the playback stopper to an AbortController. `speakDeviceText` is the
    // single owner of the device speech stop call: it checks the signal before
    // invoking `ExpoSpeech.speak()` and stops the live engine when the signal
    // aborts mid-speech. Keeping the provider stopper signal-only avoids a
    // duplicate ExpoSpeech.stop() call on explicit stop/barge-in.
    const abortController = new AbortController();
    let clearStopper = () => {};
    try {
        clearStopper = ctx.registerPlaybackStopper(() => {
            abortController.abort();
        });
        try {
            // `onSpeaking` fires from Expo Speech's actual playback-start event.
            await speakDeviceText(ctx.text, ctx.onSpeaking, {
                language: ctx.settings.voice.assistantLanguage,
                signal: abortController.signal,
                onPlaybackCancelled: ctx.onPlaybackCancelled,
            });
        } catch (error) {
            reportTtsFailure(ctx, error);
        }
    } finally {
        clearStopper();
    }
}

async function speakWithLocalNeuralDeviceRuntime(
    ctx: LocalVoiceTtsRequest,
    params: Readonly<{
        assetSetId: string | null;
        speed: number;
        voiceId: string | null;
    }>,
): Promise<void> {
    try {
        await speakKokoroText({
            text: ctx.text,
            assetSetId: params.assetSetId,
            voiceId: params.voiceId,
            speed: params.speed,
            timeoutMs: resolveKokoroOperationTimeoutMs(ctx.networkTimeoutMs),
            registerPlaybackStopper: ctx.registerPlaybackStopper,
            onPlaybackStarted: ctx.onSpeaking,
            onPlaybackCancelled: ctx.onPlaybackCancelled,
        });
    } catch (error) {
        reportTtsFailure(ctx, error);
    }
}

async function speakWithLocalNeuralDaemonRuntime(
    ctx: LocalVoiceTtsRequest,
    params: Readonly<{
        assetSetId: string | null;
        speed: number;
        voiceId: string | null;
    }>,
): Promise<void> {
    try {
        if (ctx.readAloud && !ctx.readAloud.machine) throw Object.assign(new Error('machine_unreachable'), { code: 'machine_unreachable' });
        await new DaemonTtsController(ctx.playback ? { playAudioBytesWithStopper: ctx.playback } : undefined).speak({
            ...(ctx.readAloud?.machine ? { operation: ctx.readAloud.machine } : {}),
            sessionId: ctx.sessionId ?? null,
            text: ctx.text,
            packId: resolveKokoroDaemonTtsPackId(params.assetSetId),
            voiceId: params.voiceId,
            speed: params.speed,
            registerPlaybackStopper: ctx.registerPlaybackStopper,
            onSpeaking: ctx.onSpeaking,
            onPlaybackCancelled: ctx.onPlaybackCancelled,
        });
    } catch (error) {
        reportTtsFailure(ctx, error);
    }
}

async function speakWithLocalNeuralTts(ctx: LocalVoiceTtsRequest): Promise<void> {
    const localNeural = resolveLocalNeuralTtsOptions(ctx.tts.localNeural);
    const preparation = ctx.preparation;
    const originMachineId = ctx.readAloud ? ctx.readAloud.machine?.machineId ?? null : resolveVoiceExecutionMachineId();
    const current = () => (!preparation || preparation.isCurrent())
        && (ctx.readAloud !== undefined || isCapturedVoiceExecutionMachineCurrent(originMachineId));
    if (!current()) return;
    if (localNeural.model !== 'kokoro') {
        reportTtsFailure(ctx, new Error('local_neural_tts_model_unavailable'));
        return;
    }

    let resolvedExecution: 'device' | 'daemon';
    try {
        resolvedExecution = await resolveDaemonVoiceInferenceExecution({
            requestedExecution: localNeural.execution,
            sessionId: ctx.sessionId ?? null,
            surface: 'tts',
            ...(ctx.readAloud ? { featureSettings: ctx.readAloud.settings, serverId: ctx.readAloud.lifetime.scope.serverId } : {}),
        });
    } catch (error) {
        reportTtsFailure(ctx, error);
        return;
    }

    let selectedVoiceId = localNeural.voiceId;
    let appliedVoiceId: string | null = null;
    let selectedName: string | null = null;
    if (preparation && (preparation.preference || preparation.onVoiceApplied)) {
        const controller = new AbortController();
        const clearStopper = ctx.registerPlaybackStopper(() => controller.abort());
        try {
            const catalog = await readLocalNeuralVoiceCatalog({ config: ctx.tts.localNeural,
                sessionId: ctx.sessionId, originMachineId, resolvedExecution, signal: controller.signal });
            if (controller.signal.aborted || !current()) return;
            if (preparation.preference) {
                const selected = resolveSessionVoicePreference({
                    providerContributionId: BUILT_IN_LOCAL_NEURAL_VOICE_PROVIDER_ID,
                    declaration: BUILT_IN_LOCAL_NEURAL_VOICE_DECLARATION,
                    providerConfig: { voiceId: catalog.selectedVoiceId },
                    preference: preparation.preference, catalog: catalog.rows,
                });
                if (selected.kind === 'unavailable') {
                    reportTtsFailure(ctx, new Error(selected.reason));
                    return;
                }
                const resolvedVoiceId = selected.inUseVoice?.value;
                appliedVoiceId = typeof resolvedVoiceId === 'string' ? resolvedVoiceId : catalog.selectedVoiceId;
                selectedName = selected.inUseVoice?.displayName ?? appliedVoiceId;
            } else {
                appliedVoiceId = catalog.selectedVoiceId;
                selectedName = catalog.rows.find(voice => voice.id === appliedVoiceId)?.name ?? appliedVoiceId;
            }
            selectedVoiceId = appliedVoiceId ?? selectedVoiceId;
        } catch (error) {
            if (controller.signal.aborted) return;
            if (preparation.preference) {
                reportTtsFailure(ctx, error);
                return;
            }
        } finally {
            clearStopper();
        }
    }
    if (!current()) return;
    const playbackRequest: LocalVoiceTtsRequest = { ...ctx, onSpeaking: () => {
        if (!current()) return;
        preparation?.onVoiceApplied?.(appliedVoiceId ? {
            providerContributionId: BUILT_IN_LOCAL_NEURAL_VOICE_PROVIDER_ID, settingFieldPath: 'voiceId',
            value: appliedVoiceId, displayName: selectedName ?? appliedVoiceId,
        } : null);
        ctx.onSpeaking();
    } };
    const selection = { ...localNeural, voiceId: selectedVoiceId };
    if (resolvedExecution === 'daemon') {
        await speakWithLocalNeuralDaemonRuntime(playbackRequest, selection);
        return;
    }

    if (ctx.waitForPlayback && !await ctx.waitForPlayback()) return;
    await speakWithLocalNeuralDeviceRuntime(playbackRequest, selection);
}

export async function prepareLocalVoiceTtsRequest(ctx: LocalVoiceTtsRequest): Promise<BundledSpeechPreparation | null> {
    if (ctx.readAloud) return {
        targetSessionAddress: null, preference: null, isCurrent: ctx.readAloud.lifetime.isCurrent,
    };
    const accountLifetime = captureActiveServerAccountScopeCurrentness();
    const serverId = getAppliedActiveServerSnapshot().serverId;
    const attemptId = getVoiceSessionAttemptId();
    const resolveBinding = () => ctx.sessionId
        ? voiceConversationBindingResolver.resolveByControlSessionId({ controlSessionId: ctx.sessionId })
            ?? voiceConversationBindingResolver.resolveByConversationSessionId({ conversationSessionId: ctx.sessionId })
        : null;
    const binding = resolveBinding();
    // Direct Session speech has no hidden conversation binding. An explicit
    // global binding still owns its null target and must not borrow its carrier.
    const resolveTarget = () => {
        const currentBinding = resolveBinding();
        return currentBinding ? currentBinding.targetSessionAddress
            : ctx.sessionId ? resolveSessionAddressFromLocalState(storage.getState(), ctx.sessionId) : null;
    };
    const target = resolveTarget();
    const readOwnerPart = () => readVoiceTargetOwnerPart(target, { activeServerId: serverId });
    let ownerPart = readOwnerPart();
    const isCurrent = () => {
        if (!accountLifetime.isCurrent() || getVoiceSessionAttemptId() !== attemptId
            || !areServerProfileIdentifiersEquivalent(serverId, getAppliedActiveServerSnapshot().serverId)) return false;
        const current = resolveBinding();
        if (!binding) return current === null && (target === null ? resolveTarget() === null
            : areSessionAddressesEqual(resolveTarget(), target)
                && (ownerPart.missing || !readOwnerPart().missing));
        return current?.controlSessionId === binding.controlSessionId
            && current.conversationSessionId === binding.conversationSessionId
            && current.updatedAt === binding.updatedAt
            && areSessionAddressesEqual(current.conversationSessionAddress, binding.conversationSessionAddress)
            && (target === null ? current.targetSessionAddress === null : areSessionAddressesEqual(current.targetSessionAddress, target))
            && (ownerPart.missing || !readOwnerPart().missing);
    };
    if (!isCurrent()) return null;
    if (target && ownerPart.missing && areServerProfileIdentifiersEquivalent(target.serverId, serverId)) {
        await sync.ensureSessionVisibleForMessageRoute(target.sessionId, { serverId: target.serverId, hydrateMessages: false });
        if (!isCurrent()) return null;
        ownerPart = readOwnerPart();
    }
    // The incumbent speech Machine chooser is Home-local. An inactive Home's
    // retained Session cannot authorize speech on the active Home's daemon.
    if (target && (ownerPart.missing || !areServerProfileIdentifiersEquivalent(target.serverId, serverId))) {
        reportTtsFailure(ctx, new Error('session_metadata_unavailable'));
        return null;
    }
    const work = ownerPart.metadata?.work;
    const preference = readSessionVoicePreferenceV1(work && typeof work === 'object' && 'voicePreference' in work
        ? work.voicePreference : undefined);
    return Object.freeze({
        targetSessionAddress: target, preference, isCurrent,
        ...(ctx.sessionId ? { onVoiceApplied: (inUseVoice: Parameters<NonNullable<BundledSpeechPreparation['onVoiceApplied']>>[0]) => {
            if (!isCurrent() || !ctx.sessionId) return;
            voiceConversationRuntimeMachine.setInUseVoice({ controlSessionId: binding?.controlSessionId ?? ctx.sessionId, inUseVoice });
        } } : {}),
    } satisfies BundledSpeechPreparation);
}

export async function speakWithBundledSpeechTts(
    providerId: string,
    ctx: LocalVoiceTtsRequest,
    preparation?: BundledSpeechPreparation,
): Promise<boolean> {
    const prepared = preparation ?? await prepareLocalVoiceTtsRequest(ctx);
    if (!prepared) return true;
    const originMachineId = ctx.readAloud ? ctx.readAloud.machine?.machineId ?? null : resolveVoiceExecutionMachineId();
    // Loading the complete first-party registry while the built-in TTS controller
    // module initializes creates a registry -> runtime -> TTS cycle. Resolve the
    // optional bundled leaf only when a selected non-built-in provider is used.
    const [registryModule, runtimeModule, descriptorModule] = await Promise.all([
        import('@/voice/registry/defaultRegistry'),
        import('@/voice/runtime/bundledSpeech/bundledSpeechRuntime'),
        import('@/voice/settings/panels/bundledSpeech/descriptor'),
    ]);
    const registry = registryModule.createDefaultVoiceProviderRegistry();
    const contribution = registry.get(providerId);
    if (
        !contribution
        || contribution.source.kind === 'built_in'
        || contribution.kind !== 'voice.speech-engine.v1'
        || (contribution.role !== 'tts' && contribution.role !== 'both')
    ) {
        return false;
    }
    const descriptor = descriptorModule.readBundledSpeechSettingsDescriptorFromEntry(
        providerId,
        contribution,
    );
    if (!descriptor || (descriptor.role !== 'tts' && descriptor.role !== 'both')) return false;
    if (!prepared.isCurrent()) return true;
    const runtime = runtimeModule.createBundledSpeechRuntime({ registry, play: ctx.playback });
    await runtime.speak(providerId, {
        text: ctx.text,
        readAloudChunkChars: ctx.readAloudChunkChars,
        providerConfig: readVoiceProviderSettingsConfig(
            voiceSettingsParse(ctx.settings?.voice),
            providerId,
        ),
        preparation: prepared,
        readAloud: ctx.readAloud,
        playbackQueued: ctx.waitForPlayback !== undefined,
        originMachineId,
        registerPlaybackStopper: ctx.registerPlaybackStopper,
        onPlaybackStarted: ctx.onSpeaking,
        onPlaybackCancelled: ctx.onPlaybackCancelled,
    }).catch((error) => reportTtsFailure(ctx, error));
    return true;
}

export function createDefaultLocalVoiceTtsProviderControllers(): ReadonlyMap<string, LocalVoiceTtsProviderController> {
    const entries: Array<readonly [string, LocalVoiceTtsProviderController]> = [
        ['device', { speak: speakWithDeviceSpeech }],
        ['local_neural', { speak: speakWithLocalNeuralTts, supportsPrefetch: true, sessionVoiceProviderId: BUILT_IN_LOCAL_NEURAL_VOICE_PROVIDER_ID }],
    ];
    return new Map(entries);
}

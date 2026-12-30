import * as React from 'react';
import { Platform } from 'react-native';

import { MachineLiveStreamRelayDisabledReasonSchema, readMachineLiveStreamRelayCaps } from '@happier-dev/protocol/features/payload/capabilities/machineLiveStreamCapabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { getDefaultModelPackId, resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { resolveMachineRpcRelayFallbackDecision, resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import type {
    FeaturesResponse} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type {
    MachineLiveStreamRelayDisabledReason} from '@happier-dev/protocol/features/payload/capabilities/machineLiveStreamCapabilities';
import type {
    ModelPackKind} from '@happier-dev/protocol/modelPacks/manifest';
import type {
    VoiceReadinessRole,
} from '@happier-dev/protocol/voice/realtime/capabilities';

import { useAuth } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import type { FeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import { subscribeLocalDaemonSharedState } from '@/components/settings/machines/localControl/localDaemonSharedState';
import { readProductionMachineRpcLocalMachineId } from '@/sync/domains/machines/peer/mediation/rpc/productionRoute';
import { resolveMachineRpcDirectRoutePreflight } from '@/sync/domains/machines/peer/mediation/rpc/directRoutePreflight';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useStorage } from '@/sync/domains/state/storageStore';
import {
    readDeviceSpeechRecognitionAvailability,
    type DeviceSpeechRecognitionAvailability,
} from '@/voice/input/deviceSpeechRecognitionAvailability';
import { isDaemonVoiceModelRuntimeSupported } from '@/voice/modelPacks/daemonVoiceModelRuntimeSupport';
import { resolveDaemonSpeechPcmCaptureAvailability } from '@/voice/runtime/daemonInference/resolveDaemonSpeechPcmCaptureAvailability';
import { projectVoiceReadinessRequirement, type VoiceModelReadinessFact, type VoiceReadinessFact, type VoiceRoleReadiness, type VoiceServerFeatureReadinessFact } from '@/voice/registry/readiness';

import type {
    ResolveVoiceProviderAvailabilityInput,
    VoiceBrowserSpeechCapability,
    VoiceBrowserSpeechOnDeviceAvailability,
    VoiceBrowserSpeechSupport,
    VoiceDaemonModelAvailability,
    VoiceDaemonPcmCaptureAvailability,
    VoiceDaemonRouteAvailability,
    VoiceDaemonRuntimeAvailability,
    VoiceDaemonSpeechAvailability,
    VoiceProviderUnavailableReason,
} from './resolveVoiceProviderAvailability';
import { getDefaultBrowserWebSpeechCapability, useBrowserWebSpeechCapability } from './browserWebSpeechCapability';
import { projectVoiceExecutionMachineReadiness, type VoiceExecutionMachineSelection } from './executionMachine';
import type { DaemonVoiceModelCatalogErrorCode } from './panels/modelCatalog/daemonVoiceModelCatalogObservation';

import {
    observeNativeConversationModelReadiness,
    type NativeConversationModelReadiness,
    type NativeConversationModels,
} from './nativeConversationModelReadiness';

export type VoiceProviderLocalAvailability = NonNullable<ResolveVoiceProviderAvailabilityInput['local']>;
export type VoiceDaemonRouteDiagnosticReason = Extract<
    VoiceProviderUnavailableReason,
    'daemon_unreachable' | 'daemon_relay_disabled' | 'daemon_relay_capped'
>;
export type VoiceDaemonModelCatalogAvailability = Readonly<{
    modelState: VoiceDaemonModelAvailability;
    runtimeState: VoiceDaemonRuntimeAvailability;
}>;

type ServerFeaturesForRelay = Pick<FeaturesResponse, 'capabilities' | 'features'> | null | undefined;
export type VoiceDaemonDirectRouteAvailability = 'available' | 'unavailable';

export function projectVoiceServerFeatureReadinessFact(availability: FeatureAvailabilityArm): VoiceServerFeatureReadinessFact {
    if (availability === 'available') return 'ready';
    if (availability === 'policy_disabled') return 'policy_disabled';
    if (availability === 'checking' || availability === 'unknown') return 'unknown';
    return 'missing';
}

/** These prerequisites take precedence over a provider's downstream catalog readiness. */
export function isVoiceDaemonFeatureOrMachineReadiness(readiness: VoiceRoleReadiness): boolean {
    const { code } = readiness;
    return code === 'server_feature_disabled' || code === 'server_feature_unknown' || code === 'feature_policy_disabled'
        || code === 'execution_machine_missing' || code === 'execution_machine_incompatible' || code === 'execution_machine_unknown';
}

/**
 * Canonical passive projection for daemon heavy-audio prerequisites. Exact
 * feature, machine, and route failures take precedence over catalog facts that
 * may still be loading. This never probes a route, opens media, or starts a
 * provider operation.
 */
export function resolveVoiceDaemonHeavyAudioReadiness(input: Readonly<{
    role: VoiceReadinessRole;
    providerId: string;
    daemon: VoiceProviderLocalAvailability['daemon'] | null | undefined;
    executionMachineId: string | null | undefined;
    executionMachineSelectionKind?: VoiceExecutionMachineSelection['kind'];
}>): VoiceRoleReadiness | null {
    if (!input.daemon) return null;
    if (input.daemon.featureEnabled !== true) {
        const fact = projectVoiceServerFeatureReadinessFact(input.daemon.featureAvailability ?? 'server_disabled');
        return projectVoiceReadinessRequirement(input.role, input.providerId, 'server_feature',
            fact === 'ready' ? 'unknown' : fact);
    }
    const machineReadiness = projectVoiceReadinessRequirement(input.role, input.providerId, 'execution_machine',
        projectVoiceExecutionMachineReadiness(input.executionMachineSelectionKind, input.executionMachineId));
    if (machineReadiness) return machineReadiness;
    const code = resolveVoiceDaemonRouteDiagnosticReason({ daemon: input.daemon });
    if (!code) {
        return null;
    }
    return Object.freeze({
        role: input.role,
        providerId: input.providerId,
        status: 'unavailable',
        code,
        reasonKey: `voice.readiness.${code}`,
        recoveryAction: 'switch_provider',
    });
}

/** Canonical passive projection of the daemon inference-runtime fact. */
export function projectVoiceDaemonRuntimeReadinessFact(
    daemon: Readonly<{ runtimeState?: VoiceDaemonRuntimeAvailability }> | null | undefined,
): VoiceReadinessFact {
    if (!daemon) return 'unknown';
    if (daemon.runtimeState === 'available') return 'ready';
    if (daemon.runtimeState === 'unavailable') return 'missing';
    return 'unknown';
}

/**
 * Canonical passive projection of whether the selected daemon machine has a
 * policy-authorized speech route. Route failure is an execution-machine fact,
 * not evidence that the daemon's inference runtime is absent.
 */
export function projectVoiceDaemonExecutionMachineReadinessFact(
    daemon: VoiceProviderLocalAvailability['daemon'] | null | undefined,
    executionMachineId: string | null | undefined,
): VoiceReadinessFact {
    if (!executionMachineId) return 'missing';
    if (!daemon) return 'unknown';
    if (
        !daemon.featureEnabled
        || daemon.route === 'unavailable'
        || daemon.route === 'relay_disabled'
        || daemon.route === 'relay_capped'
    ) {
        return 'missing';
    }
    return 'ready';
}

export function projectVoiceDaemonModelReadinessFact(
    daemon: Readonly<{ modelState: VoiceDaemonModelAvailability }> | null | undefined,
): VoiceModelReadinessFact {
    if (daemon?.modelState === 'language_unavailable') return 'language_unavailable';
    if (daemon?.modelState === 'ready') return 'ready';
    if (daemon?.modelState === 'missing') return 'missing';
    if (daemon?.modelState === 'installing') return 'installing';
    if (daemon?.modelState === 'error') return 'incompatible';
    return 'unknown';
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

function normalizeId(value: unknown): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : null;
}

export function readVoiceProviderRelayDisabledReason(
    features: Pick<FeaturesResponse, 'capabilities'> | null | undefined,
): MachineLiveStreamRelayDisabledReason | null {
    const capabilities = features && isRecord(features.capabilities) ? features.capabilities : null;
    const machines = capabilities && isRecord(capabilities.machines) ? capabilities.machines : null;
    const liveStream = machines && isRecord(machines.liveStream) ? machines.liveStream : null;
    const serverRouted = liveStream && isRecord(liveStream.serverRouted) ? liveStream.serverRouted : null;
    const disabledReason = serverRouted?.disabledReason;
    if (disabledReason == null) {
        return null;
    }
    const parsed = MachineLiveStreamRelayDisabledReasonSchema.safeParse(disabledReason);
    return parsed.success ? parsed.data : null;
}

export function resolveVoiceDaemonRouteAvailabilityFromServerFeatures(
    features: ServerFeaturesForRelay,
    directRouteAvailability: VoiceDaemonDirectRouteAvailability = 'unavailable',
): VoiceDaemonRouteAvailability {
    if (directRouteAvailability === 'available') {
        return 'direct';
    }

    const disabledReason = readVoiceProviderRelayDisabledReason(features);
    if (disabledReason === 'cap_exceeded') {
        return 'relay_capped';
    }

    const relayDecision = resolveMachineRpcRelayFallbackDecision({
        policy: resolveMachineRpcRoutePolicy(
            RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT,
        ),
        deploymentKind: 'shared_server',
        relayEnabled: features
            ? readServerEnabledBit(features, 'machines.liveStream.serverRouted') === true
            : false,
        caps: readMachineLiveStreamRelayCaps(features),
    });
    return relayDecision.ok ? 'relay' : 'relay_disabled';
}

type VoiceDaemonDirectRouteFacts = Readonly<{
    machineId: string | null | undefined;
    serverFeatures: FeaturesResponse | null | undefined;
    credentials: AuthCredentials | null | undefined;
    endpoint: unknown;
}>;

export function resolveVoiceDaemonDirectRouteAvailability(input: VoiceDaemonDirectRouteFacts & Readonly<{
    serverId: string | null | undefined;
}>): VoiceDaemonDirectRouteAvailability {
    return projectVoiceDaemonDirectRouteAvailability(input,
        input.serverId ? readProductionMachineRpcLocalMachineId(input.serverId) : null);
}

function projectVoiceDaemonDirectRouteAvailability(
    input: VoiceDaemonDirectRouteFacts,
    localMachineId: string | null,
): VoiceDaemonDirectRouteAvailability {
    if (!input.machineId || localMachineId !== input.machineId) {
        return 'unavailable';
    }
    const preflight = resolveMachineRpcDirectRoutePreflight({
        method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT,
        serverFeatures: input.serverFeatures ?? null,
        credentials: input.credentials ?? null,
        endpoint: input.endpoint ?? null,
    });
    return preflight.kind === 'direct_eligible' ? 'available' : 'unavailable';
}

export function resolveVoiceDaemonRouteDiagnosticReason(
    localAvailability: Pick<VoiceProviderLocalAvailability, 'daemon'> | null | undefined,
): VoiceDaemonRouteDiagnosticReason | null {
    const route = localAvailability?.daemon?.route;
    if (route === 'unavailable') {
        return 'daemon_unreachable';
    }
    if (route === 'relay_capped') {
        return 'daemon_relay_capped';
    }
    if (route === 'relay_disabled') {
        return 'daemon_relay_disabled';
    }
    return null;
}

function resolveSelectedCatalogPackId(kind: ModelPackKind, selectedPackId: string | null): string | null {
    const trimmed = typeof selectedPackId === 'string' ? selectedPackId.trim() : '';
    if (trimmed.length > 0) {
        return resolveCanonicalModelPackId(trimmed);
    }
    return getDefaultModelPackId(kind);
}

function resolveModelStateForStatus(
    status: DaemonVoiceInferenceModelStatus,
    runtimeSupported: boolean,
): VoiceDaemonModelAvailability {
    switch (status.installState) {
        case 'not_installed': return 'missing';
        case 'installing': return 'installing';
        // Failed attempts are retryable on supported runtimes, as in the catalog.
        case 'error': return runtimeSupported ? 'missing' : 'error';
        case 'installed': return 'ready';
    }
}

export function resolveVoiceDaemonModelKindAvailabilityFromCatalogState(input: Readonly<{
    loading: boolean;
    errorCode: DaemonVoiceModelCatalogErrorCode;
    statuses: readonly DaemonVoiceInferenceModelStatus[];
    kind: ModelPackKind;
    selectedPackId: string | null;
    languageUnavailable?: boolean;
}>): VoiceDaemonModelCatalogAvailability {
    if (input.languageUnavailable) return { modelState: 'language_unavailable', runtimeState: 'available' };
    if (
        input.errorCode === 'runtime_unavailable'
        || input.errorCode === 'unsupported_runtime_family'
    ) {
        return { modelState: 'unknown', runtimeState: 'unavailable' };
    }
    if (input.loading || input.errorCode !== null) {
        return { modelState: 'unknown', runtimeState: 'unknown' };
    }

    const selectedPackId = resolveSelectedCatalogPackId(input.kind, input.selectedPackId);
    if (!selectedPackId) {
        return { modelState: 'unknown', runtimeState: 'unknown' };
    }

    const status = input.statuses.find((candidate) => candidate.packId === selectedPackId) ?? null;
    if (!status) return { modelState: 'unknown', runtimeState: 'unknown' };
    const runtimeSupported = isDaemonVoiceModelRuntimeSupported(status);
    return {
        modelState: resolveModelStateForStatus(status, runtimeSupported),
        runtimeState: runtimeSupported ? 'available' : 'unavailable',
    };
}

function combineModelStates(states: readonly VoiceDaemonModelAvailability[]): VoiceDaemonModelAvailability {
    if (states.includes('language_unavailable')) return 'language_unavailable';
    if (states.some((state) => state === 'error')) {
        return 'error';
    }
    if (states.some((state) => state === 'installing')) {
        return 'installing';
    }
    if (states.some((state) => state === 'missing')) {
        return 'missing';
    }
    if (states.length > 0 && states.every((state) => state === 'ready')) {
        return 'ready';
    }
    return 'unknown';
}

export function resolveVoiceDaemonModelAvailabilityFromCatalogState(input: Readonly<{
    loading: boolean;
    errorCode: DaemonVoiceModelCatalogErrorCode;
    statuses: readonly DaemonVoiceInferenceModelStatus[];
    selectedSttPackId: string | null;
    selectedTtsPackId: string | null;
    requireStt?: boolean;
    requireTts?: boolean;
    sttLanguageUnavailable?: boolean;
}>): VoiceDaemonModelCatalogAvailability {
    const requireStt = input.requireStt ?? true;
    const requireTts = input.requireTts ?? true;
    if (!requireStt && !requireTts) {
        return { modelState: 'ready', runtimeState: 'available' };
    }
    const roles = [
        ...(requireStt ? [resolveVoiceDaemonModelKindAvailabilityFromCatalogState({
            ...input, kind: 'stt_sherpa', selectedPackId: input.selectedSttPackId,
            languageUnavailable: input.sttLanguageUnavailable,
        })] : []),
        ...(requireTts ? [resolveVoiceDaemonModelKindAvailabilityFromCatalogState({
            ...input, kind: 'tts_sherpa', selectedPackId: input.selectedTtsPackId,
        })] : []),
    ];
    const modelState = combineModelStates(roles.map(role => role.modelState));
    const runtimeState = roles.some(role => role.runtimeState === 'unavailable')
        ? 'unavailable' : roles.some(role => role.runtimeState === 'unknown') ? 'unknown' : 'available';

    return {
        modelState,
        runtimeState,
    };
}

export function resolveVoiceProviderLocalAvailability(input: Readonly<{
    serverFeatures: ServerFeaturesForRelay;
    daemonFeatureEnabled: boolean;
    daemonFeatureAvailability?: FeatureAvailabilityArm;
    platformOs?: string;
    browserSpeechCapability?: VoiceBrowserSpeechCapability;
    browserSpeechSupport?: VoiceBrowserSpeechSupport;
    browserSpeechOnDevice?: VoiceBrowserSpeechOnDeviceAvailability;
    daemonModelState?: VoiceDaemonModelAvailability;
    daemonRuntimeState?: VoiceDaemonRuntimeAvailability;
    daemonSpeech?: VoiceDaemonSpeechAvailability;
    daemonPcmCapture?: VoiceDaemonPcmCaptureAvailability;
    daemonDirectRouteAvailability?: VoiceDaemonDirectRouteAvailability;
    nativeDeviceRequested?: boolean;
    nativeDeviceSpeechRecognition?: DeviceSpeechRecognitionAvailability;
    nativeDeviceSpeechModels?: NativeConversationModelReadiness;
}>): VoiceProviderLocalAvailability {
    const platformOs = input.platformOs ?? Platform.OS;
    const defaultBrowserSpeechCapability = getDefaultBrowserWebSpeechCapability(platformOs);
    return {
        hostedVoiceEnabled: input.serverFeatures != null && readServerEnabledBit(input.serverFeatures, 'voice.happierVoice') === true,
        browserSpeech: input.browserSpeechCapability ?? {
            support: input.browserSpeechSupport ?? defaultBrowserSpeechCapability.support,
            onDevice: input.browserSpeechOnDevice ?? defaultBrowserSpeechCapability.onDevice,
        },
        daemon: {
            featureEnabled: input.daemonFeatureEnabled,
            ...(input.daemonFeatureAvailability ? { featureAvailability: input.daemonFeatureAvailability } : {}),
            route: resolveVoiceDaemonRouteAvailabilityFromServerFeatures(
                input.serverFeatures,
                input.daemonDirectRouteAvailability,
            ),
            modelState: input.daemonModelState ?? 'unknown',
            runtimeState: input.daemonRuntimeState ?? 'unknown',
            ...(input.daemonSpeech ? { speech: input.daemonSpeech } : {}),
            ...(input.daemonPcmCapture ? { pcmCapture: input.daemonPcmCapture } : {}),
        },
        nativeDevice: {
            requested: input.nativeDeviceRequested ?? platformOs !== 'web',
            speechRecognition: input.nativeDeviceSpeechRecognition ?? 'unknown',
            ...(input.nativeDeviceSpeechModels ? { speechModels: input.nativeDeviceSpeechModels } : {}),
        },
    };
}

function useNativeDeviceSpeechAvailability(models: NativeConversationModels | null, platformOs: string = Platform.OS) {
    const [availability, setAvailability] = React.useState<{
        speechRecognition: DeviceSpeechRecognitionAvailability;
        models?: NativeConversationModels;
        speechModels?: NativeConversationModelReadiness;
    }>({ speechRecognition: 'unknown' });
    const sttPackId = models?.sttPackId ?? null;
    const sttLanguage = models?.sttLanguage ?? null;
    const ttsPackId = models?.ttsPackId ?? null;
    const selection = React.useMemo(() => ({ sttPackId, sttLanguage, ttsPackId }), [sttPackId, sttLanguage, ttsPackId]);

    React.useEffect(() => {
        if (!sttPackId && !ttsPackId) return;
        const controller = new AbortController();
        observeNativeConversationModelReadiness(selection, controller.signal, speechModels => {
            setAvailability(current => ({ ...current, models: selection, speechModels }));
        });
        return () => controller.abort();
    }, [selection, sttPackId, ttsPackId]);

    React.useEffect(() => {
        const setSpeechRecognition = (speechRecognition: DeviceSpeechRecognitionAvailability) => {
            setAvailability(current => current.speechRecognition === speechRecognition ? current : { ...current, speechRecognition });
        };
        if (platformOs === 'web') {
            setSpeechRecognition('unknown');
            return;
        }

        let active = true;
        void import('expo-speech-recognition').then(
            ({ ExpoSpeechRecognitionModule }) => {
                if (!active) return;
                setSpeechRecognition(readDeviceSpeechRecognitionAvailability(ExpoSpeechRecognitionModule));
            },
            () => {
                if (!active) return;
                setSpeechRecognition('unknown');
            },
        );
        return () => {
            active = false;
        };
    }, [platformOs]);

    return {
        speechRecognition: availability.speechRecognition,
        speechModels: availability.models === selection ? availability.speechModels : undefined,
    };
}

export function useVoiceProviderLocalAvailabilityInputs(machineId?: string | null, nativeModels: NativeConversationModels | null = null) {
    const activeServer = useActiveServerSnapshot();
    const serverFeaturesSnapshot = useServerFeaturesRuntimeSnapshot();
    const serverFeatures = serverFeaturesSnapshot.status === 'ready'
        ? serverFeaturesSnapshot.features
        : null;
    const daemonMachineId = normalizeId(machineId) ?? '';
    const { credentials } = useAuth();
    const browserSpeechCapability = useBrowserWebSpeechCapability();
    const {
        speechRecognition: nativeDeviceSpeechRecognition,
        speechModels: nativeDeviceSpeechModels,
    } = useNativeDeviceSpeechAvailability(nativeModels);
    const daemonPcmCapture = resolveDaemonSpeechPcmCaptureAvailability();
    const daemonFeatureDecision = useFeatureDecision('voice.daemonInference', {
        scopeKind: 'runtime',
    });
    const daemonFeatureEnabled = daemonFeatureDecision?.state === 'enabled';
    const daemonFeatureAvailability = resolveFeatureAvailabilityArm(daemonFeatureDecision);
    const runner = getSystemTasksRunner();
    const subscribe = React.useCallback((listener: () => void) => (
        runner.mode === 'tauri' ? subscribeLocalDaemonSharedState(runner, listener) : () => {}
    ), [runner]);
    const readLocalMachineId = React.useCallback(() => readProductionMachineRpcLocalMachineId(activeServer.serverId),
        [activeServer.serverId]);
    const localMachineId = React.useSyncExternalStore(subscribe, readLocalMachineId, readLocalMachineId);
    // Read the consumed route fact, not the whole Machine. Resource publications
    // stay quiet while preflight still observes endpoint expiry on source changes.
    const daemonDirectRouteAvailability = useStorage(React.useCallback(state => (
        projectVoiceDaemonDirectRouteAvailability({
            machineId: daemonMachineId,
            serverFeatures,
            credentials,
            endpoint: resolveServerScopedMachine(state, activeServer.serverId, daemonMachineId)
                ?.daemonState?.peerMediation?.loopback?.endpoint ?? null,
        }, localMachineId)
    ), [activeServer.serverId, daemonMachineId, serverFeatures, credentials, localMachineId]), { machines: [daemonMachineId] });

    return React.useMemo(
        () => ({
            serverFeatures,
            daemonFeatureEnabled,
            daemonFeatureAvailability,
            browserSpeechCapability,
            daemonPcmCapture,
            daemonDirectRouteAvailability,
            nativeDeviceSpeechRecognition,
            nativeDeviceSpeechModels,
        }),
        [
            browserSpeechCapability,
            daemonDirectRouteAvailability,
            daemonFeatureEnabled,
            daemonFeatureAvailability,
            daemonPcmCapture,
            nativeDeviceSpeechRecognition,
            nativeDeviceSpeechModels,
            serverFeatures,
        ],
    );
}

export function useVoiceProviderLocalAvailability(input: Readonly<{
    daemonModelState?: VoiceDaemonModelAvailability;
    daemonRuntimeState?: VoiceDaemonRuntimeAvailability;
    daemonSpeech?: VoiceDaemonSpeechAvailability;
    daemonMachineId?: string | null;
}> = {}): VoiceProviderLocalAvailability {
    const { daemonModelState, daemonRuntimeState, daemonSpeech } = input;
    const observed = useVoiceProviderLocalAvailabilityInputs(input.daemonMachineId);
    return React.useMemo(() => resolveVoiceProviderLocalAvailability({
        ...observed, daemonModelState, daemonRuntimeState, daemonSpeech,
    }), [observed, daemonModelState, daemonRuntimeState, daemonSpeech]);
}

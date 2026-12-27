import {
    DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK_BASE64_MAX_LENGTH,
    DaemonInferenceModelInventoryUpdateSchema,
    type DaemonInferenceModelInventoryUpdate,
    DaemonVoiceInferenceModelsInstallResponseSchema,
    DaemonVoiceInferenceModelLicenseAcceptResponseSchema,
    DaemonVoiceInferenceModelsListResponseSchema,
    DaemonVoiceInferenceModelsRemoveResponseSchema,
    DaemonVoiceInferenceModelsStatusResponseSchema,
    type DaemonVoiceInferenceInstallObservation,
    DaemonVoiceInferenceStatusResponseSchema,
    DaemonVoiceInferenceTtsStreamAckResponseSchema,
    DaemonVoiceInferenceTtsStreamCancelResponseSchema,
    DaemonVoiceInferenceTtsStreamNextResponseSchema,
    DaemonVoiceInferenceTtsStreamStartResponseSchema,
    DaemonVoiceInferenceSttUploadAbortResponseSchema,
    DaemonVoiceInferenceSttUploadChunkResponseSchema,
    DaemonVoiceInferenceSttUploadFinalizeResponseSchema,
    DaemonVoiceInferenceSttUploadInitResponseSchema,
    DaemonVoiceInferenceSttStreamCancelResponseSchema,
    DaemonVoiceInferenceSttStreamChunkResponseSchema,
    DaemonVoiceInferenceSttStreamFinishResponseSchema,
    DaemonVoiceInferenceSttStreamStartResponseSchema,
    DaemonVoiceInferenceSttTranscribeResponseSchema,
    type DaemonVoiceInferenceAudioOutput,
    type DaemonVoiceInferenceModelStatus,
    type DaemonVoiceInferenceModelLicenseAcceptRequest,
    type DaemonVoiceInferenceStatusResponse,
    type DaemonVoiceInferenceTtsStreamEvent,
    type DaemonVoiceInferenceSttTranscribeResponse,
    type DaemonVoiceInferenceSttStreamChunkResponse,
    type DaemonVoiceInferenceSttStreamStartRequest,
    type DaemonVoiceInferenceNormalizationDecision,
} from '@happier-dev/protocol/daemon/voiceInference';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { decodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { isHomeKnownUnreachable } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import type { LocalUploadSource } from '@/sync/runtime/files/localUploadSourceReader';
import { openLocalUploadSourceReader } from '@/sync/runtime/files/localUploadSourceReader';
import { createOrderedMachineRpcCaller, type machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { uploadBulkPayloadFromFile } from '@/sync/domains/transfers/runtime/transferRuntime/carriers/chunkTransferClient';
import { randomUUID } from '@/platform/randomUUID';
import {
    resolveVoiceHomeDaemonMachineId,
} from '@/voice/persistence/voiceConversationSession';
import {
    resolveVoiceDiagnosticsCaptureContext,
} from '@/voice/diagnostics/capturePolicy';
import { noteVoiceMachineCallFailure, voiceMachineRpc } from '@/voice/runtime/machine/voiceMachineCall';
import { classifyVoiceMachineError, VoiceMachineFailure } from '@/voice/runtime/machine/voiceMachineError';
import { isVoiceHomeUnreachableFailure } from '@/voice/runtime/voiceHomeUnreachableFailure';
import { readSafeVoiceRuntimeFailureCode, readSafeVoiceRuntimeFailureFacts } from '@/voice/runtime/voiceRuntimeFailureCode';

import {
    createDaemonSpeechStreamRpcCompatibilityCarrierAdapter,
    type DaemonSpeechStreamCarrierAdapter,
} from './DaemonSpeechStreamCarrier';
import {
    createDaemonSpeechStreamSender,
    type DaemonSpeechStreamSender,
    type DaemonSpeechStreamTransport,
    type DaemonSpeechStreamTransportChunkRequest,
} from './DaemonSpeechStreamSender';
import { createProductionDaemonSpeechStreamingSttTransport } from './DaemonSpeechStreamProductionTunnelTransport';
import type { DaemonSpeechStreamControlTransport } from './DaemonSpeechStreamTunnelTransport';
import { createDaemonVoiceInferenceClientError } from './daemonVoiceInferenceErrors';
import { resolveDaemonStreamingSttJsonRpcCompatibilityAllowed } from './daemonVoiceInferenceConfig';
import {
    daemonSpeechStreamDiagnostics,
    type DaemonSpeechStreamTransportSelection,
} from './daemonSpeechStreamDiagnostics';

function parseSchema<T>(schema: Readonly<{ parse: (input: unknown) => T }>, value: unknown): T {
    try {
        return schema.parse(value);
    } catch {
        throw createDaemonVoiceInferenceClientError('internal_error', 'daemon_voice_inference_invalid_response');
    }
}

function throwIfErrorResponse<T extends Readonly<{
    ok: boolean;
    error?: string;
    errorCode?: string;
    failureCause?: ActionFailureCauseV1;
}>>(
    response: T,
): asserts response is Exclude<T, Readonly<{ ok: false }>> {
    if (response && typeof response === 'object' && 'ok' in response && response.ok === false) {
        throw createDaemonVoiceInferenceClientError(
            (response.errorCode ?? 'internal_error') as Parameters<typeof createDaemonVoiceInferenceClientError>[0],
            response.error ?? 'daemon_voice_inference_error',
            response.failureCause,
        );
    }
}

function decodeBase64Bytes(value: string): Uint8Array {
    return decodeBase64(value, 'base64');
}

export type DaemonVoiceInferenceMachineTarget = Readonly<{
    machineId: string;
}>;

/**
 * Captured host-global execution target for machine-only model operations.
 * Supplying it makes a settings mutation fail closed if selection changed
 * before the feature/machine preflight completed, instead of roaming to the
 * newly-selected daemon.
 */
export type DaemonVoiceInferenceModelMachineScope = Readonly<{
    machineId: string;
}>;

export type DaemonVoiceInferenceClientDeps = Readonly<{
    resolveVoiceHomeDaemonMachineId: typeof resolveVoiceHomeDaemonMachineId;
    machineRpcWithServerScope: typeof machineRpcWithServerScope;
    isRuntimeFeatureEnabled: typeof isRuntimeFeatureEnabled;
    openLocalUploadSourceReader: typeof openLocalUploadSourceReader;
    createRequestId: () => string;
    createStreamingSttTransport: (
        input: DaemonVoiceInferenceStreamingSttTransportFactoryInput,
    ) => Promise<DaemonVoiceInferenceStreamingSttTransportSelection | null> | DaemonVoiceInferenceStreamingSttTransportSelection | null;
    allowStreamingSttJsonRpcCompatibility: () => boolean;
    recordStreamingSttTransportSelection: (selection: DaemonSpeechStreamTransportSelection) => void;
    resolveDiagnosticsCaptureContext: typeof resolveVoiceDiagnosticsCaptureContext;
}>;

export type DaemonVoiceInferenceStreamingSttTransportSelection = Readonly<{
    carrierAdapter: DaemonSpeechStreamCarrierAdapter;
    transport: DaemonSpeechStreamTransport;
    createStreamTransport?: (control: DaemonSpeechStreamTransport & DaemonSpeechStreamControlTransport) => DaemonSpeechStreamTransport;
    close?: () => Promise<void>;
    closed?: boolean;
}>;

export type DaemonVoiceInferenceStreamingSttTransportFactoryInput = Readonly<{
    sessionId?: string | null;
    machineTarget: DaemonVoiceInferenceMachineTarget;
    requestId: string;
    signal: AbortSignal | null;
    callSignal?: AbortSignal;
    compatibilityTransport: DaemonSpeechStreamTransport & DaemonSpeechStreamControlTransport;
}>;

export type DaemonSegmentedTtsSegment = Readonly<{
    type: 'segment';
    streamId: string;
    generation: number;
    segmentId: string;
    segmentIndex: number;
    segmentCount: number;
    text: string;
    bytes: Uint8Array;
    output: DaemonVoiceInferenceAudioOutput;
    isLastSegment: boolean;
}>;

export type DaemonSegmentedTtsEvent =
    | DaemonSegmentedTtsSegment
    | Extract<DaemonVoiceInferenceTtsStreamEvent, { type: 'done' | 'error' }>;

export type DaemonSegmentedTtsSession = Readonly<{
    streamId: string;
    generation: number;
    segmentCount: number;
    next: () => Promise<DaemonSegmentedTtsEvent>;
    ackSegment: (segment: DaemonSegmentedTtsSegment) => Promise<void>;
    cancel: () => Promise<void>;
}>;

/**
 * Deadline a model install RPC declares to the daemon.
 *
 * This is a request deadline, not a stall budget: the daemon aborts the install
 * (and rolls its staging back) when it elapses, so it has to outlast a real
 * pack download rather than the ordinary interactive RPC default. Installs are
 * otherwise bounded by the caller's own signal, not by a clock.
 */
export const VOICE_MODEL_INSTALL_RPC_TIMEOUT_MS = 30 * 60_000;

export class DaemonVoiceInferenceClient {
    private readonly deps: DaemonVoiceInferenceClientDeps;
    private streamingSttCall: Readonly<{
        signal: AbortSignal;
        machineId: string;
        admission: ReturnType<DaemonVoiceInferenceClient['prepareStreamingSttTransport']>;
    }> | null = null;

    constructor(deps?: Partial<DaemonVoiceInferenceClientDeps>) {
        this.deps = {
            resolveVoiceHomeDaemonMachineId,
            machineRpcWithServerScope: voiceMachineRpc,
            isRuntimeFeatureEnabled,
            openLocalUploadSourceReader,
            createRequestId: randomUUID,
            createStreamingSttTransport: createProductionDaemonSpeechStreamingSttTransport,
            allowStreamingSttJsonRpcCompatibility: resolveDaemonStreamingSttJsonRpcCompatibilityAllowed,
            recordStreamingSttTransportSelection: daemonSpeechStreamDiagnostics.record,
            resolveDiagnosticsCaptureContext: resolveVoiceDiagnosticsCaptureContext,
            ...deps,
        };
    }

    /** Cleanup outlives speech interruption, but never its admitting Account. */
    private captureCleanupRpc() {
        const account = captureActiveServerAccountScopeLifetime();
        return async (request: Parameters<typeof machineRpcWithServerScope>[0]): Promise<unknown> => {
            if (!account) throw createDaemonVoiceInferenceClientError('cancelled');
            return await runWithServerAccountScopeRequestGuard({
                scope: account.scope,
                isCurrent: account.isCurrent,
                staleError: () => createDaemonVoiceInferenceClientError('cancelled'),
            }, async guard => await this.deps.machineRpcWithServerScope({ ...request,
                serverId: account.scope.serverId, accountId: account.scope.accountId, signal: guard.signal,
            }));
        };
    }

    private async assertFeatureEnabled(): Promise<void> {
        const enabled = await this.deps.isRuntimeFeatureEnabled({
            featureId: 'voice.daemonInference',
        }).catch(() => false);
        if (!enabled) {
            throw createDaemonVoiceInferenceClientError('feature_disabled');
        }
    }

    private resolveModelMachineId(scope?: DaemonVoiceInferenceModelMachineScope): string {
        const machineId = this.deps.resolveVoiceHomeDaemonMachineId();
        if (!machineId || (scope && machineId !== scope.machineId)) {
            throw createDaemonVoiceInferenceClientError('machine_unreachable');
        }
        return scope?.machineId ?? machineId;
    }

    private async resolveMachineTarget(
        capturedTarget?: DaemonVoiceInferenceMachineTarget | null,
    ): Promise<DaemonVoiceInferenceMachineTarget> {
        await this.assertFeatureEnabled();
        const capturedMachineId = typeof capturedTarget?.machineId === 'string'
            ? capturedTarget.machineId.trim()
            : '';
        if (capturedMachineId) {
            return { machineId: capturedMachineId };
        }
        const machineId = this.deps.resolveVoiceHomeDaemonMachineId();
        if (!machineId) {
            throw createDaemonVoiceInferenceClientError('machine_unreachable');
        }
        return { machineId };
    }

    async getStatus(): Promise<Extract<DaemonVoiceInferenceStatusResponse, { ok: true }>> {
        await this.assertFeatureEnabled();
        const machineId = this.resolveModelMachineId();
        const response = parseSchema(
            DaemonVoiceInferenceStatusResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS,
                payload: {},
            }),
        );
        throwIfErrorResponse(response);
        return response;
    }

    async listModels(scope?: DaemonVoiceInferenceModelMachineScope, signal?: AbortSignal): Promise<readonly DaemonVoiceInferenceModelStatus[]> {
        const machineId = this.resolveModelMachineId(scope);
        const response = parseSchema(
            DaemonVoiceInferenceModelsListResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_INFERENCE_MODELS_LIST,
                signal,
                payload: {},
            }),
        );
        throwIfErrorResponse(response);
        return response.models;
    }

    async getModelsStatus(
        packIds?: readonly string[] | null,
        scope?: DaemonVoiceInferenceModelMachineScope,
        signal?: AbortSignal,
        waitForInstallChange?: readonly DaemonVoiceInferenceInstallObservation[],
    ): Promise<readonly DaemonVoiceInferenceModelStatus[]> {
        const machineId = this.resolveModelMachineId(scope);
        const response = parseSchema(
            DaemonVoiceInferenceModelsStatusResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS,
                signal,
                payload: waitForInstallChange ? { waitForInstallChange }
                    : packIds && packIds.length > 0 ? { packIds } : {},
            }),
        );
        throwIfErrorResponse(response);
        return response.models;
    }

    async followModelInventory(
        scope: DaemonVoiceInferenceModelMachineScope | undefined,
        signal: AbortSignal,
        receive: (update: DaemonInferenceModelInventoryUpdate) => void,
    ): Promise<readonly DaemonVoiceInferenceModelStatus[]> {
        const machineId = this.resolveModelMachineId(scope);
        const response = parseSchema(DaemonVoiceInferenceModelsStatusResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId, method: RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS, signal,
                payload: {}, preferScoped: true,
                onContinuation: async value => {
                    receive(parseSchema(DaemonInferenceModelInventoryUpdateSchema, value));
                    return null;
                },
            }));
        throwIfErrorResponse(response);
        return response.models;
    }

    async installModel(params: Readonly<{
        packId: string;
        /** Caller lifetime; the daemon cancels the install when it ends. */
        signal?: AbortSignal | null;
    }>, scope?: DaemonVoiceInferenceModelMachineScope): Promise<DaemonVoiceInferenceModelStatus> {
        const machineId = this.resolveModelMachineId(scope);
        const response = parseSchema(
            DaemonVoiceInferenceModelsInstallResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL,
                payload: { packId: params.packId },
                // The declared deadline is what the daemon aborts the install on,
                // so the ordinary short RPC default would kill a legitimate
                // multi-minute model download partway through.
                timeoutMs: VOICE_MODEL_INSTALL_RPC_TIMEOUT_MS,
                ...(params.signal ? { signal: params.signal } : {}),
            }),
        );
        throwIfErrorResponse(response);
        return response.model;
    }

    async acceptModelPackLicense(
        input: DaemonVoiceInferenceModelLicenseAcceptRequest,
        scope?: DaemonVoiceInferenceModelMachineScope,
        signal?: AbortSignal,
    ): Promise<DaemonVoiceInferenceModelStatus> {
        const machineId = this.resolveModelMachineId(scope);
        const response = parseSchema(
            DaemonVoiceInferenceModelLicenseAcceptResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_INFERENCE_MODELS_LICENSE_ACCEPT,
                signal,
                payload: input,
            }),
        );
        throwIfErrorResponse(response);
        return response.model;
    }

    async removeModel(packId: string, scope?: DaemonVoiceInferenceModelMachineScope, signal?: AbortSignal): Promise<void> {
        const machineId = this.resolveModelMachineId(scope);
        const response = parseSchema(
            DaemonVoiceInferenceModelsRemoveResponseSchema,
            await this.deps.machineRpcWithServerScope({
                machineId,
                method: RPC_METHODS.DAEMON_INFERENCE_MODELS_REMOVE,
                signal,
                payload: { packId },
            }),
        );
        throwIfErrorResponse(response);
    }

    async startSegmentedTts(params: Readonly<{
        sessionId?: string | null;
        text: string;
        packId: string | null;
        voiceId: string | null;
        speed: number | null;
        output: DaemonVoiceInferenceAudioOutput;
        signal?: AbortSignal | null;
    }>): Promise<DaemonSegmentedTtsSession> {
        const cleanupRpc = this.captureCleanupRpc();
        const account = captureActiveServerAccountScopeLifetime();
        const machineTarget = await this.resolveMachineTarget();
        const presentTtsFailure = (error: unknown) => {
            const code = readSafeVoiceRuntimeFailureCode(error);
            if (isVoiceHomeUnreachableFailure(error)) {
                return new VoiceMachineFailure('provider_error', SERVER_UNREACHABLE_ERROR_CODE, error);
            }
            if (code === 'machine_offline') return new VoiceMachineFailure('tts_failed', code, error);
            const { failureCause } = readSafeVoiceRuntimeFailureFacts(error);
            const causeCode = failureCause && 'errorCode' in failureCause ? failureCause.errorCode : null;
            if (!account?.isCurrent() || (code !== RPC_ERROR_CODES.OUTCOME_UNKNOWN
                && causeCode !== RPC_ERROR_CODES.OUTCOME_UNKNOWN)) return error;
            if (isHomeKnownUnreachable(account.scope.serverId)) {
                return new VoiceMachineFailure('provider_error', SERVER_UNREACHABLE_ERROR_CODE, error);
            }
            const reason = code === RPC_ERROR_CODES.OUTCOME_UNKNOWN ? 'tts_failed'
                : classifyVoiceMachineError(error, { kind: 'tts_failed', reason: 'tts_failed' }).reason;
            return noteVoiceMachineCallFailure(new VoiceMachineFailure('tts_failed', reason, error),
                { account, machineId: machineTarget.machineId });
        };
        const callTts = async <T extends Readonly<{ ok: boolean }>>(
            schema: Readonly<{ parse: (input: unknown) => T }>,
            request: Omit<Parameters<typeof machineRpcWithServerScope>[0], 'machineId'>,
        ) => {
            try {
                const response = parseSchema(schema, await this.deps.machineRpcWithServerScope({ ...request, machineId: machineTarget.machineId }));
                throwIfErrorResponse(response);
                return response;
            } catch (error) {
                throw presentTtsFailure(error);
            }
        };
        const requestId = this.deps.createRequestId();
        const rpcSignal = params.signal ?? null;
        const diagnostics = this.deps.resolveDiagnosticsCaptureContext({
            machineId: machineTarget.machineId,
            sessionId: params.sessionId,
            direction: 'tts_output',
            durationMs: null,
        });
        if (daemonSpeechStreamDiagnostics.isLatencyObserved()) {
            daemonSpeechStreamDiagnostics.recordLatency({ phase: 'tts_request_sent', requestId, sessionId: params.sessionId ?? null });
        }
        const started = await callTts(
            DaemonVoiceInferenceTtsStreamStartResponseSchema,
            {
                method: RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START,
                payload: {
                    requestId,
                    text: params.text,
                    packId: params.packId,
                    voiceId: params.voiceId,
                    speed: params.speed,
                    output: params.output,
                    prefetchDepth: 2,
                    ...(diagnostics ? { diagnostics } : {}),
                },
                ...(rpcSignal ? { signal: rpcSignal } : {}),
            },
        );

        let abortListener: (() => void) | null = null;
        let streamClosed = false;
        const detachAbortListener = () => {
            if (!abortListener) {
                return;
            }
            rpcSignal?.removeEventListener('abort', abortListener);
            abortListener = null;
        };

        const cancel = async () => {
            if (streamClosed) {
                return;
            }
            streamClosed = true;
            detachAbortListener();
            try {
                const response = parseSchema(
                    DaemonVoiceInferenceTtsStreamCancelResponseSchema,
                    await cleanupRpc({
                        machineId: machineTarget.machineId,
                        method: RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_CANCEL,
                        payload: {
                            streamId: started.streamId,
                            generation: started.generation,
                            reason: 'client_abort',
                        },
                    }),
                );
                throwIfErrorResponse(response);
            } catch {
                // best effort
            }
        };

        abortListener = () => {
            void cancel();
        };
        rpcSignal?.addEventListener('abort', abortListener, { once: true });

        const session: DaemonSegmentedTtsSession = {
            streamId: started.streamId,
            generation: started.generation,
            segmentCount: started.segmentCount,
            next: async () => {
                const response = await callTts(
                    DaemonVoiceInferenceTtsStreamNextResponseSchema,
                    {
                        method: RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT,
                        payload: {
                            streamId: started.streamId,
                            generation: started.generation,
                        },
                        ...(rpcSignal ? { signal: rpcSignal } : {}),
                    },
                );
                const event = response.event;
                if (event.type === 'error' && event.failureCause?.errorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN) {
                    throw presentTtsFailure(createDaemonVoiceInferenceClientError(event.errorCode, event.error, event.failureCause));
                }
                if (event.type === 'done') {
                    streamClosed = true;
                    detachAbortListener();
                }
                if (event.type !== 'segment') {
                    return event;
                }
                return {
                    type: 'segment',
                    streamId: event.streamId,
                    generation: event.generation,
                    segmentId: event.segmentId,
                    segmentIndex: event.segmentIndex,
                    segmentCount: event.segmentCount,
                    text: event.text,
                    bytes: decodeBase64Bytes(event.audio.contentBase64),
                    output: event.output,
                    isLastSegment: event.isLastSegment,
                };
            },
            ackSegment: async (segment) => {
                const response = await callTts(
                    DaemonVoiceInferenceTtsStreamAckResponseSchema,
                    {
                        method: RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK,
                        ...(rpcSignal ? { signal: rpcSignal } : {}),
                        payload: {
                            streamId: segment.streamId,
                            generation: segment.generation,
                            segmentId: segment.segmentId,
                            segmentIndex: segment.segmentIndex,
                        },
                    },
                );
                if (response.complete) {
                    streamClosed = true;
                    detachAbortListener();
                }
            },
            cancel,
        };
        return session;
    }

    async transcribeRecordedAudio(params: Readonly<{
        sessionId?: string | null;
        machineTarget?: DaemonVoiceInferenceMachineTarget | null;
        durationMs?: number | null;
        source: LocalUploadSource;
        inputMimeType: string;
        packId: string | null;
        language: string | null;
        normalization?: DaemonVoiceInferenceNormalizationDecision | null;
        signal?: AbortSignal | null;
    }>): Promise<Readonly<{
        text: string;
        language: string | null;
        modelPackId: string | null;
    }>> {
        const cleanupRpc = this.captureCleanupRpc();
        const machineTarget = await this.resolveMachineTarget(params.machineTarget);
        const requestId = this.deps.createRequestId();
        const durationMs = typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
            ? Math.max(0, params.durationMs)
            : null;
        const diagnostics = this.deps.resolveDiagnosticsCaptureContext({
            machineId: machineTarget.machineId,
            sessionId: params.sessionId,
            direction: 'stt_input',
            durationMs,
        });
        const cancelRequest = async () => {
            try {
                await cleanupRpc({
                    machineId: machineTarget.machineId,
                    method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_CANCEL,
                    payload: { requestId },
                });
            } catch {
                // best effort
            }
        };
        const abortListener = () => {
            void cancelRequest();
        };
        params.signal?.addEventListener('abort', abortListener, { once: true });

        const reader = await this.deps.openLocalUploadSourceReader(params.source);
        try {
            const sizeBytes = typeof reader.sizeBytes === 'number' && Number.isFinite(reader.sizeBytes) && reader.sizeBytes > 0
                ? reader.sizeBytes
                : null;
            if (!sizeBytes) {
                throw createDaemonVoiceInferenceClientError('upload_size_unavailable');
            }

            const uploadResult = await uploadBulkPayloadFromFile({
                fileReader: { ...reader, sizeBytes },
                closeFileReader: false,
                init: async () =>
                    parseSchema(
                        DaemonVoiceInferenceSttUploadInitResponseSchema,
                        await this.deps.machineRpcWithServerScope({
                            machineId: machineTarget.machineId,
                            method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT,
                            ...(params.signal ? { signal: params.signal } : {}),
                            payload: {
                                requestId,
                                sizeBytes,
                                inputMimeType: params.inputMimeType,
                            },
                        }),
                    ),
                sendChunk: async (request) =>
                    parseSchema(
                        DaemonVoiceInferenceSttUploadChunkResponseSchema,
                        await this.deps.machineRpcWithServerScope({
                            machineId: machineTarget.machineId,
                            method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK,
                            ...(params.signal ? { signal: params.signal } : {}),
                            payload: request,
                        }),
                    ),
                finalize: async ({ uploadId }) =>
                    parseSchema(
                        DaemonVoiceInferenceSttUploadFinalizeResponseSchema,
                        await this.deps.machineRpcWithServerScope({
                            machineId: machineTarget.machineId,
                            method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE,
                            ...(params.signal ? { signal: params.signal } : {}),
                            payload: { uploadId },
                        }),
                    ),
                abort: async ({ uploadId }) =>
                    parseSchema(
                        DaemonVoiceInferenceSttUploadAbortResponseSchema,
                        await cleanupRpc({
                            machineId: machineTarget.machineId,
                            method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_ABORT,
                            payload: { uploadId },
                        }),
                    ),
                signal: params.signal ?? null,
            });

            if (!uploadResult.success) {
                throw createDaemonVoiceInferenceClientError('upload_failed', uploadResult.error);
            }

            const transcribeResponse = parseSchema<DaemonVoiceInferenceSttTranscribeResponse>(
                DaemonVoiceInferenceSttTranscribeResponseSchema,
                await this.deps.machineRpcWithServerScope({
                    machineId: machineTarget.machineId,
                    method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE,
                    payload: {
                        requestId,
                        uploadId: uploadResult.uploadId,
                        packId: params.packId,
                        language: params.language,
                        normalization: params.normalization ?? {
                            inputTransport: 'upload_transfer',
                            strategy: 'daemon_decode',
                            systemFfmpegAllowed: false,
                        },
                        ...(diagnostics ? { diagnostics } : {}),
                    },
                    // Thread the D12 abort signal so cancel terminates the in-flight transcription
                    // RPC immediately; the explicit stt.cancel above remains the daemon-side terminator.
                    ...(params.signal ? { signal: params.signal } : {}),
                }),
            );
            throwIfErrorResponse(transcribeResponse);
            return {
                text: transcribeResponse.text,
                language: transcribeResponse.language,
                modelPackId: transcribeResponse.modelPackId,
            };
        } finally {
            params.signal?.removeEventListener('abort', abortListener);
            await reader.close();
        }
    }

    async createStreamingSttSender(params: Readonly<{
        sessionId?: string | null;
        packId: string | null;
        language: string | null;
        signal?: AbortSignal | null;
        /** Capture admission lifetime shared by the utterances of one call. */
        callSignal?: AbortSignal;
    }>): Promise<DaemonSpeechStreamSender> {
        const callSignal = params.callSignal;
        if (callSignal?.aborted) throw createDaemonVoiceInferenceClientError('cancelled');
        const machineTarget = await this.resolveMachineTarget();
        const account = captureActiveServerAccountScopeLifetime();
        const noteFailure = (error: unknown) => noteVoiceMachineCallFailure(error, { account, machineId: machineTarget.machineId });
        const compatibilityTransport = this.createStreamingSttControlTransport(machineTarget, params.signal ?? null);
        const previous = this.streamingSttCall;
        const reusableCall = callSignal && previous?.signal === callSignal && previous.machineId === machineTarget.machineId
            ? previous : null;
        const previousAdmission = reusableCall ? await reusableCall.admission : null;
        let admission: ReturnType<DaemonVoiceInferenceClient['prepareStreamingSttTransport']>;
        if (reusableCall && !previousAdmission?.selectedTransport?.closed) {
            admission = reusableCall.admission;
        } else {
            // A changed Machine must not wait for an old grant or cleanup response.
            // Retire that selection when its admission settles; its call signal
            // still owns cancellation while the new target admits independently.
            if (previous) void previous.admission.then(value => value.selectedTransport?.close?.()).catch(() => undefined);
            admission = this.prepareStreamingSttTransport(params, machineTarget, compatibilityTransport);
            if (callSignal) {
                const call = { signal: callSignal, machineId: machineTarget.machineId, admission };
                this.streamingSttCall = call;
                void admission.catch(() => {
                    if (this.streamingSttCall === call) this.streamingSttCall = null;
                });
            }
        }
        const { requestId, selectedTransport, transport } = await admission.catch((error: unknown) => { throw noteFailure(error); });
        const diagnostics = params.sessionId
            ? this.deps.resolveDiagnosticsCaptureContext({
                machineId: machineTarget.machineId,
                sessionId: params.sessionId,
                direction: 'stt_input',
                durationMs: null,
            })
            : undefined;
        return createDaemonSpeechStreamSender({
            requestId,
            sessionId: params.sessionId,
            packId: params.packId,
            language: params.language,
            ...(diagnostics ? { diagnostics } : {}),
            carrierAdapter: selectedTransport?.carrierAdapter ?? createDaemonSpeechStreamRpcCompatibilityCarrierAdapter(),
            transport: (callSignal ? selectedTransport?.createStreamTransport?.(compatibilityTransport) : undefined)
                ?? selectedTransport?.transport ?? compatibilityTransport,
            transportKind: transport,
            noteFailure,
        });
    }

    private createStreamingSttControlTransport(machineTarget: DaemonVoiceInferenceMachineTarget, rpcSignal: AbortSignal | null) {
        const cleanupRpc = this.captureCleanupRpc();
        const callChunk = createOrderedMachineRpcCaller(this.deps.machineRpcWithServerScope);
        // The start reply carries the stream key; its privacy is the Machine RPC
        // owner's content decision for this exact call, reported with the reply.
        const startWithContentMode = async (payload: DaemonVoiceInferenceSttStreamStartRequest) => {
            let contentMode: 'plain' | 'e2ee' | null = null;
            const response = parseSchema(
                DaemonVoiceInferenceSttStreamStartResponseSchema,
                await this.deps.machineRpcWithServerScope({
                    machineId: machineTarget.machineId,
                    method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START,
                    payload,
                    onContentMode: (mode) => { contentMode = mode; },
                    // Capture retirement still needs this reply's stream key.
                    // The controller cancels the admitted stream after start
                    // settles; aborting the reply would strand that admission.
                }),
            );
            return { response, contentMode };
        };
        const compatibilityTransport: DaemonSpeechStreamTransport & DaemonSpeechStreamControlTransport = {
            // Reuse packet coalescing under the compatibility consumer's existing
            // Base64 schema bound; capture callbacks need not each occupy a packet.
            maxPcm16ChunkBytes: Math.floor(DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK_BASE64_MAX_LENGTH / 4) * 3,
            startWithContentMode,
            start: async (payload) => (await startWithContentMode(payload)).response,
            chunk: async (payload) =>
                this.sendCompatibilityStreamingSttChunk(machineTarget.machineId, payload, rpcSignal, callChunk),
            finish: async (payload) =>
                parseSchema(
                    DaemonVoiceInferenceSttStreamFinishResponseSchema,
                    await this.deps.machineRpcWithServerScope({
                        machineId: machineTarget.machineId,
                        method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_FINISH,
                        payload,
                        ...(rpcSignal ? { signal: rpcSignal } : {}),
                    }),
                ),
            cancel: async (payload) => {
                const response = parseSchema(
                    DaemonVoiceInferenceSttStreamCancelResponseSchema,
                    await cleanupRpc({
                        machineId: machineTarget.machineId,
                        method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL,
                        payload,
                    }),
                );
                // Capture retirement can close the media tunnel first. The
                // daemon then removes this admitted stream through transport-loss
                // cleanup, so an absent stream already satisfies cancellation.
                return !response.ok && response.errorCode === 'stream_not_found'
                    ? { ok: true, streamId: payload.streamId, generation: payload.generation }
                    : response;
            },
        };
        return compatibilityTransport;
    }

    private async prepareStreamingSttTransport(
        params: Readonly<{ sessionId?: string | null; signal?: AbortSignal | null; callSignal?: AbortSignal }>,
        machineTarget: DaemonVoiceInferenceMachineTarget,
        compatibilityTransport: DaemonSpeechStreamTransport & DaemonSpeechStreamControlTransport,
    ) {
        const requestId = this.deps.createRequestId();
        const selectedTransport = await this.deps.createStreamingSttTransport({
            sessionId: params.sessionId ?? null,
            machineTarget,
            requestId,
            signal: params.callSignal ?? params.signal ?? null,
            ...(params.callSignal ? { callSignal: params.callSignal } : {}),
            compatibilityTransport,
        });
        if (!selectedTransport && !this.deps.allowStreamingSttJsonRpcCompatibility()) {
            this.deps.recordStreamingSttTransportSelection({
                sessionId: params.sessionId?.trim() || machineTarget.machineId,
                machineId: machineTarget.machineId,
                transport: 'json_rpc_compat_forbidden',
            });
            throw createDaemonVoiceInferenceClientError(
                'stream_transport_unavailable',
                'daemon_voice_inference_stream_transport_unavailable',
            );
        }
        const transport = selectedTransport ? 'binary_tunnel' : 'json_rpc_compat';
        this.deps.recordStreamingSttTransportSelection({
            sessionId: params.sessionId?.trim() || machineTarget.machineId,
            machineId: machineTarget.machineId,
            transport,
        });
        return { requestId, selectedTransport, transport } as const;
    }

    private async sendCompatibilityStreamingSttChunk(
        machineId: string,
        payload: DaemonSpeechStreamTransportChunkRequest,
        signal: AbortSignal | null,
        call: typeof machineRpcWithServerScope,
    ): Promise<DaemonVoiceInferenceSttStreamChunkResponse> {
        if (payload.carrierFrame.kind !== 'machine_rpc_json_base64') {
            throw createDaemonVoiceInferenceClientError(
                'internal_error',
                'daemon_voice_inference_binary_stream_consumer_unavailable',
            );
        }
        return parseSchema(
            DaemonVoiceInferenceSttStreamChunkResponseSchema,
            await call({
                machineId,
                method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
                payload: {
                    streamId: payload.streamId,
                    generation: payload.generation,
                    seq: payload.seq,
                    pcm16Base64: payload.carrierFrame.jsonBase64Envelope.pcm16Base64,
                },
                ...(signal ? { signal } : {}),
            }),
        );
    }
}

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceProviderConversationReference, VoiceProviderConversationState } from '@/voice/persistence/voiceProviderConversationMetadata';
import type {
  ConnectedServiceBindingsV2} from '@happier-dev/protocol/connect/connected-service-bindings';
import type {
  VoiceRealtimeJsonValue,
  VoiceRealtimeToolDelivery,
  VoiceTranscriptCanonicalEventV1,
} from '@happier-dev/protocol/voice/realtime/events';
import type {
  AgentSessionRealtimeHandle,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  PluginVoiceAgentSessionRealtimeService,
  VoiceMicrophoneMode,
  VoiceProviderExecutionAuthority,
} from '@happier-dev/plugin-sdk/voice/client';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { QueueSessionReply, RealtimeToolContinuation } from '@/voice/tools/realtimeToolBarrier';
import type { createDefaultRealtimeToolBarrier } from '@/voice/tools/defaultRealtimeToolBarrier';

import type {
  CreateVoiceConversationController,
} from '@/voice/runtime/controller/VoiceConversationController';
import type {
  VoiceConnectionDriver,
  VoicePcmConnectionMedia,
  VoiceHostNegotiatedWebRtcInput,
  VoiceNegotiatedWebRtcInput,
  VoiceRealtimeConnection,
} from '@/voice/runtime/connection/VoiceRealtimeConnection';
import type {
  VoiceRealtimePreparedSession,
  VoiceRealtimeProtocolAdapter,
} from '@/voice/runtime/protocol/VoiceRealtimeProtocolAdapter';
import type {
  BundledVoiceRuntimeContribution,
  VoiceAdapterConversationBinding,
  VoiceAdapterSurfaceCapabilities,
  VoiceHostAuthoredContextScope,
  VoiceSessionSnapshot,
} from '@/voice/session/types';
import type {
  VoiceMachineError,
  VoiceMachineErrorKind,
} from '@/voice/runtime/machine/voiceConversationRuntimeTypes';

/**
 * How much of the canonical Voice Action inventory an execution kind may
 * project into a provider's own tool surface. Both values read the same
 * canonical Action registry; this only bounds the projection.
 */
export type VoiceHostToolExposure = 'voice_assistant' | 'current_ui_only';

export type BundledVoiceMicSession = Readonly<{
  /** Native host-PCM capture requests OS permission without creating a WebRTC stream. */
  ensurePermission?(): Promise<void>;
  ensureActive(): Promise<void>;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  teardown(): Promise<void>;
  getStream(): MediaStream | null;
  getAudioContext?(): AudioContext | null;
  ensurePlaybackContext?(): AudioContext | null;
}>;

export type BundledVoicePcmCaptureError =
  | 'pcm_capture_backpressure'
  | 'pcm_capture_chunk_failed'
  | 'pcm_capture_device_lost'
  | 'pcm_capture_invalid_chunk'
  | 'pcm_capture_media_source_failed'
  | 'pcm_capture_mic_acquisition_failed'
  | 'pcm_capture_mic_state_unavailable'
  | 'pcm_capture_resume_failed'
  | 'pcm_capture_unavailable';

export type BundledVoicePcmMediaController = Readonly<{
  pcm: VoicePcmConnectionMedia;
  startInput?(): Promise<void>;
  enqueueOutput(base64Pcm16Le: string): boolean;
  clearOutput(): void;
  waitForOutputDrain(signal: AbortSignal): Promise<import('@happier-dev/plugin-sdk/voice/client').VoiceOutputDrainResult | void>;
  captureOutputPlayback?(): import('@happier-dev/plugin-sdk/voice/client').VoiceOutputPlayback;
}>;

export type BundledVoicePcmConnection = Readonly<{
  connection: VoiceRealtimeConnection;
  enqueueOutput(base64Pcm16Le: string): boolean;
  clearOutput(): void;
  waitForOutputDrain(signal: AbortSignal): Promise<import('@happier-dev/plugin-sdk/voice/client').VoiceOutputDrainResult | void>;
  captureOutputPlayback?(): import('@happier-dev/plugin-sdk/voice/client').VoiceOutputPlayback;
}>;

/**
 * Opaque, host-local custody for one final that was admitted while this host
 * generation was current and must finish its canonical direct-media drain
 * after a replacement takes over. The existing transcript attempt identity
 * remains the persistence owner; this only distinguishes that narrow tail
 * from a retired runtime trying to resume normal work.
 */
declare const bundledRetiringDirectMediaTranscriptDrain: unique symbol;
export type BundledRetiringDirectMediaTranscriptDrain = Readonly<{
  readonly [bundledRetiringDirectMediaTranscriptDrain]: true;
}>;

/** Host-local custody for one exact canonical persistence event admitted before a barrier. */
declare const bundledAdmittedCanonicalTranscriptPersistenceEvent: unique symbol;
export type BundledAdmittedCanonicalTranscriptPersistenceEvent = Readonly<{
  readonly [bundledAdmittedCanonicalTranscriptPersistenceEvent]: true;
}>;

/** Opaque ownership of one canonical runtime-attempt binding, never persisted. */
declare const bundledDirectMediaBindingOwnership: unique symbol;
export type BundledDirectMediaBindingOwnership = Readonly<{
  readonly [bundledDirectMediaBindingOwnership]: true;
}>;

export type BundledDirectMediaConversation = Readonly<{
  conversationSessionId: string;
  bindingOwnership?: BundledDirectMediaBindingOwnership;
  accountLifetime?: ServerAccountScopeLifetime;
}>;

export type BundledVoiceProviderMediaPort = Readonly<{
  createSdkHandleConnection(input: Readonly<{
    driver: VoiceConnectionDriver;
  }>): VoiceRealtimeConnection;
  createWebRtcConnection(input: Readonly<{
    signaling: VoiceNegotiatedWebRtcInput['signaling'];
    control: VoiceNegotiatedWebRtcInput['control'];
  }>): VoiceRealtimeConnection;
  createPcmConnection(input: Readonly<{
    driver: VoiceConnectionDriver;
    input: Readonly<{ sampleRate: number; chunkMs: number }>;
    output: Readonly<{ sampleRate: number }>;
    onInputChunk(base64Pcm16Le: string): void;
    onInputError?(code: BundledVoicePcmCaptureError): void;
  }>): BundledVoicePcmConnection;
}>;

export type BundledVoiceRuntimeMachinePort = Readonly<{
  transitionToAcquiringMic(controlSessionId: string, adapterId: string, attemptId?: number): void;
  transitionToConnecting(controlSessionId: string, adapterId: string, attemptId?: number): void;
  setReconnecting(
    controlSessionId: string,
    adapterId: string,
    reconnecting: boolean,
    attemptId?: number,
    retryAvailable?: boolean,
  ): void;
  transitionToConnected(controlSessionId: string, adapterId: string, attemptId?: number): void;
  transitionToSpeaking(controlSessionId: string, adapterId: string, attemptId?: number): void;
  transitionToEnding(controlSessionId: string, adapterId: string, attemptId?: number): void;
  transitionToDisconnected(controlSessionId: string, adapterId: string, error: unknown | null, attemptId?: number): void;
  setError(controlSessionId: string, adapterId: string, error: unknown, attemptId?: number): void;
  setCaptureNotice?(controlSessionId: string, adapterId: string, notice: VoiceMachineError, attemptId: number): void;
  setMuted(controlSessionId: string, adapterId: string, attemptId: number, muted: boolean): void;
  getSnapshot(): unknown;
  projectSnapshot(adapterId: string, snapshot: unknown): VoiceSessionSnapshot;
  subscribe(listener: () => void): () => void;
}>;

export type BundledRealtimeProviderRuntimeHost = Readonly<{
  globalVoiceSessionId: string;
  /** Opaque process-local identity of this exact runtime-host occurrence. */
  runtimeOccurrenceId?: string;
  /** Whether this host still owns live runtime admission for its generation. */
  isCurrentGeneration?(): boolean;
  /** Atomically starts a live runtime effect and reports whether it ran. */
  runCurrentGenerationEffect(callback: () => void): boolean;
  getPlatform(): 'web' | 'ios' | 'android';
  getRealtimeClientToolDefinitions(input: Readonly<{
    /**
     * How much of the canonical Voice Action inventory this execution kind may
     * publish into the provider's own tool surface. `current_ui_only` leaves
     * cross-session and cross-device discovery with the attached Agent
     * runtime's canonical tools and exposes only the authorized current-UI
     * tools; `voice_assistant` keeps the full Voice-assistant inventory.
     */
    exposure: VoiceHostToolExposure;
    /** Host-local attempt identity; omitted for remote-assistant provisioning. */
    controlSessionId?: string;
    adapterId?: string;
  }>): readonly Readonly<{
    name: string;
    description: string;
    parameters: Readonly<Record<string, VoiceRealtimeJsonValue>>;
    execute(parameters: VoiceRealtimeJsonValue): Promise<VoiceRealtimeJsonValue>;
  }>[];
  getSettings(): unknown;
  projectVoiceSettings(settings: unknown, providerId: string): Readonly<{
    providerId: string | null;
    providerConfig: unknown;
  }> | null;
  machine: BundledVoiceRuntimeMachinePort;
  createConversationController: CreateVoiceConversationController;
  createMicSession(input: Readonly<{
    onFailure(failure: Readonly<{ kind: VoiceMachineErrorKind; reason: string }>): void;
    onLevel(level: number): void;
  }>): BundledVoiceMicSession;
  createSdkHandleConnection(input: Readonly<{
    driver: VoiceConnectionDriver;
  }>): VoiceRealtimeConnection;
  createWebRtcConnection(input: VoiceHostNegotiatedWebRtcInput): VoiceRealtimeConnection;
  createAgentSessionRealtimeService?(input: Readonly<{
    provider: Readonly<{ pluginId: string; localId: string }>;
    agent: Readonly<{ pluginId: string; localId: string }>;
    adapterId: string;
    controlSessionId: string;
    applicationAttemptId: string;
    signal: AbortSignal;
    onStarted(handle: AgentSessionRealtimeHandle, preparedInstructionsFor?: SessionAddress): void;
  }>): Promise<PluginVoiceAgentSessionRealtimeService | null>;
  createWebSocketPcmMedia(input: Readonly<{
    mic: BundledVoiceMicSession;
    input: Readonly<{ sampleRate: number; chunkMs: number }>;
    output: Readonly<{ sampleRate: number }>;
    onInputChunk(base64Pcm16Le: string): void;
    onInputError?(code: BundledVoicePcmCaptureError): void;
    onInputReady?(): void;
    onOutputLevel(level: number): void;
  }>): BundledVoicePcmMediaController;
  createWebSocketPcmConnection(input: Readonly<{
    driver: VoiceConnectionDriver;
    pcm: VoicePcmConnectionMedia;
  }>): VoiceRealtimeConnection;
  ensureBound(input: Readonly<{
    conversationSelection?: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection;
    onConversationSelection?: (selection: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection) => void;
    adapterId: string;
    controlSessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    signal?: AbortSignal;
  }>): Promise<unknown>;
  acquireDirectMediaConversation(input: Readonly<{
    adapterId: string;
    controlSessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    /** Pass the original lifetime when replacing an admitted carrier. Null means its authority is unavailable. */
    admittedAccountLifetime?: ServerAccountScopeLifetime | null;
    start?: Readonly<{
      selection?: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection;
      signal: AbortSignal;
    }>;
    retiringTranscriptDrain?: BundledRetiringDirectMediaTranscriptDrain;
  }>): BundledDirectMediaConversation | Promise<BundledDirectMediaConversation>;
  releaseDirectMediaConversation(input: Readonly<{
    adapterId: string;
    controlSessionId: string;
    conversationSessionId: string;
    transcriptAttemptIdentity: string;
    retiringTranscriptDrain?: BundledRetiringDirectMediaTranscriptDrain;
    bindingOwnership?: BundledDirectMediaBindingOwnership;
  }>): void | Promise<void>;
  /** Capture a current-generation final's direct-media drain before it awaits carrier recovery. */
  captureRetiringDirectMediaTranscriptDrain?(): BundledRetiringDirectMediaTranscriptDrain | null;
  releaseRetiringDirectMediaTranscriptDrain?(
    drain: BundledRetiringDirectMediaTranscriptDrain,
  ): void;
  resolveConversationSessionId(controlSessionId: string, adapterId: string): string | null;
  resolveProviderConversationAccountLifetime(input: Readonly<{
    providerId: string;
    conversationSessionId: string;
  }>): ServerAccountScopeLifetime | null;
  resolveAgentRealtimeVoiceConversationBinding?(input: Readonly<{
    conversationSelection?: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection;
    onConversationSelection?: (selection: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection) => void;
    provider: Readonly<{ pluginId: string; localId: string }>;
    agent: Readonly<{ pluginId: string; localId: string }>;
    controlSessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    settings: unknown;
    connectedServices?: ConnectedServiceBindingsV2;
    signal?: AbortSignal;
  }>): Promise<VoiceAdapterConversationBinding | null>;
  readProviderConversationState?(input: Readonly<{
    providerId: string;
    conversationSessionId: string;
    accountLifetime: ServerAccountScopeLifetime;
  }>): Promise<VoiceProviderConversationState | null>;
  writeProviderConversationState?(input: Readonly<{
    providerId: string;
    conversationSessionId: string;
    accountLifetime: ServerAccountScopeLifetime;
    state: VoiceProviderConversationReference | null;
  }>): Promise<void>;
  forgetProviderConversationState?(input: Readonly<{
    providerId: string;
  }>): Promise<void>;
  applyTargetSelection(input: Readonly<{
    controlSessionId: string;
    targetSessionAddress: SessionAddress;
    updateLastFocused: boolean;
  }>): Promise<void>;
  acquireAudioMode(ownerId: string): Promise<Readonly<{ release(): Promise<void> }>>;
  openLevelWriter(input: Readonly<{
    channel: 'input' | 'output';
    sourceId: string;
  }>): Readonly<{
    write(level: number): void;
    reset(): void;
    close(): void;
  }>;
  projectTranscript(input: Readonly<{
    conversationSessionId: string;
    event: VoiceTranscriptCanonicalEventV1;
    source?: Readonly<{
      pluginId: string;
      contributionId: string;
    }>;
    retiringTranscriptDrain?: BundledRetiringDirectMediaTranscriptDrain;
  }>): string | null;
  /** Synchronously reserve one exact persistence-producing event while this generation is current. */
  admitTranscriptPersistenceEvent(input: Readonly<{
    conversationSessionId: string;
    event: VoiceTranscriptCanonicalEventV1;
    source?: Readonly<{
      pluginId: string;
      contributionId: string;
    }>;
  }>): BundledAdmittedCanonicalTranscriptPersistenceEvent | null;
  /** Consume an exact admission once; it cannot mutate a newer projector epoch. */
  commitAdmittedTranscriptPersistenceEvent(
    admission: BundledAdmittedCanonicalTranscriptPersistenceEvent,
  ): string | null;
  /** Cancel an uncommitted exact admission and release its canonical reservation. */
  releaseAdmittedTranscriptPersistenceEvent(
    admission: BundledAdmittedCanonicalTranscriptPersistenceEvent,
  ): boolean;
  settleTranscriptPersistence(input: Readonly<{
    conversationSessionId: string;
    attemptIdentity: string;
    retiringTranscriptDrain?: BundledRetiringDirectMediaTranscriptDrain;
  }>): Promise<void>;
  beginTranscriptAttempt(input: Readonly<{
    conversationSessionId: string;
    accountLifetime?: ServerAccountScopeLifetime;
    retiringTranscriptDrain?: BundledRetiringDirectMediaTranscriptDrain;
  }>): Readonly<{
    epoch: number;
    attemptIdentity: string;
  }> | null;
  presentHostedLeaseNotice(input: Readonly<{
    controlSessionId: string;
    attemptId: number;
    providerId: string;
    phase: 'started' | 'expiring' | 'expired';
    remainingMs: number;
    reservedSeconds?: number;
  }>): void;
  presentAttemptDiagnostic(input: Readonly<{
    controlSessionId: string;
    attemptId: number;
    diagnostic: PluginDiagnosticData;
  }>): void;
  clearAttemptStatus(controlSessionId: string): void;
  createToolBarrier(input: Readonly<{
    playHostText?: import('@happier-dev/plugin-sdk/voice/client').VoiceHostTextPlayback;
    decisionLedger?: import('@/sync/ops/actions/voiceActionApprovalAuthority').VoiceSpokenDecisionLedger;
    controlSessionId: string;
    onSetupRequired?: (error: import('@/voice/runtime/machine/voiceMachineError').VoiceMachineError) => void;
    adapterId: string;
    exposure?: 'voice_assistant' | 'current_ui_only';
    canSubmitImage?: () => boolean;
    resolveSessionId(explicitSessionId?: string | null): string | null;
    submitResults(
      responseId: string,
      results: readonly VoiceRealtimeToolDelivery[],
      signal: AbortSignal,
    ): Promise<void>;
    continueResponse: RealtimeToolContinuation;
    queueSessionReply?: QueueSessionReply;
  }>): ReturnType<typeof createDefaultRealtimeToolBarrier>;
  voiceHooks: Readonly<{
    /**
     * Host-authored startup context for this attempt. `current_ui_only`
     * execution yields no bootstrap item: the attached Agent runtime owns the
     * authoritative realtime prompt and startup context.
     */
    onStarted(sessionId: string, scope: VoiceHostAuthoredContextScope): string;
    /** Called only after this exact realtime attempt has reached connected state. */
    onConnected?(sessionId: string): void;
    onStopped(): void;
  }>;
  createMachineError(input: Readonly<{
    kind: VoiceMachineErrorKind;
    reason: string;
  }>): VoiceMachineError;
}>;

type BundledRealtimeProviderRuntimeConfigBase = Readonly<{
  providerId: string;
  providerTitle?: string;
  providerSource?: Readonly<{
    pluginId: string;
    contributionId: string;
  }>;
  execution:
    | Readonly<{ kind: 'direct_media' }>
    | Readonly<{
        kind: 'experimental_agent_session_realtime';
        provider: Readonly<{ pluginId: string; localId: string }>;
        agent: Readonly<{ pluginId: string; localId: string }>;
      }>;
  protocol: VoiceRealtimeProtocolAdapter;
  createConnection(input: Readonly<{
    controlSessionId: string;
    session: VoiceRealtimePreparedSession;
    attemptId: number;
    mic: BundledVoiceMicSession;
    interruption: Readonly<{ duckGain: number; retainedOutputMaxMs: number }>;
    levels: Readonly<{ onOutputLevel(level: number): void }>;
    media: BundledVoiceProviderMediaPort;
    signal: AbortSignal;
    execution: VoiceProviderExecutionAuthority;
    onSyntheticResponseRequested?: () => void;
  }>): Promise<VoiceRealtimeConnection>;
  encodeToolResults(results: readonly VoiceRealtimeToolDelivery[]): readonly VoiceRealtimeJsonValue[];
  encodeToolContinuation(responseId: string): VoiceRealtimeJsonValue;
  beforeToolContinuation?(responseId: string, signal: AbortSignal): Promise<void>;
  playHostText?: import('@happier-dev/plugin-sdk/voice/client').VoiceHostTextPlayback;
  beforeInterrupt?(): Promise<void> | void;
  encodePostCancelControls?: import('@happier-dev/plugin-sdk/voice/client').RealtimeVoiceProviderRuntime['encodePostCancelControls'];
  encodePostBargeInControls?(): readonly VoiceRealtimeJsonValue[];
  runtimeActions?: Readonly<Record<string, () => Promise<void>>>;
  encodeContextUpdate: import('@happier-dev/plugin-sdk/voice/client').RealtimeVoiceProviderRuntime['encodeContextUpdate'];
  encodeClearSharedImage?: import('@happier-dev/plugin-sdk/voice/client').RealtimeVoiceProviderRuntime['encodeClearSharedImage'];
  /** Element zero accepts input; remaining controls continue the response. */
  encodeTextTurn: import('@happier-dev/plugin-sdk/voice/client').RealtimeVoiceProviderRuntime['encodeTextTurn'];
  readImageTurnDestination?: import('@happier-dev/plugin-sdk/voice/client').RealtimeVoiceProviderRuntime['readImageTurnDestination'];
  resolveConversationBinding?(input: Readonly<{
    conversationSelection?: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection;
    onConversationSelection?: (selection: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection) => void;
    controlSessionId: string;
    requestedTargetSessionAddress: SessionAddress | null;
    settings: unknown;
    signal?: AbortSignal;
  }>): Promise<VoiceAdapterConversationBinding | null>;
  resolveSurfaceCapabilities(settings: unknown): VoiceAdapterSurfaceCapabilities | null;
  /** The service's own declaration that one turn can be held (`capabilities.turn.holdToTalk`). */
  holdToTalk?: boolean;
  outputLevelMeter?: 'measured' | 'unavailable';
}>;

export type BundledRealtimeProviderRuntimeConfig =
  | (BundledRealtimeProviderRuntimeConfigBase & Readonly<{
      microphoneMode: 'provider_managed';
      setInputMuted(muted: boolean): Promise<void> | void;
    }>)
  | (BundledRealtimeProviderRuntimeConfigBase & Readonly<{
      microphoneMode: Exclude<VoiceMicrophoneMode, 'provider_managed'>;
      setInputMuted?(muted: boolean): Promise<void> | void;
    }>);

export type CreateBundledRealtimeProviderRuntime = (
  host: BundledRealtimeProviderRuntimeHost,
  config: BundledRealtimeProviderRuntimeConfig,
) => BundledVoiceRuntimeContribution;

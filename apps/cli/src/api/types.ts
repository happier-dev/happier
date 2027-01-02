import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import type { WaitingSessionPlanOfferV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import type { NativePendingPresentWriter } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { MachineInstallationXWingPublicKeySchema } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { MachineInstallationStoredBindingSchema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { z } from 'zod/mini'
import type { ExecutionRunMachineActivityV1 } from '@happier-dev/protocol/execution/runs/activityV1';
import type { ExecutionRunSessionUpdateState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { z as mini } from 'zod/mini'
import { UsageSchema } from './usage'
import { SOCKET_RPC_EVENTS, type SocketRpcCancellationPayload, type SocketRpcContinuationDeliveryV1Schema,
  type SocketRpcContinuationFrameV1Schema } from '@happier-dev/protocol/socketRpc';
import {
  HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1, type HostedAnalyticsWatchResultV1,
  type HostedAnalyticsChangedV1Schema, type HostedAnalyticsWatchV1Schema,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import {
  SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT,
  SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT,
  type SessionHumanPresenceSnapshotV1,
  type SessionHumanPresenceVisibleReplaceV1,
  type SessionHumanPresenceVisibleReplaceResultV1,
} from '@happier-dev/protocol/sessions';
import type { SocketRpcRequestPayload as ProtocolSocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc'
import { ACCEPTED_PENDING_SETTLEMENT_EVENT_V1 } from '@happier-dev/protocol/sessions/pending/acceptedPendingSettlementV1';
import { StoredMachinePublishedMetadataV1Schema, MachinePublishedDaemonStateV1Schema, MachinePublishedTransferListenerV1Schema, MachinePublishedTransferRuntimeV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { CallerInputConstraintsV1Schema } from '@happier-dev/protocol/auth/callerInputConstraintsV1';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { SessionCapabilityMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import { SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2, SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2, SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2 } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { DISCUSSION_AGENT_POST_EVENT_V1, type DiscussionAgentPublisherPublicationV1, type DiscussionAgentPublisherResponseV1 } from '@happier-dev/protocol/discussions/api';
import type { SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1, SessionFollowObservePendingRequestV1,
  SessionFollowObservePendingResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import {
  SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1,
  SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1,
  type SessionMessageReplyMutationV1,
  type SessionMessageReplyMutationResultV1,
  type SessionMessageReplySourceTurnReleaseV1,
  type SessionMessageReplySourceTurnReleaseResultV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { SentFromSchema } from '@happier-dev/protocol/sentFrom';
import { ExternalSessionStorageStateV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import type { SessionLifecycleStateReason, SessionNativeVendorResumeIdFieldV1, SessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type {
  AcceptedPendingSettlementRequestV1,
  AcceptedPendingSettlementResponseV1,
  AgentModelOptionOverrideRule,
  ContentPublicKeyFingerprint,
  MachineReplacementReason,
  MachineOperationProtocolCapabilitiesV1,
  PrimaryTurnStatusV1,
  SessionOwnerMetadataEnvelopeV1,
  SessionOwnerMetadataV1,
  SessionOwnerCompatibilityViewV1,
  SessionPendingAdmissionSettlementRequestV1,
  SessionPendingAdmissionSettlementResponseV1,
  SessionWorkspaceLocationV1,
  SessionDirectoryV1,
  SessionRuntimeActivitySnapshotAck,
  SessionRuntimeActivitySnapshotRequest,
  SessionTurnMutationV1,
  SessionOrganizationPlacementV1,
} from '@happier-dev/protocol'
import { ContentPublicKeyFingerprintSchema } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MachineInstallationMlDsa65PublicKeySchema, MachineInstallationPublicKeySchema, MachineRegistrationProofV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { MachineReplacementReasonSchema } from '@happier-dev/protocol/machines/identity/machineReplacement';
import { SessionOrganizationPlacementV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type {
  AcpConfigOptionOverridesV1,
  AcpSessionModeOverrideV1,
  ConnectedServiceBindingsV2,
  ExternalSessionsSource,
  ModelOverrideV1,
  SessionAppliedModelV1,
  SessionModelSelectionIntentV1,
  RuntimeDescriptorMetadataCarrier,
  SessionRollbackRangesV1,
  SessionTerminalMetadata,
  SessionRunnerRuntimeStateV1,
  SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol'
import { createSessionPermissionModeSchema } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import type { PermissionMode } from './permissionModes';
export {
  PERMISSION_MODES,
  CODEX_GEMINI_PERMISSION_MODES,
  CODEX_PERMISSION_MODES,
  isPermissionMode,
  isCodexGeminiPermissionMode,
  isCodexPermissionMode,
  type PermissionMode,
  type CodexGeminiPermissionMode,
  type CodexPermissionMode,
} from './permissionModes';
import { SESSION_RUNNER_RUNTIME_METADATA_KEY } from '@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV1';
import type { SessionIdentityAdditions } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import {
  SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1,
  SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1,
  type PendingNativeAnswerReadRequestV1Schema,
  type PendingNativeAnswerReadResultV1,
  type PendingNativeAnswerSettleRequestV1Schema,
  type PendingNativeAnswerSettleResultV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { SessionStoredMessageContent, UsageEventIngestRequest } from '@happier-dev/protocol';
export { EphemeralUpdateSchema, MessageAckResponseSchema, SessionEndAckResponseSchema, UpdateMetadataAckResponseSchema, UpdateStateAckResponseSchema } from '@happier-dev/protocol/updates';

import { SessionBroadcastContainerSchema, UpdateBodySchema as ProtocolUpdateBodySchema, UpdateContainerSchema as ProtocolUpdateContainerSchema } from '@happier-dev/protocol/updates';
import type {
  EphemeralUpdate,
  MessageAckResponse,
  SessionEndAckResponse,
  SessionBroadcastContainer,
  UpdateBody as ProtocolUpdateBody,
  UpdateContainer as ProtocolUpdateContainer,
  UpdateMetadataAckResponse,
  UpdateStateAckResponse,
} from '@happier-dev/protocol/updates'

/**
 * Usage data type from Claude
 */
export type Usage = z.infer<typeof UsageSchema>

/**
 * Session message content envelopes
 */
export const SessionMessageContentSchema = SessionStoredMessageContentSchema
export type SessionMessageContent = SessionStoredMessageContent

/**
 * Update events
 */
export const UpdateBodySchema: z.ZodMiniType<ProtocolUpdateBody> =
  ProtocolUpdateBodySchema
export type UpdateBody = ProtocolUpdateBody

export const UpdateSchema: z.ZodMiniType<ProtocolUpdateContainer> =
  ProtocolUpdateContainerSchema
export type Update = ProtocolUpdateContainer

export type UpdateMachineBody = Extract<Update['body'], { t: 'update-machine' }>

export const SessionBroadcastSchema = SessionBroadcastContainerSchema
export type SessionBroadcast = SessionBroadcastContainer

export type SocketRpcRequestPayload = ProtocolSocketRpcRequestPayload

export type SocketRpcCallPayload = SocketRpcRequestPayload

export interface SocketRpcCallResponse {
  ok: boolean
  result?: unknown
  error?: string
  errorCode?: string
}

/**
 * Socket events from server to client
 */
export interface ServerToClientEvents {
  [HOSTED_ANALYTICS_CHANGED_EVENT_V1]: (data: ReturnType<typeof HostedAnalyticsChangedV1Schema.parse>) => void
  [SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT]: (data: SessionHumanPresenceSnapshotV1) => void
  update: (data: Update) => void
  session: (data: SessionBroadcast) => void
  'server:restarting': (data: { retryAfterMs?: number }) => void
  [SOCKET_RPC_EVENTS.REQUEST]: (data: SocketRpcRequestPayload, callback: (response: unknown) => void) => void
  [SOCKET_RPC_EVENTS.CONTINUATION]: (data: z.infer<typeof SocketRpcContinuationDeliveryV1Schema>) => void
  [SOCKET_RPC_EVENTS.REGISTERED]: (data: { method: string }) => void
  [SOCKET_RPC_EVENTS.UNREGISTERED]: (data: { method: string }) => void
  [SOCKET_RPC_EVENTS.ERROR]: (data: { type: string, error: string }) => void
  ephemeral: (data: EphemeralUpdate) => void
  auth: (data: { success: boolean, user: string }) => void
  error: (data: { message: string }) => void
}


/**
 * Socket events from client to server
 */
export interface ClientToServerEvents extends Record<typeof SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1, (
    data: SessionFollowObservePendingRequestV1,
    cb: (answer: SessionFollowObservePendingResponseV1) => void,
  ) => void> {
  [SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1]: (
    data: ReturnType<typeof PendingNativeAnswerReadRequestV1Schema.parse>,
    cb: (answer: PendingNativeAnswerReadResultV1) => void,
  ) => void;
  [SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1]: (
    data: ReturnType<typeof PendingNativeAnswerSettleRequestV1Schema.parse>,
    cb: (answer: PendingNativeAnswerSettleResultV1) => void,
  ) => void;
  [HOSTED_ANALYTICS_WATCH_EVENT_V1]: (
    data: ReturnType<typeof HostedAnalyticsWatchV1Schema.parse>,
    cb?: (answer: HostedAnalyticsWatchResultV1) => void,
  ) => void;
  [SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT]: (
    data: SessionHumanPresenceVisibleReplaceV1,
    cb: (answer: SessionHumanPresenceVisibleReplaceResultV1) => void,
  ) => void;
  [DISCUSSION_AGENT_POST_EVENT_V1]: (
    data: DiscussionAgentPublisherPublicationV1,
    cb: (answer: DiscussionAgentPublisherResponseV1) => void,
  ) => void;
  [SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1]: (
    data: SessionMessageReplyMutationV1,
    cb: (answer: SessionMessageReplyMutationResultV1) => void,
  ) => void;
  [SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1]: (
    data: SessionMessageReplySourceTurnReleaseV1,
    cb: (answer: SessionMessageReplySourceTurnReleaseResultV1) => void,
  ) => void;
  'machine-update-metadata': (
    data: import('@happier-dev/protocol/machines/metadataUpdate').MachineUpdateMetadataRequest,
    cb?: (answer: import('@happier-dev/protocol/machines/metadataUpdate').MachineUpdateMetadataResponse) => void,
  ) => void;
  [SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2]: (
    data: import('@happier-dev/protocol').SessionPendingExecutionRunMaterializeNextRequestV2,
    cb?: (answer: import('@happier-dev/protocol').SessionPendingExecutionRunMaterializeNextResponseV2) => void,
  ) => void
  [SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2]: (
    data: import('@happier-dev/protocol').SessionPendingExecutionRunAcceptedRequestV2,
    cb?: (answer: import('@happier-dev/protocol').SessionPendingExecutionRunAcceptedResponseV2) => void,
  ) => void
  [SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2]: (
    data: import('@happier-dev/protocol').SessionPendingExecutionRunBlockRequestV2,
    cb?: (answer: import('@happier-dev/protocol').SessionPendingExecutionRunBlockResponseV2) => void,
  ) => void
  [SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1]: (
    data: SessionPendingAdmissionSettlementRequestV1,
    cb?: (answer: SessionPendingAdmissionSettlementResponseV1) => void
  ) => void
  [ACCEPTED_PENDING_SETTLEMENT_EVENT_V1]: (
    data: AcceptedPendingSettlementRequestV1,
    cb?: (answer: AcceptedPendingSettlementResponseV1) => void
  ) => void
  message: (
    data: { sid: string, message: string | SessionMessageContent, localId?: string | null, sidechainId?: string | null, messageRole?: 'user' | 'agent' | 'event' | 'unknown', echoToSender?: boolean },
    cb?: (answer: MessageAckResponse) => void
  ) => void
  'session-alive': (data: {
    sid: string;
    time: number;
    thinking: boolean;
    mode?: 'local' | 'remote';
    latestTurnStatus?: PrimaryTurnStatusV1;
    latestTurnStatusObservedAt?: number;
  }) => void
  'session-end': (data: { sid: string, time: number }, cb?: (answer: SessionEndAckResponse) => void) => void,
  'pending-materialize-next': (data: { sid: string; pendingVersion?: number; deliveryState?: 'provider'; deliveryTiming?: 'after_runtime_idle'; expectedRuntimeActivityRevision?: number }, cb?: (answer: {
    ok: boolean;
    didMaterialize?: boolean;
    didWrite?: boolean;
    pendingCount?: number;
    pendingBlockedCount?: number;
    pendingVersion?: number;
    deliveryState?: { mode?: string; unresolved?: boolean };
    message?: {
      id?: string | null;
      seq?: number | null;
      localId?: string;
      messageRole?: 'user' | 'agent' | 'event' | 'unknown' | null;
      content?: SessionMessageContent;
      deliveryState?: { mode?: string; unresolved?: boolean };
      createdAt?: number;
      updatedAt?: number;
    };
    error?: string;
    retryAfterMs?: number;
  }) => void) => void,
  'session-turn-mutation': (
    data: SessionTurnMutationV1,
    cb?: (answer: { ok?: boolean; result?: string; status?: string; error?: string; errorCode?: string; code?: string; message?: string }) => void
  ) => void,
  'session-runtime-activity-snapshot': (
    data: SessionRuntimeActivitySnapshotRequest,
    cb?: (answer: SessionRuntimeActivitySnapshotAck) => void
  ) => void,
  'execution-run-updated': (data: {
    sid: string;
    run: ExecutionRunSessionUpdateState;
  } | ExecutionRunMachineActivityV1) => void
  'transcript-stream-segment': (data: {
    sid: string;
    message: {
      localId: string;
      sidechainId?: string | null;
      messageRole?: 'user' | 'agent' | 'event' | 'unknown';
      /** Live-stream tick this full snapshot corresponds to (delta-chaining checkpoint anchor). */
      tick?: number;
      content: string | SessionMessageContent;
      createdAt: number;
      updatedAt: number;
    };
  }) => void
  'transcript-stream-segment-delta': (data: {
    sid: string;
    message: {
      localId: string;
      sidechainId?: string | null;
      messageRole?: 'user' | 'agent' | 'event' | 'unknown';
      /** Per-segment live emission sequence (1-based, includes snapshot emissions). */
      tick: number;
      /** Accumulated text length (UTF-16 code units) BEFORE applying this delta. */
      baseLength: number;
      content: string | SessionMessageContent;
      createdAt: number;
      updatedAt: number;
    };
  }) => void
  'update-metadata': (data: { sid: string, expectedVersion: number, metadata: string }, cb: (answer: UpdateMetadataAckResponse) => void) => void,
  'update-state': (data: {
    sid: string,
    expectedVersion: number,
    agentState: string | null,
    activitySummaryV1?: {
      pendingPermissionRequestCount: number,
      pendingUserActionRequestCount: number,
      pendingRequestNewestCreatedAt: number | null,
      ownerActivityDelivery?: 'rich_sender' | 'home_required',
      newUserActionRequiredOccurrences?: ReadonlyArray<{
        requestId: string,
        sourceTurnId: string,
        requestKind: 'permission' | 'user_action',
        occurredAt: number,
      }>,
    },
  }, cb: (answer: UpdateStateAckResponse) => void) => void,
  'update-read-cursor': (data: {
    sid: string,
    lastViewedSessionSeq?: number,
    operation?: 'mark-read' | 'mark-unread',
  }, cb: (answer: {
    result: 'success' | 'forbidden' | 'error',
    lastViewedSessionSeq?: number,
    didChange?: boolean,
    readState?: 'read' | 'unread' | 'empty',
  }) => void) => void,
  'ping': (callback: (response: unknown) => void) => void
  [SOCKET_RPC_EVENTS.REGISTER]: (data: { method: string }) => void
  [SOCKET_RPC_EVENTS.UNREGISTER]: (data: { method: string }) => void
  [SOCKET_RPC_EVENTS.CANCEL]: (data: SocketRpcCancellationPayload) => void
  [SOCKET_RPC_EVENTS.CONTINUATION]: (data: z.infer<typeof SocketRpcContinuationFrameV1Schema>) => void
  [SOCKET_RPC_EVENTS.CALL]: (data: SocketRpcCallPayload, callback: (response: SocketRpcCallResponse) => void) => void
  'usage-event': (data: UsageEventIngestRequest, callback: (answer: unknown) => void) => void
}

/**
 * Session information
 */
type SessionSharedFields = Readonly<{
  /** Home-accepted launch facts carried by the daemon’s protected attach context. */
  sessionCreationOutcome?: SessionCreationOutcome;
  committedLaunchTuple?: import('@/agent/runtime/sessionAttachPayload').CommittedLaunchTuple;
  acceptedTeamCredentialBinding?: import('@happier-dev/protocol/teams/credentials/sessionBindingIntentV1').SessionTeamCredentialBindingIntentV1 | null;
  id: string;
  projectKey?: string | null;
  externalLinkedRuntimeBound?: true;
  currentStorageState?: import('@happier-dev/protocol/sessions/external/operationV1').ExternalSessionStorageStateV1;
  archivedAt?: number | null;
  manager?: import('@happier-dev/protocol').SessionManagerV1;
  origin?: import('@happier-dev/protocol').SessionAwarenessOriginV1;
  workDepth?: number;
  seq: number;
  initialTranscriptAfterSeq?: number;
  metadata: Metadata;
  metadataLayoutVersion?: number;
  ownerMetadata?: import('@happier-dev/protocol').SessionOwnerMetadataV1 | null;
  ownerMetadataEnvelope?: SessionOwnerMetadataEnvelopeV1 | null;
  metadataVersion: number;
  agentState: AgentState | null;
  agentStateVersion: number;
  pendingCount?: number;
  pendingBlockedCount?: number;
  pendingVersion?: number;
  pendingExecutionRunIds?: readonly string[];
  latestTurnStatus?: PrimaryTurnStatusV1 | null;
  latestTurnStatusObservedAt?: number | null;
  runtimeActivityState?: 'active' | 'idle' | 'unknown';
  runtimeActivityActiveCount?: number;
  runtimeActivityObservedAt?: number | null;
  runtimeActivityRevision?: number;
}>;

export type Session =
  | (SessionSharedFields & Readonly<{ encryptionMode: 'plain' }>)
  | (SessionSharedFields & Readonly<{ encryptionMode: 'e2ee'; encryptionKey: Uint8Array; encryptionVariant: 'legacy' | 'dataKey' }>);

/**
 * Exact response facts from the current `POST /v1/sessions` create-or-load
 * transaction. They are attached only to the immediate create result and are
 * intentionally not persisted as ordinary Session state.
 */
export type SessionCreationOutcome = Readonly<{
  disposition: 'created' | 'rejoined';
  organizationPlacement: SessionOrganizationPlacementV1;
}>;

export type OpenedSessionBirth = Readonly<{
  metadata: unknown;
  ownerMetadata: SessionOwnerMetadataV1 | null;
  agentState: unknown;
  crypto: Pick<Extract<Session, { encryptionMode: 'e2ee' }>, 'encryptionKey' | 'encryptionVariant'>;
}>;

export type SessionCreateOrLoadResult = Session & Readonly<{
  launchWitness?: Readonly<{
    accountEncryptionMode: 'plain' | 'e2ee';
    accountEncryptionCurrentness?: import('@happier-dev/protocol/account/encryptionMode').AccountEncryptionCurrentnessResponse;
    ownerReadAuthority?: import('@/agent/runtime/sessionAttachPayload').CommittedLaunchTuple['ownerReadAuthority'];
    rawSession: import('@happier-dev/protocol/sessions/control/contract').V2SessionByIdResponse['session'];
    openedBirth?: OpenedSessionBirth;
  }>;
  machineAccessBindingCommittedFor?: string;
}>;

/**
 * Machine metadata - static information (rarely changes)
 */
export { StoredMachinePublishedMetadataV1Schema as MachineMetadataSchema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

export type MachineMetadata = z.infer<typeof StoredMachinePublishedMetadataV1Schema>

export const MachineRegistrationIdentitySchema = lazyZodSchema(() => z.object({
  installationId: z.string().check(z.trim(), z.minLength(1)),
  installationPublicKey: MachineInstallationPublicKeySchema,
  installationMlDsa65PublicKey: MachineInstallationMlDsa65PublicKeySchema,
  installationXWingPublicKey: z.optional(MachineInstallationXWingPublicKeySchema),
  installationProof: MachineRegistrationProofV1Schema,
  replacesMachineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  replacementReason: mini.optional(MachineReplacementReasonSchema),
  contentPublicKeyFingerprint: mini.optional(ContentPublicKeyFingerprintSchema),
  replacementCandidateAccountId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  installationBinding: mini.optional(MachineInstallationStoredBindingSchema),
}))

export type MachineRegistrationIdentity = Readonly<
  Omit<z.infer<typeof MachineRegistrationIdentitySchema>, 'replacementReason' | 'contentPublicKeyFingerprint'>
  & {
    replacementReason?: MachineReplacementReason
    contentPublicKeyFingerprint?: ContentPublicKeyFingerprint
  }
>

/**
 * Daemon transfer runtime capability state - dynamic listener and direct-transfer metadata
 * published by the daemon into machine state.
 */
export const DaemonTransferListenerStateSchema = MachinePublishedTransferListenerV1Schema;

export type DaemonTransferListenerState = z.infer<typeof DaemonTransferListenerStateSchema>

export const DaemonTransferRuntimeStateSchema = MachinePublishedTransferRuntimeV1Schema;

export type DaemonTransferRuntimeState = z.infer<typeof DaemonTransferRuntimeStateSchema>

/**
 * Daemon state - dynamic runtime information (frequently updated)
 */
export { MachinePublishedDaemonStateV1Schema as DaemonStateSchema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

export type DaemonState = z.infer<typeof MachinePublishedDaemonStateV1Schema>

type MachineCommon = {
  id: string,
  installationId?: string | null,
  /** Home-published ML-DSA-65 key (base64url); a private content pin decides whether to trust it. */
  installationMlDsa65PublicKey?: string,
  /** Home-published recipient key (base64url), named by the same pin. */
  installationXWingPublicKey?: string,
  active?: boolean,
  activeAt?: number | null,
  revokedAt?: number | null,
  replacedByMachineId?: string | null,
  dataEncryptionKey?: string | null,
  keyBasis?: import('@happier-dev/protocol/machines/machineContentKeyTransitionV1').MachineKeyBasisV1,
  access?: import('@happier-dev/protocol/machines/machineAccessV1').AccessibleMachineAccessV1,
  deploymentApp?: import('@happier-dev/protocol/machines/enrollmentV1').DeploymentAppMachineAssociationV1 | null,
  managedMachineRef?: import('@happier-dev/protocol/machines/managed/managedMachineV1').ManagedMachineRefV1,
  metadata: MachineMetadata | null,
  metadataVersion: number,
  daemonState: DaemonState | null,
  daemonStateVersion: number,
  /**
   * Complete content-free projection from the exact authenticated Machine.
   * Missing/malformed/revoked/replaced snapshots are represented as null.
   */
  operationProtocolCapabilities?: MachineOperationProtocolCapabilitiesV1 | null,
  operationProtocolCapabilitiesRevision?: number | null,
}

export type Machine = MachineCommon & (
  | Readonly<{
      encryptionMode: 'plain';
      encryptionKey?: never;
      encryptionVariant?: never;
    }>
  | Readonly<{
      encryptionMode?: 'e2ee';
      encryptionKey: Uint8Array;
      encryptionVariant: 'legacy' | 'dataKey';
      /** Opened only through the recovery history: the key is sealed to a replaced key and moves to the current recipient. */
      historical?: true;
    }>
)

/**
 * Session message from API
 */
export const SessionMessageSchema = lazyZodSchema(() => z.looseObject({
  content: SessionMessageContentSchema,
  createdAt: z.number(),
  id: z.string(),
  localId: z.nullable(z.string()),
  seq: z.number(),
  sidechainId: z.nullable(z.string()),
  updatedAt: z.number()
}))

export type SessionMessage = z.infer<typeof SessionMessageSchema>

/**
 * Message metadata schema
 */
export const MessageMetaSchema = lazyZodSchema(() => z.looseObject({
  sentFrom: mini.optional(SentFromSchema), // Source identifier
  /**
   * High-level origin of the message. This is used to prevent reliability features
   * (ACK, retries, local mirroring) from accidentally turning self-sent CLI writes
   * into inbound "user prompt" events.
   *
   * Forward-compatible: unknown strings are allowed.
   */
  source: z.optional(z.union([z.enum(['cli', 'ui']), z.string()])),
  permissionMode: z.optional(createSessionPermissionModeSchema(z)), // Permission mode for this message
  model: z.optional(z.nullable(z.string())), // Model name for this message (null = reset)
  fallbackModel: z.optional(z.nullable(z.string())), // Fallback model for this message (null = reset)
  customSystemPrompt: z.optional(z.nullable(z.string())), // Custom system prompt for this message (null = reset)
  appendSystemPrompt: z.optional(z.nullable(z.string())), // Append to system prompt for this message (null = reset)
  allowedTools: z.optional(z.nullable(z.array(z.string()))), // Allowed tools for this message (null = reset)
  disallowedTools: z.optional(z.nullable(z.array(z.string()))), // Disallowed tools for this message (null = reset)
  sealedGitIdentityV1: z.catch(z.optional(z.string()), undefined), // The sender's own Git name, sealed to this computer
}))

export type MessageMeta = z.infer<typeof MessageMetaSchema>

/**
 * API response types
 */
export const CreateSessionResponseSchema = lazyZodSchema(() => z.object({
  created: z.optional(z.boolean()),
  launchWitness: z.optional(z.unknown()),
  machineAccessBindingCommittedFor: z.optional(z.string()),
  organizationPlacement: mini.optional(SessionOrganizationPlacementV1Schema),
  session: z.looseObject({
    id: z.string(),
    projectKey: z.optional(z.nullable(z.string())),
    tag: z.string(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    archivedAt: z.optional(z.nullable(z.number())),
    currentStorageState: mini.optional(ExternalSessionStorageStateV1Schema),
    externalLinkedRuntimeBound: mini.optional(mini.literal(true)),
    metadata: z.string(),
    metadataVersion: z.number(),
    agentState: z.nullable(z.string()),
    agentStateVersion: z.number(),
    dataEncryptionKey: z.optional(z.nullable(z.string())),
  }),
}))

export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>

export const UserMessageSchema = lazyZodSchema(() => z.looseObject({
  /** Native transport overwrites authored values; never carried inside Session content. */
  inputAdmissionReceipt: mini.optional(SessionInputAdmissionReceiptV1Schema),
  callerInputConstraints: mini.optional(CallerInputConstraintsV1Schema),
  /** Host transport overwrites authored values before parsing this delivery envelope. */
  actionRequestAttributionV1: mini.optional(ActionRequestAttributionV1Schema),
  /** Home's own fact on a claimed message, set by the transport: refused before, and a person sent it again. */
  sentAgainAfterRefusal: z.optional(z.literal(true)),
  role: z.literal('user'),
  content: z.looseObject({
    type: z.literal('text'),
    text: z.string()
  }),
  /**
   * Server-created timestamp for this message (ms since epoch).
   *
   * This is *not* part of the encrypted message body; it is attached by the transport layer
   * so consumers (CLI backends) can make timestamped precedence decisions (e.g. permissions).
   */
  createdAt: z.optional(z.number()),
  /** Home's exact claim timestamp, retained only for returning a collected report. */
  pendingClaimUpdatedAt: z.optional(z.number()),
  localId: z.optional(z.nullish(z.string())),
  localKey: z.optional(z.string()), // Mobile messages include this
  meta: z.optional(MessageMetaSchema)
}))

export { nativePendingVerifiedPresentWriter, type NativePendingPresentWriter } from '@happier-dev/agent-session-host/runtimeTurnOperations';
// The Home original from this live Pending claim, carried only inside this host.
export const claimedPendingInputOriginal = Symbol('claimedPendingInputOriginal');
// Home's effective delivery for a claimed signed wake, local to this host.
export const quietClaimedFollowReport = Symbol('quietClaimedFollowReport');
export type ClaimedPendingInputOriginal = Readonly<{
  localId: string;
  /** Keep the claim’s cancellation through local staging and prompt intake. */
  admissionSignal?: AbortSignal;
  readOriginal: (socket: unknown) => import('./session/pendingQueueV2Transport').PendingQueueMaterializedMessage | undefined;
}>;

export type UserMessage = z.infer<typeof UserMessageSchema> & NativePendingPresentWriter & Readonly<{
  [claimedPendingInputOriginal]?: ClaimedPendingInputOriginal;
  [quietClaimedFollowReport]?: true;
  /** Home released this original as part of a prospective collection. */
  pendingSessionMessageCollection?: true;
  pendingClaimUpdatedAt?: number;
  pendingTogetherTurnSignal?: AbortSignal;
}>;

export const AgentMessageSchema = lazyZodSchema(() => z.looseObject({
  role: z.literal('agent'),
  content: z.looseObject({
    type: z.literal('output'),
    data: z.any()
  }),
  meta: z.optional(MessageMetaSchema)
}))

export type AgentMessage = z.infer<typeof AgentMessageSchema>

export const MessageContentSchema = lazyZodSchema(() => z.union([UserMessageSchema, AgentMessageSchema]))

export type MessageContent = z.infer<typeof MessageContentSchema>

export type ExternalSessionMetadataV1 = Readonly<Partial<RuntimeDescriptorMetadataCarrier>> & {
  v: 1,
  agentId: string,
  machineId: string,
  remoteSessionId: string,
  source: ExternalSessionsSource,
  linkedAtMs: number,
  lastKnownActivityAtMs?: number,
  followPolicyV1?: {
    v: 1,
    policy: 'attached_only' | 'background_follow',
    updatedAtMs: number,
  },
  externalSessionAttentionV1?: {
    v: 1,
    observedProgressToken?: string,
    viewedProgressToken?: string,
    observedAtMs?: number,
    viewedAtMs?: number,
  },
};

export type ExternalHistoryImportMetadataV1 = {
  v: 1,
  agentId: string,
  remoteSessionId: string,
  importedAtMs: number,
  source: ExternalSessionsSource,
};

export type SessionHandoffMetadataV1 = {
  v: 1,
  sourceMachineId: string,
  targetMachineId: string,
  agentId: string,
  sessionStorageBefore: 'direct' | 'persisted',
  sessionStorageAfter: 'direct' | 'persisted',
  transportStrategy: 'direct_peer' | 'server_routed_stream',
  completedAtMs: number,
  sourceWorkspaceRootPath?: string,
  targetWorkspaceRootPath?: string,
};

/**
 * Producer-declared override rule carried on a boolean model/config option: while that option
 * is effectively on, `optionIds` are not user-controllable and (when `forcedValue` is present)
 * actually run at that value.
 *
 * This is the protocol type itself, not a hand-kept mirror: the rule is authored by an agent
 * plugin and must reach persisted metadata byte-identical, so every threading point on that
 * path shares one shape.
 */
export type SessionOptionOverrideRuleV1 = AgentModelOptionOverrideRule;

export type Metadata = Readonly<Partial<RuntimeDescriptorMetadataCarrier>> & Readonly<SessionIdentityAdditions>
  & SessionCapabilityMetadataV1
  & Partial<Record<SessionNativeVendorResumeIdFieldV1, string>>
  & Pick<NonNullable<SessionOwnerMetadataV1['system']>, 'attestedContext'>
  & Pick<NonNullable<SessionOwnerMetadataV1['workspace']>, 'branch' | 'projectId' | 'workspaceId'>
  & Pick<NonNullable<SessionOwnerMetadataV1['history']>, 'replaySeedV1' | 'moveRecapV1'>
  & Pick<NonNullable<SessionOwnerMetadataV1['runtime']>, 'allowedTools' | 'unlistedTools' | 'workspaceWrites' | 'nativeSandbox' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'agentRuntimeCapabilitiesV1' | 'agentRuntimeFacetsV1' | 'mcpCapabilityNoticeV1' | 'cloudStopAcceptedTurnId' | 'tellLeadWhenQuietAfterMs' | 'sessionMessageCollect'>
  & Pick<NonNullable<SessionOwnerMetadataV1['history']>, 'forkV1'>
  & Pick<SessionSharedMetadataV1, 'projectSourceId'>
  & Pick<SessionOwnerCompatibilityViewV1, 'actionConfirmationsV1' | 'agentPresentation'> & {
  path: string,
  host: string,
  version?: string,
  name?: string,
  os?: string,
  /**
   * Terminal/attach metadata for this Happy session (non-secret).
   * Used by the UI (Session Details) and CLI attach flows.
   */
  terminal?: SessionTerminalMetadata,
  /**
   * Session-scoped profile identity (non-secret).
   * Used for display/debugging across devices; runtime behavior is still driven by env vars at spawn.
   * Null indicates "no profile".
   */
  profileId?: string | null,
  summary?: {
    text: string,
    updatedAt: number
  },
  machineId?: string,
  /** Where other people of the Session seal their Git name to (`sessionGitIdentityV1.ts`). */
  gitIdentityKeyV1?: import('@happier-dev/protocol/scm/gitIdentity').SessionGitIdentityKeyV1,
  sessionGuardStateV1?: import('@happier-dev/protocol/machines/guard/sessionGuardStateV1').SessionGuardStateV1,
  sessionWorkspaceLocationV1?: SessionWorkspaceLocationV1,
  /** Presentation/routing marker; managed filesystem ownership remains daemon-owned. */
  sessionDirectoryV1?: SessionDirectoryV1,
  /** Immutable create-or-rejoin recipe supplied only by the Session creation owner. */
  sessionCreationCorrespondenceV1?: import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1').SessionCreationCorrespondenceV1,
  /** Informational creation origin; never execution authority. */
  placementOrigin?: import('@happier-dev/protocol').MachinePoolSelectionOriginV1,
  /** Shared presentation of the Session's admitted usage-limit wait. */
  usageLimitWaitV1?: import('@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery').SessionSharedUsageLimitWaitV1,
  /** Durable connected-service generation reconciliation state; parsed fail-closed by its owner. */
  connectedServicePendingAuthGroupGenerationsV1?: unknown,
  locallyConsumedUserMessageSeqsV1?: number[],
  claudeTranscriptPath?: string | null, // Claude Code transcript path (hooks)
  claudeLastCheckpointId?: string | null, // Claude SDK file checkpoint UUID (remote)
  claudeLastAssistantUuid?: string | null, // Legacy Claude SDK assistant message UUID metadata (not used for normal resume)
  opencodeBackendMode?: 'server' | 'acp',
  opencodeServerBaseUrl?: string,
  opencodeServerBaseUrlExplicit?: true,
  externalSessionV1?: ExternalSessionMetadataV1,
  externalHistoryImportV1?: ExternalHistoryImportMetadataV1,
  handoffV1?: SessionHandoffMetadataV1,
  auggieAllowIndexing?: boolean, // Auggie indexing enablement (spawn-time)
  tools?: string[],
  slashCommands?: string[],
  slashCommandDetails?: Array<{
    command: string,
    description?: string
  }>,
  acpHistoryImportV1?: {
    v: 1,
    agentId: 'gemini' | 'codex' | 'opencode' | string,
    remoteSessionId: string,
    importedAt: number,
    lastImportedFingerprint?: string
  },
  acpTransportV1?: {
    v: 1,
    agentId: string
  },
  /**
   * ACP session modes (if supported by the provider's ACP agent).
   *
   * Used to expose provider-native "plan/code" style runtime modes to the UI.
   */
  acpSessionModesV1?: {
    v: 1,
    agentId: string,
    updatedAt: number,
    currentModeId: string,
    availableModes: Array<{
      id: string,
      name: string,
      description?: string,
    }>,
  },
  sessionModesV1?: {
    v: 1,
    agentId: string,
    updatedAt: number,
    currentModeId: string,
    availableModes: Array<{
      id: string,
      name: string,
      description?: string,
    }>,
  },
  sessionModesV2?: import('@happier-dev/protocol').SessionOwnerModeCatalogV2,
  sessionUsageLimitRecoveryV1?: SessionUsageLimitRecoveryV1,
  [SESSION_RUNNER_RUNTIME_METADATA_KEY]?: SessionRunnerRuntimeStateV1,
  /**
   * ACP session models (if supported by the provider's ACP agent).
   *
   * Used to expose provider-native model selection to the UI.
   *
   * NOTE: This is an UNSTABLE ACP feature and may be unsupported by some agents.
   */
  acpSessionModelsV1?: SessionOwnerCompatibilityViewV1['acpSessionModelsV1'],
  sessionModelsV1?: SessionOwnerCompatibilityViewV1['sessionModelsV1'],
  /**
   * ACP session configuration options (if supported by the provider's ACP agent).
   *
   * Used to expose provider-native runtime configuration controls to the UI.
   */
  acpConfigOptionsV1?: SessionOwnerCompatibilityViewV1['acpConfigOptionsV1'],
  sessionConfigOptionsV1?: SessionOwnerCompatibilityViewV1['sessionConfigOptionsV1'],
  providerBindingV1?: SessionOwnerCompatibilityViewV1['providerBindingV1'],
  /**
   * Desired ACP session mode override selected by the user (UI/CLI).
   *
   * Distinct from `acpSessionModesV1` (which mirrors agent-reported current state).
   */
  acpSessionModeOverrideV1?: AcpSessionModeOverrideV1,
  sessionModeOverrideV1?: AcpSessionModeOverrideV1,
  /**
   * Desired ACP configuration option overrides selected by the user (UI/CLI).
   *
   * This is a best-effort mechanism to keep ACP "configOptions" selections consistent across devices.
   */
  acpConfigOptionOverridesV1?: AcpConfigOptionOverridesV1,
  sessionConfigOptionOverridesV1?: AcpConfigOptionOverridesV1,
  homeDir: string,
  happyHomeDir: string,
  happyLibDir: string,
  happyToolsDir: string,
  startedFromDaemon?: boolean,
  hostPid?: number,
  hostProcessStartTimeMs?: number,
  sessionLogPath?: string,
  startedBy?: 'daemon' | 'terminal',
  // Lifecycle state management
  lifecycleState?: 'running' | 'archiveRequested' | 'archived' | string,
  lifecycleStateSince?: number,
  /** Cutoff for work owned by a previous Agent process. */
  previousOwnWorkEndedAtMs?: number,
  lifecycleStateReason?: SessionLifecycleStateReason,
  archivedBy?: string,
  archiveReason?: string,
  flavor?: string,
  /**
   * Current permission mode for the session, published by the CLI so the app can seed UI state
   * even when there are no user messages carrying meta.permissionMode yet (e.g. local-only start).
   */
  permissionMode?: PermissionMode,
  approvalReviewerEnabled?: boolean,
  /** Owner-only work metadata; role content never projects into shared metadata. */
  work?: SessionOwnerMetadataV1['work'],
  /** Timestamp (ms) for permissionMode, used for "latest wins" arbitration across devices. */
  permissionModeUpdatedAt?: number,
  sessionRollbackRangesV1?: SessionRollbackRangesV1,
  /**
   * Session-scoped connected-service auth binding selected for this agent.
   *
   * Non-secret; spawn paths use this to rematerialize the correct account/group across
   * forks, resumes, and runtime-auth recovery.
   */
  connectedServices?: ConnectedServiceBindingsV2,
  connectedServicesUpdatedAt?: number,
  multiProviderPoolPinV1?: SessionOwnerCompatibilityViewV1['multiProviderPoolPinV1'],
  /**
   * Desired model override selected by the user (UI/CLI), if supported by the agent.
   *
   * This is session-scoped and should be applied by runners in a capability-driven way
   * (some agents support live model switching; others may require a new session).
   */
  modelOverrideV1?: ModelOverrideV1,
  modelSelectionIntentV1?: SessionModelSelectionIntentV1,
  modelSelectionIntentV2?: SessionOwnerCompatibilityViewV1['modelSelectionIntentV2'],
  sessionAppliedModelV1?: SessionAppliedModelV1,
};

/**
 * Reason class for "cannot steer the in-flight turn right now" (Seam A):
 * - `backend_unsupported`: the runtime/backend never supports in-flight steering.
 * - `unsafe_window`: steering is supported but the current window cannot accept a steer
 *   (Codex steer-context mismatch, Claude screen veto / composer-not-ready, ACP between turns).
 * - `turn_settling`: the turn is ending / in a stale-recovery window (canonical turn inactive).
 * - `user_terminal_draft`: steering is starved by a draft sitting in the terminal composer —
 *   published after the bounded starvation escalation (X1).
 */
export type InFlightSteerUnavailableReason = 'backend_unsupported' | 'unsafe_window' | 'turn_settling' | 'user_terminal_draft';

export type AgentState = {
  waitingSessionPlanOfferV1?: WaitingSessionPlanOfferV1
  activeTurnPermissionV1?: Readonly<{
    turnId: string
    permissionMode: import('@happier-dev/protocol/runtime/permissionIntentV1').AgentPermissionIntentV1
  }>
  /** Home's collection deadline for waiting Pending messages, in epoch milliseconds. */
  collectUntilMs?: number
  workStatus?: import('@happier-dev/protocol/sessions/awareness/projectionV1').SessionRuntimeWorkStatusV1 | null
  heldContextCount?: number
  /** What the Agent says about its work, where its computer has no key to the person's private part. */
  sessionAgentStatusV1?: import('@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1').SessionAgentStatusV1
  currentSessionPresentationV1?: import('@happier-dev/protocol/sessions/presentation/currentSessionPresentationV1').CurrentSessionPresentationStateV1
  controlledByUser?: boolean | null | undefined
  localControl?: {
    attached?: boolean | null | undefined
    topology?: 'exclusive' | 'shared' | null | undefined
    remoteWritable?: boolean | null | undefined
    canAttach?: boolean | null | undefined
    canDetach?: boolean | null | undefined
  } | null | undefined
  capabilities?: {
    askUserQuestionAnswersInPermission?: boolean | null | undefined
    /** The receiver registers the strict lossless 0.2 structured-question RPC. */
    structuredQuestionAnswersV1Supported?: boolean | null | undefined
    inFlightSteer?: boolean | null | undefined
    inFlightSteerSupported?: boolean | null | undefined
    inFlightSteerAvailable?: boolean | null | undefined
    /**
     * Why in-flight steering is currently unavailable (Seam A). Present only when
     * `inFlightSteerAvailable === false`; absence means an older CLI (back-compat by optionality).
     */
    inFlightSteerUnavailableReason?: InFlightSteerUnavailableReason | null | undefined
    /** Timestamp (ms) of the last steerability evaluation — staleness guard for the UI. */
    inFlightSteerStateAt?: number | null | undefined
    /** Whether the provider terminal currently contains an unsent user draft. */
    terminalComposerDraftPresent?: boolean | null | undefined
    /** Whether this runtime can clear its provider terminal composer on explicit user request. */
    terminalComposerClearSupported?: boolean | null | undefined
    /** Whether the attached runtime installed explicit turn cancellation. */
    explicitTurnCancellationSupported?: boolean
    /** Session-scoped goal operations currently registered by the attached runner. */
    sessionGoalSetSupported?: boolean | null | undefined
    sessionGoalClearSupported?: boolean | null | undefined
    pendingInputInterruptAndRunLocalId?: string | null | undefined
    pendingInputInterruptAndRunStateAt?: number | null | undefined
    /** Whether permission-intent updates can be applied to the active provider turn. */
    inFlightConfigApplySupported?: boolean | null | undefined
    localPermissionBridgeInLocalMode?: boolean | null | undefined
  } | null | undefined
      requests?: {
        [id: string]: {
          tool: string,
          promptDescription?: string,
          nativeChoices?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').NativePermissionChoicesV1 | null,
          nativeChoiceAvailability?: readonly import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').NativePermissionChoiceAvailabilityV1[],
        /**
         * Categorizes pending agent requests for UI/notifications.
         *
         * - `permission`: classic tool approval prompts (Bash/Edit/etc)
         * - `user_action`: structured user input prompts (AskUserQuestion/ExitPlanMode/etc)
         */
          kind?: 'permission' | 'user_action' | string,
          arguments: any,
          createdAt: number
          /** Host-resolved MCP identity and current policy for approval presentation. */
          mcpTool?: import('@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1').ResolvedMcpToolIdentityV1
          /** Home-admitted person who requested the MCP App tool occurrence. */
          requesterAccountId?: string
          /** Whose turn asked, for an answer that arrives after that turn's host is gone. */
          actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1
          /** Exact host-stamped parent turn that owns this request. */
          turnId?: string
          /** Occurrence requests outlive incidental retirement of their producing turn. */
          lifetime?: 'turn' | 'occurrence'
          questionV1?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionContextV1
          questionKind?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionKindV1
          currentHandler?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionHandlerV1
          deferred?: true
          /**
           * Optional provider-provided permission suggestions for this request.
           * (e.g. Claude Agent SDK `permission_suggestions`).
           */
          permissionSuggestions?: unknown
          /**
           * Optional response forwarding target for host-owned permission routers.
           * The store treats the kind as provider-neutral routing metadata.
           */
          responseTarget?: { kind: string, [key: string]: unknown }
          /** Optional subagent/run reference carried for later permission routers. */
          subagentRef?: unknown
          /** Optional sidechain identifier carried for later permission routers. */
          sidechainId?: string,
          toolCallId?: string
          /** Optional request source identifier for host-side correlation. */
          source?: string
          /** The plugin whose Agent asked; an equivalent retry matches only the same owner. */
          owner?: import('@/agent/permissions/permissionRequestOwner').PermissionRequestOwner
          /**
           * Timestamp (ms) when a push notification was sent for this permission request.
           * Used to avoid duplicate notifications across restarts/resumes.
           */
          replacedRequestCreatedAt?: number
          revisesPlanRequestId?: string
          pushNotifiedAt?: number
          /**
           * Private, outstanding-only first-answer-wins permission claim.
           * The request store validates and clears this before terminal state
           * is projected; callers must treat it as opaque.
           */
          permissionResponseClaimV1?: unknown
          /** Shared source facts captured when this request was first published. */
          happierFollowRuleEvidenceV1?: unknown
        }
      }
      completedRequests?: {
        [id: string]: {
        tool: string,
        nativeChoices?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').NativePermissionChoicesV1 | null,
        nativeChoiceAvailability?: readonly import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').NativePermissionChoiceAvailabilityV1[],
        kind?: 'permission' | 'user_action' | string,
        arguments: any,
        createdAt: number,
        completedAt: number,
        revisesPlanRequestId?: string,
        /** The Agent's own option the person chose. */
        nativeChoice?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').NativePermissionChoiceAnswerV1,
        turnId?: string,
        answeringClientCategory?: import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionPermissionAnsweringClientCategoryV1,
        questionV1?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionContextV1,
        questionKind?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionKindV1,
        currentHandler?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionHandlerV1,
        answeredBy?: import('@happier-dev/protocol/sessions/permissions/v1').SessionQuestionHandlerV1,
        structuredAnswersV1?: import('@happier-dev/protocol/tools/structuredQuestionAnswersV1').StructuredQuestionAnswersV1,
        answerConsentOutcome?: import('@happier-dev/protocol/sessions/permissions/questionV1').SessionAnswerConsentOutcomeV1,
        answerDetails?: import('@happier-dev/protocol/tools/structuredQuestionAnswersV1').StructuredQuestionAnswerDetailsV1,
        status: 'canceled' | 'denied' | 'approved',
      reason?: string,
        /** Why a helper's open question closed without an answer. */
        canceledCause?: 'run_ended' | 'run_turn_stopped',
      mode?: PermissionMode,
        decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort',
        allowedTools?: string[]
        /** The Mode revision at which the person granted a grouped native tool choice. */
        nativeSessionGrantModeVersion?: number | null
        allowTools?: string[] // legacy alias
        updatedPermissions?: unknown
        responseTarget?: { kind: string, [key: string]: unknown }
        subagentRef?: unknown
        sidechainId?: string,
        toolCallId?: string
        source?: string
        owner?: import('@/agent/permissions/permissionRequestOwner').PermissionRequestOwner
        permissionSuggestions?: unknown
        /**
         * Bounded host-stamped present-user settlement identity. The permission
         * request owner validates this opaque field before permitting a retry
         * to rejoin a completed request.
         */
        permissionDecisionActorV1?: unknown
        /** Strict request-only reviewer decision, retained after the outstanding claim clears. */
        permissionDecisionClaimV1?: import('@happier-dev/protocol').SessionPermissionApprovalReviewerClaimV1
        /** Non-authorizing pointer to the remote settlement row, when present. */
        remoteMediationSettlementId?: string
      }
    }
  }

import type { SessionBroadcast, SocketRpcCallPayload, SocketRpcCallResponse, SocketRpcRequestPayload, Update } from '../types';
import { SCM_DIFF_SUMMARY_RESULT_UPDATED_EVENT, type ScmDiffSummaryMachineResultUpdateSchema } from '@happier-dev/protocol/scm/diffSummaryResult';
import type { z } from 'zod/mini';
import { SOCKET_RPC_EVENTS, type SocketRpcCancellationPayload } from '@happier-dev/protocol/rpc/socketTransport';
import type { SocketRpcContinuationDeliveryV1Schema, SocketRpcContinuationFrameV1Schema } from '@happier-dev/protocol/socketRpc';
import type { ExecutionRunMachineActivityV1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { MACHINE_AUTOMATIC_RESTART_EVENT_V1, type MachineAutomaticRestartReportV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, type MachinePoolPressureChangeV1, type MachinePoolPressureReplyV1, type MachinePoolPressureWatchV1 } from '@happier-dev/protocol/machines/pools/v1';
import type { ManagedActivityPresenceV1 } from '@happier-dev/protocol/machines/managed/activityDecisionV1';
import { TEAM_CREDENTIAL_EXTERNAL_PROVIDER_OPERATION_RETIRE_EVENT_V1 } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';
import type { TeamCredentialExternalProviderOperationRetireV1, TeamCredentialExternalProviderOperationRetireResponseV1 } from '@happier-dev/protocol/teams';
import { EXTERNAL_SESSION_OPERATION_SOCKET_EVENT_V1 } from '@happier-dev/protocol/sessions/external/operationActionsV1';
import { EXTERNAL_SESSION_SOURCE_UNAVAILABLE_OCCURRENCE_EVENT_V1 } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import { USAGE_SOURCES_INVALIDATION_EVENT_V1, type UsageSourcesInvalidationV1 } from '@happier-dev/protocol/usage/usageSources';
import { LOCAL_SERVICE_TEMPORARY_PREVIEW_STOPPED_EVENT_V1, type LocalServiceTemporaryPreviewStoppedV1 } from '@happier-dev/protocol/local/services/public/v1';
import { EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';
import { MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1, MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1 } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { SESSION_SERVER_START_INGRESS_EVENT_V1 } from '@happier-dev/protocol/sessions/creation/sessionServerStartV1';
import { ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1 } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, type MachineRuntimeFactsPublicationRequestV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SESSION_PENDING_REQUESTER_BOOTSTRAP_EVENT_V1,
  type SessionPendingRequesterBootstrapRequestV1, type SessionPendingRequesterBootstrapResponseV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2 } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import type { SessionPendingMachineAdmissionRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import type { SessionPendingExecutionRunEnqueueByMachineRequestV2, SessionPendingExecutionRunEnqueueByMachineResponseV2, ExternalSessionTranscriptInvalidationV1, ExternalSessionSourceUnavailableOccurrenceV1, ActionOperationRevisionEphemeralV1, ExternalSessionOperationSocketCommandV1, ExternalSessionOperationSocketResponseV1, ExternalSessionStatusDemandDaemonMessageV1, MachineLiveStreamWireEnvelopeV1, MachineUpdateMetadataRequest, MachineUpdateMetadataResponse, MachineSessionTerminalCaptureRequestV1, MachineSessionTerminalCaptureResponseV1, MachineSessionTerminalFinalizeRequestV1, MachineSessionTerminalFinalizeResponseV1, MachineUpdateOperationProtocolCapabilitiesResponseV1, SessionPendingEnqueueByMachineResponseV1, SessionServerStartIngressRequestV1, SessionServerStartIngressResponseV1, PeerTcpTunnelRelayEnvelope } from '@happier-dev/protocol';
import { MACHINE_LIVE_STREAM_SOCKET_EVENT } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT } from '@happier-dev/protocol/machines/peer/mediation/tunnel/relay';
import type { MachineUpdateStateRequest, MachineUpdateStateResponse } from '@happier-dev/protocol/machines/metadataUpdate';
import { SESSION_PENDING_RESET_START_RELEASE_EVENT_V1, SESSION_PENDING_TIMED_RESET_STARTS_READ_EVENT_V1, type TimedPendingResetStartsReadRequestV1, type TimedPendingResetStartsReadResponseV1, type PendingResetStartReleaseRequestV1, type PendingResetStartReleaseResponseV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { PendingActivationRequestedEphemeralV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1, type SessionMessageReplyMachineMutationV1,
  type SessionMessageReplyMutationResultV1, type SessionMessageReplyPendingHintV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';

import { DISCUSSION_AGENT_POST_EVENT_V1, type DiscussionAgentApprovedReplayPublicationV1, type DiscussionAgentApprovedReplayResponseV1 } from '@happier-dev/protocol/discussions/api';

export interface ServerToDaemonEvents {
  [MACHINE_POOL_PRESSURE_WATCH_EVENT_V1]: (policy: MachinePoolPressureWatchV1, ack: (verdict: MachinePoolPressureReplyV1) => void) => void;
  ephemeral: (data: PendingActivationRequestedEphemeralV1 | SessionMessageReplyPendingHintV1) => void;
  update: (data: Update) => void;
  session: (data: SessionBroadcast) => void;
  [SOCKET_RPC_EVENTS.REQUEST]: (data: SocketRpcRequestPayload, callback: (response: unknown) => void) => void;
  [SOCKET_RPC_EVENTS.CONTINUATION]: (data: z.infer<typeof SocketRpcContinuationDeliveryV1Schema>) => void;
  [SOCKET_RPC_EVENTS.REGISTERED]: (data: { method: string }) => void;
  [SOCKET_RPC_EVENTS.UNREGISTERED]: (data: { method: string }) => void;
  [SOCKET_RPC_EVENTS.ERROR]: (data: { type: string; error: string }) => void;
  [PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT]: (data: PeerTcpTunnelRelayEnvelope) => void;
  [MACHINE_LIVE_STREAM_SOCKET_EVENT]: (data: MachineLiveStreamWireEnvelopeV1) => void;
  [EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1]: (data: ExternalSessionStatusDemandDaemonMessageV1) => void;
  auth: (data: { success: boolean; user: string }) => void;
  error: (data: { message: string }) => void;
}

import { SERVICE_DATABASE_FINDING_SOCKET_EVENT } from '@happier-dev/database-protocol';

export interface DaemonToServerEvents {
  [MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1]: (change: MachinePoolPressureChangeV1) => void;
    [SERVICE_DATABASE_FINDING_SOCKET_EVENT]: (
        request: import('@/daemon/local/services/databaseFindings/serviceDatabaseFindingPublication').ServiceDatabaseFindingPublicationCommand
            | import('@happier-dev/database-protocol').OpenServiceDatabaseFindingPublication,
        ack: (result: import('@happier-dev/database-protocol').ServiceDatabaseFindingPublicationResult
            | { kind: 'opened'; id: string }) => void,
    ) => void;
  [SESSION_PENDING_REQUESTER_BOOTSTRAP_EVENT_V1]: (data: SessionPendingRequesterBootstrapRequestV1,
    cb: (answer: SessionPendingRequesterBootstrapResponseV1) => void) => void;
  [SCM_DIFF_SUMMARY_RESULT_UPDATED_EVENT]: (data: z.infer<typeof ScmDiffSummaryMachineResultUpdateSchema>) => void;
  [DISCUSSION_AGENT_POST_EVENT_V1]: (data: DiscussionAgentApprovedReplayPublicationV1,
    cb: (answer: DiscussionAgentApprovedReplayResponseV1) => void) => void;
  [SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1]: (data: SessionMessageReplyMachineMutationV1,
    cb: (answer: SessionMessageReplyMutationResultV1) => void) => void;
  [SESSION_PENDING_TIMED_RESET_STARTS_READ_EVENT_V1]: (data: TimedPendingResetStartsReadRequestV1, cb: (answer: TimedPendingResetStartsReadResponseV1) => void) => void;
  [SESSION_PENDING_RESET_START_RELEASE_EVENT_V1]: (data: PendingResetStartReleaseRequestV1, cb: (answer: PendingResetStartReleaseResponseV1) => void) => void;
  [TEAM_CREDENTIAL_EXTERNAL_PROVIDER_OPERATION_RETIRE_EVENT_V1]: (
    data: TeamCredentialExternalProviderOperationRetireV1,
    cb: (answer: TeamCredentialExternalProviderOperationRetireResponseV1) => void,
  ) => void;
  'machine-alive': (data: { machineId: string; time: number; workSummaryChanged?: true; managedActivityChanged?: true; managedActivity?: ManagedActivityPresenceV1 }) => void;
  'execution-run-updated': (...args: [data: ExecutionRunMachineActivityV1] | [data: ExecutionRunMachineActivityV1, ack: () => void]) => void;
  'session-end': (data: { sid: string; time: number; exit?: any }) => void;
  [ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1]: (data: ActionOperationRevisionEphemeralV1) => void;
  'external-session-transcript-invalidated': (data: ExternalSessionTranscriptInvalidationV1) => void;
  [USAGE_SOURCES_INVALIDATION_EVENT_V1]: (data: UsageSourcesInvalidationV1) => void;
  [LOCAL_SERVICE_TEMPORARY_PREVIEW_STOPPED_EVENT_V1]: (data: LocalServiceTemporaryPreviewStoppedV1) => void;
  [EXTERNAL_SESSION_SOURCE_UNAVAILABLE_OCCURRENCE_EVENT_V1]: (data: ExternalSessionSourceUnavailableOccurrenceV1) => void;
  [EXTERNAL_SESSION_OPERATION_SOCKET_EVENT_V1]: (
    data: ExternalSessionOperationSocketCommandV1,
    cb: (answer: ExternalSessionOperationSocketResponseV1) => void,
  ) => void;
  [MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1]: (
    data: MachineSessionTerminalCaptureRequestV1,
    cb: (answer: MachineSessionTerminalCaptureResponseV1) => void,
  ) => void;
  [MACHINE_SESSION_TERMINAL_FINALIZE_EVENT_V1]: (
    data: MachineSessionTerminalFinalizeRequestV1,
    cb: (answer: MachineSessionTerminalFinalizeResponseV1) => void,
  ) => void;
  [MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1]: (
    data: MachineRuntimeFactsPublicationRequestV1,
    cb: (answer: MachineUpdateOperationProtocolCapabilitiesResponseV1) => void,
  ) => void;
  [MACHINE_AUTOMATIC_RESTART_EVENT_V1]: (data: MachineAutomaticRestartReportV1, cb: (answer: { ok: boolean }) => void) => void;
  [SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1]: (
    data: SessionPendingMachineAdmissionRequestV1,
    cb: (answer: SessionPendingEnqueueByMachineResponseV1) => void,
  ) => void;
  [SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2]: (
    data: SessionPendingExecutionRunEnqueueByMachineRequestV2,
    cb: (answer: SessionPendingExecutionRunEnqueueByMachineResponseV2) => void,
  ) => void;
  [SESSION_SERVER_START_INGRESS_EVENT_V1]: (
    data: SessionServerStartIngressRequestV1,
    cb: (answer: SessionServerStartIngressResponseV1) => void,
  ) => void;

  'machine-update-metadata': (
    data: MachineUpdateMetadataRequest,
    cb: (answer: MachineUpdateMetadataResponse) => void
  ) => void;

  'machine-update-state': (
    data: MachineUpdateStateRequest,
    cb: (answer: MachineUpdateStateResponse) => void
  ) => void;

  [SOCKET_RPC_EVENTS.REGISTER]: (data: { method: string }) => void;
  [SOCKET_RPC_EVENTS.UNREGISTER]: (data: { method: string }) => void;
  [SOCKET_RPC_EVENTS.CALL]: (
    data: SocketRpcCallPayload,
    callback: (response: SocketRpcCallResponse) => void
  ) => void;
  [SOCKET_RPC_EVENTS.CANCEL]: (data: SocketRpcCancellationPayload) => void;
  [SOCKET_RPC_EVENTS.CONTINUATION]: (data: z.infer<typeof SocketRpcContinuationFrameV1Schema>) => void;
  [PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT]: (data: PeerTcpTunnelRelayEnvelope) => void;
  [MACHINE_LIVE_STREAM_SOCKET_EVENT]: (data: MachineLiveStreamWireEnvelopeV1) => void;
}

import type { ActionId } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

export const ACTION_SPEC_RPC_EXCEPTION_REASONS = Object.freeze([
    'legacy_alias',
    'custom_result_envelope',
    'subscription_transport',
    'custom_context_extraction',
    'custom_executor_construction',
    'internal_only_compat',
    'packet_owned_coordination',
] as const);

export type ActionSpecRpcExceptionReason = (typeof ACTION_SPEC_RPC_EXCEPTION_REASONS)[number];

export type ActionSpecRpcException = Readonly<{
    method: string;
    actionId?: ActionId | string;
    reason: ActionSpecRpcExceptionReason;
    ownerPacket: string;
    rationale: string;
    abiProof?: string;
    retirement?: string;
    permanence?: string;
}>;

const SCM_PULL_REQUEST_PACKET_OWNER = 'SCM pull-request packet chain';
const SCM_REPOSITORY_PACKET_OWNER = 'SCM repository coordination lane';
const SCM_HOSTING_PACKET_OWNER = 'SCM hosting-provider packet chain';
const A12_VOICE_CLEANUP_PACKET_OWNER = 'A.12-voice-cleanup';
const SESSION_RUNTIME_CONTROL_PACKET_OWNER = 'session runtime-control RPC packet';

const SCM_PULL_REQUEST_RETIREMENT =
    'Retire when the first SCM pull-request implementation packet registers this ActionSpec RPC method through the generic registrar.';
const SCM_REPOSITORY_RETIREMENT =
    'Retire when the SCM repository packet exposes this action through the generic registrar.';
const SCM_HOSTING_RETIREMENT =
    'Retire when SCM hosting-provider write flows land and register this ActionSpec RPC method through the generic registrar.';

const A12_VOICE_TARGETED_STATUS_METHODS = Object.freeze([
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS,
    RPC_METHODS.DAEMON_INFERENCE_MODELS_LIST,
    RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS,
] as const);

const A12_VOICE_MODEL_ADMIN_METHODS = Object.freeze([
    RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL,
    RPC_METHODS.DAEMON_INFERENCE_MODELS_LICENSE_ACCEPT,
    RPC_METHODS.DAEMON_INFERENCE_MODELS_REMOVE,
    RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM,
] as const);

const A12_VOICE_TRANSPORT_METHODS = Object.freeze([
    RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_CANCEL,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_ABORT,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_CANCEL,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_FINISH,
    RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL,
] as const);

const A12_VOICE_TARGETED_STATUS_EXCEPTIONS = A12_VOICE_TARGETED_STATUS_METHODS.map((method) => ({
    method,
    reason: 'internal_only_compat',
    ownerPacket: A12_VOICE_CLEANUP_PACKET_OWNER,
    rationale: 'A.12 voice cleanup keeps this as a bounded targeted daemon status/query RPC instead of an ActionSpec-backed user action.',
    permanence: 'Targeted daemon status/query methods remain outside ActionSpec registration unless a future accepted packet defines a stable user action contract.',
} satisfies ActionSpecRpcException));

const A12_VOICE_MODEL_ADMIN_EXCEPTIONS = A12_VOICE_MODEL_ADMIN_METHODS.map((method) => ({
    method,
    reason: 'internal_only_compat',
    ownerPacket: A12_VOICE_CLEANUP_PACKET_OWNER,
    rationale: 'A.12 voice cleanup keeps voice inference model admin as bounded daemon-local RPC with model-pack progress envelopes, not a generic ActionSpec action.',
    retirement: 'Retire only if a future accepted voice/model-management packet defines a stable ActionSpec action with equivalent command-receipt and result-envelope semantics.',
} satisfies ActionSpecRpcException));

const A12_VOICE_TRANSPORT_EXCEPTIONS = A12_VOICE_TRANSPORT_METHODS.map((method) => ({
    method,
    reason: 'internal_only_compat',
    ownerPacket: A12_VOICE_CLEANUP_PACKET_OWNER,
    rationale: 'A.12 voice cleanup keeps TTS/STT request, chunk, finalize, abort, cancel, and transcribe RPC as bounded internal voice inference transport.',
    permanence: 'Voice inference transfer/frame methods remain internal transport unless a future accepted packet defines stable user-facing ActionSpec commands.',
} satisfies ActionSpecRpcException));

export const ACTION_SPEC_RPC_EXCEPTIONS = Object.freeze([
    ...([
        [RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET, 'search.settings.get'],
        [RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET, 'search.settings.set'],
        [RPC_METHODS.DAEMON_MEMORY_STATUS, 'memory.status'],
        [RPC_METHODS.DAEMON_MEMORY_CLEAR_INDEX, 'memory.clear_index'],
    ] as const).map(([method, actionId]) => ({
        method, actionId, reason: 'custom_context_extraction', ownerPacket: 'find-search-prompts-X5-C',
        rationale: 'The daemon-local memory owner receives the Machine from the authenticated RPC target; its request omits the Action machineId, and settings.set receives the settings document directly.',
        permanence: 'Retain the machine-local transport ABI while the canonical Action executor supplies machineId, authority and approval.',
    } satisfies ActionSpecRpcException)),
    {
        method: SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2,
        actionId: 'execution.run.stream.start',
        reason: 'packet_owned_coordination',
        ownerPacket: 'remote-delta4-voice-custody',
        rationale: 'Versioned voice transcript-custody transport must fail closed and is registered by the execution-run host owner.',
        retirement: 'Retire only when ActionSpec can express the exact v2 transcript-custody request without changing its wire ABI.',
    },
    {
        method: SESSION_RPC_METHODS.EXECUTION_RUN_USER_TRANSCRIPT_COMMIT_V1,
        actionId: 'execution.run.stream.start',
        reason: 'packet_owned_coordination',
        ownerPacket: 'remote-delta4-voice-custody',
        rationale: 'Direct voice shortcuts require one exact durable transcript commit before their side effect.',
        retirement: 'Retire only when ActionSpec owns an equivalent exact-localId committed transcript action.',
    },
    ...A12_VOICE_TARGETED_STATUS_EXCEPTIONS,
    ...A12_VOICE_MODEL_ADMIN_EXCEPTIONS,
    ...A12_VOICE_TRANSPORT_EXCEPTIONS,
    {
        method: RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE_LEGACY,
        actionId: 'sessions.external.link.ensure',
        reason: 'custom_result_envelope',
        ownerPacket: 'ESR legacy direct-session link compatibility',
        rationale: 'The canonical link builder writes only the externalSessionV1 metadata envelope, which released direct-session clients cannot recognize, so this compatibility-only alias validates the shipped request shape and returns the released failure envelope before ActionSpec dispatch, Session creation, or any metadata write.',
        abiProof: 'ui-web-v0.2.0@dc5203145 and ui-web-v0.2.2-preview.1775585938.1@4913c1e5 read metadata.directSessionV1 (sessionStorageKind.ts, directSessions/readDirectSessionLink.ts); packages/protocol/src/sessions/external/linkedSessionMetadata.ts#buildLinkedExternalSessionMetadataV1 writes externalSessionV1 and deletes the released key, so a dispatched link would answer ok:true with an unopenable Session.',
        retirement: 'Remove this exception and wire alias when every supported UI/mobile/desktop client and rollback target no longer sends daemon.directSessions.link.ensure.',
    },
    {
        method: RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_LEGACY,
        actionId: 'sessions.external.takeover',
        reason: 'custom_result_envelope',
        ownerPacket: 'ES-2026-07-31.14 A13 legacy takeover compatibility',
        rationale: 'Compatibility-only direct-session takeover validates the shipped request shape, then returns the released failure envelope with invalid_request/upgrade_required before ActionSpec dispatch or domain effects.',
        abiProof: 'Legacy direct-session takeover accepts { machineId, sessionId, forceStop? }; malformed requests return invalid_request, while valid unphased requests return invalid_request/upgrade_required and never map into ExternalSessionTakeoverInputV1.',
        retirement: 'Remove this exception and wire alias when every supported UI/mobile/desktop client and rollback target no longer sends daemon.directSessions.takeover.',
    },
    {
        method: RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST_LEGACY,
        actionId: 'sessions.external.takeover',
        reason: 'legacy_alias',
        ownerPacket: 'ES-2026-07-31.14 A13 legacy takeover compatibility',
        rationale: 'Compatibility-only direct-session takeoverPersist validates the shipped request shape, then returns the released failure envelope with invalid_request/upgrade_required before ActionSpec dispatch or domain effects.',
        abiProof: 'Legacy direct-session takeoverPersist accepts { machineId, sessionId, forceStop? }; malformed requests return invalid_request, while valid unphased requests return invalid_request/upgrade_required and never map into ExternalSessionTakeoverInputV1.',
        retirement: 'Remove this exception and wire alias when every supported UI/mobile/desktop client and rollback target no longer sends daemon.directSessions.takeoverPersist.',
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_LIST,
        actionId: 'scm.pullRequest.list',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_GET,
        actionId: 'scm.pullRequest.get',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES,
        actionId: RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES,
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'The SCM RPC handler supplies the admitted repository, requester and worktree lifecycle.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE,
        actionId: 'scm.pullRequest.openOrReuse',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE,
        actionId: 'scm.pullRequest.openCompose',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_CHECKOUT,
        actionId: 'scm.pullRequest.checkout',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE,
        actionId: 'scm.pullRequest.prepareWorktree',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_PULL_REQUEST_RUN_STACKED,
        actionId: 'scm.pullRequest.runStacked',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_PULL_REQUEST_PACKET_OWNER,
        rationale: 'SCM pull-request RPC implementation is owned by the SCM pull-request packet chain during registrar convergence.',
        retirement: SCM_PULL_REQUEST_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_REPOSITORY_CLONE,
        actionId: 'scm.repository.clone',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_REPOSITORY_PACKET_OWNER,
        rationale: 'SCM repository RPC implementation is owned by the repository packet chain during registrar convergence.',
        retirement: SCM_REPOSITORY_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_REPOSITORY_INIT,
        actionId: 'scm.repository.init',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_REPOSITORY_PACKET_OWNER,
        rationale: 'SCM repository RPC implementation is owned by the repository packet chain during registrar convergence.',
        retirement: SCM_REPOSITORY_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_REPOSITORY_REMOVE_INDEX_LOCK,
        actionId: 'scm.repository.removeIndexLock',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_REPOSITORY_PACKET_OWNER,
        rationale: 'SCM repository RPC implementation is owned by the repository packet chain during registrar convergence.',
        retirement: SCM_REPOSITORY_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_HOSTING_REPOSITORY_DESCRIBE_PUBLISH_TARGETS,
        actionId: 'scm.hostingRepository.describePublishTargets',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_HOSTING_PACKET_OWNER,
        rationale: 'SCM hosting-provider RPC implementation is owned by the SCM hosting-provider packet chain during registrar convergence.',
        retirement: SCM_HOSTING_RETIREMENT,
    },
    {
        method: RPC_METHODS.SCM_HOSTING_REPOSITORY_PUBLISH,
        actionId: 'scm.hostingRepository.publish',
        reason: 'packet_owned_coordination',
        ownerPacket: SCM_HOSTING_PACKET_OWNER,
        rationale: 'SCM hosting-provider RPC implementation is owned by the SCM hosting-provider packet chain during registrar convergence.',
        retirement: SCM_HOSTING_RETIREMENT,
    },
    {
        method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
        actionId: 'session.permission.respond',
        reason: 'custom_context_extraction',
        ownerPacket: SESSION_RUNTIME_CONTROL_PACKET_OWNER,
        rationale: 'The Session permission handler consumes the pending request and the actor stamped by the authenticated relay.',
        abiProof: 'BasePermissionHandler consumes the Session-scoped permission response wire payload.',
        permanence: 'The live permission handler owns request settlement and its Session-scoped transport.',
    },
    {
        method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
        actionId: 'session.user_action.answer',
        reason: 'custom_context_extraction',
        ownerPacket: SESSION_RUNTIME_CONTROL_PACKET_OWNER,
        rationale: 'The Session permission handler applies answers and manager pass-up responses to the live pending request.',
        abiProof: 'BasePermissionHandler consumes the Session-scoped user action answer and pass-up wire payloads.',
        permanence: 'The live permission handler owns request settlement and its Session-scoped transport.',
    },
    {
        method: SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR,
        actionId: 'session.terminalComposer.clear',
        reason: 'custom_result_envelope',
        ownerPacket: SESSION_RUNTIME_CONTROL_PACKET_OWNER,
        rationale: 'Terminal composer clear is served by the explicit session runtime-control RPC handler so unsupported/malformed runtime states preserve the session-control result envelope.',
        abiProof: 'apps/cli/src/rpc/handlers/sessionControls.ts registers session.terminalComposer.clear with SessionTerminalComposerClearRequestV1Schema and SessionTerminalComposerClearResultV1Schema.',
        retirement: 'Retire only if the session runtime-control handler is replaced by generic ActionSpec RPC dispatch without changing the session-control result envelope.',
    },
] satisfies readonly ActionSpecRpcException[]);

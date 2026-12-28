import type { ActionExecutorContext, ExternalActionTargetV1, PersistedBackendTargetRefV2 } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import type { ResolveSessionTransportContextResult } from '@/session/services/resolveSessionTransportContext';
import { readSessionLegacyMetadata } from './cliActionDeps/sessionStateReaders';
import { fetchSessionById, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { resolveSessionStoredContentEncryptionMode, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { confirmSessionAgentStartSelectionV1, readSessionAgentStartSelectionResponseV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import type { ExecutionRunAppliedParentSelection } from '../../agent/runtime/bridges/executionRun/runtime/openInputs';
import type { AgentStartRunCallerBinding } from './resolveCliAgentStartContextV1';
import type { CliSessionActionTransport } from '../transport/cliActionTransport';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { SessionOwnerWorkspaceV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataPresentationSchemasV1';

type SessionMetadataReaderInput = Parameters<typeof readSessionLegacyMetadata>[0];

/** Account and plugin hosts have no bound Session; their labels are not selectors. */
export function readCliActionBoundSessionId(value: string): string | null {
  const sessionId = value.trim();
  return sessionId && sessionId !== 'cli-global' && sessionId !== 'plugin-global' ? sessionId : null;
}

/** The bound process's live snapshot, then its cached/fetched stored metadata. */
export function createCliBoundSessionMetadataReader(params: SessionMetadataReaderInput & Readonly<{
  token: string;
  sessionId: string;
  credentials?: StoredCredentials;
  getCurrentSessionMetadata?: () => Readonly<Record<string, unknown>> | null;
  resolveTransportForSession: (sessionId: string, signal?: AbortSignal) => Promise<Extract<ResolveSessionTransportContextResult, { ok: true }> | Readonly<{ ok: false }>>;
}>): (signal?: AbortSignal) => Promise<Record<string, unknown> | null> {
  const sessionId = readCliActionBoundSessionId(params.sessionId);
  if (!sessionId) return async () => null;
  // A layout-1 shared record is not the process's owner metadata snapshot.
  // Opening it requires the authenticated Account mode from transport resolution.
  let currentSessionMetadata = readSessionLegacyMetadata(params);
  return async (signal) => {
    if (params.getCurrentSessionMetadata) return params.getCurrentSessionMetadata();
    if (currentSessionMetadata) return currentSessionMetadata;
    try {
      if (params.credentials) {
        const transport = await params.resolveTransportForSession(sessionId, signal);
        if (!transport.ok || transport.sessionId !== sessionId || transport.rawSession.id !== sessionId) return null;
        currentSessionMetadata = tryDecryptSessionOwnerMetadataView({ credentials: params.credentials,
          accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: transport.rawSession });
        return currentSessionMetadata;
      }
      const rawSession = await fetchSessionById({ reason: 'requester-binding', token: params.token, sessionId, ...(signal ? { signal } : {}) });
      // A Session bearer cannot open Account-private owner metadata.
      if (!rawSession || rawSession.id !== sessionId) return null;
      const mode = resolveSessionStoredContentEncryptionMode(rawSession, false, null);
      if (mode === 'e2ee' && params.mode !== 'e2ee') return null;
      currentSessionMetadata = mode === 'plain'
        ? readSessionLegacyMetadata({ mode, ctx: null, rawSession })
        : params.mode === 'e2ee' && params.ctx ? readSessionLegacyMetadata({ mode, ctx: params.ctx, rawSession }) : null;
      return currentSessionMetadata;
    } catch {
      currentSessionMetadata = null;
      return null;
    }
  };
}

/** What a Session running on this computer reported here at its start. Its stored record may open only on its person's devices. */
export type ReadHostedSessionMetadata = (sessionId: string) => Readonly<Record<string, unknown>> | undefined;

type CallerSessionFacts = Readonly<{
  metadata: Readonly<Record<string, unknown>> | null;
  workDepth: unknown;
  botPausedAt?: number | null;
  backendTarget: PersistedBackendTargetRefV2 | null | undefined;
  machineId: string | null;
  directory: string | null;
  readAppliedChildSelection?: () => Promise<ExecutionRunAppliedParentSelection>;
  /** The background Run whose Agent called, read from that Session's host; null when the host no longer holds it. */
  readCallingRun?: () => Promise<AgentStartRunCallerBinding | null>;
}>;

export function projectCliRawSessionCallerFacts(
  rawSession: RawSessionRecord,
  metadata: Readonly<Record<string, unknown>>,
): Pick<CallerSessionFacts, 'metadata' | 'workDepth' | 'botPausedAt' | 'machineId' | 'directory'> {
  const readString = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
  const machineId = readString(rawSession.machineId) ?? readString(metadata.machineId);
  const candidatePath = readString(metadata.path) ?? readString(rawSession.path) ?? '';
  return {
    metadata,
    workDepth: rawSession.workDepth,
    botPausedAt: rawSession.botPausedAt,
    machineId,
    directory: machineId ? resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath }).machinePath || null
      : candidatePath || null,
  };
}

/** What a Session, or the background Run it hosts, runs on now, asked of that Session's own host. */
export async function readSessionAgentStartSelection(input: Readonly<{
  transport: Extract<ResolveSessionTransportContextResult, { ok: true }>;
  turnId: string;
  runId?: string;
  callSessionRpcForTransport: CliSessionActionTransport['callSessionRpcForTransport'];
  signal?: AbortSignal;
}>) {
  const { transport, turnId, runId } = input;
  try {
    const response = await input.callSessionRpcForTransport(transport,
      SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1, { turnId, ...(runId ? { runId } : {}) }, input.signal, null);
    input.signal?.throwIfAborted();
    return readSessionAgentStartSelectionResponseV1(response, { sessionId: transport.sessionId, turnId });
  } catch { input.signal?.throwIfAborted(); return null; }
}

/** Resolves Session caller facts, including the approved Session selector for Artifact publication. */
export async function resolveCliActionCallerSession(params: Readonly<{
  context: ActionExecutorContext;
  credentials?: StoredCredentials;
  boundSessionId?: string;
  reviewedWorkspaceSessionId?: string;
  readBoundSession?: () => Promise<CallerSessionFacts | null>;
  readHostedSessionMetadata?: ReadHostedSessionMetadata;
  callSessionRpcForTransport?: CliSessionActionTransport['callSessionRpcForTransport'];
  resolveTransportForSession: (sessionId: string, signal?: AbortSignal) => Promise<Extract<ResolveSessionTransportContextResult, { ok: true }> | Readonly<{ ok: false }>>;
}>): Promise<(CallerSessionFacts & Readonly<{ sessionId: string }>) | null> {
  const callerSessionId = params.context.actionCaller?.kind === 'session'
    ? params.context.actionCaller.sessionId : params.context.defaultSessionId;
  const sessionId = typeof callerSessionId === 'string' ? callerSessionId.trim() : '';
  if (!sessionId || (params.context.actionCaller?.kind === 'session'
    && params.context.defaultSessionId !== sessionId)) return null;
  const isBoundSession = sessionId === params.boundSessionId;
  if (isBoundSession && params.readBoundSession) {
    const session = await params.readBoundSession();
    if (!session) return null;
    return { sessionId, ...session, directory: session.machineId ? resolveSessionWorkspaceRootForMachine({
      metadata: session.metadata, machineId: session.machineId, candidatePath: session.directory ?? '',
    }).machinePath || null : session.directory };
  }
  // A host may select a workspace through an approved publication from its own Session.
  const usesReviewedWorkspace = params.context.actionCaller?.kind === 'host'
    && sessionId === params.reviewedWorkspaceSessionId;
  if (params.context.actionCaller?.kind !== 'session' && !isBoundSession && !usesReviewedWorkspace) return null;
  if (!params.credentials) return null;
  const transport = await params.resolveTransportForSession(sessionId, params.context.signal);
  const hosted = params.readHostedSessionMetadata?.(sessionId);
  const rawSession = transport.ok ? transport.rawSession : hosted ? await fetchSessionById({ reason: 'session-action',
    token: params.credentials.token, sessionId, ...(params.context.signal ? { signal: params.context.signal } : {}) }) : null;
  if (!rawSession || rawSession.id !== sessionId || transport.ok && transport.sessionId !== sessionId) return null;
  if (usesReviewedWorkspace && rawSession.effectiveAccess?.level !== 'owner') return null;
  const metadata = (transport.ok ? tryDecryptSessionOwnerMetadataView({ credentials: params.credentials,
    accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession }) : null) ?? hosted;
  if (!metadata) return null;
  const { resolveBackendTargetFromSessionMetadata } = await import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata');
  const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
  const source = params.context.sessionInputSource;
  const turnId = source && typeof source === 'object' && 'sourceTurnId' in source
    && typeof source.sourceTurnId === 'string' ? source.sourceTurnId : undefined;
  const readSelectionResponse = async (runId?: string) => {
    params.context.signal?.throwIfAborted();
    return turnId && transport.ok && params.callSessionRpcForTransport ? await readSessionAgentStartSelection({ transport, turnId, runId,
      callSessionRpcForTransport: params.callSessionRpcForTransport, signal: params.context.signal }) : null;
  };
  const readAppliedChildSelection = async (): Promise<ExecutionRunAppliedParentSelection> =>
    confirmSessionAgentStartSelectionV1(backendTarget ? (await readSelectionResponse())?.selection : null,
      backendTarget ? buildBackendTargetKeyV2(backendTarget) : null);
  const caller = params.context.actionCaller;
  const callingRunId = params.context.runtimeRunId;
  const readCallingRun = !isBoundSession && caller?.kind === 'session' && callingRunId
    ? async (): Promise<AgentStartRunCallerBinding | null> => {
      const answer = await readSelectionResponse(callingRunId);
      // The witness of a Run's turn carries the Run's own depth.
      return answer?.runLimits ? { hostSessionId: sessionId, callingRunId, callingRunDepth: caller.starterDepth,
        readAppliedChildSelection: () => answer.selection, limits: answer.runLimits } : null;
    } : undefined;
  return { sessionId, ...projectCliRawSessionCallerFacts(rawSession, metadata),
    backendTarget, ...(!isBoundSession && caller?.kind === 'session' ? { readAppliedChildSelection } : {}),
    ...(readCallingRun ? { readCallingRun } : {}) };
}

/** The caller's workspace is resolved before signing, never from the relay host. */
export async function resolveCliActionCallerWorkflowTarget(params: Parameters<typeof resolveCliActionCallerSession>[0] & Readonly<{
  target?: ExternalActionTargetV1;
}>): Promise<Extract<ExternalActionTargetV1, { kind: 'machine' }> | null> {
  if (params.target && params.target.kind !== 'machine') return null;
  const session = await resolveCliActionCallerSession(params);
  return projectCliSessionWorkflowTarget(session, params.target);
}

export function projectCliSessionWorkflowTarget(
  session: Pick<CallerSessionFacts, 'machineId' | 'directory' | 'metadata'> | null,
  target?: Extract<ExternalActionTargetV1, { kind: 'machine' }>,
): Extract<ExternalActionTargetV1, { kind: 'machine' }> | null {
  if (!session?.machineId || !session.directory
    || target && target.machineId !== session.machineId) return null;
  const workspaceId = SessionOwnerWorkspaceV1Schema.shape.workspaceId.safeParse(session.metadata?.workspaceId);
  return target?.project ? target : { kind: 'machine', machineId: session.machineId,
    project: { machineId: session.machineId, directory: session.directory,
      ...(workspaceId.success && workspaceId.data ? { workspaceRefId: workspaceId.data } : {}) } };
}

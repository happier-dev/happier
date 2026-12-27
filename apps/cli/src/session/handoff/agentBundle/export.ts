import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import type { SessionHandoffAgentBundle } from '../types';
import { readDeclaredVendorHandoffRefusal } from '@happier-dev/agents/session/controls/vendorHandoffPolicy';
import { projectSessionMetadataForAgentHandoff } from '@happier-dev/agents/runtime/surfaces';
import { readProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';

import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import { readConnectedServiceMaterializationIdentityFromMetadata, resolveSessionMaterializationKey } from '@/daemon/connectedServices/materialization/identity';
import { resolveConnectedServicesMaterializationBaseDir } from '@/daemon/connectedServices/materialize/resolveConnectedServicesMaterializationBaseDir';
import type { RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import { resolveRequesterSessionRuntimeDirectories } from '@/daemon/sessionEncryption/requesterSessionRuntimeDirectories';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { listSessionHandoffAgentBundleSourceFilePaths, type SessionHandoffArtifactWriter } from './file';
import { projectSessionHandoffExportFailure } from './exportFailure';
import { resolveSessionHandoffGuestHome } from './guestHome';
import { isSessionHandoffGuest, readSessionHandoffGuestRefusal, SESSION_HANDOFF_GUEST_HOME_MISSING } from './import';
import { writeMemberSessionHandoffArtifact } from './memberExport';
import { prepareSessionHandoffMemberRuntime, type MemberSessionHandoffRuntimeDeps } from './memberRuntime';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export type PreparedSessionHandoffAgentBundleExport = () => Promise<Readonly<{
  agentBundle: SessionHandoffAgentBundle;
  targetPath: string;
}>>;

export type PreparedSessionHandoffSourceExport = PreparedSessionHandoffAgentBundleExport | Readonly<{
  targetPath: string;
  writeArtifact: SessionHandoffArtifactWriter;
}>;

/**
 * A requester's Session runs on Agent homes its launch owner placed under that
 * Account's own roots. Its runtime descriptor arrives from the requester's own
 * Session metadata, so the files an export carries must come from those roots,
 * never from the Machine owner's or another Account's storage.
 */
function assertRequesterOwnsBundleSources(params: Readonly<{
  bundle: unknown;
  activeServerDir: string;
  requester: Pick<RequesterWorkAttributionV1, 'accountId'>;
}>): void {
  const roots = resolveRequesterSessionRuntimeDirectories({
    activeServerDir: params.activeServerDir,
    connectedServicesMaterializationBaseDir: resolveConnectedServicesMaterializationBaseDir(configuration.happyHomeDir),
    attribution: params.requester,
  });
  const outside = listSessionHandoffAgentBundleSourceFilePaths(params.bundle).some(filePath =>
    !isCanonicalAbsolutePathInsideRoot(roots.activeServerDir, filePath)
    && !isCanonicalAbsolutePathInsideRoot(roots.connectedServicesMaterializationBaseDir, filePath));
  if (!outside) return;
  throw createActionExecuteFailureError({
    ok: false,
    errorCode: 'handoff_failed',
    error: "The Session's recorded Agent home is not in its requester's own storage on this Machine",
    failureCause: { phase: 'session_handoff.source_export', errorClass: 'Error', errorCode: 'handoff_failed', httpStatus: null },
  });
}

type ExportPreparation = Readonly<{
  metadata: unknown;
  activeServerDir: string;
  /** The requester bound to this Session at admission; absent for the Machine's own Sessions. */
  requester?: Pick<RequesterWorkAttributionV1, 'accountId'>;
}>;

/** What this computer would send for the Session, asked before anything starts. */
export async function readSessionHandoffBundleFormat(
  metadata: Record<string, unknown>,
): Promise<Readonly<{ agentId: string; format: string }> | null> {
  const { eligibility } = await resolveAgentExportEligibility(metadata);
  return eligibility.eligible && eligibility.bundleFormat
    ? { agentId: eligibility.agentId, format: eligibility.bundleFormat } : null;
}

async function resolveAgentExportEligibility(metadata: Record<string, unknown>) {
  const externalSessionLinkAuthority = resolveLinkedExternalSessionAuthorityV1(metadata);
  const linkedSession = externalSessionLinkAuthority.ok && externalSessionLinkAuthority.transcriptStorage === 'direct'
    ? externalSessionLinkAuthority.linkedSession : null;
  const sessionAgentId = linkedSession?.agentId ?? resolveAgentIdFromSessionMetadata(metadata, null);
  const refusal = externalSessionLinkAuthority.ok ? readDeclaredVendorHandoffRefusal(sessionAgentId) : null;
  if (refusal) {
    throw createActionExecuteFailureError({
      ...refusal,
      failureCause: { phase: 'session_handoff.source_export', errorClass: 'Error', errorCode: refusal.errorCode, httpStatus: null },
    });
  }

  const agentMetadata = projectSessionMetadataForAgentHandoff(metadata);
  const sessionProviderSessionId = readProviderSessionIdSessionState(metadata).value;
  return { agentMetadata, eligibility: await getSessionHostBridge().resolveSessionHandoffEligibility({
    metadata: agentMetadata,
    sourceMachineId: metadata.machineId,
    externalSessionLinkAuthority,
    ...(sessionAgentId ? { sessionAgentId } : {}),
    ...(sessionProviderSessionId ? { sessionProviderSessionId } : {}),
  }) };
}

/** Resolve export eligibility before Stop; read the final native snapshot afterwards. */
async function prepareAgentExportRequest(params: ExportPreparation) {
  const metadata = asRecord(params.metadata);
  if (!metadata) {
    throw new Error('Session metadata is unavailable');
  }

  const { agentMetadata, eligibility } = await resolveAgentExportEligibility(metadata);
  if (!eligibility.eligible) {
    throw new Error(`Session is not eligible for handoff: ${eligibility.reasonCode}`);
  }

  const targetPath = readWorkspacePathSpellingV1(metadata.path);
  if (!targetPath) {
    throw new Error('Session path is unavailable for handoff');
  }

  const currentRuntime = await getSessionHostBridge().resolveCurrentExecutionSurfacesForCatalogAgent(
    eligibility.agentId,
  );
  const providerOps = currentRuntime
    && currentRuntime.agentId === eligibility.agentId
    && currentRuntime.backendId === eligibility.backendId
    ? currentRuntime.executionSurfaces.handoff
    : null;
  if (!providerOps) {
    throw new Error(`Unsupported handoff provider: ${eligibility.agentId}`);
  }

  return { targetPath, agentId: eligibility.agentId, providerOps,
    request: { sessionId: eligibility.vendorHandoffId, metadata: agentMetadata } };
}

function prepareHostExport(params: ExportPreparation, prepared: Awaited<ReturnType<typeof prepareAgentExportRequest>>,
  environmentVariables?: Readonly<Record<string, string>>): PreparedSessionHandoffAgentBundleExport {
  return async () => {
    const agentBundle = await prepared.providerOps.exportBundle({ ...prepared.request, directory: params.activeServerDir,
      ...(environmentVariables ? { environmentVariables } : {}) });
    if (!agentBundle.ok) {
      throw createActionExecuteFailureError(projectSessionHandoffExportFailure(agentBundle, !!params.requester));
    }
    if (params.requester) {
      assertRequesterOwnsBundleSources({ bundle: agentBundle.value.bundle, activeServerDir: params.activeServerDir,
        requester: params.requester });
    }
    return {
      agentBundle: agentBundle.value.bundle as SessionHandoffAgentBundle,
      targetPath: prepared.targetPath,
    };
  };
}

export async function prepareSessionHandoffAgentBundleExport(params: ExportPreparation): Promise<PreparedSessionHandoffAgentBundleExport> {
  return prepareHostExport(params, await prepareAgentExportRequest(params));
}

export async function prepareSessionHandoffSourceExport(params: ExportPreparation & Readonly<{
  sessionId: string;
  context?: RpcHandlerContext;
  memberHandoffRuntime?: MemberSessionHandoffRuntimeDeps;
}>): Promise<PreparedSessionHandoffSourceExport> {
  const prepared = await prepareAgentExportRequest(params);
  const { context, memberHandoffRuntime } = params;
  const refusal = await readSessionHandoffGuestRefusal(context, 'exportBundle', prepared.agentId, memberHandoffRuntime?.agentIsolation,
    { metadata: prepared.request.metadata });
  if (refusal) throw createActionExecuteFailureError(refusal);
  const guest = context && isSessionHandoffGuest(context) ? context : undefined;
  const prepareOwnHostExport = async () => {
    const home = guest && await resolveSessionHandoffGuestHome({ context: guest, activeServerDir: params.activeServerDir,
      agentId: prepared.agentId, sessionId: params.sessionId, metadata: params.metadata, create: false });
    if (home === null) throw createActionExecuteFailureError(SESSION_HANDOFF_GUEST_HOME_MISSING);
    return prepareHostExport(params, prepared, home);
  };
  if (!memberHandoffRuntime || !context || (!context.requesterSessionBootstrap && !context.machineAdmission)) {
    return await prepareOwnHostExport();
  }
  const member = await prepareSessionHandoffMemberRuntime(context, memberHandoffRuntime);
  if (!member) return await prepareOwnHostExport();
  const materializationKey = resolveSessionMaterializationKey(
    readConnectedServiceMaterializationIdentityFromMetadata(params.metadata), params.sessionId,
  );
  return {
    targetPath: prepared.targetPath,
    writeArtifact: (filePath, onProgress) => writeMemberSessionHandoffArtifact({
      member, agentId: prepared.agentId, materializationKey, request: prepared.request, filePath, onProgress, signal: context.signal,
    }),
  };
}

export async function exportSessionHandoffAgentBundle(params: Readonly<{
  metadata: unknown;
  activeServerDir: string;
}>): ReturnType<PreparedSessionHandoffAgentBundleExport> {
  return await (await prepareSessionHandoffAgentBundleExport(params))();
}

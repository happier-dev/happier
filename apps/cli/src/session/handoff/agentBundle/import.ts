import { readSessionHandoffImportDiagnostics } from './importDiagnostics';
import type { ClaudeHandoffTargetImportDiagnosticV1 } from '@happier-dev/protocol/sessions/control/handoff/handoffStatus';
import { projectActionFailureCauseV1, readActionErrorCodeV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ImportedSessionHandoffBundle, SessionHandoffAgentBundle } from '../types';
import { projectSessionMetadataForAgentHandoff, type HandoffImportResultV1 } from '@happier-dev/agents/runtime/surfaces';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { readProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { CurrentCatalogAgentExecutionSurfaces } from '@/agent/runtime/bridges/session/sessionBridgeContract';

import { requiresRequesterWorkspaceCapture } from '@/api/machine/machineRpcAuthorization';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { getSessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { applyAgentAuthoredSessionStateUpdatesToMetadata } from '@/agent/runtime/state/agentAuthoredSessionStateUpdates';
import { ExternalSessionsSourceSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

export type SessionHandoffTypedImportFailureCode =
  | 'target_identity_conflict'
  | 'agent_version_unsupported'
  | 'existing_session_state_unavailable'
  | 'existing_session_state_unsupported';

export class SessionHandoffTypedImportError extends Error {
  readonly code: SessionHandoffTypedImportFailureCode;
  readonly diagnostics: readonly ClaudeHandoffTargetImportDiagnosticV1[];
  readonly failureCause: ActionFailureCauseV1;

  constructor(input: Readonly<{
    code: SessionHandoffTypedImportFailureCode;
    message?: string;
    cause?: unknown;
    failureCause?: ActionFailureCauseV1;
    diagnostics?: unknown;
  }>) {
    super(input.message ?? input.code, input.cause === undefined ? undefined : { cause: input.cause });
    this.name = 'SessionHandoffTypedImportError';
    this.code = input.code;
    this.diagnostics = readSessionHandoffImportDiagnostics(input.diagnostics);
    const nativeErrorCode = readActionErrorCodeV1(this.diagnostics[0]);
    this.failureCause = input.failureCause ?? {
      ...projectActionFailureCauseV1({ code: input.code }, 'session_handoff.target_import', { allowUnknownErrorCode: true }),
      ...(nativeErrorCode ? { nativeErrorCode } : {}),
    };
  }
}

export function readSessionHandoffTypedImportFailureCode(
  error: unknown,
): SessionHandoffTypedImportFailureCode | null {
  if (!error || typeof error !== 'object') return null;
  const code = (error as Readonly<{ code?: unknown }>).code;
  return code === 'target_identity_conflict' || code === 'agent_version_unsupported'
    || code === 'existing_session_state_unavailable' || code === 'existing_session_state_unsupported'
    ? code
    : null;
}

export async function importSessionHandoffAgentBundle(params: Readonly<{
  bundle: SessionHandoffAgentBundle;
  targetPath: string;
  sessionStorageMode?: 'direct' | 'persisted';
}>): Promise<ImportedSessionHandoffBundle> {
  const currentRuntime = await getSessionHostBridge()
    .resolveCurrentExecutionSurfacesForCatalogAgent(params.bundle.agentId);
  if (!currentRuntime || currentRuntime.agentId !== params.bundle.agentId) {
    throw new Error(`Unsupported handoff provider: ${params.bundle.agentId}`);
  }
  const providerOps = currentRuntime.executionSurfaces.handoff;
  if (!providerOps) throw new Error(`Unsupported handoff provider: ${params.bundle.agentId}`);
  let imported;
  try {
    imported = await providerOps.importBundle({
      bundle: params.bundle,
      targetDirectory: params.targetPath,
    });
  } catch (error) {
    const code = readSessionHandoffTypedImportFailureCode(error);
    if (code) {
      throw new SessionHandoffTypedImportError({
        code,
        message: error instanceof Error ? error.message : undefined,
        cause: error,
        diagnostics: error instanceof SessionHandoffTypedImportError ? error.diagnostics : undefined,
        failureCause: projectActionFailureCauseV1(error, 'session_handoff.target_import', { allowUnknownErrorCode: true }),
      });
    }
    throw error;
  }
  if (!imported.ok) {
    const typedCode = readSessionHandoffTypedImportFailureCode(imported);
    if (typedCode) {
      throw new SessionHandoffTypedImportError({
        code: typedCode,
        message: imported.message,
        diagnostics: imported.diagnostics,
      });
    }
    throw new Error(imported.message ?? `Session handoff import failed: ${imported.code}`);
  }
  return projectNativeSessionHandoffState({ value: imported.value, currentRuntime, agentId: params.bundle.agentId,
    targetPath: params.targetPath, sessionStorageMode: params.sessionStorageMode });
}

/** Whether this computer can open what the source would send. It says nothing about any Session here. */
export async function readSessionHandoffBundleRefusal(
  bundle: Readonly<{ agentId: string; format: string }>,
): Promise<Readonly<{ errorCode: string; error: string }> | null> {
  const runtime = await getSessionHostBridge().resolveCurrentExecutionSurfacesForCatalogAgent(bundle.agentId);
  const availability = await runtime?.executionSurfaces.handoff?.evaluateAvailability?.({
    operation: 'importBundle', bundleFormat: bundle.format,
  });
  return availability?.available === false
    ? { errorCode: 'handoff_target_agent_version_unsupported',
      error: availability.safeMessage ?? 'The Agent on the other computer can\'t open this conversation' } : null;
}

export const SESSION_HANDOFF_GUEST_UNSUPPORTED = 'handoff_guest_unsupported';

/** A guest works on somebody else's computer, whatever access they have to it. */
export function isSessionHandoffGuest(context: RpcHandlerContext | undefined): boolean {
  const admission = context?.machineAdmission;
  return !!admission && admission.actorAccountId !== admission.custodianAccountId
    || context?.requesterSessionBootstrap?.allowNativeAccountCredentials === false;
}

/** Whether a guest's conversation stays apart from the computer owner's. Each side asks its own Agent. */
export async function readSessionHandoffGuestRefusal(
  context: RpcHandlerContext | undefined,
  operation: 'exportBundle' | 'importBundle',
  agentId: string | undefined,
): Promise<Readonly<{ ok: false; errorCode: string; error: string }> | null> {
  if (!isSessionHandoffGuest(context)) return null;
  const admission = context?.machineAdmission;
  // Only a member import runs as the guest. Any other would write into the computer owner's own Agent folder.
  if (operation === 'importBundle' && !(admission && requiresRequesterWorkspaceCapture(admission))) {
    return { ok: false, errorCode: SESSION_HANDOFF_GUEST_UNSUPPORTED,
      error: 'With full access to somebody else\'s computer, a Session can\'t be moved to it yet. Start a new one there instead.' };
  }
  if (!agentId) return null;
  const runtime = await getSessionHostBridge().resolveCurrentExecutionSurfacesForCatalogAgent(agentId);
  const availability = await runtime?.executionSurfaces.handoff?.evaluateAvailability?.({ operation, guest: true });
  // Without a Session an Agent may also answer that it lacks one; only its word about guests counts here.
  return availability?.available === false && availability.reasonCode === 'guest_unsupported'
    ? { ok: false, errorCode: SESSION_HANDOFF_GUEST_UNSUPPORTED,
      error: availability.safeMessage ?? 'This Agent\'s Sessions can only be moved from and to your own computer' } : null;
}

/** The member import returns the Agent's native result; the host projects it once, as here. */
export async function projectImportedSessionHandoffState(params: Readonly<{
  value: HandoffImportResultV1;
  agentId: string;
  targetPath: string;
  sessionStorageMode?: 'direct' | 'persisted';
}>): Promise<ImportedSessionHandoffBundle> {
  const currentRuntime = await getSessionHostBridge().resolveCurrentExecutionSurfacesForCatalogAgent(params.agentId);
  if (!currentRuntime || currentRuntime.agentId !== params.agentId) {
    throw new Error(`Unsupported handoff provider: ${params.agentId}`);
  }
  return projectNativeSessionHandoffState({ ...params, currentRuntime });
}

function projectNativeSessionHandoffState(params: Readonly<{
  value: HandoffImportResultV1;
  currentRuntime: CurrentCatalogAgentExecutionSurfaces;
  agentId: string;
  targetPath: string;
  sessionStorageMode?: 'direct' | 'persisted';
}>): ImportedSessionHandoffBundle {
  const source = ExternalSessionsSourceSchema.parse(params.value.source);
  const metadataPatch = applyAgentAuthoredSessionStateUpdatesToMetadata(
    {},
    params.value.launch.sessionStateUpdates ?? [],
    'handoff.launch.sessionStateUpdates',
  );
  const runtimeDescriptorV1 = readRuntimeDescriptorV1FromMetadata(metadataPatch) ?? undefined;
  if (runtimeDescriptorV1 && runtimeDescriptorV1.agentId !== params.agentId) {
    throw new SessionHandoffTypedImportError({
      code: 'target_identity_conflict',
      message: 'Imported runtime descriptor Agent identity does not match the handoff bundle',
    });
  }

  return {
    remoteSessionId: params.value.providerSessionId,
    directSource: source,
    ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    resume: {
      // The source Agent may report its original machine-local cwd. Target
      // custody owns the already-validated handoff path.
      directory: params.targetPath,
      agent: params.agentId as ImportedSessionHandoffBundle['resume']['agent'],
      agentTarget: params.currentRuntime.agentTarget,
      resume: params.value.providerSessionId,
      ...(params.value.launch.environmentVariables
        ? { environmentVariables: { ...params.value.launch.environmentVariables } }
        : {}),
      transcriptStorage: params.sessionStorageMode === 'persisted' ? 'persisted' : 'direct',
      approvedNewDirectoryCreation: true,
    },
  };
}

/** Read-only native acquisition; the same current Agent seam owns preflight, preparation and launch revalidation. */
export async function resolveExistingSessionHandoffState(params: Readonly<{
  metadata: Record<string, unknown>;
  targetPath: string;
  sessionStorageMode?: 'direct' | 'persisted';
  environmentVariables?: Readonly<Record<string, string>>;
}>): Promise<ImportedSessionHandoffBundle> {
  const agentMetadata = projectSessionMetadataForAgentHandoff(params.metadata);
  const bridge = getSessionHostBridge();
  const eligibility = await bridge.resolveSessionHandoffEligibility({
    metadata: agentMetadata, sourceMachineId: params.metadata.machineId,
    externalSessionLinkAuthority: resolveLinkedExternalSessionAuthorityV1(params.metadata),
    sessionAgentId: resolveAgentIdFromSessionMetadata(params.metadata),
    sessionProviderSessionId: readProviderSessionIdSessionState(params.metadata).value,
  });
  if (!eligibility.eligible) throw new SessionHandoffTypedImportError({ code: 'existing_session_state_unsupported', message: eligibility.reasonCode });
  const currentRuntime = await bridge.resolveCurrentExecutionSurfacesForCatalogAgent(eligibility.agentId);
  const resolveExistingState = currentRuntime?.backendId === eligibility.backendId
    ? currentRuntime.executionSurfaces.handoff?.resolveExistingState : undefined;
  if (!currentRuntime || !resolveExistingState) throw new SessionHandoffTypedImportError({ code: 'existing_session_state_unsupported' });
  const result = await resolveExistingState({ sessionId: eligibility.vendorHandoffId, metadata: agentMetadata,
    targetDirectory: params.targetPath, ...(params.environmentVariables ? { environmentVariables: params.environmentVariables } : {}) });
  if (!result.ok) {
    const code = readSessionHandoffTypedImportFailureCode(result);
    if (code) throw new SessionHandoffTypedImportError({ code, message: result.message });
    throw new Error(result.message ?? `Existing session state verification failed: ${result.code}`);
  }
  if (result.value.providerSessionId !== eligibility.vendorHandoffId) throw new SessionHandoffTypedImportError({ code: 'target_identity_conflict' });
  return projectNativeSessionHandoffState({ value: result.value, currentRuntime, agentId: eligibility.agentId,
    targetPath: params.targetPath, sessionStorageMode: params.sessionStorageMode });
}

import type { ProjectComputeAgentGuidanceInputV1 } from '@happier-dev/protocol/workspaces/projectAgentGuidanceV1';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkerDestinationV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountServerWorkspaceWorkerPreferenceClient } from '@/api/workspaces/workspaceWorkerPreferences';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { readProjectManifest } from '@/workspaces/projectSetup/projectManifestFile';
import { recordObservedWorkspaceWorkerPreferencesEnabled } from '@/mcp/server/projectComputeToolExposure';

function formatDestinationLabel(destination: WorkerDestinationV1 | undefined): string | undefined {
  if (!destination) return undefined;
  return destination.kind === 'machine'
    ? destination.machineId
    : `pool ${destination.poolId} (${destination.selection})`;
}

type ComputeWorkerPreferences = ProjectComputeAgentGuidanceInputV1['workerPreferences'];

/** Read the one workspace selected by the caller's authority. */
export async function readProjectComputeWorkerPreferences(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  workspace: Readonly<{ serverId: string; refId: string }>;
  operationContext?: SavedSecretOperationContextV1;
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  signal?: AbortSignal;
}>): Promise<ComputeWorkerPreferences | null> {
  const { credentials, workspace, ...authority } = input;
  const client = await createAccountServerWorkspaceWorkerPreferenceClient({
    ...authority,
    token: credentials.token,
    credentials,
    encryptionModeUsage: 'identity',
    context: { surface: 'agent' },
    actionId: 'projects.worker.preferences.get',
    resolveRequestHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }),
  });
  const response = await client?.get({ workspace });
  if (response?.status !== 'ready') return null;
  const { enabled, allowAdHoc, destination, unavailable } = response.preference;
  const destinationLabel = formatDestinationLabel(destination);
  return { enabled, allowAdHoc, ...(destinationLabel ? { destinationLabel } : {}), unavailable };
}

/**
 * Best-effort checkout compute-guidance fact collector for coding sessions.
 *
 * Reuses the already-resolved `workspaceRef` (or known `workspaceId`) when
 * available, reads local `.happier/project.json` portable script declarations,
 * and opportunistically reads saved worker preferences under a bounded timeout
 * reusing the canonical session HTTP budget without ever blocking or failing
 * session startup.
 */
export async function resolveSessionProjectComputeGuidance(params: Readonly<{
  directory?: string | null;
  serverId: string;
  machineId: string;
  workspaceRef?: WorkspaceRefV1 | null;
  workspaceId?: string | null;
  credentials?: StoredCredentials;
  operationContext?: SavedSecretOperationContextV1;
  readAdmittedWorkerPreferences?: (signal?: AbortSignal) => Promise<Omit<ComputeWorkerPreferences, 'unavailable'> | null>;
  signal?: AbortSignal;
  /** Optional bound override (defaults to canonical `configuration.sessionControlHttpTimeoutMs`). */
  timeoutMs?: number;
}>): Promise<ProjectComputeAgentGuidanceInputV1 | null> {
  if (params.signal?.aborted) return null;
  const directory = typeof params.directory === 'string' ? params.directory.trim() : '';
  const machineWorkspaceRef = params.workspaceRef && !isManagedWorkspaceRefV2(params.workspaceRef)
    ? params.workspaceRef
    : null;
  const workspaceId = machineWorkspaceRef?.id ?? (
    typeof params.workspaceId === 'string' && params.workspaceId.trim().length > 0
      ? params.workspaceId.trim()
      : null
  );
  const workspaceServerId = machineWorkspaceRef?.serverId ?? params.serverId;
  const rootPath = machineWorkspaceRef?.rootPath ?? directory;
  if (!rootPath) return null;

  const timeoutMs = params.timeoutMs ?? configuration.sessionControlHttpTimeoutMs;
  const timeoutSignal = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const requestSignal = params.signal && timeoutSignal
    ? AbortSignal.any([params.signal, timeoutSignal])
    : params.signal ?? timeoutSignal;

  const [manifestResult, preferenceResult] = await Promise.all([
    directory
      ? readProjectManifest({ root: directory }).catch(() => null)
      : Promise.resolve(null),
    workspaceId ? readPreference(workspaceId) : Promise.resolve(null),
  ]);

  if (params.signal?.aborted) return null;

  const portableScripts = manifestResult?.document?.status === 'valid'
    ? Object.entries(manifestResult.document.manifest.scripts ?? {})
        .filter(([, declaration]) => declaration.execution === 'portable')
        .map(([name]) => ({ name }))
    : [];

  if (workspaceId && preferenceResult) {
    recordObservedWorkspaceWorkerPreferencesEnabled(
      { serverId: workspaceServerId, workspaceId },
      preferenceResult.enabled,
    );
  }
  const workerPreferences = preferenceResult ?? { enabled: false, allowAdHoc: false };

  if (portableScripts.length === 0 && !workerPreferences.enabled) {
    return null;
  }

  return {
    workspace: {
      serverId: workspaceServerId,
      ...(workspaceId ? { workspaceId } : {}),
      machineId: machineWorkspaceRef?.machineId ?? params.machineId,
      rootPath,
    },
    portableScripts,
    workerPreferences,
  };

  async function readPreference(workspaceId: string) {
    try {
      if (params.readAdmittedWorkerPreferences) {
        return await raceWithAbort(params.readAdmittedWorkerPreferences(requestSignal), requestSignal);
      }
      if (!params.credentials) return null;
      return await raceWithAbort(readProjectComputeWorkerPreferences({
        credentials: params.credentials,
        serverHttpBaseUrl: params.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
        workspace: { serverId: workspaceServerId, refId: workspaceId },
        operationContext: params.operationContext,
        signal: requestSignal,
      }), requestSignal);
    } catch (error) {
      if (params.readAdmittedWorkerPreferences && !requestSignal?.aborted) throw error;
      return null;
    }
  }
}

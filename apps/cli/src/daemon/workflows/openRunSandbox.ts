import type { ManagedSessionTargetRequest } from '@/machines/managed/acquire';
import type { StoredCredentials } from '@/persistence';
import type { ScmRequesterConnectedAccounts } from '@/scm/accountScope';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { createDaemonManagedMachineActionAdapter } from '../startup/managedMachineActionAdapter';
import type { ProductionDaemonWorkspaceSyncRuntime } from '../startup/createProductionDaemonWorkspaceSyncRuntime';
import type { OpenWorkflowRunSandboxRequest } from './production';

export type RunSandboxRequest = OpenWorkflowRunSandboxRequest & Readonly<{
  requesterAccountId: string;
  requesterCredentials: StoredCredentials;
  requesterAttribution?: RequesterWorkAttributionV1;
  requesterOperationContext?: SavedSecretOperationContextV1;
  invokeProjectFilesSource?: ReturnType<typeof import('./workflowMachineTransport').createWorkflowRunMachineTransport>['invokeProjectFilesSource'];
}>;

export async function openWorkflowRunSandbox(request: RunSandboxRequest, host: Readonly<{
  serverId: string | null | undefined;
  installationId: string | undefined;
  machineId: string | null | undefined;
  custodianAccountId?: string | null;
  resolveRequesterScmAccounts?(signal: AbortSignal): Promise<ScmRequesterConnectedAccounts | null>;
  resolveManagedProjectFilesSync?: () => ProductionDaemonWorkspaceSyncRuntime['prepareManagedProjectFilesSync'] | null;
  signal: AbortSignal;
  adapter: Pick<ReturnType<typeof createDaemonManagedMachineActionAdapter>, 'acquireRunSandbox' | 'openSessionTarget'>;
  holder: ManagedSessionTargetRequest['holder'];
  activeServerDir: string;
  readMachineMetadata: () => unknown;
}>) {
  const { ManagedMachineControllerError } = await import('@/machines/managed/controllerErrors');
  const { serverId, installationId, machineId } = host;
  if (!serverId || !installationId || !machineId) throw new ManagedMachineControllerError('controller_unavailable');
  const lifetime = AbortSignal.any([request.signal, host.signal]);
  const { resolveSessionProjectFiles } = await import('@/session/creation/prepareEnrolledSessionProjectFiles');
  const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
  const directory = { kind: 'path' as const, path: request.project.directory };
  let settled = request.settledProjectFiles;
  const managedId = await host.adapter.acquireRunSandbox({
    runId: request.runId, managedCreationId: request.managedCreationId, requesterToken: request.requesterCredentials.token,
    selection: request.selection, signal: lifetime, readMachineMetadata: host.readMachineMetadata,
    ...(settled ? {} : { prepareProjectFiles: async presetFiles => {
      const projectFiles = request.projectFiles ?? presetFiles;
      if (projectFiles?.kind !== 'git_clone' || projectFiles.source) return;
      const result = await resolveSessionProjectFiles({
        projectFiles, directory, sourceTarget: { serverId, machineId: request.project.machineId },
        invokeReviewedChild: request.invokeProjectFilesSource
          ? child => request.invokeProjectFilesSource!(child, lifetime) : undefined,
        signal: lifetime,
      });
      if (!result.ok) throw createActionExecuteFailureError(result);
      await request.retainProjectFiles(result.projectFiles);
      settled = result.projectFiles;
    } }),
  });
  const target = await host.adapter.openSessionTarget({ managedId, sessionId: request.runId,
    committedRunId: request.runId, requesterAccountId: request.requesterAccountId, lifetime, holder: host.holder });
  const authoredFiles = request.projectFiles ?? target.projectFiles;
  const files = !settled && authoredFiles
    ? await resolveSessionProjectFiles({ projectFiles: authoredFiles, directory, signal: lifetime }) : undefined;
  if (files && !files.ok) throw createActionExecuteFailureError(files);
  const selection = settled ?? files?.projectFiles;
  const requesterScmAccounts = selection?.kind === 'git_clone' && request.requesterAccountId !== host.custodianAccountId
    ? await host.resolveRequesterScmAccounts?.(lifetime) ?? null
    : undefined;
  const runtime = selection?.kind === 'sync' ? host.resolveManagedProjectFilesSync?.() : undefined;
  const { requesterAttribution, requesterOperationContext } = request;
  const { prepareSessionTargetWorkspace } = await import('../spawn/prepareSessionTargetPlacement');
  const { workspace: { targetRoot }, directory: targetDirectory } = await prepareSessionTargetWorkspace({
    target, sessionKey: request.runId, workspace: { hostRoot: request.project.directory, targetRoot: target.home },
    projectFiles: { selection, activeServerDir: host.activeServerDir, requesterScmAccounts,
      ...(runtime ? { prepareSync: async preparation => {
        const { prepareManagedSessionProjectFilesSync } = await import('../startup/prepareManagedSessionProjectFilesSync');
        return prepareManagedSessionProjectFilesSync({ ...preparation, runtime,
          targetManaged: { managedId, controller: { machineId, installationId } },
          requesterAccountId: request.requesterAccountId, credentials: request.requesterCredentials,
          ...(requesterAttribution && requesterOperationContext ? { bootstrap: {
            attribution: requesterAttribution, homeServerIdentityId: serverId,
            savedSecretOperationContext: requesterOperationContext,
          } } : {}),
        });
      } } : {}),
    },
  }, lifetime);
  const { registerManagedWorkspaceTarget, resolveSessionTargetWorkspace } = await import('../sessions/sessionTargetWorkspaces');
  const placement = { requesterAccountId: request.requesterAccountId, workspace: {
    v: 2 as const, kind: 'managed' as const, serverId, workspaceId: request.runId, managedId,
    controller: { machineId, installationId }, rootPath: targetRoot,
  } };
  registerManagedWorkspaceTarget({ ...placement, target });
  const source = resolveSessionTargetWorkspace(placement);
  if (!source) throw new ManagedMachineControllerError('workspace_unavailable');
  return { managedId, rootPath: targetRoot, directory: targetDirectory, source };
}

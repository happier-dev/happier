import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isResolvedSessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { GitHubAppCloneSelectionV1 } from '@happier-dev/protocol/identity/githubApps';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import type { ManagedSessionTargetRequest } from '@/machines/managed/acquire';
import type { StoredCredentials } from '@/persistence';
import { runWithAdmittedScmRequesterCredentials, type ScmRequesterConnectedAccounts, type ScmRequesterOperationSelection } from '@/scm/accountScope';
import type { ScmBackendRegistry } from '@/scm/registry';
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
  resolveRequesterScmAccounts?(signal: AbortSignal): Promise<ScmRequesterConnectedAccounts
    & Readonly<{ prepareOperationSelection?: ScmRequesterOperationSelection }> | null>;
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
      if (!projectFiles || isResolvedSessionProjectFilesV1(projectFiles)) return;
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
  // The saved App opens only for the person this Run works for, as Home decides it for their own Account.
  const acquireGitHubAppCloneToken = async (app: GitHubAppCloneSelectionV1, signal: AbortSignal) => {
    if (selection?.kind !== 'git_clone') throw new ManagedMachineControllerError('source_unavailable');
    const { acquireGitHubAppCloneToken, admitRunRepositoryOpen } = await import('@/providers/broker/githubAppCloneCredential');
    const project = OpenProjectInputV1Schema.parse({ serverId, machineId,
      source: { kind: 'repository', selector: { ...selection.source, protocol: 'https' } },
      materialization: { kind: 'clone', destinationParentPath: target.home, destinationDirectoryName: 'repository',
        initialCheckout: { branch: selection.branch }, authentication: 'connected_account', gitHubApp: app } });
    const admitted = await admitRunRepositoryOpen({ credentials: request.requesterCredentials,
      requesterAccountId: request.requesterAccountId, runId: request.runId, serverIdentityId: serverId, project, signal });
    if (!admitted.ok) throw createActionExecuteFailureError(admitted);
    try {
      return await acquireGitHubAppCloneToken({ selection: app, admittedAction: { authorization: admitted.authorization, input: project }, signal });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
      throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.message });
    }
  };
  const prepareWorkspace = (accountRegistry?: ScmBackendRegistry) => prepareSessionTargetWorkspace({
    target, sessionKey: request.runId, workspace: { hostRoot: request.project.directory, targetRoot: target.home },
    projectFiles: { selection, activeServerDir: host.activeServerDir, requesterAccountId: request.requesterAccountId, acquireGitHubAppCloneToken,
      // A chosen account is already bound for this clone, by the same owner that binds it for a Project.
      ...(accountRegistry ? { resolveScmRegistry: async () => accountRegistry } : { requesterScmAccounts }),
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
  const gitAccount = selection?.kind === 'git_clone' ? selection.gitAccount : undefined;
  const prepareSelectedAccountWorkspace = async (account: NonNullable<typeof gitAccount>, providerId: string) => {
    const { withRepositoryAccountSelection } = await import('@/scm/withRepositoryAccountSelection');
    const prepare = () => withRepositoryAccountSelection({ providerId, account, operationId: request.runId, signal: lifetime }, prepareWorkspace);
    const prepared = requesterScmAccounts === undefined ? await prepare()
      : await runWithAdmittedScmRequesterCredentials(requesterScmAccounts, prepare, requesterScmAccounts?.prepareOperationSelection);
    if (!prepared) throw new PluginError({ code: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
      message: 'The selected connected account is unavailable for this repository.', retryable: false });
    return prepared;
  };
  const { workspace: { targetRoot }, directory: targetDirectory } = gitAccount && selection?.kind === 'git_clone'
    ? await prepareSelectedAccountWorkspace(gitAccount, selection.source.provider.id) : await prepareWorkspace();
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

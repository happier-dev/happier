import type { ExternalActionExecutionAuthorizationV1, ExternalActionRequesterHttpProjectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import type { HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createSavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { isProjectSecretRequirement } from '@/settings/secrets/secretReferenceOverlay';
import { createProjectAgentNativeLaunchOwner, type ProjectSetupAnswers } from '@/workspaces/projectSetup/projectAgentNativeLaunch';
import type { ScopedProjectLaunchPorts } from '@/workspaces/projectSetup/projectFiniteAction';
import type { ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';

import { projectScopedSessionAccountRows } from '../spawn/readScopedSessionStartProject';

/** What a scoped Session's person brought of their Project in this folder, and this computer's own tools to launch in it. */
export type ScopedSessionProject = Readonly<{
  host: ScopedProjectLaunchPorts;
  project: StartProjectV1;
  requesterIdentity?: HostRequesterExecutionIdentity;
}> & (Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  requester: ExternalActionRequesterHttpProjectionV1;
}> | Readonly<{
  authorization?: never;
  requester?: never;
  accountId: string;
  accountMode: 'plain' | 'e2ee';
}>);

/** The ordinary Project launch for another person's Session: with the rows and secrets they brought, and nothing of this computer's Account. */
export function createScopedSessionProjectLaunchOwner(input: ScopedSessionProject & Readonly<{
  cwd: string;
  sessionId?: string;
  /** This start, which asks its person about setup steps they haven't agreed to. */
  operation?: ProjectSetupOperationContext;
  setupAnswers?: ProjectSetupAnswers;
  /** Whether the Session comes back, or one of its Runs starts, with nobody to ask. */
  nobodyToAsk?(): boolean;
  onlyAgreedSetup?: true;
  allowMissingProjectInputsForAgent?: true;
  signal: AbortSignal;
  /** The variables this start itself sets. They are in the launch environment and win over the Project's secrets. */
  startNames: readonly string[];
  environment: Readonly<Record<string, string>> | undefined;
  assertCurrent(): Promise<void>;
}>) {
  const { host, project, authorization } = input;
  return createProjectAgentNativeLaunchOwner({
    cwd: input.cwd, ingress: { signal: input.signal },
    ...(input.allowMissingProjectInputsForAgent ? { allowMissingProjectInputsForAgent: true } : {}),
    ...(input.operation ? { operation: input.operation } : {}),
    ...(input.setupAnswers ? { setupAnswers: input.setupAnswers } : {}),
    // Only a start that brought its person's sign-in comes from an App that can answer this computer.
    ...(input.onlyAgreedSetup || !authorization?.binding.sealsRequesterSignIn ? { onlyAgreedSetup: true } : {}),
    ...(input.nobodyToAsk ? { nobodyToAsk: input.nobodyToAsk } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    runtime: {
      serverId: host.serverId, machineId: host.machineId, serverHttpBaseUrl: host.serverHttpBaseUrl,
      operationRuntime: host.operationRuntime, workerAdmission: host.workerAdmission, terminalSessions: host.terminalSessions,
      nativeIo: host.nativeIo, environmentIo: host.environmentIo, agentIsolation: host.agentIsolation, successHomeDir: host.successHomeDir,
      platform: host.platform, arch: host.arch, hostEnvironment: host.hostEnvironment,
      isCurrent: async () => { await input.assertCurrent(); return !host.isCurrent || await host.isCurrent(); },
      requesterIdentity: input.requesterIdentity,
      resolveWorkspaceExecutionConfig: async () => null,
      ...(input.authorization ? { accountId: input.requester.accountId, accountAuthorization: projectScopedSessionAccountRows(input) }
        : { accountId: input.accountId, carriedProject: { accountId: input.accountId, accountMode: input.accountMode,
            rows: project.rows, assertCurrent: input.assertCurrent } }),
    },
    async resolveSecretInputs(_references, requirements) {
      const secrets = requirements.filter(isProjectSecretRequirement).flatMap(({ name }) => {
        const value = input.startNames.includes(name) ? input.environment?.[name] : project.secrets?.[name];
        return value ? [{ id: name, name, kind: 'other', encryptedValue: { _isSecretValue: true, value } }] : [];
      });
      return {
        secretEnvironment: { accountSettings: {}, settingsSecretsReadKeys: [], savedSecretMaterializer: createSavedSecretMaterializerV1({
          accountSettings: { secrets }, settingsSecretsReadKeys: [], resources: undefined, resourceCatalogState: undefined }) },
        ...(secrets.length > 0 ? { environmentBindings: { v: 1, bindings: Object.fromEntries(secrets.map(({ id }) => [id, { ref: id }])) } } : {}),
      };
    },
  });
}

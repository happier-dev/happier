import type { RetainedCheckoutTeardownDataV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import type { ProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { resolveProjectSecretReferenceEnvironment } from '@/settings/secrets/secretReferenceOverlay';
import { projectRuntimeAccountRowsInput, readProjectAccountRows, type ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import { readAcceptedProjectSetupForProject } from './projectAcceptedSetup';
import { readProjectEffectiveDefinition } from './projectEffectiveDefinition';
import type { ProjectFiniteActionRuntime } from './projectFiniteAction';
import { resolveProjectRequesterSecretEnvironment, selectProjectRequesterSecretBindings } from './projectSetupRequesterInputs';
import { createProjectSetupTrustClient } from './projectSetupTrust';

/** Only the bound controller opens Account data. The target receives this invocation's selected values. Null: there is no cleanup it could run. */
export async function captureRetainedCheckoutTeardown(input: Readonly<{
  runtime: ProjectFiniteActionRuntime;
  workspace: WorkspaceRefV1;
  sourceRoot: string;
  skipCleanup: boolean;
  signal: AbortSignal;
}>): Promise<RetainedCheckoutTeardownDataV1 | null> {
  const { runtime, workspace, signal } = input;
  const authorization = runtime.accountAuthorization;
  const requester = readRequesterAccountActionContext(authorization);
  if (!authorization || !requester || authorization.binding.machineId !== runtime.machineId
    || authorization.binding.accountId !== runtime.accountId || authorization.binding.serverIdentityId !== workspace.serverId) {
    throw Object.assign(new Error('project_requester_authority_unavailable'), { code: 'project_requester_authority_unavailable' });
  }
  const sent = authorization.requesterAccountProjection?.projectRequestRows;
  if (sent === null) return null;
  if (sent) return await captureSentCheckoutTeardown(input, sent.sent.setups ?? []);
  // Private Account rows are opened on the requester's own controller only.
  const account: ProjectAccountRowsInput = { credentials: requester.credentials, sessionCustody: {
    serverId: workspace.serverId, accountId: runtime.accountId, serverHttpBaseUrl: runtime.serverHttpBaseUrl,
    isCurrent: () => Promise.resolve(!signal.aborted),
  } };
  const rows = await readProjectAccountRows({ ...account, serverId: workspace.serverId, signal,
    selection: { key: { kind: 'workspace-ref', serverId: workspace.serverId, id: workspace.id } } });
  const current = resolveWorkspaceRefById(rows.workspaceRefs, workspace.id, workspace.serverId);
  if (!current || current.rootPath !== workspace.rootPath
    || resolveWorkspaceSyncExecutionMachineIdV1(current) !== resolveWorkspaceSyncExecutionMachineIdV1(workspace)) {
    throw Object.assign(new Error('project_workspace_changed'), { code: 'project_workspace_changed' });
  }
  if (!current.projectKey) return null;
  const project = { serverId: workspace.serverId, projectId: current.projectKey };
  if (input.skipCleanup) return { project, organization: null, acceptedSetup: { kind: 'ready' }, trust: null, selectedEnvironment: {} };
  const organizationRows = await readProjectAccountRows({ ...account, serverId: project.serverId, signal,
    selection: { key: { kind: 'project-organization', serverId: project.serverId, projectKey: project.projectId } } });
  const row = organizationRows.organizations[0];
  const organization = row ? { key: row.key, value: row.value } : null;
  const acceptedSetup = await readAcceptedProjectSetupForProject({ account, project, serverHttpBaseUrl: runtime.serverHttpBaseUrl,
    signal, organization: organization?.value ?? null });
  if (acceptedSetup.kind === 'unavailable') throw Object.assign(new Error(acceptedSetup.code), { code: acceptedSetup.code });
  const trust = await createProjectSetupTrustClient({ authorization, serverHttpBaseUrl: runtime.serverHttpBaseUrl, signal })
    .readCheckoutTeardownTrust(project);
  const { effectiveDefinition } = await readProjectEffectiveDefinition({ root: input.sourceRoot, acceptedSetup,
    account, project, serverHttpBaseUrl: runtime.serverHttpBaseUrl, signal });
  const requirements = effectiveDefinition.effectiveManifest?.environmentVariables ?? [];
  const overlay = selectProjectRequesterSecretBindings(organization?.value.environmentBindings, requirements);
  const material = overlay ? await resolveProjectRequesterSecretEnvironment(runtime, overlay, signal) : undefined;
  const selectedEnvironment = resolveProjectSecretReferenceEnvironment({
    ...(material ?? { accountSettings: {}, settingsSecretsReadKeys: [], savedSecretMaterializer: null }), requirements,
    ...(overlay ? { secretReferenceOverlay: overlay } : {}),
  });
  return { project, organization, acceptedSetup, trust: trust && { reviewedEffectDigest: trust.reviewedEffectDigest }, selectedEnvironment };
}

/** An encrypted person's own device sent the Project's setup and their earlier yes with this removal. */
async function captureSentCheckoutTeardown({ runtime, workspace, sourceRoot, skipCleanup, signal }: Parameters<typeof captureRetainedCheckoutTeardown>[0],
  setups: NonNullable<ProjectRequestRowsV1['setups']>): Promise<RetainedCheckoutTeardownDataV1 | null> {
  if (!workspace.projectKey) return null;
  const project = { serverId: workspace.serverId, projectId: workspace.projectKey };
  if (skipCleanup) return { project, organization: null, acceptedSetup: { kind: 'ready' }, trust: null, selectedEnvironment: {} };
  const { trustedSetup, environmentBindings } = setups.find(({ key }) => key.serverId === project.serverId && key.projectKey === project.projectId)?.value ?? {};
  const account = projectRuntimeAccountRowsInput(runtime);
  const acceptedSetup = await readAcceptedProjectSetupForProject({ account, project, serverHttpBaseUrl: runtime.serverHttpBaseUrl, signal });
  if (acceptedSetup.kind === 'unavailable') throw Object.assign(new Error(acceptedSetup.code), { code: acceptedSetup.code });
  const { effectiveDefinition } = await readProjectEffectiveDefinition({ root: sourceRoot, acceptedSetup,
    account, project, serverHttpBaseUrl: runtime.serverHttpBaseUrl, signal });
  // This computer can't open the person's saved secrets, so a cleanup that needs one doesn't run.
  if (selectProjectRequesterSecretBindings(environmentBindings, effectiveDefinition.effectiveManifest?.environmentVariables ?? [])) return null;
  return { project, organization: null, acceptedSetup, trust: trustedSetup ? { reviewedEffectDigest: trustedSetup } : null, selectedEnvironment: {} };
}

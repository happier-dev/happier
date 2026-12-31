import type { ActionExecuteResult } from '@happier-dev/protocol/actions/executor/types';
import { addProjectExecutionSettingsV1, addProjectSetupConsentsV1, addWorkflowFileConsentV1, hasStartProjectContentV1, openProjectRequestSetupsV1, prepareStartProjectV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1, type PreparedStartProjectV1, type ProjectRequestV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { projectProjectListV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { SavedSecretComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { resolveWorkflowRepositoryConsentV1, WorkflowDefinitionListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createProjectTrustClientForAccount } from '@/sync/api/account/apiProjectTrust';
import { readSavedSecretValuesInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { openWorkspaceExecutionConfigClient, type WorkspaceExecutionConfigAccount } from '@/sync/api/workspaces/workspaceExecutionConfigClient';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type Account = Parameters<typeof createUiProjectAccountRowsClient>[0];
type ReadingAccount = Account & Pick<LazyActionAccountContext, 'workflowArtifacts'>;

const readArtifactOf = (account: ReadingAccount, signal?: AbortSignal) => (artifactId: string) =>
    account.workflowArtifacts.read(artifactId, { signal, prepareRecipientKeys: false });

const readExecutionSettings = (account: WorkspaceExecutionConfigAccount, signal?: AbortSignal): Parameters<typeof addProjectExecutionSettingsV1>[2] => {
    let config: ReturnType<typeof openWorkspaceExecutionConfigClient> | undefined;
    return async folder => {
        const client = await (config ??= openWorkspaceExecutionConfigClient(account, 'identity', signal));
        return 'status' in client ? client : await client.getSettings(folder);
    };
};

/** This device holds the person's keys, so it opens their rows for work on another person's computer. */
export async function readProjectRequestRowsOnDevice(account: ReadingAccount & WorkspaceExecutionConfigAccount, machineId: string,
    request: ProjectRequestV1, signal?: AbortSignal, checkoutIds?: readonly string[]) {
    const selected = selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId, checkoutIds);
    if (checkoutIds) return selected;
    const trust = createProjectTrustClientForAccount(account);
    const rows = await addWorkflowFileConsentV1(request, await addProjectSetupConsentsV1(request.actionId,
        selected, () => trust.list(undefined, signal)),
        async project => (await trust.readWorkflowFiles(project, signal)).digestsByPath);
    const placed = await addProjectExecutionSettingsV1(request, rows, readExecutionSettings(account, signal));
    return await openProjectRequestSetupsV1(request.actionId, placed, readArtifactOf(account, signal), signal);
}

/** Whether the person agreed to these Workflow files of their Project before, and the way to save that they do now. */
export async function openWorkflowFileConsent(account: Account & Parameters<typeof createProjectTrustClientForAccount>[0], workspaceRefId: string,
    files: Readonly<Record<string, string>>, signal?: AbortSignal) {
    const folder = (await createUiProjectAccountRowsClient(account).read(signal)).workspaceRefs.find(({ id }) => id === workspaceRefId);
    if (!folder) return null;
    const { serverId, projectKey } = projectWorkspaceRefV1(folder);
    const trust = createProjectTrustClientForAccount(account);
    const saved = await trust.readWorkflowFiles({ serverId, projectId: projectKey }, signal);
    return { agreed: Object.entries(files).every(([path, digest]) => saved.digestsByPath[path] === digest),
        remember: () => trust.rememberWorkflowFiles(saved, { ...saved.digestsByPath, ...files }, signal) };
}

/** Apply the person's saved reviews to the digests returned by the other computer. */
export async function applyRepositoryWorkflowCatalogConsentOnDevice(account: LazyActionAccountContext, folder: Parameters<typeof projectWorkspaceRefV1>[0],
    result: ActionExecuteResult, signal?: AbortSignal): Promise<ActionExecuteResult> {
    if (!result.ok) return result;
    const catalog = WorkflowDefinitionListResultV1Schema.safeParse(result.result);
    const rows = catalog.data?.repoWorkflows;
    if (!rows?.some(row => row.status === 'available')) return result;
    const { serverId, projectKey } = projectWorkspaceRefV1(folder);
    const saved = await createProjectTrustClientForAccount(account).readWorkflowFiles({ serverId, projectId: projectKey }, signal).catch(() => null);
    if (!saved) return result;
    return { ...result, result: { ...catalog.data, repoWorkflows: rows.map(row => row.status === 'available'
        ? { ...row, consent: resolveWorkflowRepositoryConsentV1(saved.digestsByPath[row.path], row.digest) }
        : row) } };
}

/** The person's own Project in the folder where their Session on another person's computer, or on their own Restricted one, starts. */
export async function readStartProjectOnDevice(account: ReadingAccount & WorkspaceExecutionConfigAccount & Parameters<typeof readSavedSecretValuesInContext>[0],
    { machineId, computer }: Readonly<{ machineId: string; computer: SavedSecretComputerV1 }>, selection: string | QualifiedProjectKeyV1,
    signal?: AbortSignal): Promise<PreparedStartProjectV1> {
    const saved = await createUiProjectAccountRowsClient(account).read(signal);
    const chosen = typeof selection !== 'string' && areServerProfileIdentifiersEquivalent(selection.serverId, account.serverId)
        ? projectProjectListV1({ ...saved, serverId: account.serverId, machineId, normalizeServerId: resolveServerProfileScopeIdForIdentifier })
            .items.find(({ project }) => project.projectKey === selection.projectKey)?.ref
        : undefined;
    const directory = typeof selection === 'string' ? selection : chosen?.rootPath;
    if (directory === undefined) return { project: { rows: { workspaceRefs: [] } }, missingSecrets: [] };
    const rowsForMachine = selectProjectRequestRowsV1(chosen ? { ...saved, workspaceRefs: [chosen] } : saved, machineId);
    const prepared = await prepareStartProjectV1({ rows: await addProjectSetupConsentsV1('session.spawn_new', rowsForMachine,
        () => createProjectTrustClientForAccount(account).list(undefined, signal)), directory, machineId, readArtifact: readArtifactOf(account, signal), signal,
        readSavedSecrets: refs => readSavedSecretValuesInContext(account, refs, computer, signal) });
    const rows = await addProjectExecutionSettingsV1({ actionId: 'localServices.launcher.start', input: {} },
        prepared.project.rows, readExecutionSettings(account, signal)).catch(() => prepared.project.rows);
    signal?.throwIfAborted();
    return { ...prepared, project: { ...prepared.project, rows } };
}

/** A started save finishes even when the screen stops waiting: the folder already exists on that computer. */
export async function saveProjectRequestRowsOnDevice(account: Account, machineId: string, actionId: string, result: ActionExecuteResult) {
    const rows = createUiProjectAccountRowsClient(account);
    return await saveProjectRequestRowsV1(result, { actionId, machineId,
        write: change => rows.mutateSnapshot(change),
        list: async project => { await rows.mutateOrganization({ ...project, mutate: value => ({ ...value, hidden: false }) }); } });
}

/** Whether this folder has setup or variable bindings on the requester's device. */
export async function readStartProjectContentOnDevice(account: Account, machineId: string, directory: string, signal?: AbortSignal) {
    return hasStartProjectContentV1(selectProjectRequestRowsV1(await createUiProjectAccountRowsClient(account).read(signal), machineId),
        machineId, directory);
}

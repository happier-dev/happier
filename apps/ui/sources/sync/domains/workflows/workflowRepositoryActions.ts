import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1,
    WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRepositoryDefinitionUpdateResultV1Schema,
    type WorkflowRepositoryDefinitionUpdateRequestV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import { PROJECT_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowDocumentV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { acknowledgeWorkspaceFileWrites } from '@/sync/domains/workspaces/files/workspaceFileAcknowledgements';
import { resolveProjectSetupProject } from '@/sync/ops/actions/projectSetupTrustConsent';
import { workspaceStatFile, workspaceWriteFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { callWorkflowAction, type WorkflowActionOperation } from './callWorkflowAction';
import { WorkflowActionError } from './workflowActionError';

type Address = Readonly<{
    project: WorkflowProjectTargetV1;
    accountLifetime: ServerAccountScopeLifetime;
}> & WorkflowActionOperation;

function machineContext(project: WorkflowProjectTargetV1) {
    return { surface: 'ui' as const,
        externalActionTarget: { kind: 'machine' as const, machineId: project.machineId, project } };
}

export async function listRepositoryWorkflows({ project, ...operation }: Address) {
    return callWorkflowAction({ ...operation, actionId: 'workflow.definition.list',
        input: WorkflowActionInputSchemasV1['workflow.definition.list'].parse({ repositoryOnly: true }),
        context: machineContext(project),
        parseResult: value => {
            const result = WorkflowActionOutputSchemasV1['workflow.definition.list'].parse(value);
            if (result.repoWorkflows === undefined) {
                throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
            }
            return { rows: result.repoWorkflows, truncated: result.repoWorkflowsTruncated === true };
        },
    });
}

export type RepositoryWorkflowRow = Awaited<ReturnType<typeof listRepositoryWorkflows>>['rows'][number];

export async function getRepositoryWorkflow({ project, workflow, ...operation }: Omit<Address, 'accountLifetime'> & Readonly<{
    workflow: string;
    accountLifetime?: ServerAccountScopeLifetime;
}>) {
    return callWorkflowAction({ ...operation, actionId: 'workflow.definition.get',
        input: WorkflowActionInputSchemasV1['workflow.definition.get'].parse({ workflow }),
        context: machineContext(project),
        parseResult: value => {
            const result = WorkflowRepositoryDefinitionGetResultV1Schema.parse(value);
            if (result.workflow !== workflow) {
                throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
            }
            return result;
        },
    });
}

export type RepositoryWorkflowDefinition = Awaited<ReturnType<typeof getRepositoryWorkflow>>;

/** What the file says where it was refused as a Workflow; `null` for every other failure. */
export function readRefusedRepositoryWorkflowYaml(error: unknown): string | null {
    const details = error instanceof WorkflowActionError && error.rawCode === 'invalid_input' ? error.rawDetails : null;
    return details !== null && typeof details === 'object' && 'yaml' in details && typeof details.yaml === 'string' ? details.yaml : null;
}

/** What the file says, whether or not it is a Workflow that can be used. */
export async function readRepositoryWorkflowYaml(address: Parameters<typeof getRepositoryWorkflow>[0]): Promise<string> {
    try {
        return (await getRepositoryWorkflow(address)).yaml;
    } catch (error) {
        const yaml = readRefusedRepositoryWorkflowYaml(error);
        if (yaml === null) throw error;
        return yaml;
    }
}

export async function updateRepositoryWorkflow({ project, workflow, expectedHash, content, ...operation }: Address & Readonly<{
    workflow: string;
    expectedHash: WorkflowRepositoryDefinitionUpdateRequestV1['expectedHash'];
    content: Readonly<{ yaml: string }> | Omit<WorkflowDocumentV1, 'kind' | 'version'>;
}>) {
    const saved = await callWorkflowAction({ ...operation, actionId: 'workflow.definition.update',
        input: WorkflowActionInputSchemasV1['workflow.definition.update'].parse({ workflow, expectedHash, ...content }),
        context: machineContext(project),
        parseResult: value => {
            const result = WorkflowRepositoryDefinitionUpdateResultV1Schema.parse(value);
            if (result.workflow !== workflow) {
                throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
            }
            return result;
        },
    });
    if (operation.accountLifetime.isCurrent()) acknowledgeWorkspaceFileWrites({
        ...operation.accountLifetime.scope, machineId: project.machineId, rootPath: project.directory,
    }, [{ path: saved.path, hash: saved.digest }]);
    return saved;
}

/** Takes back everything the person approved for this checkout's Project: its setup and every version of its Workflow files. */
export async function withdrawRepositoryApprovals({ project, ...operation }: Address) {
    const { scope } = operation.accountLifetime;
    const own = resolveProjectSetupProject(scope, { serverId: scope.serverId, machineId: project.machineId, rootPath: project.directory });
    if (own === null) throw new WorkflowActionError({ message: 'project_unavailable', rawCode: 'project_unavailable' });
    const rows = await callWorkflowAction({ ...operation, actionId: 'projects.trust.list', input: {},
        parseResult: value => PROJECT_ACTION_OUTPUT_SCHEMAS_V1['projects.trust.list'].parse(value).trust });
    const row = rows.find(candidate => candidate.project.projectId === own.projectId
        && areServerProfileIdentifiersEquivalent(candidate.project.serverId, own.serverId));
    // Nothing is approved any more: another device withdrew it first.
    if (row === undefined) return;
    await callWorkflowAction({ ...operation, actionId: 'projects.trust.revoke', confirmed: true,
        input: { project: row.project, ...('value' in row
            ? { expectedRevision: row.revision, expectedEffectDigest: row.value.reviewedEffectDigest } : {}) },
        parseResult: value => {
            const { status } = PROJECT_ACTION_OUTPUT_SCHEMAS_V1['projects.trust.revoke'].parse(value);
            if (status === 'conflict' || status === 'refused') throw new WorkflowActionError({ message: status, rawCode: status });
        } });
}

export async function exportRepositoryWorkflowCopy(params: WorkflowActionOperation & Readonly<{
    definitionId: string; accountLifetime: ServerAccountScopeLifetime;
}>) {
    return callWorkflowAction({ ...params, actionId: 'workflow.definition.export',
        input: WorkflowActionInputSchemasV1['workflow.definition.export'].parse({ definitionId: params.definitionId, format: 'yaml' }),
        parseResult: value => {
            const result = WorkflowActionOutputSchemasV1['workflow.definition.export'].parse(value);
            if (!('definitionId' in result) || result.definitionId !== params.definitionId || !('yaml' in result) || typeof result.yaml !== 'string') {
                throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
            }
            return { yaml: result.yaml, title: result.metadata.title };
        },
    });
}

function filesystemTarget(address: Address) {
    return { machineId: address.project.machineId, rootPath: address.project.directory, serverId: address.accountLifetime.scope.serverId };
}

export async function readRepositoryCopyDestination(address: Address, path: string) {
    return workspaceStatFile(filesystemTarget(address), path, { signal: address.signal, includeContentHash: true });
}

/** Copy is a guarded filesystem write. The independent Library delete remains a separate Action. */
export async function writeRepositoryWorkflowCopy(address: Address, path: string, yaml: string, expectedHash: string | null,
    onApprovalPending?: NonNullable<Parameters<typeof workspaceWriteFile>[4]>['onApprovalPending']) {
    if (!address.accountLifetime.isCurrent()) return null;
    const result = await workspaceWriteFile(filesystemTarget(address), path, yaml, expectedHash,
        { signal: address.signal, accountId: address.accountLifetime.scope.accountId, onApprovalPending });
    return address.accountLifetime.isCurrent() ? result : null;
}

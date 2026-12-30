import type { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import type { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { z } from 'zod/mini';
import { DeploymentBackupRestoreInputV1Schema, DeploymentBackupRestoreResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
    DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1,
    DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateActionInputV1Schema, DeploymentEnvironmentCreateResultV1Schema,
    DeploymentBindingsSetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentDeployActionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { DeploymentBindingsPatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { normalizeStrictJsonValue, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { EnvironmentVariableBindingInputV1 } from '@happier-dev/protocol';
import { readPreviewTemplateNativeDataForHost } from './templates/previewCreate';

type ReadInvocations = (input: Readonly<{ runId: string; cursor?: string }>) => Promise<z.infer<typeof WorkflowInvocationListResultV1Schema>>;

/** The Environments the first Run made, by block, once that Run ended or stopped at a failed step. Only a later push completes their data. */
export async function readPreviewUnfinishedCreationForHost(
    child: Pick<Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>, 'content'>,
    { readInvocations, readCreationState }: Readonly<{ readInvocations: ReadInvocations; readCreationState: (runId: string) => Promise<string> }>,
    hosted?: Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>['environment'],
): Promise<Readonly<Record<string, JsonValue>> | undefined> {
    const runId = child.content.previewCreationRunId;
    if (!runId) return undefined;
    const state = await readCreationState(runId);
    let ended = isTerminalAutomationRunStateV3(state);
    if (!ended && state !== 'interrupted') return undefined;
    const created: Record<string, JsonValue> = {};
    let cursor: string | undefined;
    do {
        const page = await readInvocations({ runId, ...(cursor ? { cursor } : {}) });
        for (const { index, progress: { execution, invocationPath } } of page.invocationDetails ?? []) {
            if (index.runId !== runId || execution?.kind !== 'action') continue;
            if (state === 'interrupted') {
                // A step that may still act would work on the same database as the next push.
                if (WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1.some(lifecycle => lifecycle === index.lifecycle)) return undefined;
                ended ||= index.lifecycle === 'failed';
            }
            if (index.lifecycle === 'completed' && isRecord(execution.output)
                && execution.actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) created[invocationPath.blockId] = execution.output;
            if (hosted && execution.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1
                && (invocationPath.blockId === 'preview-variables' || invocationPath.blockId.startsWith('preview-data-bind-'))) {
                const input = DeploymentBindingsPatchInputV1Schema.safeParse(execution.input);
                if (input.success && input.data.serverId === hosted.serverId && input.data.environmentId === hosted.id)
                    created.hostedBindings = normalizeStrictJsonValue(input.data);
            }
        }
        cursor = page.nextCursor;
    } while (cursor);
    return ended ? created : undefined;
}

/** A later PR event reuses data only after the original preview has satisfied its prerequisites. */
export async function readPreviewCopyReadinessForHost(
    child: Pick<Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>, 'environment' | 'content'>,
    { readInvocations, readCreationDefinition }: Readonly<{
        readInvocations: ReadInvocations;
        readCreationDefinition: (runId: string) => Promise<Pick<WorkflowDefinitionV1, 'blocks'>>;
    }>,
    companionChild?: Pick<Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>, 'environment' | 'content'> | null,
    hosted = false,
): Promise<boolean> {
    const expected = readPreviewTemplateNativeDataForHost(child.content);
    const runId = child.content.previewCreationRunId;
    if (!runId) return !expected.length && !companionChild;
    if (companionChild && (companionChild.environment.previewCompanionOfEnvironmentId !== child.environment.id
        || companionChild.environment.serverId !== child.environment.serverId)) return false;
    let companionRequired = Boolean(companionChild);
    let dataTargetsCreated = false;
    let appDeployAdmitted = false;
    let companionData: readonly Readonly<{ service: string; database: string }>[] = [];
    let companionBindings: readonly EnvironmentVariableBindingInputV1[] = [];
    const connections: z.infer<typeof DeploymentBindingsPatchInputV1Schema>[] = [];
    const restored = new Set<string>();
    const restoreKey = (environmentId: string, runtimeTargetLinkId: string | undefined, service: string, database: string) =>
        JSON.stringify([environmentId, runtimeTargetLinkId, service, database]);
    let cursor: string | undefined;
    do {
        const page = await readInvocations({ runId, ...(cursor ? { cursor } : {}) });
        for (const invocation of page.invocationDetails ?? []) {
            const execution = invocation.progress.execution;
            if (invocation.index.runId !== runId || execution?.kind !== 'action') continue;
            if (execution.actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) {
                const input = DeploymentEnvironmentCreateActionInputV1Schema.safeParse(execution.input);
                if (!input.success || input.data.controllerMachineId === null || input.data.serverId !== child.environment.serverId) continue;
                const output = DeploymentEnvironmentCreateResultV1Schema.safeParse(execution.output);
                const header = child.environment;
                const mainInput = input.data.purpose === 'preview' && input.data.preview
                    && input.data.preview.templateEnvironmentId === header.previewTemplateEnvironmentId
                    && input.data.preview.pullRequestId === header.previewPullRequestId
                    && input.data.preview.runtimeTargetLinkId === header.previewTargetLinkId;
                if (mainInput && invocation.index.lifecycle !== 'completed') return false;
                if (invocation.index.lifecycle !== 'completed' || !output.success || !output.data.ok) continue;
                if (output.data.environmentId === header.id) companionRequired ||= output.data.previewCompanionRequired === true;
                if (mainInput && output.data.environmentId === header.id) dataTargetsCreated ||= Boolean(output.data.previewDataTargets?.length);
                if (companionChild && input.data.previewCompanionOfEnvironmentId === header.id
                    && output.data.environmentId === companionChild.environment.id
                    && output.data.runtimeTargetLinkId === companionChild.environment.runtimeTargetLinkId) {
                    companionData = output.data.previewNativeData ?? [];
                    companionBindings = output.data.previewNativeBindings ?? [];
                }
                continue;
            }
            if (invocation.index.lifecycle === 'completed' && execution.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1) {
                const input = DeploymentBindingsPatchInputV1Schema.safeParse(execution.input);
                const output = DeploymentBindingsSetResultV1Schema.safeParse(execution.output);
                if (input.success && input.data.serverId === child.environment.serverId
                    && input.data.environmentId === child.environment.id && output.success && output.data.ok
                    && output.data.environmentId === child.environment.id) connections.push(input.data);
                continue;
            }
            // The original app action gets a retained execution only when admitted past
            // the data prerequisites. An app failure after admission leaves that data reusable.
            if (execution.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1
                && invocation.progress.invocationPath.blockId === 'preview-deploy') {
                const lifecycle = invocation.index.lifecycle;
                if (lifecycle !== 'completed' && lifecycle !== 'failed' && !(dataTargetsCreated && lifecycle === 'running')) continue;
                const input = DeploymentDeployActionInputV1Schema.safeParse(execution.input);
                if (input.success && input.data.serverId === child.environment.serverId
                    && input.data.environmentId === child.environment.id && !('services' in input.data && input.data.services)
                    && input.data.targetLinkId === child.environment.runtimeTargetLinkId) appDeployAdmitted = true;
                continue;
            }
            if (invocation.index.lifecycle !== 'completed' || execution.actionId !== DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) continue;
            const input = DeploymentBackupRestoreInputV1Schema.safeParse(execution.input);
            const output = DeploymentBackupRestoreResultV1Schema.safeParse(execution.output);
            if (!input.success || input.data.mode !== 'confirm'
                || input.data.source.kind !== 'repository' || !input.data.source.origin
                || input.data.destination?.kind !== 'database' || !output.success
                || output.data.kind !== 'restored' || input.data.serverId !== child.environment.serverId) continue;
            const destination = input.data.destination;
            restored.add(restoreKey(input.data.environmentId, input.data.targetLinkId, destination.service, destination.database));
        }
        const companionSatisfied = !companionRequired || (Boolean(companionChild) && companionData.length > 0 && companionBindings.length > 0
            && connections.some(connection => companionBindings.every(expected =>
                connection.set.some(binding => sameStrictJsonValue(binding, expected)))));
        if (appDeployAdmitted && companionSatisfied) return true;
        if (!dataTargetsCreated && companionSatisfied && (expected.length > 0 || companionData.length > 0)
            && expected.every(target => restored.has(restoreKey(child.environment.id, child.environment.runtimeTargetLinkId, target.service, target.database)))
            && companionData.every(target => restored.has(restoreKey(companionChild!.environment.id,
                companionChild!.environment.runtimeTargetLinkId, target.service, target.database)))) {
            return true;
        }
        cursor = page.nextCursor;
    } while (cursor);
    if (companionRequired && (!companionChild || !companionData.length || !companionBindings.length
        || !connections.some(connection => companionBindings.every(expected =>
            connection.set.some(binding => sameStrictJsonValue(binding, expected)))))) return false;
    if (appDeployAdmitted) return true;
    if (hosted) return false;
    if (dataTargetsCreated) {
        // Both provider-native and Happier-managed selections produce these links at Create.
        // The accepted graph is the original decision to require a managed branch relink.
        const definition = await readCreationDefinition(runId);
        if (definition.blocks.some(block => block.kind === 'action' && block.actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1
            && block.input.role?.kind === 'literal' && block.input.role.value === 'data')) return false;
    }
    return expected.every(target => restored.has(restoreKey(child.environment.id, child.environment.runtimeTargetLinkId, target.service, target.database)))
        && companionData.every(target => restored.has(restoreKey(companionChild!.environment.id,
            companionChild!.environment.runtimeTargetLinkId, target.service, target.database)));
}

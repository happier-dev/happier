import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveDeploymentCreateSourceMethod } from '@happier-dev/deployment-protocol/v1';
import type { DeploymentTargetV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { DeploymentTargetLinkProviderIntentInputV1Schema,
    DeploymentTargetLinkProvisionedResultV1Schema, type DeploymentTargetLinkCreateIntentInputV1, type DeploymentTargetLinkProviderIntentInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTargetCreateInputV1Schema, DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { describeDeploymentTargetGitCreateV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DeploymentApprovalReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';

/** A failed durable checkpoint must still expose the acknowledged resource to the initiating client. */
export class RuntimeTargetCreationCheckpointError extends Error {
    constructor(readonly recovery: DeploymentTargetLinkProviderIntentInputV1, cause: unknown) {
        super('target_link.create_checkpoint_failed', { cause });
    }
}

/**
 * The target declaration owns create capability and its qualified Action identity. `environment` is the Happier
 * Environment the resource joins, as the approval names it; provider placement stays ids-only in the operand.
 */
export function prepareRuntimeTargetCreateForHost(input: DeploymentTargetLinkCreateIntentInputV1, target: DeploymentTargetV1 | null,
    environment?: Readonly<{ id: string; name: string }>) {
    if (target?.role !== 'runtime' || target.actions.create?.kind !== 'plugin') throw createActionExecuteFailureError({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' });
    const action = parseQualifiedPluginActionId(target.actions.create.actionId);
    if (!action) throw createActionExecuteFailureError({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' });
    const parsed = DeploymentTargetCreateInputV1Schema.parse({ ...input.providerCreate, v: 1,
        serverId: input.serverId, environmentId: input.environmentId, expectedRevision: input.expectedRevision, requestKey: input.requestKey });
    const operand = target.sources?.upload && target.gitSource?.create === 'branchHead'
        ? { ...parsed, sourceMethod: resolveDeploymentCreateSourceMethod(parsed) }
        : parsed;
    const platformName = resolvePluginLocalizedStringV2Text(target.title);
    const source = {
        resourceName: operand.resourceName,
        ...(operand.repository ? { repository: operand.repository.repository } : {}),
        ...(operand.productionBranch ? { productionBranch: operand.productionBranch } : {}),
    };
    const summary = describeDeploymentTargetGitCreateV1(target.gitSource, platformName, {
        ...source, ...(operand.sourceMethod ? { sourceMethod: operand.sourceMethod } : {}),
    });
    // The approval reads as the reviewed decision (what gets created, where, from what); provider ids stay in the input.
    const deploymentReview = normalizeStrictJsonValue(DeploymentApprovalReviewV1Schema.parse({ ...(summary ? { summary } : {}),
        platformCreate: { ...(environment ? { environment: { id: environment.id, name: environment.name } } : {}),
            platformName, ...source, ...(summary ? { followsBranch: true } : {}) } }));
    return { children: [{ action, role: 'create', input: normalizeStrictJsonValue(operand) }],
        approvalPreview: { ...(summary ? { summary } : {}), deploymentReview } };
}

/** Native acknowledgment is checkpointed by the existing encrypted operation owner before any follow-up. */
export async function createRuntimeTargetForHost(input: DeploymentTargetLinkCreateIntentInputV1,
    target: DeploymentTargetV1 | null, context: ActionExecutorContext) {
    if (!context.operationOwnerUpdate || !context.hostReviewedChild) return {
        ok: false as const, errorCode: 'source_unavailable', error: 'source_unavailable',
    };
    const [child] = prepareRuntimeTargetCreateForHost(input, target).children;
    const created = await context.hostReviewedChild.invoke(child!);
    if (!created.ok) return created;
    const provider = { ...DeploymentTargetLinkProviderContentV1Schema.parse(created.result), providerResourceOrigin: 'created' as const };
    const { providerCreate: _create, ...intent } = input;
    const recovery = DeploymentTargetLinkProviderIntentInputV1Schema.parse({ ...intent, provider, provisioned: true });
    const retained = DeploymentTargetLinkProvisionedResultV1Schema.parse({ ok: false, error: 'deployment_link_incomplete', recovery });
    try { context.operationOwnerUpdate.update({ outcome: { ok: true, result: normalizeStrictJsonValue(retained) } }); }
    catch (cause) { throw new RuntimeTargetCreationCheckpointError(recovery, cause); }
    return { ok: true as const, recovery };
}

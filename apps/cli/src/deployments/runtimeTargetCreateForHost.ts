import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveDeploymentCreateSourceMethod } from '@happier-dev/deployment-protocol/v1';
import { buildDeploymentTargetDraftInspectInputV1 } from '@happier-dev/deployments';
import type { DeploymentTargetV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { DeploymentTargetLinkCreateIntentInputV1Schema, DeploymentTargetLinkProviderIntentInputV1Schema,
    DeploymentTargetLinkProvisionedResultV1Schema, type DeploymentTargetLinkCreateIntentInputV1, type DeploymentTargetLinkProviderIntentInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTargetCreateInputV1Schema, DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { describeDeploymentTargetGitCreateV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errorPredicate';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DeploymentApprovalReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { normalizeDeploymentTargetLinkOriginV1 } from '@happier-dev/protocol/deployments/targetLinkInput';
import { readProjectSourceRepositoryIdentityV1, type ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { readScmHostingRefForHost } from '@/scm/hostingProviders/resolveRefForHost';

/** A failed durable checkpoint must still expose the acknowledged resource to the initiating client. */
export class RuntimeTargetCreationCheckpointError extends Error {
    constructor(readonly recovery: DeploymentTargetLinkProviderIntentInputV1, cause: unknown) {
        super('target_link.create_checkpoint_failed', { cause });
    }
}

/** Resolve the provider's source evidence and operands before preparing the exact reviewed child. */
export async function resolveRuntimeTargetCreateInputForHost(input: DeploymentTargetLinkCreateIntentInputV1,
    target: DeploymentTargetV1 | null, deps: Pick<Parameters<typeof readScmHostingRefForHost>[0],
        'context' | 'acquireRuntimeRegistryLease' | 'executeSourceReadAction'> & {
        readRepository(): Promise<ProjectSourceRepositorySelectorV1 | undefined>;
    }): Promise<DeploymentTargetLinkCreateIntentInputV1> {
    if (target?.role !== 'runtime' || resolveDeploymentCreateSourceMethod(input.providerCreate) !== 'gitIntegration') return input;
    if (target.gitSource?.guarantee === 'branchHead' && !input.providerCreate.existingResource) {
        const inspect = target.actions.inspect?.kind === 'plugin' ? parseQualifiedPluginActionId(target.actions.inspect.actionId) : null;
        if (!inspect || !deps.executeSourceReadAction) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' });
        }
        const checked = await deps.executeSourceReadAction(inspect, buildDeploymentTargetDraftInspectInputV1({
            ...input.providerCreate, serverId: input.serverId, sourceMethod: 'gitIntegration',
        }, { ...input.providerCreate.credentialPrincipal.purpose, consumer: inspect }), deps.context);
        if (!checked.ok) throw createActionExecuteFailureError(checked);
        return input;
    }
    if (target.targetKind !== 'cloudflare-workers'
        || target.source.kind !== 'plugin' || target.source.contribution.pluginId !== 'happier.deploy.cloudflare'
        || input.providerCreate.repository?.kind !== 'github') return input;
    const { providerEnvironment, repository, productionBranch } = input.providerCreate;
    const selection = providerEnvironment.selection;
    if (selection.kind !== 'script') return input;
    const builds = isRecord(selection.builds) ? selection.builds : {};
    if (typeof builds.repositoryId === 'string' && typeof builds.namespaceId === 'string') return input;
    const selector = await deps.readRepository();
    if (!selector || !productionBranch || !sameScmHostingRepositoryIdentity(repository, readProjectSourceRepositoryIdentityV1(selector))) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'scm_ref_resolution_mismatch', error: 'scm_ref_resolution_mismatch' });
    }
    const ref = await readScmHostingRefForHost({ ...deps, repository: selector, ref: productionBranch });
    if (!('repositoryIds' in ref) || !ref.repositoryIds) throw createActionExecuteFailureError({
        ok: false, errorCode: 'scm_ref_resolution_unavailable', error: 'scm_ref_resolution_unavailable',
    });
    return DeploymentTargetLinkCreateIntentInputV1Schema.parse({ ...input, providerCreate: { ...input.providerCreate,
        providerEnvironment: { ...providerEnvironment, selection: { ...selection, builds: { ...builds,
            repositoryId: String(ref.repositoryIds.repositoryId), namespaceId: String(ref.repositoryIds.ownerId) } } } } });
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
    // A provider identity names exactly the existing resource of an existing-resource Create, and nothing else.
    if ((parsed.providerIdentity !== undefined) !== (parsed.existingResource === true)
        || parsed.providerIdentity && parsed.providerIdentity.providerAccountId !== parsed.providerAccountId) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
    }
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
        ...(operand.existingResource ? { existingResource: true } : {}),
    });
    // An existing resource is not created: the approval reads as the one trigger it adds, never as a new resource.
    if (operand.existingResource) {
        if (!summary) throw createActionExecuteFailureError({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' });
        return { children: [{ action, role: 'create', input: normalizeStrictJsonValue(operand) }], approvalPreview: { summary } };
    }
    // The approval reads as the reviewed decision (what gets created, where, from what); provider ids stay in the input.
    const parent = target.createResourceField?.parent;
    const parentName = parent ? readInputPath(operand, parent.namePath) : undefined;
    const parentResource = parent && typeof parentName === 'string' && parentName.trim()
        ? { label: resolvePluginLocalizedStringV2Text(parent.label), name: parentName.trim() } : undefined;
    const deploymentReview = normalizeStrictJsonValue(DeploymentApprovalReviewV1Schema.parse({ ...(summary ? { summary } : {}),
        platformCreate: { ...(environment ? { environment: { id: environment.id, name: environment.name } } : {}),
            platformName, ...source, ...(parentResource ? { parentResource } : {}), ...(summary ? { followsBranch: true } : {}) } }));
    return { children: [{ action, role: 'create', input: normalizeStrictJsonValue(operand) }],
        approvalPreview: { ...(summary ? { summary } : {}), deploymentReview } };
}

/** Native acknowledgment is checkpointed by the existing encrypted operation owner before any follow-up. */
export async function createRuntimeTargetForHost(input: DeploymentTargetLinkCreateIntentInputV1,
    context: ActionExecutorContext) {
    const child = context.hostReviewedChild?.preparedChildren?.find(candidate => candidate.role === 'create');
    if (!context.operationOwnerUpdate || !context.hostReviewedChild || !child) return {
        ok: false as const, errorCode: 'source_unavailable', error: 'source_unavailable',
    };
    const created = await context.hostReviewedChild.invoke(child);
    if (!created.ok) {
        const envelope = created.details;
        if (created.errorCode === 'needsGitAccess' && isPluginErrorData(envelope) && envelope.code === created.errorCode
            && 'details' in envelope && isRecord(envelope.details) && typeof envelope.details.grantUrl === 'string') {
            return { ...created, details: envelope.details };
        }
        return created;
    }
    // Only a resource this write made is recorded as created; an existing one keeps its adopted origin.
    const content = DeploymentTargetLinkProviderContentV1Schema.parse(created.result);
    const adopted = input.providerCreate.existingResource || content.providerResourceOrigin === 'adopted';
    const provider = adopted ? normalizeDeploymentTargetLinkOriginV1(content)
        : { ...content, providerResourceOrigin: 'created' as const };
    const { providerCreate: _create, ...intent } = input;
    const recovery = DeploymentTargetLinkProviderIntentInputV1Schema.parse({ ...intent, provider, provisioned: true });
    const retained = DeploymentTargetLinkProvisionedResultV1Schema.parse({ ok: false, error: 'deployment_link_incomplete', recovery });
    try { context.operationOwnerUpdate.update({ outcome: { ok: true, result: normalizeStrictJsonValue(retained) } }); }
    catch (cause) { throw new RuntimeTargetCreationCheckpointError(recovery, cause); }
    return { ok: true as const, recovery };
}

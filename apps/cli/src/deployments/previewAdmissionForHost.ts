import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import type { ActionExecutorContext, DeploymentEnvironmentGetResultV1, DeploymentEnvironmentUpdateInputV1 } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentContentV1, DeploymentEnvironmentHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { DeploymentEnvironmentListResultV1Schema, type DeploymentEnvironmentListInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentPreviewForkEligibilityV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

/** One admission proves the actual code execution Machines from complete inventory. */
export async function preparePreviewForkEligibilityForHost(input: Readonly<{
    serverId: string; protection: DeploymentEnvironmentHeaderV1['protection']; buildMachineId?: string;
    runtime?: Readonly<{ source: Readonly<{ kind: 'host' | 'plugin' }>; machines: readonly string[] }>;
}>, list: (input: DeploymentEnvironmentListInputV1) => Promise<unknown>): Promise<DeploymentPreviewForkEligibilityV1> {
    if (input.protection === 'production') return { kind: 'ineligible', reason: 'production_workload' };
    if (!input.runtime) return { kind: 'unavailable', reason: 'placement_unavailable' };
    if (input.runtime.source.kind !== 'host') return { kind: 'ineligible', reason: 'unsupported_target' };
    const machines = new Set([...(input.buildMachineId ? [input.buildMachineId] : []), ...input.runtime.machines]);
    if (!input.buildMachineId || !input.runtime.machines.length) return { kind: 'unavailable', reason: 'placement_unavailable' };
    try {
        let stopped = false;
        const machineResults = await mapWithConcurrency([...machines], 6, async (machineId): Promise<DeploymentPreviewForkEligibilityV1> => {
            if (stopped) return { kind: 'eligible' };
            let cursor: string | null = null;
            do {
                if (stopped) return { kind: 'eligible' };
                const page = DeploymentEnvironmentListResultV1Schema.parse(await list({ serverId: input.serverId,
                    machineId, ...(cursor ? { cursor } : {}) }));
                if (!page.ok) { stopped = true; return { kind: 'unavailable', reason: 'inventory_unavailable' }; }
                if (page.coverage !== 'complete') { stopped = true; return { kind: 'unavailable', reason: 'inventory_incomplete' }; }
                if (page.items.some(environment => environment.protection === 'production')) {
                    stopped = true;
                    return { kind: 'ineligible', reason: 'production_workload' };
                }
                cursor = page.nextCursor;
            } while (cursor);
            return { kind: 'eligible' };
        });
        for (const result of machineResults) {
            if (result.kind !== 'eligible') return result;
        }
        return { kind: 'eligible' };
    } catch (error) {
        return recordFailureCause(error, 'deployment.preview.inventory', { kind: 'unavailable' as const, reason: 'inventory_unavailable' as const });
    }
}

type ForkUpdateInput = Pick<DeploymentEnvironmentUpdateInputV1, 'serverId' | 'patch'>;
type ForkUpdateEnvironment = Pick<Extract<DeploymentEnvironmentGetResultV1, { ok: true }>, 'environment' | 'targetLinks'>;

export function prepareProposedPreviewForkEligibilityForHost(input: ForkUpdateInput, current: ForkUpdateEnvironment,
    runtimeTargetLinkId: string, list: Parameters<typeof preparePreviewForkEligibilityForHost>[1]) {
    return preparePreviewForkEligibilityForHost({ serverId: input.serverId,
        protection: input.patch?.protection ?? current.environment.protection,
        buildMachineId: input.patch?.buildMachineId ?? current.environment.buildMachineId,
        runtime: current.targetLinks.find(link => link.id === runtimeTargetLinkId) }, list);
}

const admittedForkEligibility = Symbol('admittedPreviewForkEligibility');
type ForkUpdateContext = ActionExecutorContext & { [admittedForkEligibility]?: Readonly<{
    environmentId: string; revision: number; eligibility: DeploymentPreviewForkEligibilityV1;
}> };

export function withAdmittedPreviewForkEligibilityForHost(context: ForkUpdateContext,
    environment: Pick<DeploymentEnvironmentHeaderV1, 'id' | 'revision'>, eligibility: DeploymentPreviewForkEligibilityV1): ForkUpdateContext {
    return { ...context, [admittedForkEligibility]: { environmentId: environment.id, revision: environment.revision, eligibility } };
}

export function readAdmittedPreviewForkEligibilityForHost(context: ForkUpdateContext,
    environment: Pick<DeploymentEnvironmentHeaderV1, 'id' | 'revision'>) {
    const admitted = context[admittedForkEligibility];
    if (admitted?.environmentId === environment.id && admitted.revision === environment.revision) return admitted.eligibility;
    return undefined;
}

export function refusePreviewForkEligibilityForHost(
    forkEligibility: Exclude<DeploymentPreviewForkEligibilityV1, { kind: 'eligible' }>,
) {
    return { ok: false as const, errorCode: 'deployment_access_denied', error: 'deployment_access_denied', details: { forkEligibility } };
}

/** Private PR provenance is admitted on the controller, including E2EE Accounts.
 * The server remains the owner of the non-content template/Source relationship. */
export async function admitPreviewEnvironmentForHost(input: Readonly<{
    content: Pick<DeploymentEnvironmentContentV1, 'previewProvenance'>;
    templateEnvironmentId: string;
    expectedTemplateRevision?: number;
    projectSourceId?: string;
}>, host: Readonly<{
    readTemplate(environmentId: string): Promise<Readonly<{
        environment: DeploymentEnvironmentHeaderV1; content: DeploymentEnvironmentContentV1;
    }>>;
}>): Promise<Readonly<{ fork: boolean }>> {
    const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    const provenance = input.content.previewProvenance;
    if (!provenance || provenance.templateEnvironmentId !== input.templateEnvironmentId)
        return refuse('deployment_content_unavailable');
    const repository = normalizeScmHostingRepositoryIdentity(provenance.repository);
    const headRepository = normalizeScmHostingRepositoryIdentity(provenance.headRepository);
    if (!repository || !headRepository) return refuse('deployment_content_unavailable');
    const template = await host.readTemplate(input.templateEnvironmentId);
    if (template.environment.id !== input.templateEnvironmentId
        || input.expectedTemplateRevision !== undefined && template.environment.revision !== input.expectedTemplateRevision)
        return refuse('deployment_conflict');
    const policy = template.content.previewTemplate;
    if (template.environment.purpose !== 'standard' || template.environment.deletedAtMs !== undefined
        || !policy?.enabled) return refuse('deployment_access_denied');
    if (input.projectSourceId !== undefined && input.projectSourceId !== template.environment.projectSourceId
        || !sameScmHostingRepositoryIdentity(policy.repository, repository)) return refuse('source_mismatch');
    if (template.environment.runtimeTargetLinkId !== provenance.runtimeTargetLinkId
        || policy.runtimeTargetLinkId !== provenance.runtimeTargetLinkId) return refuse('target_mismatch');
    if (sameScmHostingRepositoryIdentity(repository, headRepository)) return { fork: false };
    if (policy.forkPreviews === 'off') return refuse('deployment_access_denied');
    return { fork: true };
}

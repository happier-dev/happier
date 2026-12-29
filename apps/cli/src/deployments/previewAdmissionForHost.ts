import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import type { ActionExecutorContext, DeploymentEnvironmentGetResultV1, DeploymentEnvironmentUpdateInputV1 } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentContentV1, DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1,
    DeploymentTargetV1 } from '@happier-dev/deployments/contracts/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { DeploymentEnvironmentListResultV1Schema, type DeploymentEnvironmentListInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentPreviewDataSelectionV1, DeploymentPreviewForkEligibilityV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';
import type { DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/v2';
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

/** Whether an Environment's own content belongs to the pull request its preview was prepared for. */
export function isPreviewOfPreparedPullRequestForHost(prepared: Pick<DeploymentEnvironmentContentV1, 'previewProvenance'>,
    environment: Pick<DeploymentEnvironmentContentV1, 'previewProvenance'>): boolean {
    return prepared.previewProvenance !== undefined
        && sameStrictJsonValue(prepared.previewProvenance, environment.previewProvenance);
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

export type PreviewManagedDataAdmissionHost = Readonly<{
    readTargetLink(targetLinkId: string): Promise<Readonly<{
        header: DeploymentTargetLinkHeaderV1; provider: DeploymentTargetLinkProviderContentV1;
    }>>;
    readTargetDeclaration(source: DeploymentTargetV1['source']): Promise<DeploymentTargetV1 | null>;
}>;

/** Admit the automatic data effects before the Workflow can create a child or a provider branch. */
export async function admitPreviewManagedDataForHost(selections: readonly DeploymentPreviewDataSelectionV1[],
    host: PreviewManagedDataAdmissionHost) {
    const managed = selections.flatMap((selection, index) => selection.kind === 'managed' ? [{ index, selection }] : []);
    const reads = await Promise.allSettled(managed.map(async ({ index, selection }) => {
        const linked = await host.readTargetLink(selection.dataTargetLinkId);
        const target = await host.readTargetDeclaration(linked.header.source);
        return { index, selection, linked, target };
    }));
    const refuse = (reason: string) => ({ kind: 'refused' as const, reason });
    const targets = [];
    let hasConnection = false;
    for (const read of reads) {
        if (read.status === 'rejected') throw read.reason;
        const { index, selection, linked, target } = read.value;
        if (linked.header.role !== 'data' || target?.role !== 'data' || target.targetKind !== linked.header.targetKind)
            return refuse('target_mismatch');
        const native = linked.provider.providerEnvironment;
        if (native.kind !== 'native' || selection.parentBranchRef.providerProjectId !== linked.provider.providerIdentity.providerResourceId
            || selection.parentBranchRef.branchId !== native.selection.branchId) return refuse('target_mismatch');
        const branch = target.dataV1?.branches;
        const ownership = selection.ownership === 'providerNative'
            ? branch?.providerNativePreview && branch.listAction ? { kind: 'providerNative' as const, list: branch.listAction } : null
            : branch?.create && branch.previewInput ? { kind: 'happierManaged' as const, create: branch.create, previewInput: branch.previewInput } : null;
        if (!ownership) return refuse(selection.ownership === 'providerNative' ? 'deployment_target_role_unavailable' : 'unsupported_action');
        const principal = linked.provider.credentialPrincipal;
        if (principal.kind !== 'account' || principal.target.kind !== 'account') return refuse('deployment_target_role_unavailable');
        const connection = target.dataV1?.connectionSecret;
        let automaticConnection;
        if (connection?.save) {
            if (!connection.previewInput) return refuse('unsupported_action');
            // Every automatic connection binds the app's same DATABASE_URL and DIRECT_URL inputs.
            if (hasConnection) return refuse('deployment_conflict');
            hasConnection = true;
            automaticConnection = { save: connection.save, previewInput: connection.previewInput,
                saveDuringCreate: ownership.kind === 'happierManaged' && connection.previewSaveDuringBranchCreate === true };
        }
        if (ownership.kind === 'providerNative' && !automaticConnection) return refuse('deployment_target_role_unavailable');
        targets.push({ index, selection, linked, target, principal, credentialRef: principal.target.account, branch: ownership, automaticConnection });
    }
    return { kind: 'admitted' as const, targets };
}

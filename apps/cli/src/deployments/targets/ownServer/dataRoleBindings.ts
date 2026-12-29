import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { expectedDeploymentContentOwner } from '../../deploymentContentOwner';
import { isDeepStrictEqual } from 'node:util';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { readDeploymentEnvironmentContentForHost, requireOpenedDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { randomUUID } from 'node:crypto';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { applyEnvironmentSecretBindingsPatchV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { isSettledEnvironmentSecretBindingV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { ActionExecutorContext, DeploymentChildRpcV1 } from '@happier-dev/protocol';
import { DeploymentDataRoleChildRpcV1Schema } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { createActionExecuteFailureError, parseActionExecuteFailure, ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { environmentSecretBindingIdentityV1, type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { machineSecretGrantSubjectKey, MachineSecretGrantV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { readInstallationIdentityIfExistsSync, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import type { PrepareDataRoleBindingsForHost } from '../../secrets/prepareDeploymentBindingsForHost';
import { prepareEnvironmentSecretBindingsForLaunch } from '../../secrets/prepareEnvironmentSecretBindingsForLaunch';
import { acquireOwnServerDataServiceForHost, resolveOwnServerDataServiceDeclarationForHost, type OwnServerDataServiceHost } from './dataQueryScope';
import { withOwnServerDataQueryNativeForHost } from './dataQueryNative';
import { bootstrapOwnServerReadOnlyDataRoleForHost, bootstrapOwnServerWriteDataRoleForHost } from './dataRoleBootstrap';

type RoleJob = Extract<DeploymentChildRpcV1, { kind: 'dataRole' }>;
type ServiceRole = Extract<EnvironmentSecretBindingV1, { purpose: 'dataRole' }> & { service: string };
const isServiceRole = (binding: EnvironmentSecretBindingV1): binding is ServiceRole => binding.purpose === 'dataRole' && 'service' in binding;
const refuse = (code: string, cause?: unknown): never => { throw Object.assign(createActionExecuteFailureError(parseActionExecuteFailure(cause)
    ?? { ok: false, errorCode: code, error: code }), { message: code, code, cause }); };

/** The bindings author seals the selected credential; the existing mounted data
 * owner installs it before the one Environment bindings CAS publishes it. */
export function createOwnServerDataRoleBindingsForHost(host: OwnServerDataServiceHost & Readonly<{
    open(id: string, context: ActionExecutorContext, expectedOwner?: ArtifactOwnerV1): Promise<AccountArtifact | null>;
    sendChild(job: DeploymentChildRpcV1, context: ActionExecutorContext): Promise<unknown>;
}>) {
    async function executeChild(job: RoleJob, context: ActionExecutorContext,
        preparedEnvironment?: Parameters<typeof acquireOwnServerDataServiceForHost>[3] & Readonly<{ plainContent?: true }>) {
        const identity = readInstallationIdentityIfExistsSync();
        if (job.machineId !== host.machineId || identity?.installationId !== job.installationId) return refuse('target_mismatch');
        let environment = preparedEnvironment;
        if (!environment) {
            if ('set' in job.input && job.input.set.some(binding => binding.source.kind === 'secret' && binding.source.ref === 'person_selects'))
                return refuse('client_required');
            const current = requireOpenedDeploymentEnvironmentForHost(await host.readEnvironment({ environmentId: job.input.environmentId, targetLinkId: job.targetLinkId, context }));
            const definition = current.content.definition;
            const opened = 'contentArtifactId' in job.input
                ? await host.open(job.input.contentArtifactId, context, expectedDeploymentContentOwner(context, current.environment.owner)) : null;
            const candidate = 'set' in job.input ? { ok: true as const, content: { ...current.content,
                bindings: applyEnvironmentSecretBindingsPatchV1(current.content.bindings, job.input, randomUUID,
                    { railpack: definition.kind === 'repository' && definition.railpack !== undefined }) } }
                : 'contentArtifactId' in job.input
                    ? readDeploymentEnvironmentContentForHost({ ...job.input, owner: current.environment.owner },
                        opened, context)
                    : refuse('invalid_action_transport_input');
            if (!candidate.ok) return refuseDeploymentArtifactRead(candidate);
            const { plainContent: currentPlainContent, ...detail } = current;
            const plainContent = opened ? opened.encryptionMode === 'plain' : currentPlainContent;
            environment = { ...detail, content: candidate.content, ...(plainContent ? { plainContent: true as const } : {}) };
        }
        if (job.use.purpose !== 'dataRole') return refuse('target_mismatch');
        const scope = await acquireOwnServerDataServiceForHost(host, { ...job.input, targetLinkId: job.targetLinkId,
            deploymentId: job.deploymentId, machineId: job.machineId, installationId: job.installationId, service: job.service,
            role: job.use.role }, context, environment);
        try {
            if (!isDeepStrictEqual(scope.use, job.use)) return refuse('target_mismatch');
            const signal = context.signal ?? new AbortController().signal;
            const seed = await readOrCreateInstallationXWingSeed(identity);
            const prepared = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: job.input.environmentId,
                machineId: job.machineId, installationId: job.installationId, installationXWingSeed: seed,
                bindings: scope.environment.content.bindings, grants: [MachineSecretGrantV1Schema.parse(job.grant)], use: scope.use,
                requiredGrantAnchor: environment.plainContent ? undefined : scope.environment.content.secretAnchor,
                assertCurrent: async () => { signal.throwIfAborted(); } }).finally(() => seed.fill(0));
            try {
                const password = prepared.operationalValues.get(environmentSecretBindingIdentityV1(scope.use));
                if (!password) return refuse('secret_missing');
                await withOwnServerDataQueryNativeForHost({ ...scope, operationId: context.actionRequestId ?? randomUUID(), signal },
                    native => (scope.use.role === 'write' ? bootstrapOwnServerWriteDataRoleForHost : bootstrapOwnServerReadOnlyDataRoleForHost)(
                        { ...scope.definition, password, signal }, native));
                return { ok: true as const };
            } finally { prepared.dispose(); }
        } finally { await scope.dispose(); }
    }
    const prepare: PrepareDataRoleBindingsForHost = async request => {
        const { input, environment, content, previousContent, context, runtimeInstallations } = request;
        const roles = content.bindings.filter(isServiceRole);
        const selected = 'set' in input ? input.set.filter((binding): binding is ServiceRole =>
            binding.purpose === 'dataRole' && isSettledEnvironmentSecretBindingV1(binding) && isServiceRole(binding))
            : roles.filter(use => !previousContent.bindings.some(previous => isDeepStrictEqual(previous, use)));
        const link = environment.targetLinks.find(row => row.id === environment.environment.runtimeTargetLinkId);
        if (selected.length && (!link || link.targetKind !== 'ownServer' || !link.activeDeploymentId || !runtimeInstallations.length)) return refuse('service_unavailable');
        for (const use of selected) resolveOwnServerDataServiceDeclarationForHost(content, use.service);
        const operationalDestinations = [...roles, ...previousContent.bindings.filter(isServiceRole)]
            .map(binding => ({ binding, installations: runtimeInstallations }));
        return { operationalDestinations, dispose() {}, async complete(grants) {
            if (!selected.length || !link?.activeDeploymentId) return;
            const byMachine = new Map<string, Array<{ installation: (typeof runtimeInstallations)[number]; job: RoleJob }>>();
            for (const use of selected) for (const installation of runtimeInstallations) {
                const ref = parseSavedSecretRefV1(use.source.ref);
                if (ref.kind !== 'shared_resource') return refuse('secret_missing');
                const subject = { v: 1 as const, kind: 'secret' as const, environmentId: input.environmentId,
                    machineId: installation.machineId, installationId: installation.installationId,
                    resourceId: ref.resourceId, resourceRevision: use.source.resourceRevision };
                const grant = grants.find(row => machineSecretGrantSubjectKey(row) === machineSecretGrantSubjectKey(subject));
                if (!grant) return refuse('secret_missing');
                const job = DeploymentDataRoleChildRpcV1Schema.parse({ v: 1, kind: 'dataRole', actionId: 'deployments.bindings.set',
                    input, targetLinkId: link.id, deploymentId: link.activeDeploymentId, service: use.service, use, grant,
                    machineId: installation.machineId, installationId: installation.installationId });
                const group = byMachine.get(installation.machineId) ?? [];
                group.push({ installation, job });
                byMachine.set(installation.machineId, group);
            }
            const preparedEnvironment = { ...environment, content, ...(request.plainContent ? { plainContent: true as const } : {}),
                targetLinks: environment.targetLinks.map(targetLink => ({ targetLink })) };
            await mapWithConcurrency([...byMachine.values()], 4, async group => {
                for (const { installation, job } of group) {
                    const result = installation.machineId === host.machineId
                        ? await executeChild(job, context, preparedEnvironment)
                        : await host.sendChild(job, context);
                    const failure = ActionExecuteFailureSchema.safeParse(result);
                    if (failure.success) return refuse(failure.data.errorCode, failure.data);
                    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) return refuse('invalid_action_transport_output');
                }
            }, { signal: context.signal });
        } };
    };
    return { prepare, executeChild };
}

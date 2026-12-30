import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { environmentSecretBindingIdentityV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { ActionExecutorContext, DeploymentEnvironmentCreateIntentInputV1, DeploymentEnvironmentCopyPlanV1, DeploymentEnvironmentCopyReviewV1, EnvironmentSecretBindingV1 } from '@happier-dev/protocol';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentEnvironmentCopyProvisionV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentCopyV1';
import { readDeploymentTargetDisplayNameV1 } from '@happier-dev/deployments';
import type { ResolvedActionContribution } from '@/plugins/projection/registry/types';
import type { DeploymentTargetV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { ArtifactEncryptionMaterialUnavailableError, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { reviewComposeCopyStorage } from '@/workspaces/projectSetup/nativeComposeSource';
import { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { projectDeploymentException } from './deploymentFailure';
import type { EnvironmentCreateHost } from './prepareEnvironmentCreateForHost';

export type EnvironmentCreateCopyResolution = Readonly<{
    input: DeploymentEnvironmentCreateIntentInputV1;
    content?: Pick<DeploymentEnvironmentContentV1, 'ownServer'>;
    copyPlan?: DeploymentEnvironmentCopyPlanV1;
    review?: DeploymentEnvironmentCopyReviewV1;
}>;
export type EnvironmentCreateCopyHost = EnvironmentCreateHost & Readonly<{
    readMetadata: Parameters<typeof readDeploymentEnvironmentForHost>[1]['readMetadata'];
    openCopySource?: Parameters<typeof readDeploymentEnvironmentForHost>[1]['open'];
    readDataProvisionDeclaration?(source: DeploymentTargetV1['source']): Promise<Readonly<{
        target: DeploymentTargetV1; action: DeploymentEnvironmentCopyProvisionV1['action'];
        inputSchema: NonNullable<ResolvedActionContribution['definition']['inputSchema']>;
    }> | null>;
}>;

const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };

function exactChoices<T>(choices: readonly T[], identity: (choice: T) => string, expected: readonly string[]): Map<string, T> {
    const selected = new Map(choices.map(choice => [identity(choice), choice]));
    if (selected.size !== choices.length || choices.length !== expected.length || expected.some(key => !selected.has(key)))
        return refuse('deployment_invalid');
    return selected;
}

/** Capture the admitted source once, before the creating Action resolves omitted defaults. */
export async function resolveEnvironmentCreateCopyForHost(
    { input, context }: Readonly<{ input: DeploymentEnvironmentCreateIntentInputV1; context: ActionExecutorContext }>,
    host: EnvironmentCreateCopyHost,
): Promise<EnvironmentCreateCopyResolution | ActionExecuteFailure> {
    if (!input.copyFrom) return { input };
    const copyFrom = input.copyFrom;
    const artifacts = host.accountArtifacts ?? createCredentialedAccountArtifactStore(host.credentials);
    const headers = async (transport: Readonly<{ method: string; path: string; body?: unknown }>) => {
        const admitted = await host.resolveRequestHeaders(context, 'deployments.environments.create', transport);
        if (!admitted) return refuse('action_forbidden');
        return admitted;
    };
    try {
        await host.assertCurrent(context);
        context.signal?.throwIfAborted();
        const source = await readDeploymentEnvironmentForHost({ environmentId: copyFrom.environmentId, context }, {
            assertCurrent: host.assertCurrent,
            async readMetadata(request) {
                const detail = await host.readMetadata(request);
                if (detail.environment.revision !== copyFrom.expectedRevision) return refuse('deployment_conflict');
                return detail;
            },
            open: host.openCopySource ?? ((artifactId, _context, expectedOwner) => runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read(artifactId, {
                signal: context.signal, prepareRecipients: false, includeSharedAudience: false,
                authorizationHeaders: headers, expectedOwner,
            }))),
        });
        const review: DeploymentEnvironmentCopyReviewV1 = { sourceEnvironmentId: source.environment.id,
            sourceRevision: source.environment.revision, included: [`definition:${source.content.definition.kind}`], omitted: [] };
        if (source.content.definition.kind === 'stored') {
            const isolationFailure = await reviewComposeCopyStorage(source.content.definition.document, review);
            if (isolationFailure) return isolationFailure;
        }
        const secretRows = source.content.bindings.filter(binding => binding.source.kind === 'secret');
        const valueRows = source.content.bindings.filter(binding => binding.source.kind !== 'secret');
        const secrets = exactChoices(copyFrom.choices.secrets, choice => environmentSecretBindingIdentityV1(choice.binding),
            secretRows.map(environmentSecretBindingIdentityV1));
        const values = exactChoices(copyFrom.choices.values, choice => environmentSecretBindingIdentityV1(choice.binding),
            valueRows.map(environmentSecretBindingIdentityV1));
        const dataLinks = source.targetLinks.filter(link => link.role === 'data');
        const restores: NonNullable<DeploymentEnvironmentCopyPlanV1['restores']> = [];
        const nativeData = source.content.template?.data ?? [];
        const runtime = source.targetLinks.find(link => link.id === source.environment.runtimeTargetLinkId);
        const backup = source.content.backup;
        for (const choice of copyFrom.choices.data) {
            if (choice.kind !== 'restoreBackup') continue;
            if (dataLinks.some(link => link.id === choice.targetLinkId)) return refuse('unsupported_action');
            if (input.intendedPlatform || input.projectSourceId !== source.environment.projectSourceId
                || !runtime || runtime.id !== choice.targetLinkId || runtime.role !== 'runtime'
                || runtime.source.kind !== 'host' || runtime.targetKind !== 'ownServer'
                || !nativeData.some(row => row.service === choice.service && row.engine === 'postgres'
                    && row.logicalBackup?.adapter === 'postgres-v1')
                || !backup || 'notNeeded' in backup || !backup.sources.some(row => row.kind === 'dump' && row.service === choice.service)) {
                return refuse('target_mismatch');
            }
            restores.push({ service: choice.service, deploymentId: choice.deploymentId, source: { kind: 'repository',
                snapshotId: choice.snapshotId, backupOperationId: choice.backupOperationId,
                origin: { environmentId: source.environment.id, targetLinkId: runtime.id } } });
        }
        const restoredServices = new Set(restores.map(restore => restore.service));
        for (const { service } of nativeData) {
            review.included.push(`data:${service}:${restoredServices.has(service) ? 'restoreBackup' : 'createEmpty'}`);
        }
        const data = exactChoices(copyFrom.choices.data.filter(choice => choice.kind !== 'restoreBackup'),
            choice => choice.targetLinkId, dataLinks.map(link => link.id));
        const bindings: EnvironmentSecretBindingV1[] = [];
        for (const binding of source.content.bindings) {
            const identity = environmentSecretBindingIdentityV1(binding);
            const choice = binding.source.kind === 'secret' ? secrets.get(identity)! : values.get(identity)!;
            if (choice.kind === 'omit') { review.omitted.push(`binding:${identity}`); continue; }
            // These addresses require their existing owner to select a new
            // destination. Copy never assigns a foreign live Domain/data link.
            if (binding.purpose !== 'variable' && binding.purpose !== 'registry') return refuse('unsupported_action');
            if (binding.purpose === 'registry' && (binding.targetLinkId !== source.environment.runtimeTargetLinkId
                || input.firstTargetLink === undefined)) return refuse('unsupported_action');
            const selected = choice.kind === 'rebind' || choice.kind === 'remap' ? { ...binding, source: choice.source } : binding;
            // The source-row partition keeps non-variable bindings secret-only.
            bindings.push(selected as EnvironmentSecretBindingV1);
            review.included.push(`binding:${identity}:${choice.kind}`);
        }
        const copiedData: NonNullable<DeploymentEnvironmentCopyPlanV1['data']> = [];
        const selectedConnections = new Set(bindings.filter(binding => binding.purpose === 'variable'
            && binding.source.kind === 'secret').map(environmentSecretBindingIdentityV1));
        const dataLinksById = new Map(dataLinks.map(link => [link.id, link]));
        for (const [index, choice] of [...data.values()].entries()) {
            const link = dataLinksById.get(choice.targetLinkId)!;
            if (choice.kind === 'omit') { review.omitted.push(`data:${link.targetKind}:omit`); continue; }
            if (choice.kind === 'reuse') {
                const connections = choice.bindings?.map(environmentSecretBindingIdentityV1) ?? [];
                if (connections.length === 0 || new Set(connections).size !== connections.length
                    || connections.some(identity => !selectedConnections.has(identity))) {
                    const { actionInputIssueFailure } = await import('@happier-dev/protocol/actions/executor/actionInputValidation');
                    return actionInputIssueFailure({ code: 'custom', path: ['copyFrom', 'choices', 'data', index, 'bindings'] });
                }
                // Share only explicitly selected Saved Secret connections. The source
                // provider resource stays attached to its original Environment.
                review.included.push(`data:${link.targetKind}:reuse`);
                continue;
            }
            if (choice.kind === 'createEmpty') {
                if (link.source.kind !== 'plugin') return refuse('unsupported_action');
                const declaration = await host.readDataProvisionDeclaration?.(link.source);
                if (!declaration) return refuse('unsupported_action');
                if (declaration.target.role !== 'data' || declaration.target.targetKind !== link.targetKind
                    || !sameStrictJsonValue(declaration.action, choice.provision.action)) return refuse('target_mismatch');
                const { compilePluginJsonSchema } = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
                const validate = compilePluginJsonSchema(declaration.inputSchema);
                if (!validate(choice.provision.input)) {
                    const { actionInputIssueFailure, projectActionInputJsonSchemaIssues } = await import('@happier-dev/protocol/actions/executor/actionInputValidation');
                    return actionInputIssueFailure(...projectActionInputJsonSchemaIssues(validate, choice.provision.input)
                        .map(issue => ({ ...issue, path: ['copyFrom', 'choices', 'data', index, 'provision', 'input', ...issue.path] })));
                }
                copiedData.push({ targetLinkId: link.id, targetId: declaration.target.id, targetKind: link.targetKind,
                    contribution: link.source.contribution, provision: choice.provision });
                review.included.push(`data:${readDeploymentTargetDisplayNameV1(declaration.target)}:createEmpty`);
                continue;
            }
        }
        const definition = source.content.definition;
        const authoredDefinition: NonNullable<DeploymentEnvironmentCreateIntentInputV1['definition']> = definition.kind === 'repository'
            // The copy builds as its source does; only the branch or commit may be chosen for it.
            ? { from: 'repository', ref: input.definition?.from === 'repository' ? input.definition.ref : definition.ref,
                ...(definition.compose === undefined ? {} : { compose: definition.compose }),
                ...(definition.railpack === undefined ? {} : { railpack: definition.railpack }) }
            : definition.kind === 'folder'
                ? { from: 'folder', workspaceId: definition.workspaceId,
                    ...(definition.includeEnvFiles === undefined ? {} : { includeEnvFiles: definition.includeEnvFiles }),
                    ...(definition.compose === undefined ? {} : { compose: definition.compose }) }
                : { from: 'compose', document: definition.document, profiles: definition.profiles, services: definition.services,
                ...(definition.publicFiles === undefined ? {} : { publicFiles: definition.publicFiles }),
                ...(definition.primaryService === undefined ? {} : { primaryService: definition.primaryService }) };
        const retention = input.retainPreviousDeployments ?? (copyFrom.choices.retainPreviousDeployments === 'copy'
            ? source.content.retainPreviousDeployments : undefined);
        if (copyFrom.choices.retainPreviousDeployments === 'copy' && input.retainPreviousDeployments === undefined && retention !== undefined)
            review.included.push(`retainPreviousDeployments:copy:${retention}`);
        if (source.content.ownServer !== undefined) {
            review.included.push('ownServer');
            const exportedServices = new Set(source.content.ownServer.serviceExports?.map(entry => entry.service));
            for (const service of exportedServices) review.included.push(`serviceExport:${service}`);
        }
        context.signal?.throwIfAborted();
        return { input: { ...input, definition: authoredDefinition,
            ...(retention === undefined ? {} : { retainPreviousDeployments: retention }) },
            content: { ownServer: source.content.ownServer }, review,
            copyPlan: { bindings, ...(copiedData.length ? { data: copiedData } : {}), ...(restores.length ? { restores } : {}),
                ...(source.environment.runtimeTargetLinkId === undefined ? {}
                : { sourceRuntimeTargetLinkId: source.environment.runtimeTargetLinkId }) } };
    } catch (error) {
        if (!context.signal?.aborted && error instanceof ArtifactEncryptionMaterialUnavailableError) {
            return { ok: false, errorCode: 'client_required', error: 'client_required' };
        }
        return projectDeploymentException(error, { signal: context.signal });
    }
}

import { expectedDeploymentContentOwner } from './deploymentContentOwner';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { storedDeploymentCodeDefinitionV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { projectDeploymentPreviewReferenceV1 } from '@happier-dev/protocol/deployments/deploymentPreviewReferenceV1';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { DeploymentEnvironmentCreateInputV1Schema,
    type DeploymentEnvironmentCreateInputV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentCreateV1';
import { isLiveDeploymentContentRowV1, type LiveDeploymentContentRowV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import type { ActionExecutorContext, DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol';
import type { DeploymentEnvironmentCreateIntentInputV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { DeploymentTargetLinkProviderContentV1Schema,
    type DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { readDeploymentManagedPreviewRuntimeV1, type DeploymentPreviewProvenanceV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DeploymentEnvironmentContentV1Schema, createOwnServerEnvironmentConfigurationV1, DeploymentOwnServerTargetLinkContentV1Schema,
    type DeploymentEnvironmentContentV1, type DeploymentNativeComposeOriginV1 } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { readDeploymentTargetLinkForHost } from './readTargetLinkForHost';
import { ArtifactEncryptionMaterialUnavailableError, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { normalizeStoredComposeDefinitionInput } from '@/workspaces/projectSetup/nativeComposeSource';
import type { createPrepareEnvironmentContentForHost } from './prepareEnvironmentContentForHost';
import { newProjectSourceIdV1 } from '@happier-dev/protocol/projects/sources/projectSourceIdentityV1';
import { createDeploymentArtifactForHost, prepareDeploymentEnvironmentId } from './createArtifactForHost';
import { projectDeploymentException, projectDeploymentFailure } from './deploymentFailure';
import type { EnvironmentCreateCopyResolution } from './resolveEnvironmentCreateCopyForHost';
import { deriveDeploymentEnvironmentCreateCommitmentV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { admitPreviewEnvironmentForHost } from './previewAdmissionForHost';
import type { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { preparePreviewCompanionTemplateCreationForHost, preparePreviewTemplateCreationForHost, type PreviewTemplateCreationPlanForHost } from './templates/previewCreate';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createEnvironmentSecretAnchorForHost } from '@/deployments/secrets/environmentSecretAnchor';
import { environmentSecretMarkV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';
import { createDeploymentPreparationContentArtifactIdV1, type DeploymentPreparationContentSlotV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { deploymentPreparationOperationForActionV1 } from '@happier-dev/protocol/deployments/deploymentPreparationAdmissionV1';
import type { AutomationEventAdmitDefinitionSelectorV1 } from '@happier-dev/protocol/automations/automationEventV1';
export { resolveEnvironmentCreateCopyForHost, type EnvironmentCreateCopyResolution,
    type EnvironmentCreateCopyHost } from './resolveEnvironmentCreateCopyForHost';

export type EnvironmentCreateRequest = Readonly<{ input: DeploymentEnvironmentCreateIntentInputV1; context: ActionExecutorContext;
    projectOwner: ProjectSourceOwnerV1; copy?: EnvironmentCreateCopyResolution;
    teamCustodian?: StoredCredentials;
    telemetry?: import('@happier-dev/protocol/deployments/deploymentTelemetryV1').DeploymentTelemetryCapabilitiesV1;
    admittedPreview?: EnvironmentCreatePreviewResolution;
    /** Captured on the target host, never an operand of the public create Action. */
    nativeOrigin?: DeploymentNativeComposeOriginV1 }>;
export type EnvironmentCreateHost = Readonly<{
    credentials: StoredCredentials;
    accountArtifacts?: ReturnType<typeof createCredentialedAccountArtifactStore>;
    serverHttpBaseUrl: string;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    assertCurrent(context: ActionExecutorContext): Promise<void>;
    resolveRequestHeaders: Parameters<typeof createPrepareEnvironmentContentForHost>[0]['resolveRequestHeaders'];
    readPreviewTemplate?(request: Pick<Parameters<typeof readDeploymentEnvironmentForHost>[0], 'environmentId' | 'context' | 'expectedOwner'>):
        ReturnType<typeof readDeploymentEnvironmentForHost>;
}>;
export type EnvironmentCreatePreviewResolution = Readonly<{
    input: DeploymentEnvironmentCreateIntentInputV1; provenance?: DeploymentPreviewProvenanceV1;
    templateEnvironmentName?: string;
    templateEnvironmentOwner?: import('@happier-dev/protocol/artifacts/artifactOwnerV1').ArtifactOwnerV1;
    fork?: boolean;
    /** The Team computers a person already sent the template's secrets to; a fork gets none of either. */
    confirmedSecretRecipients?: DeploymentEnvironmentContentV1['confirmedSecretRecipients'];
    sourceEnrollment?: AutomationEventAdmitDefinitionSelectorV1;
    domain?: NonNullable<import('@happier-dev/protocol/deployments/deploymentPreviewTemplateV1').DeploymentPreviewTemplateV1['domain']>;
    nativeTemplate?: PreviewTemplateCreationPlanForHost;
    dataTargetLinks?: readonly Readonly<{ targetLink: DeploymentTargetLinkHeaderV1; content: DeploymentTargetLinkProviderContentV1 }>[];
}>;

/** One template admission supplies both omitted creation values and exact private PR provenance. */
export async function resolveEnvironmentCreatePreviewForHost(
    { input, context }: Readonly<{ input: DeploymentEnvironmentCreateIntentInputV1; context: ActionExecutorContext }>,
    host: EnvironmentCreateHost,
): Promise<EnvironmentCreatePreviewResolution | ActionExecuteFailure> {
    if (!input.preview) return { input };
    const refuse = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
    if (!host.readPreviewTemplate) return refuse('client_required');
    const preview = input.preview;
    if (preview.provenance.templateEnvironmentId !== preview.templateEnvironmentId
        || preview.provenance.pullRequestId !== preview.pullRequestId
        || preview.provenance.runtimeTargetLinkId !== preview.runtimeTargetLinkId) return refuse('deployment_invalid');
    try {
        await host.assertCurrent(context);
        context.signal?.throwIfAborted();
        const expectedOwner = preview.templateOwner ? { expectedOwner: preview.templateOwner } : {};
        const template = await host.readPreviewTemplate({ environmentId: preview.templateEnvironmentId, context, ...expectedOwner });
        const controllerMachineId = template.environment.controllerMachineId;
        if (!controllerMachineId) return refuse('unsupported_action');
        const admission = await admitPreviewEnvironmentForHost({ content: { previewProvenance: preview.provenance },
            templateEnvironmentId: preview.templateEnvironmentId, expectedTemplateRevision: preview.expectedTemplateRevision,
            projectSourceId: input.projectSourceId }, { readTemplate: async () => template });
        const runtime = template.targetLinks.find(link => link.id === preview.runtimeTargetLinkId);
        if (!runtime || runtime.environmentId !== template.environment.id || runtime.role !== 'runtime') return refuse('target_mismatch');
        const placement = readDeploymentManagedPreviewRuntimeV1(runtime);
        if (template.content.definition.kind !== 'repository' || !placement) return refuse('unsupported_action');
        if (placement === 'vercel' && (admission.fork || input.previewCompanionOfEnvironmentId
            || template.content.previewTemplate!.domain || template.content.previewTemplate!.data.some(selection => selection.kind === 'template')))
            return refuse('unsupported_action');
        if (admission.fork && (input.protection !== 'nonProduction' || input.purpose !== 'preview' || input.copyFrom))
            return refuse('deployment_access_denied');
        const confirmed = !admission.fork && template.content.confirmedSecretRecipients
            ? { confirmedSecretRecipients: template.content.confirmedSecretRecipients } : {};
        const nativeSelections = admission.fork ? [] : template.content.previewTemplate!.data.filter(selection => selection.kind === 'template');
        if (nativeSelections.length && (runtime.members.length !== 1
            || runtime.members[0]!.machineId !== controllerMachineId)) return refuse('unsupported_action');
        if (input.previewCompanionOfEnvironmentId) {
            const main = await host.readPreviewTemplate({ environmentId: input.previewCompanionOfEnvironmentId, context });
            const nativeTemplate = await preparePreviewCompanionTemplateCreationForHost({
                name: `pr-${preview.provenance.pullRequestNumber}-data`, existingTemplate: template.content.template,
                selections: nativeSelections, context,
                reservedVariableNames: main.content.bindings.filter(binding => binding.purpose === 'variable').map(binding => binding.name),
            }, host);
            const definition = nativeTemplate.definition;
            if (definition.kind !== 'stored') return refuse('template_needs_review');
            return { input: { ...input, name: nativeTemplate.name,
                definition: { from: 'compose', document: definition.document, profiles: definition.profiles,
                    services: definition.services, primaryService: definition.primaryService,
                    ...(definition.publicFiles ? { publicFiles: definition.publicFiles } : {}) },
                firstTargetLink: { machines: runtime.members.map(member => ({ machineId: member.machineId, installationId: member.installationId })) },
                controllerMachineId,
                ...(template.environment.buildMachineId === undefined ? {} : { buildMachineId: template.environment.buildMachineId }) },
                provenance: preview.provenance, nativeTemplate, ...confirmed };
        }
        const explicitBindings = template.content.previewTemplate!.bindingBlueprints.filter(binding => !admission.fork
            || binding.source.kind === 'value' || binding.source.kind === 'deploymentFact');
        const native = nativeSelections.length ? await preparePreviewTemplateCreationForHost({
            name: `pr-${preview.provenance.pullRequestNumber}`, definition: { ...template.content.definition, ref: preview.headSha },
            existingTemplate: template.content.template, selections: nativeSelections, context, explicitBindings,
        }, host) : undefined;
        const nativeTemplate = native ?? (placement === 'ownServer' && explicitBindings.length ? {
            name: `pr-${preview.provenance.pullRequestNumber}`, definition: { ...template.content.definition, ref: preview.headSha },
            data: [], preparations: [], selections: [], explicitBindings,
        } : undefined);
        const selectedIds = new Set<string>();
        const managedTargetLinks: LiveDeploymentContentRowV1<DeploymentTargetLinkHeaderV1>[] = [];
        for (const selection of admission.fork ? [] : template.content.previewTemplate!.data) {
            if (selection.kind !== 'managed') continue;
            if (selectedIds.has(selection.dataTargetLinkId)) return refuse('deployment_invalid');
            selectedIds.add(selection.dataTargetLinkId);
            const targetLink = template.targetLinks.find(link => link.id === selection.dataTargetLinkId);
            if (!targetLink || targetLink.environmentId !== template.environment.id || targetLink.role !== 'data'
                || targetLink.source.kind !== 'plugin' || !isLiveDeploymentContentRowV1(targetLink) || targetLink.detachedAtMs !== undefined)
                return refuse('target_mismatch');
            managedTargetLinks.push(targetLink);
        }
        const dataTargetLinks: NonNullable<EnvironmentCreatePreviewResolution['dataTargetLinks']>[number][] = [];
        if (managedTargetLinks.length > 0) {
            const artifacts = host.accountArtifacts ?? createCredentialedAccountArtifactStore(host.credentials);
            const contentOwner = context.authority === 'account_automation'
                ? expectedDeploymentContentOwner(context, template.environment.owner) : preview.templateOwner;
            const readArtifacts = await Promise.all(managedTargetLinks.map(targetLink =>
                runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => artifacts.read(targetLink.contentArtifactId, {
                    signal: context.signal, prepareRecipients: false, includeSharedAudience: false, expectedOwner: contentOwner,
                    allowHostedDeploymentRead: context.authority !== 'account_automation',
                    authorizationHeaders: async transport => {
                        const headers = await host.resolveRequestHeaders(context, 'deployments.environments.create', transport);
                        if (!headers) throw createActionExecuteFailureError({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' });
                        return headers;
                    },
                }))));
            for (let index = 0; index < managedTargetLinks.length; index += 1) {
                const targetLink = managedTargetLinks[index]!;
                const opened = readDeploymentTargetLinkForHost(targetLink, readArtifacts[index] ?? null, context, template.environment);
                if (!opened.ok) return refuseDeploymentArtifactRead(opened);
                const provider = DeploymentTargetLinkProviderContentV1Schema.safeParse(opened.content);
                if (!provider.success) return refuse('deployment_content_unavailable');
                dataTargetLinks.push({ targetLink, content: provider.data });
            }
        }
        return { input: { ...input, name: `pr-${preview.provenance.pullRequestNumber}`,
            definition: { from: 'repository', ref: preview.headSha,
                ...(template.content.definition.compose === undefined ? {} : { compose: template.content.definition.compose }),
                ...(template.content.definition.railpack === undefined ? {} : { railpack: template.content.definition.railpack }) },
            firstTargetLink: placement === 'ownServer'
                ? { machines: runtime.members.map(member => ({ machineId: member.machineId, installationId: member.installationId })) } : undefined,
            controllerMachineId,
            ...(template.environment.buildMachineId === undefined ? {} : { buildMachineId: template.environment.buildMachineId }) },
            provenance: preview.provenance, templateEnvironmentName: template.content.name, templateEnvironmentOwner: template.environment.owner,
            fork: admission.fork, dataTargetLinks, ...confirmed,
            ...(template.content.previewTemplate!.domain ? { domain: template.content.previewTemplate!.domain } : {}),
            ...(nativeTemplate ? { nativeTemplate } : {}) };
    } catch (error) {
        return projectDeploymentException(error, { signal: context.signal });
    }
}

/** Called once by Action preparation after defaults resolve, never by the prepared storage carrier. */
export function createEnvironmentCreatePlannerForHost(host: EnvironmentCreateHost) {
    const artifacts = host.accountArtifacts ?? createCredentialedAccountArtifactStore(host.credentials);
    return async ({ input, context, projectOwner, copy, nativeOrigin, admittedPreview, telemetry, teamCustodian }: EnvironmentCreateRequest,
        _commitDefinitionForReview = false,
    ): Promise<Readonly<{ content: DeploymentEnvironmentContentV1; definitionCommitment: string;
        publish(context: ActionExecutorContext): Promise<DeploymentEnvironmentCreateInputV1 | ActionExecuteFailure> }> | ActionExecuteFailure> => {
        const projectFailure = (error: unknown, signal: AbortSignal | undefined) => {
            if (!signal?.aborted && (error instanceof ArtifactEncryptionMaterialUnavailableError
                || error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable')) {
                return projectDeploymentFailure(teamCustodian ? 'deployment_create_machine_encryption_unavailable' : 'client_required', error);
            }
            return projectDeploymentException(error, { signal });
        };
        try {
            await host.assertCurrent(context);
            context.signal?.throwIfAborted();
            const preview = admittedPreview ?? await resolveEnvironmentCreatePreviewForHost({ input, context }, host);
            if ('errorCode' in preview) return preview;
            if (preview.provenance) input = { ...input, name: preview.input.name, definition: preview.input.definition,
                controllerMachineId: preview.input.controllerMachineId,
                ...(preview.input.buildMachineId === undefined ? {} : { buildMachineId: preview.input.buildMachineId }),
                firstTargetLink: preview.input.firstTargetLink };
            // These are reviewed values from the sole defaults preparer. Missing
            // values are not permission to resolve again during execution.
            if (input.copyFrom !== undefined && copy?.copyPlan === undefined || input.definition === undefined
                || input.controllerMachineId === undefined || input.retainPreviousDeployments === undefined
                || input.firstTargetLink !== undefined && input.buildMachineId === undefined) {
                const { actionInputIssueFailure } = await import('@happier-dev/protocol/actions/executor/actionInputValidation');
                const missing = [
                    ...(input.copyFrom !== undefined && copy?.copyPlan === undefined ? ['copyFrom'] : []),
                    ...(input.definition === undefined ? ['definition'] : []),
                    ...(input.controllerMachineId === undefined ? ['controllerMachineId'] : []),
                    ...(input.retainPreviousDeployments === undefined ? ['retainPreviousDeployments'] : []),
                    ...(input.firstTargetLink !== undefined && input.buildMachineId === undefined ? ['buildMachineId'] : []),
                ];
                return actionInputIssueFailure(...missing.map(field => ({ code: 'custom', path: [field] })));
            }
            const targetLinkContent = DeploymentOwnServerTargetLinkContentV1Schema.parse(preview.provenance || nativeOrigin === undefined ? {} : { nativeOrigin });
            // Catalog materialization stays with the template composition at the creating Action owner.
            if (input.definition.from === 'catalogApp') return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
            const definition = input.definition.from === 'folder' || input.definition.from === 'repository'
                ? storedDeploymentCodeDefinitionV1(input.definition)
                : await normalizeStoredComposeDefinitionInput(input.definition, targetLinkContent.nativeOrigin);
            const healthObserverMachineId = input.firstTargetLink && input.healthObserverMachineId
                && input.firstTargetLink.machines.every(machine => machine.machineId !== input.healthObserverMachineId)
                ? input.healthObserverMachineId : undefined;
            const content = DeploymentEnvironmentContentV1Schema.parse({ name: input.name,
                retainPreviousDeployments: input.retainPreviousDeployments, definition, bindings: [],
                ...(input.intendedPlatform ? { intendedPlatform: input.intendedPlatform } : {}),
                ...(telemetry ? { telemetry } : {}),
                ownServer: preview.nativeTemplate?.serviceExports ? { ...createOwnServerEnvironmentConfigurationV1(),
                    serviceExports: preview.nativeTemplate.serviceExports }
                    : copy?.content?.ownServer ?? createOwnServerEnvironmentConfigurationV1(),
                ...(healthObserverMachineId ? { healthObserverMachineId } : {}),
                ...(preview.nativeTemplate ? { template: preview.nativeTemplate.template } : {}),
                ...(copy?.copyPlan?.restores?.length ? { pendingCopyRestores: copy.copyPlan.restores } : {}),
                ...(preview.provenance === undefined ? {} : { previewProvenance: preview.provenance,
                    ...(preview.confirmedSecretRecipients ? { confirmedSecretRecipients: preview.confirmedSecretRecipients } : {}),
                    ...(preview.sourceEnrollment ? { previewSourceEnrollment: preview.sourceEnrollment } : {}),
                    ...(input.preview?.templateOwner ? { previewTemplateOwner: input.preview.templateOwner } : {}),
                    ...(context.executionRunWorkflowRunId ? { previewCreationRunId: context.executionRunWorkflowRunId } : {}) }) });
            const requester = readRequesterAccountActionTransportContext(context.externalActionExecutionAuthorization);
            const binding = context.externalActionExecutionAuthorization?.binding;
            const credentials = teamCustodian ?? (binding ? requester?.credentials : host.credentials);
            const accountId = binding?.accountId ?? (credentials && readAccountIdFromToken(credentials.token));
            if (!credentials || !accountId) return { ok: false, errorCode: 'client_required', error: 'client_required' };
            const authorizationHeaders = teamCustodian ? undefined : await host.resolveRequestHeaders(context, 'deployments.environments.create',
                { method: 'GET', path: '/v1/account/encryption/currentness' });
            if (!teamCustodian && !authorizationHeaders) return projectDeploymentFailure('action_forbidden');
            // Identity borrows the live push-maintained observation for own-Account Bearer reads (0 HTTP);
            // signed Action headers still read fresh HTTP, and Home enforces live authority on publish().
            const storage = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl: host.serverHttpBaseUrl,
                authorizationHeaders: authorizationHeaders ?? undefined, signal: context.signal, usage: 'identity', predecessor: 'read' });
            const { mode, material } = storage;
            if (teamCustodian && (mode === 'e2ee' ? !material : binding?.accountEncryptionMode !== 'plain')) {
                return { ...projectDeploymentFailure('deployment_create_machine_encryption_unavailable'), effectAttempted: false };
            }
            if (material?.type === 'contentRoot') {
                if (teamCustodian) return { ...projectDeploymentFailure('deployment_create_requires_machine_owner_fresh_create'), effectAttempted: false };
                return { ok: false, errorCode: 'rotation_requires_fresh_create', effectAttempted: false,
                    error: `Create Environment "${input.name}" from a client that holds the original Account key.`,
                    details: { environmentName: input.name } };
            }
            // Admission already checked expectedOwner. Commit the resolved Project owner below.
            const { mode: _presentationMode, expectedOwner: _expectedOwner, ...resolvedInput } = input;
            // Keep create equality across rotations when the original key is held locally.
            const definitionCommitment = deriveDeploymentEnvironmentCreateCommitmentV1({ accountId, mode,
                material, intent: projectNativeJsonValueForTransport({ input: resolvedInput,
                    content, projectOwner, targetLinkContent, copyPlan: copy?.copyPlan }) });
            const previewDataLinks = preview.dataTargetLinks ?? [];
            const preparedEnvironmentId = prepareDeploymentEnvironmentId(context);
            const secretAnchor = createEnvironmentSecretAnchorForHost({ credentials, mode, owner: projectOwner, environmentId: preparedEnvironmentId });
            if (teamCustodian && mode === 'e2ee' && !secretAnchor) {
                return { ...projectDeploymentFailure('deployment_create_machine_encryption_unavailable'), effectAttempted: false };
            }
            // This store only publishes the new Team items. Existing items still use the requester's scoped reader.
            const publicationArtifacts = teamCustodian
                ? createCredentialedAccountArtifactStore(teamCustodian, {
                    serverIdentityId: binding?.serverIdentityId, getAccountEncryptionMode: async () => mode,
                }) : artifacts;
            async function publish(context: ActionExecutorContext): Promise<DeploymentEnvironmentCreateInputV1 | ActionExecuteFailure> {
                try {
                    const createContent = async (kind: typeof DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 | typeof DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
                        body: unknown, slot: DeploymentPreparationContentSlotV1) => {
                        const binding = context.externalActionExecutionAuthorization?.binding;
                        // Every Environment-creating root (Create, adoption) publishes create-only ids bound to its invocation.
                        const artifactId = binding && deploymentPreparationOperationForActionV1(binding.actionId) === 'create'
                            ? createDeploymentPreparationContentArtifactIdV1(binding, slot) : undefined;
                        const created = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => createDeploymentArtifactForHost({
                            artifacts: publicationArtifacts, owner: projectOwner, environmentId: preparedEnvironmentId,
                            projectSourceId: input.projectSourceId ?? newProjectSourceIdV1(preparedEnvironmentId),
                            ...(secretAnchor && kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1
                                ? { secretMark: environmentSecretMarkV1(secretAnchor, 'target') } : {}),
                            publication: 'create', assertCurrent: () => host.assertCurrent(context), content: {
                                ...(artifactId === undefined ? {} : { artifactId }),
                                header: { kind, title: input.name }, body: JSON.stringify(body), signal: context.signal,
                                beforeWrite: () => host.assertCurrent(context),
                                ...(teamCustodian ? { owner: projectOwner, savedBy: null } : { authorizationHeaders: async (transport) => {
                                    const headers = await host.resolveRequestHeaders(context, 'deployments.environments.create', transport);
                                    if (!headers) throw createActionExecuteFailureError({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' });
                                    return headers;
                                } }),
                        } }));
                        return { contentArtifactId: created.artifactId, contentHeaderVersion: created.revision.headerVersion,
                            contentBodyVersion: created.revision.bodyVersion };
                    };
                    const [previewDataTargetLinks, environmentContent, runtimeLinkContent] = await Promise.all([
                        Promise.all(previewDataLinks.map(async data => ({
                            templateDataTargetLinkId: data.targetLink.id,
                            expectedTemplateTargetLinkRevision: data.targetLink.revision,
                            ...await createContent(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, data.content, { templateDataTargetLinkId: data.targetLink.id }),
                        }))),
                        createContent(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, { ...content, ...(secretAnchor ? { secretAnchor } : {}) }, 'environment'),
                        input.firstTargetLink === undefined
                            ? Promise.resolve(undefined)
                            : createContent(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, targetLinkContent, 'runtimeLink'),
                    ]);
                    const prepared = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: input.serverId, preparedEnvironmentId,
                        ...(input.projectSourceId === undefined ? {} : { projectSourceId: input.projectSourceId }),
                        ...(input.newProject === undefined ? {} : { newProject: input.newProject }),
                        requestKey: input.requestKey, protection: input.protection,
                        purpose: input.purpose, deployerMode: input.deployerMode,
                        ...(input.previewCompanionOfEnvironmentId === undefined ? {} : {
                            previewCompanionOfEnvironmentId: input.previewCompanionOfEnvironmentId }),
                        ...(input.managedRetention === undefined ? {} : { managedRetention: input.managedRetention }),
                        ...(input.deployerPrincipals === undefined ? {} : { deployerPrincipals: input.deployerPrincipals }),
                        controllerMachineId: input.controllerMachineId,
                        ...(input.preview === undefined ? {} : { preview: projectDeploymentPreviewReferenceV1(input.preview) }),
                        ...(previewDataTargetLinks.length ? { previewDataTargetLinks } : {}),
                        ...(input.buildMachineId === undefined ? {} : { buildMachineId: input.buildMachineId }),
                        definitionCommitment,
                        ...(input.copyFrom === undefined ? {} : { copyFrom: input.copyFrom, copyPlan: copy!.copyPlan,
                            copyIntentCommitment: definitionCommitment }),
                        ...environmentContent,
                        ...(input.firstTargetLink === undefined || runtimeLinkContent === undefined ? {} : { firstTargetLink: {
                            machines: input.firstTargetLink.machines,
                            ...runtimeLinkContent,
                        } }),
                    });
                    await host.assertCurrent(context);
                    context.signal?.throwIfAborted();
                    return prepared;
                } catch (error) {
                    return projectFailure(error, context.signal);
                }
            }
            return { content, definitionCommitment, publish };
        } catch (error) {
            return projectFailure(error, context.signal);
        }
    };
}

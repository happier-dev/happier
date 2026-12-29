import { deploymentUnavailableDiagnostic } from './deploymentFailure';
import { createHash } from 'node:crypto';
import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { ScmHostingPullRequestLifecycleV1 } from '@happier-dev/protocol';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { AutomationEventAdmitDefinitionSelectorV1 } from '@happier-dev/protocol/automations/automationEventV1';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { WorkflowDefinitionV1Schema, type WorkflowActionFieldBindingV1, type WorkflowBlock, type WorkflowCondition, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { DeploymentPreviewProvenanceV1Schema, deploymentPreviewHeadNeedsRedeployV1, readDeploymentManagedPreviewRuntimeV1, readDeploymentHostedPreviewReadinessV1, vercelDeploymentPreviewBranchScopeV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { DeploymentBindingsPatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { environmentSecretBindingIdentityV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { DeploymentPreviewDataSelectionV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1,
    DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import type { WorkflowActionTextBindingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { resolveWorkflowActionFieldBinding, WorkflowInputResolutionError } from '@/daemon/workflows/input';
import { admitPreviewEnvironmentForHost, admitPreviewManagedDataForHost, type PreviewManagedDataAdmissionHost } from './previewAdmissionForHost';
import type { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import type { PreviewNativeDataPlacementForHost } from './templates/previewCreate';
import type { readPreviewDomainForHost } from './previewDomainForHost';
import { PREVIEW_DATA_PROVISION_REQUEST } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import type { DeploymentTargetProviderNativeBranchV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

/** Admitted Forge lifecycle facts; generic deployment code carries no plugin event ids. */
export type PreviewLifecycleEventForHost = ScmHostingPullRequestLifecycleV1;
export type PreviewTemplateRefForHost = Readonly<{ serverId: string; environmentId: string }>;
export type PreviewWorkflowForHostInput = Readonly<{
    templateRef: PreviewTemplateRefForHost;
    event: PreviewLifecycleEventForHost;
    sourceEnrollment: AutomationEventAdmitDefinitionSelectorV1;
    occurrenceKey: string;
    expectedHeadSha?: string;
    /** Whose template the person saved; Create compares it again when it reads the template. */
    expectedOwner?: ArtifactOwnerV1;
    readEnvironment(reference: PreviewTemplateRefForHost): Promise<Pick<Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>, 'environment' | 'content' | 'targetLinks'>>;
    readTargetLink(reference: PreviewTemplateRefForHost & Readonly<{ targetLinkId: string }>): ReturnType<PreviewManagedDataAdmissionHost['readTargetLink']>;
    readTargetDeclaration: PreviewManagedDataAdmissionHost['readTargetDeclaration'];
    readProviderPreviewBranch?(request: Readonly<{ actionId: string; input: JsonValue }>): Promise<
        Readonly<{ kind: 'found'; branch: DeploymentTargetProviderNativeBranchV1 }> | Readonly<{ kind: 'refused'; reason: string }>>;

    readPreviewDomain?(input: Parameters<typeof readPreviewDomainForHost>[0]): ReturnType<typeof readPreviewDomainForHost>;
    readNativeDataPlacements?(input: Readonly<{
        selections: readonly DeploymentPreviewDataSelectionV1[];
        existingTemplate: Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>['content']['template'];
    }>): Promise<readonly PreviewNativeDataPlacementForHost[]>;
    readExistingPreview?(input: Readonly<{ templateRef: PreviewTemplateRefForHost; event: PreviewLifecycleEventForHost }>): Promise<Readonly<{
        environment: DeploymentEnvironmentHeaderV1; nativeData?: 'ready' | 'incomplete'; domainRevision?: number;
        /** What the preview has now, and which names belong to its own databases. */
        bindings?: DeploymentEnvironmentContentV1['bindings']; dataVariables?: readonly string[];
        targetLinks?: readonly DeploymentTargetLinkHeaderV1[];
        /** The Environments a finished first Run made before its data stopped, by block. */
        unfinished?: Readonly<Record<string, JsonValue>>;
    }> | null>;
    readServingHead?(): Promise<string | null>;
    readCurrentPullRequest(input: Readonly<{ templateRef: PreviewTemplateRefForHost; event: PreviewLifecycleEventForHost;
        sourceEnrollment: AutomationEventAdmitDefinitionSelectorV1 }>): Promise<PreviewLifecycleEventForHost | null>;
    readCloseDefinition?(input: Readonly<{ templateRef: PreviewTemplateRefForHost; event: PreviewLifecycleEventForHost }>): Promise<WorkflowDefinitionV1 | null>;
}>;
export type PreviewWorkflowForHostResult = Readonly<{ kind: 'available'; definition: WorkflowDefinitionV1 }>
    | Readonly<{ kind: 'skipped' | 'refused'; reason: string }>;

const literal = (value: JsonValue): Extract<WorkflowActionFieldBindingV1, { kind: 'literal' }> => ({ kind: 'literal', value });
const result = (blockId: string, ...path: (string | number)[]): Extract<WorkflowActionFieldBindingV1, { kind: 'result' }> => ({
    kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path,
});
const fields = (value: Readonly<Record<string, JsonValue>>): Record<string, WorkflowActionFieldBindingV1> =>
    Object.fromEntries(Object.entries(value).map(([name, value]) => [name, literal(value)]));
async function previewOperands(input: Readonly<Record<string, WorkflowActionFieldBindingV1>>, preview: JsonValue) {
    const operands: Record<string, WorkflowActionFieldBindingV1> = {};
    for (const [name, binding] of Object.entries(input)) {
        const value = await resolveWorkflowActionFieldBinding(binding, {
            inputs: { preview }, resolveResult: async () => { throw new WorkflowInputResolutionError('invalid_reference_scope'); },
            resolveWorkspace: async () => { throw new WorkflowInputResolutionError('invalid_reference_scope'); },
        });
        operands[name] = literal(value);
    }
    return operands;
}
function whenReady(conditions: readonly WorkflowCondition[]) {
    return conditions.length ? { onlyWhen: { kind: 'all' as const, conditions: [...conditions] } } : {};
}
/** The names a preview's own provider database is bound to. */
const PREVIEW_CONNECTION_VARIABLES = ['DATABASE_URL', 'DIRECT_URL'];
function previewConnectionBindings(saveId: string, path: readonly string[], blueprints: readonly JsonValue[] = []): WorkflowActionTextBindingV1 {
    const input: WorkflowActionTextBindingV1['input'] = [];
    const references: WorkflowActionTextBindingV1['document']['references'] = [];
    const token = (name: string, field: 'ref' | 'resourceRevision') => {
        const label = `${name} ${field}`;
        const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, String(input.length));
        const token = formatInlineReferenceTokenV1({ label, ref });
        input.push(result(saveId, ...path, 'connections', name, field));
        references.push({ kind: MENTION_KIND_V1.workflowInput, ref, label, token });
        return token;
    };
    const rows = PREVIEW_CONNECTION_VARIABLES.map(name =>
        `{"purpose":"variable","phase":"runtime","name":"${name}","source":{"kind":"secret","ref":${token(name, 'ref')},"resourceRevision":${token(name, 'resourceRevision')}}}`);
    return { kind: 'text', document: { text: `[${[...blueprints.map(row => JSON.stringify(row)), ...rows].join(',')}]`, references }, input };
}
function providerVariablesReady(blockId: string): WorkflowCondition[] {
    return [
        { kind: 'compare', operator: 'eq', left: result(blockId, 'providerVariables', 'persisted'), right: literal(true) },
        { kind: 'compare', operator: 'eq', left: result(blockId, 'providerVariables', 'failures'), right: literal([]) },
    ];
}

const samePreviewPullRequest = (current: PreviewLifecycleEventForHost, event: PreviewLifecycleEventForHost): boolean =>
    current.id === event.id && current.number === event.number
    && sameScmHostingRepositoryIdentity(current.baseRepository, event.baseRepository);

/** The same steps, on the Environments an earlier Run already made; null when they no longer fit the template. */
function continueCreatedPreview(blocks: readonly WorkflowBlock[], created: Readonly<Record<string, JsonValue>>): WorkflowBlock[] | null {
    let fits = true;
    const resolve = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(resolve);
        if (!isRecord(value)) return value;
        const producer = value.kind === 'result' && isRecord(value.producer) ? value.producer.blockId : undefined;
        if (typeof producer !== 'string' || !Object.hasOwn(created, producer) || !Array.isArray(value.path))
            return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry)]));
        const found = value.path.reduce<unknown>((from, key) => Array.isArray(from) || isRecord(from) ? Reflect.get(from, key) : undefined, created[producer]);
        fits &&= found !== undefined;
        return { kind: 'literal', value: found ?? null };
    };
    const rest = blocks.filter(block => !Object.hasOwn(created, block.id)).map(block => resolve(block) as WorkflowBlock);
    return fits ? rest : null;
}

/** Template intent and declared plugin policy compose ordinary Actions. Effect admission stays with each Action owner. */
export async function resolvePreviewWorkflowForHost(input: PreviewWorkflowForHostInput): Promise<PreviewWorkflowForHostResult> {
    const { templateRef, event, sourceEnrollment } = input;
    if (input.event.action === 'closed' || input.event.action === 'merged') {
        const current = await input.readCurrentPullRequest({ templateRef, event, sourceEnrollment });
        if (current && !samePreviewPullRequest(current, event)) return { kind: 'refused', reason: 'target_mismatch' };
        if (current && current.action !== 'closed' && current.action !== 'merged') {
            return { kind: 'skipped', reason: 'pull_request_reopened' };
        }
        const definition = await input.readCloseDefinition?.({ templateRef: input.templateRef, event: input.event });
        return definition ? { kind: 'available', definition } : { kind: 'skipped', reason: 'not_found' };
    }
    const template = await input.readEnvironment(input.templateRef);
    const policy = template.content.previewTemplate;
    if (!policy?.enabled) return { kind: 'skipped', reason: 'deployment_access_denied' };
    const admit = async (candidate: PreviewLifecycleEventForHost) => {
        const parsed = DeploymentPreviewProvenanceV1Schema.safeParse({ v: 1,
            templateEnvironmentId: input.templateRef.environmentId, runtimeTargetLinkId: policy.runtimeTargetLinkId,
            repository: candidate.baseRepository, headRepository: candidate.headRepository,
            pullRequestId: candidate.id, pullRequestNumber: candidate.number,
            author: { id: candidate.author.id, login: candidate.author.login },
        });
        if (!parsed.success) return { kind: 'refused' as const, reason: 'deployment_content_unavailable' };
        try {
            const admitted = await admitPreviewEnvironmentForHost({ content: { previewProvenance: parsed.data },
                templateEnvironmentId: input.templateRef.environmentId, projectSourceId: template.environment.projectSourceId,
            }, { readTemplate: async () => template });
            return { kind: 'admitted' as const, fork: admitted.fork, provenance: parsed.data };
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
                return { kind: 'refused' as const, reason: error.code };
            throw error;
        }
    };
    const current = await input.readCurrentPullRequest({ templateRef, event, sourceEnrollment });
    if (!current || current.action === 'closed' || current.action === 'merged') {
        return { kind: 'skipped', reason: 'pull_request_closed' };
    }
    if (!samePreviewPullRequest(current, event)) return { kind: 'refused', reason: 'target_mismatch' };
    const effectiveEvent = { ...current, action: event.action };
    const headSha = effectiveEvent.headSha;
    const headRef = effectiveEvent.headRef;
    if (input.expectedHeadSha !== undefined && headSha?.toLowerCase() !== input.expectedHeadSha) {
        return { kind: 'refused', reason: 'committed_revision_unavailable' };
    }
    if (!headSha || !headRef) return { kind: 'refused', reason: 'deployment_content_unavailable' };
    const admitted = await admit(effectiveEvent);
    if (admitted.kind !== 'admitted') return admitted;
    const { fork, provenance } = admitted;
    const runtime = template.targetLinks.find(link => link.id === policy.runtimeTargetLinkId);
    const hosted = runtime && readDeploymentManagedPreviewRuntimeV1(runtime) === 'vercel' ? runtime : undefined;
    if (hosted && (fork || policy.data.some(selection => selection.kind === 'template') || policy.domain))
        return { kind: 'refused', reason: 'unsupported_action' };
    if (effectiveEvent.action === 'synchronize' && input.readServingHead
        && !deploymentPreviewHeadNeedsRedeployV1(await input.readServingHead(), headSha)) {
        return { kind: 'skipped', reason: 'already_deployed' };
    }
    const requestKey = `preview-${createHash('sha256').update(JSON.stringify([
        input.templateRef.serverId, template.environment.id, effectiveEvent.id, headSha, input.occurrenceKey,
    ])).digest('hex')}`;
    const existing = fork ? null : await input.readExistingPreview?.({ templateRef: input.templateRef, event: effectiveEvent });
    const unfinished = existing?.nativeData === 'incomplete' ? existing.unfinished : undefined;
    const created = unfinished?.['preview-create'];
    const resuming = existing && isRecord(created) && created.environmentId === existing.environment.id ? existing : undefined;
    const finish = async (blocks: WorkflowBlock[], environmentId: WorkflowActionFieldBindingV1,
        domainRevision?: number, prerequisites: readonly WorkflowCondition[] = []): Promise<PreviewWorkflowForHostResult> => {
        if (policy.domain) {
            if (!input.readPreviewDomain) return { kind: 'refused', reason: 'deployment_unavailable' };
            const domain = await input.readPreviewDomain({ serverId: input.templateRef.serverId,
                templateEnvironmentId: template.environment.id, templateEnvironmentOwner: template.environment.owner,
                selection: policy.domain, pullRequestNumber: effectiveEvent.number });
            blocks.push(...previewDomainBlocks({ serverId: input.templateRef.serverId, requestKey, environmentId,
                content: domain.content, prerequisites, ...(domainRevision === undefined ? {} : { domainRevision }) }));
        }
        const continued = unfinished && resuming ? continueCreatedPreview(blocks, unfinished) : blocks;
        return continued ? { kind: 'available', definition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: continued }) }
            : { kind: 'refused', reason: 'restore_prepare_required' };
    };
    const deployInput = fields({
        serverId: input.templateRef.serverId,
        requestKey: `${requestKey}-deploy`,
        sha: headSha,
        whenBusy: 'supersede',
    });
    const pending = DeploymentBindingsPatchInputV1Schema.safeParse(unfinished?.hostedBindings);
    const resumedHostedLinkId = hosted ? resuming?.environment.runtimeTargetLinkId : undefined;
    const resumeHosted = resumedHostedLinkId && (pending.success || policy.data.length === 0);
    if (existing?.nativeData === 'incomplete' && !resumeHosted) {
        // Provider-native lookup can run again. A Happier-managed branch may already exist.
        if (!resuming || policy.data.some(selection => selection.kind === 'managed' && selection.ownership === 'happierManaged'))
            return { kind: 'refused', reason: 'restore_prepare_required' };
    } else if (existing) {
        if (!existing.environment.runtimeTargetLinkId) return { kind: 'refused', reason: 'target_mismatch' };
        // The template's variables as they are now. What only the preview has stays, and so does the connection to its own database.
        const pendingConnections = resumeHosted && pending.success ? pending.data.set.flatMap(binding => binding.purpose === 'variable'
            && PREVIEW_CONNECTION_VARIABLES.includes(binding.name) && binding.source.kind === 'secret' ? [binding] : []) : [];
        const changed = [...pendingConnections, ...policy.bindingBlueprints.filter(next => !(next.purpose === 'variable' && existing.dataVariables?.includes(next.name))
            && !(next.purpose === 'variable' && pendingConnections.some(binding => binding.name === next.name))
            && (existing.bindings ?? []).every(now => environmentSecretBindingIdentityV1(now) !== environmentSecretBindingIdentityV1(next)
                || now.purpose === 'variable' && !sameStrictJsonValue(now.source, next.source)
                    && !(now.source.kind === 'secret' && PREVIEW_CONNECTION_VARIABLES.includes(now.name))))];
        const syncVariables = changed.length > 0 || Boolean(resumeHosted);
        return finish([...syncVariables ? [{
            id: 'preview-variables', kind: 'action' as const, actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
            input: fields({ serverId: input.templateRef.serverId, environmentId: existing.environment.id,
                expectedRevision: existing.environment.revision, set: changed, remove: [] }),
        }] : [], {
            id: 'preview-deploy', kind: 'action', actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            ...whenReady(hosted && syncVariables ? providerVariablesReady('preview-variables') : []),
            input: { ...deployInput, ...fields({ environmentId: existing.environment.id, targetLinkId: existing.environment.runtimeTargetLinkId }) },
        }], literal(existing.environment.id), existing.domainRevision);
    }
    const createId = 'preview-create';
    const createInput = fields({ serverId: input.templateRef.serverId, projectSourceId: template.environment.projectSourceId,
            requestKey, mode: 'apply', name: `pr-${effectiveEvent.number}`, purpose: 'preview', protection: 'nonProduction',
            deployerMode: template.environment.deployerMode,
            ...(template.environment.deployerPrincipals ? { deployerPrincipals: template.environment.deployerPrincipals } : {}),
            preview: { templateEnvironmentId: template.environment.id, expectedTemplateRevision: template.environment.revision,
                runtimeTargetLinkId: policy.runtimeTargetLinkId, pullRequestId: effectiveEvent.id, headSha,
                provenance, ...(fork ? { sourceEnrollment } : {}),
                ...(input.expectedOwner ? { templateOwner: input.expectedOwner } : {}),
                ...(effectiveEvent.title ? { pullRequestTitle: effectiveEvent.title } : {}) },
        });
    const blocks: WorkflowBlock[] = [{ id: createId, kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
        input: createInput }];
    // The exact-head Create owns the fork's Deploy continuation, including synchronization.
    if (fork) return { kind: 'available', definition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks }) };
    let revision: WorkflowActionFieldBindingV1 = resuming ? literal(resuming.environment.revision) : result(createId, 'revision');
    let runtimeTargetLinkId: WorkflowActionFieldBindingV1 = resumedHostedLinkId
        ? literal(resumedHostedLinkId) : result(createId, 'runtimeTargetLinkId');
    if (hosted?.source.kind === 'plugin' && !resumedHostedLinkId) {
        const linked = await input.readTargetLink({ ...templateRef, targetLinkId: hosted.id });
        const readiness = readDeploymentHostedPreviewReadinessV1(template.environment, linked.provider);
        if (readiness.kind !== 'ready') return { kind: 'refused', reason: 'needs_git_access' };
        const { provider } = readiness;
        const { repository } = provider.repositoryAccess;
        if (repository && !sameScmHostingRepositoryIdentity(repository, effectiveEvent.baseRepository))
            return { kind: 'refused', reason: 'needs_git_access' };
        const linkId = 'preview-runtime-link';
        const providerEnvironment = { kind: 'native', selection: { kind: 'preview', gitBranch: headRef } };
        blocks.push({ id: linkId, kind: 'action', actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, input: {
            ...fields({ serverId: templateRef.serverId, requestKey: `${requestKey}-runtime`,
                source: hosted.source, targetId: hosted.source.contribution.localId, role: 'runtime', targetKind: hosted.targetKind, machines: [],
                ...(hosted.machineId && hosted.installationId ? { machineId: hosted.machineId, installationId: hosted.installationId } : {}) }),
            environmentId: result(createId, 'environmentId'), expectedRevision: revision,
            provider: { kind: 'object', fields: {
                credentialPrincipal: literal(provider.credentialPrincipal),
                providerIdentity: literal({ ...provider.providerIdentity, providerEnvironment: vercelDeploymentPreviewBranchScopeV1(headRef) }),
                providerEnvironment: literal(providerEnvironment), repositoryAccess: literal(provider.repositoryAccess),
                sourceMethod: literal('gitIntegration'),
                preparedNative: literal(provider.preparedNative),
            } },
        } });
        revision = result(linkId, 'revision');
        runtimeTargetLinkId = result(linkId, 'targetLinkId');
    }
    const nativeSelections = policy.data.filter(selection => selection.kind === 'template');
    const machine = runtime?.members[0];
    // Create admits the supported placement; the public copy owner admits the
    // source grant and destination. The producer only selects their executor.
    if (nativeSelections.length && !machine)
        return { kind: 'refused', reason: 'unsupported_action' };
    let nativePlacements: readonly PreviewNativeDataPlacementForHost[] = [];
    if (nativeSelections.length) {
        if (!input.readNativeDataPlacements) return { kind: 'refused', reason: 'unsupported_action' };
        try {
            nativePlacements = await input.readNativeDataPlacements({ selections: policy.data, existingTemplate: template.content.template });
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
                return error.code === 'deployment_unavailable'
                    ? deploymentUnavailableDiagnostic({ kind: 'refused' as const, reason: error.code }, 'deployment.preview.workflow.native_data_placement', 'native_failure', error)
                    : { kind: 'refused', reason: error.code };
            throw error;
        }
    }
    const companionId = 'preview-data-create';
    const companionRequired = nativePlacements.some(row => row.placement === 'companion');
    if (companionRequired) blocks.push({ id: companionId, kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
        input: { ...createInput, ...fields({ requestKey: `${requestKey}-data`, name: `pr-${effectiveEvent.number}-data`, purpose: 'standard' }),
            previewCompanionOfEnvironmentId: result(createId, 'environmentId') } });
    const preview: JsonValue = { name: `pr-${effectiveEvent.number}`, repository: effectiveEvent.baseRepository, pullRequestId: effectiveEvent.id,
        headRef, headSha,
        correlation: { repository: effectiveEvent.baseRepository, pullRequestId: effectiveEvent.id } };
    const managed = await admitPreviewManagedDataForHost(policy.data, {
        readTargetLink: targetLinkId => input.readTargetLink({ ...input.templateRef, targetLinkId }),
        readTargetDeclaration: source => input.readTargetDeclaration(source),
    });
    if (managed.kind === 'refused') return managed;
    const managedReady: WorkflowCondition[] = [];
    const bindsConnection = managed.targets.some(target => target.automaticConnection);
    let blueprints = hosted ? policy.bindingBlueprints.filter(binding => !bindsConnection
        || !PREVIEW_CONNECTION_VARIABLES.includes(binding.name)) : [];
    for (const [managedIndex, { index, selection, linked, target, principal, credentialRef, branch, automaticConnection }] of managed.targets.entries()) {
        let branchOperands: Record<string, WorkflowActionFieldBindingV1> = {};
        let saveOperands: Record<string, WorkflowActionFieldBindingV1> = {};
        try {
            if (branch.kind === 'happierManaged') branchOperands = await previewOperands(branch.previewInput, preview);
            if (automaticConnection) {
                saveOperands = {
                    ...await previewOperands(automaticConnection.previewInput, { ...preview, audience: { accountGrants: [principal.accountId] } }),
                    ...fields({ ...(selection.database === undefined ? {} : { database: selection.database }),
                        ...(selection.role === undefined ? {} : { role: selection.role }) }),
                };
            }
        } catch (error) {
            if (error instanceof WorkflowInputResolutionError) return { kind: 'refused', reason: error.code };
            throw error;
        }
        const branchId = `preview-data-${index}`;
        const linkId = `preview-data-link-${index}`;
        let targetLink: WorkflowActionFieldBindingV1 = result(createId, 'previewDataTargets', managedIndex, 'targetLinkId');
        let targetLinkRevision: WorkflowActionFieldBindingV1 = result(createId, 'previewDataTargets', managedIndex, 'targetLinkRevision');
        if (resuming) {
            const captured = isRecord(created) && Array.isArray(created.previewDataTargets) ? created.previewDataTargets[managedIndex] : undefined;
            const active = isRecord(captured) && resuming.targetLinks?.find(link => link.id === captured.targetLinkId
                && link.environmentId === resuming.environment.id && link.role === 'data' && link.targetKind === target.targetKind);
            if (!active) return { kind: 'refused', reason: 'restore_prepare_required' };
            targetLink = literal(active.id);
            targetLinkRevision = literal(active.revision);
        }
        const { displayName: _displayName, ...parentBranchRef } = selection.parentBranchRef;
        const afterPreviousData = whenReady(managedReady);
        const scope = { v: 1, serverId: input.templateRef.serverId, credentialRef, credentialPrincipal: principal,
            providerIdentity: linked.provider.providerIdentity, providerEnvironment: linked.provider.providerEnvironment,
            ...(linked.provider.repositoryAccess ? { repositoryAccess: linked.provider.repositoryAccess } : {}),
            ...(linked.provider.preparedNative ? { preparedNative: linked.provider.preparedNative } : {}) };
        let providerIdentity: WorkflowActionFieldBindingV1 = result(branchId, 'providerIdentity');
        let providerEnvironment: WorkflowActionFieldBindingV1 = result(branchId, 'providerEnvironment');
        if (branch.kind === 'providerNative') {
            if (!input.readProviderPreviewBranch) return { kind: 'refused', reason: 'deployment_target_role_unavailable' };
            const found = await input.readProviderPreviewBranch({ actionId: branch.list.actionId, input: {
                ...scope, environmentId: template.environment.id, expectedRevision: template.environment.revision,
                targetLinkId: linked.header.id, expectedTargetLinkRevision: linked.header.revision,
                providerNativePreview: { repository: effectiveEvent.baseRepository, pullRequestNumber: effectiveEvent.number, headRef,
                    ...(effectiveEvent.baseRepositoryId ? { repositoryId: effectiveEvent.baseRepositoryId } : {}) },
            } });
            if (found.kind === 'refused') return found;
            providerIdentity = literal(found.branch.providerIdentity);
            providerEnvironment = literal(found.branch.providerEnvironment);
        } else {
            blocks.push({ id: branchId, kind: 'action', actionId: branch.create.actionId, ...afterPreviousData, input: {
                ...branchOperands, ...(automaticConnection?.saveDuringCreate ? saveOperands : {}),
                ...fields({ ...scope, parentBranchRef }),
                environmentId: result(createId, 'environmentId'), expectedRevision: revision,
                targetLinkId: targetLink, expectedTargetLinkRevision: targetLinkRevision,
            } });
        }
        blocks.push({ id: linkId, kind: 'action', actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, ...afterPreviousData, input: {
            ...fields({ serverId: input.templateRef.serverId, requestKey: `${requestKey}-data-${index}`,
                targetId: target.id, source: target.source, role: 'data', targetKind: target.targetKind, machines: [],
                ...(linked.header.machineId ? { machineId: linked.header.machineId, installationId: linked.header.installationId! } : {}) }),
            environmentId: result(createId, 'environmentId'), expectedRevision: revision,
            replacesLinkId: targetLink, expectedTargetLinkRevision: targetLinkRevision,
            provider: { kind: 'object', fields: { credentialPrincipal: literal(principal),
                providerIdentity, providerEnvironment,
                ...(linked.provider.repositoryAccess ? { repositoryAccess: literal(linked.provider.repositoryAccess) } : {}),
                ...(linked.provider.preparedNative ? { preparedNative: literal(linked.provider.preparedNative) } : {}),
                ...(linked.provider.data ? { data: literal(linked.provider.data) } : {}) } },
        } });
        revision = result(linkId, 'revision');
        if (automaticConnection) {
            const saveId = automaticConnection.saveDuringCreate ? branchId : `preview-data-save-${index}`;
            const savePath = automaticConnection.saveDuringCreate ? ['connectionSave'] : [];
            const bindId = `preview-data-bind-${index}`;
            if (!automaticConnection.saveDuringCreate) {
                blocks.push({ id: saveId, kind: 'action', actionId: automaticConnection.save.actionId, ...afterPreviousData, input: {
                    ...saveOperands, ...fields({ v: 1, serverId: input.templateRef.serverId, credentialRef, credentialPrincipal: principal }),
                    providerIdentity, providerEnvironment,
                    environmentId: result(createId, 'environmentId'), expectedRevision: revision,
                    targetLinkId: result(linkId, 'targetLinkId'), expectedTargetLinkRevision: result(linkId, 'targetLinkRevision'),
                } });
            }
            managedReady.push({ kind: 'compare', operator: 'eq', left: result(saveId, ...savePath, 'status'), right: literal('complete') });
            blocks.push({ id: bindId, kind: 'action', actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, ...whenReady(managedReady), input: {
                serverId: literal(input.templateRef.serverId),
                environmentId: result(createId, 'environmentId'),
                expectedRevision: revision,
                set: previewConnectionBindings(saveId, savePath, blueprints),
                remove: literal([]),
            } });
            revision = result(bindId, 'revision');
            blueprints = [];
            if (hosted) managedReady.push(...providerVariablesReady(bindId));
        }
    }
    if (hosted && !bindsConnection) {
        const bindId = 'preview-variables';
        blocks.push({ id: bindId, kind: 'action', actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, ...whenReady(managedReady), input: {
            serverId: literal(templateRef.serverId), environmentId: result(createId, 'environmentId'),
            expectedRevision: revision, set: literal(blueprints), remove: literal([]),
        } });
        managedReady.push(...providerVariablesReady(bindId));
    }
    const copied: string[] = [];
    const provisioned: string[] = [];
    if (nativeSelections.length) {
        for (const placement of ['repository', 'companion'] as const) {
            const selected = nativePlacements.filter(row => row.placement === placement);
            if (!selected.length) continue;
            const destinationCreateId = placement === 'repository' ? createId : companionId;
            const id = placement === 'repository' ? 'preview-data-provision' : 'preview-data-companion-provision';
            if (selected.some(({ selectionIndex }) => {
                const choice = policy.data[selectionIndex];
                return choice?.kind === 'template' && !choice.copyFrom;
            })) provisioned.push(id);
            blocks.push({ id,
                kind: 'action', actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, ...whenReady(managedReady), input: {
                    ...fields({ serverId: input.templateRef.serverId,
                        ...(placement === 'repository' ? { sha: headSha } : {}) }),
                    requestKey: literal(`${requestKey}${PREVIEW_DATA_PROVISION_REQUEST}${placement}`),
                    environmentId: result(destinationCreateId, 'environmentId'), targetLinkId: result(destinationCreateId, 'runtimeTargetLinkId'),
                    services: { kind: 'list', items: selected.map((_, index) => result(destinationCreateId, 'previewNativeData', index, 'service')) },
                } });
        }
        let repositoryIndex = 0;
        let companionIndex = 0;
        for (const [index, placement] of nativePlacements.entries()) {
            const selection = policy.data[placement.selectionIndex];
            const destinationCreateId = placement.placement === 'repository' ? createId : companionId;
            const destinationIndex = placement.placement === 'repository' ? repositoryIndex++ : companionIndex++;
            if (selection?.kind !== 'template' || !selection.copyFrom) continue;
            if (!machine?.installationId) return { kind: 'refused', reason: 'unsupported_action' };
            const source = selection.copyFrom;
            const currentId = index === 0 ? 'preview-data-current' : `preview-data-current-${index}`;
            const prepareId = `preview-copy-${index}-prepare`;
            const confirmId = `preview-copy-${index}-confirm`;
            const prior = copied.at(-1);
            const copyReady = whenReady(prior ? [...managedReady, { kind: 'compare', operator: 'eq',
                left: result(prior, 'verified'), right: literal(true) }] : managedReady);
            blocks.push({ id: currentId, kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
                ...copyReady, input: {
                    serverId: literal(input.templateRef.serverId), environmentId: result(destinationCreateId, 'environmentId'),
                } });
            const copyInput: Record<string, WorkflowActionFieldBindingV1> = {
                ...fields({ serverId: input.templateRef.serverId, machineId: machine.machineId,
                    installationId: machine.installationId,
                    ...(source.deploymentId === undefined ? {} : { deploymentId: source.deploymentId }),
                    source: { kind: 'repository', snapshotId: source.snapshotId,
                        ...(source.backupOperationId ? { backupOperationId: source.backupOperationId } : {}),
                        origin: { environmentId: source.environmentId, targetLinkId: source.targetLinkId } } }),
                environmentId: result(destinationCreateId, 'environmentId'), targetLinkId: result(destinationCreateId, 'runtimeTargetLinkId'),
                expectedRevision: result(currentId, 'environment', 'revision'),
                destination: { kind: 'object', fields: {
                    kind: literal('database'),
                    service: result(destinationCreateId, 'previewNativeData', destinationIndex, 'service'),
                    database: result(destinationCreateId, 'previewNativeData', destinationIndex, 'database'),
                } },
            };
            blocks.push({ id: prepareId, kind: 'action', actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
                ...copyReady, input: { ...copyInput, mode: literal('prepare') } });
            blocks.push({ id: confirmId, kind: 'action', actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
                ...copyReady, input: { ...copyInput, mode: literal('confirm'),
                    prepareOperationId: result(prepareId, 'operationId') } });
            copied.push(confirmId);
        }
    }
    const readiness = [
        ...managedReady,
        ...provisioned.map(deploymentSettledCondition),
        ...copied.map(id => ({ kind: 'compare' as const, operator: 'eq' as const,
            left: result(id, 'verified'), right: literal(true) })),
    ];
    const dataReady = whenReady(readiness);
    if (companionRequired) {
        blocks.push({ id: 'preview-data-connect-current', kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
            ...dataReady, input: {
                serverId: literal(input.templateRef.serverId), environmentId: result(createId, 'environmentId'),
            } });
        blocks.push({ id: 'preview-data-connect', kind: 'action', actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
            ...dataReady, input: {
                serverId: literal(input.templateRef.serverId), environmentId: result(createId, 'environmentId'),
                expectedRevision: result('preview-data-connect-current', 'environment', 'revision'),
                set: result(companionId, 'previewNativeBindings'), remove: literal([]),
            } });
    }
    blocks.push({ id: 'preview-deploy', kind: 'action', actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, input: {
        ...deployInput,
        environmentId: result(createId, 'environmentId'), targetLinkId: runtimeTargetLinkId,
    }, ...dataReady });
    return finish(blocks, result(createId, 'environmentId'), existing?.domainRevision, readiness);
}

function deploymentSettledCondition(blockId: string) {
    return { kind: 'any' as const, conditions: ['succeeded', 'running_unverified'].map(state => ({
        kind: 'compare' as const, operator: 'eq' as const, left: result(blockId, 'state'), right: literal(state),
    })) };
}

function previewDomainBlocks(input: Readonly<{
    serverId: string; requestKey: string; environmentId: WorkflowActionFieldBindingV1;
    content: Awaited<ReturnType<typeof readPreviewDomainForHost>>['content']; domainRevision?: number;
    prerequisites: readonly WorkflowCondition[];
}>): WorkflowBlock[] {
    const afterDeploy = whenReady([...input.prerequisites, deploymentSettledCondition('preview-deploy')]);
    const current = (...path: (string | number)[]): Extract<WorkflowActionFieldBindingV1, { kind: 'result' }> => ({
        kind: 'result', producer: { blockId: 'preview-domain-current', scope: { kind: 'outer', levels: 1 } }, path,
    });
    return [{ id: 'preview-domain-current', kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
        ...afterDeploy, input: { serverId: literal(input.serverId), environmentId: input.environmentId } },
    { id: 'preview-domain-links', kind: 'loop', ...afterDeploy,
        repetition: { kind: 'items', items: result('preview-domain-current', 'targetLinks'),
            execution: 'sequential', failurePolicy: 'fail_stop' }, body: [{
            id: 'preview-domain-add', kind: 'action', actionId: DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1,
            onlyWhen: { kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value', path: ['id'] },
                right: current('environment', 'runtimeTargetLinkId') }, input: {
                ...fields({ serverId: input.serverId, requestKey: `${input.requestKey}-domain`, content: projectNativeJsonValueForTransport(input.content),
                    ...(input.domainRevision === undefined ? {} : { expectedDomainRevision: input.domainRevision }) }),
                environmentId: current('environment', 'id'), domainId: current('environment', 'id'),
                expectedRevision: current('environment', 'revision'), targetLinkId: { kind: 'item', field: 'value', path: ['id'] },
                expectedTargetLinkRevision: { kind: 'item', field: 'value', path: ['revision'] },
            },
        }] }];
}

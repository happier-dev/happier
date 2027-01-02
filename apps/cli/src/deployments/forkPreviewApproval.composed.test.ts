import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentBindingsSetStorageInputV1Schema } from '@happier-dev/protocol/deployments/deploymentStorageInputsV1';
import * as installationStore from '@/daemon/identity/store';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { ActionsSettingsV1Schema, type ActionExecutorContext } from '@happier-dev/protocol';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { prepareHostReviewedChildPolicyV1, prepareHostReviewedChildrenV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleApproval';
import { prepareForkPreviewCreateForHost } from './forkPreviewCreateForHost';
import { resolvePreviewWorkflowForHost } from './previewWorkflowForHost';
import { resolveWorkflowActionFieldBinding } from '@/daemon/workflows/input';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DeploymentEnvironmentCreateInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { AutomationEventAdmitDefinitionSelectorV1Schema, AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationEventV1';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { GITHUB_BROKER_WATCHER_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import * as machineRegistration from '@/daemon/machineIdentity/machineRegistrationStore';
import { DeploymentEnvironmentCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';

afterEach(() => vi.restoreAllMocks());

const sourceEnrollment = AutomationEventAdmitDefinitionSelectorV1Schema.parse({ automationId: 'automation-1',
    triggerId: 'preview-trigger', triggerRevision: 7, sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631' });

function fixture(scenario: Readonly<{ inventory: 'complete' | 'partial'; productionPage: number; existing?: boolean;
    sameRepository?: boolean; allowCreate?: boolean; privateForkSelections?: boolean; domain?: boolean; domainRefused?: boolean;
    originHome?: string; omitEnrollment?: boolean }>) {
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
    const template = createDeploymentEnvironmentDetailV1();
    template.environment.serverId = 'srv_home';
    template.environment.id = 'template';
    template.environment.owner = { kind: 'account', accountId: 'owner' };
    template.environment.createdByAccountId = 'owner';
    template.environment.contentArtifactId = 'template-content';
    template.environment.buildMachineId = scenario.allowCreate ? 'host' : 'builder';
    template.content.previewTemplate = { v: 1, enabled: true, forkPreviews: 'approveEachCommit', repository,
        runtimeTargetLinkId: template.environment.runtimeTargetLinkId!, domain: null, bindingBlueprints: scenario.sameRepository ? [
            { purpose: 'variable', phase: 'runtime', name: 'REVIEW_APP', source: { kind: 'value', value: 'selected-blueprint' } },
        ] : [], data: [] };
    if (scenario.domain) template.content.previewTemplate.domain = { domainId: 'template-domain',
        templateSlug: 'app', hostnamePattern: 'pr-{number}-{template-slug}' };
    if (scenario.privateForkSelections) {
        template.content.bindings = [createDeploymentSecretVariableBindingV1({ name: 'PARENT_SECRET', phase: 'runtime',
            resourceId: 'parent-secret', resourceRevision: 1 })];
        template.content.previewTemplate.bindingBlueprints = [
            createDeploymentSecretVariableBindingV1({ name: 'BLUEPRINT_SECRET', phase: 'runtime', resourceId: 'blueprint-secret', resourceRevision: 1 }),
            { purpose: 'variable', phase: 'runtime', name: 'PARENT_DATABASE', source: { kind: 'reference',
                environmentId: 'production-database', export: 'database', via: 'privateNetwork' } },
            { purpose: 'variable', phase: 'runtime', name: 'PREVIEW_LABEL', source: { kind: 'value', value: 'reviewed-public-value' } },
        ];
        template.content.previewTemplate.data = [{ kind: 'managed', dataTargetLinkId: 'production-database',
            ownership: 'happierManaged', parentBranchRef: { providerProjectId: 'project', branchId: 'production' } }];
    }
    for (const row of template.targetLinks) {
        row.targetLink.environmentId = template.environment.id;
        row.targetLink.machines = ['host'];
        row.targetLink.members = [{ machineId: 'host', installationId: 'installation-host', state: 'active' }];
    }
    const root = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: 'srv_home', projectSourceId: template.environment.projectSourceId,
        requestKey: 'fork-create-a', protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
        controllerMachineId: 'host', buildMachineId: template.environment.buildMachineId, contentArtifactId: 'fork-content', contentHeaderVersion: 1,
        contentBodyVersion: 1, preview: { templateEnvironmentId: template.environment.id,
            expectedTemplateRevision: template.environment.revision, runtimeTargetLinkId: template.environment.runtimeTargetLinkId,
            pullRequestId: '17' }, firstTargetLink: { contentArtifactId: 'fork-link', contentHeaderVersion: 1,
            contentBodyVersion: 1, machines: [{ machineId: 'host', installationId: 'installation-host' }] } });
    const forkContent = { ...template.content, previewTemplate: undefined, bindings: [],
        ...(scenario.omitEnrollment ? {} : { previewSourceEnrollment: sourceEnrollment }),
        definition: { kind: 'repository', ref: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: [] } },
        previewProvenance: { v: 1, templateEnvironmentId: template.environment.id,
            runtimeTargetLinkId: template.environment.runtimeTargetLinkId, repository,
            headRepository: scenario.sameRepository ? repository : { ...repository, repository: 'contributor/app' }, pullRequestId: '17', pullRequestNumber: 17,
            author: { id: 'contributor', login: 'contributor' } } };
    let forkEnvironment = { ...template.environment, id: 'fork-child', purpose: 'preview' as const,
        protection: 'nonProduction' as const, contentArtifactId: 'fork-content',
        previewTemplateEnvironmentId: template.environment.id, previewRepositoryId: 'repository',
        previewPullRequestId: '17', previewTargetLinkId: template.environment.runtimeTargetLinkId };
    const mutations: string[] = [];
    let currentHead = 'a'.repeat(40);
    const readCurrentPullRequest = async () => ({ enrollment: sourceEnrollment, current: {
        id: forkContent.previewProvenance.pullRequestId, number: forkContent.previewProvenance.pullRequestNumber,
        action: 'synchronize' as const, headSha: currentHead,
        headRepository: forkContent.previewProvenance.headRepository, baseRepository: repository,
        headRef: 'topic', baseRef: 'main', author: { ...forkContent.previewProvenance.author, kind: 'human' as const },
    } });
    const { pluginId } = GITHUB_BROKER_WATCHER_V1.service;
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    const materialization = { pluginId, machineId: 'host', materializationId: 'github-materialization' };
    const eventRef = { pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
    const eventDeclarationRelease = { release: { pluginId, version: '1.0.0' },
        archiveDigestSha256: `sha256:${'a'.repeat(64)}` };
    const enrollmentReads: Array<typeof sourceEnrollment | undefined> = [];
    // The test provider gives the plugin-bridge response. The installed host still opens the
    // enrollment through its real Home transport and protected-content codec.
    const pluginLease = {
        source: 'active', durableRevision: 1, release: async () => {},
        registry: {
            contributes: { automationEligibleEvents: [] },
            activateContributionsOnDemand: async () => {},
            resolveCurrentPluginMaterializationRef: () => materialization,
            readPluginOccurrenceId: () => occurrenceId, isPluginOccurrenceCurrent: () => true,
            readPluginSourceCustody: () => ({ kind: 'managed', immutableGenerationId: 'github-generation', installSource: 'archive' }),
            targetActionInvocations: { readCurrentGithubPreviewSource: async () => (await readCurrentPullRequest()).current },
        },
    } as PluginRuntimeRegistryLease;
    const native = vi.fn(async (_request: unknown, _snapshot: unknown) => { throw new Error('Native acquisition test boundary'); });
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Unapproved fork acquired provider'); });
    const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(79));
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    const identity = { version: 1 as const,
        installationId: 'installation-host', createdAt: 1, publicKey: Buffer.from(keys.publicKey).toString('base64url'),
        privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
    vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue(identity);
    vi.spyOn(machineRegistration, 'readActiveMachineId').mockResolvedValue('host');
    const installation = { machineId: 'host', installationId: 'installation-host',
        publicKey: Buffer.from(keys.publicKey).toString('base64url') };
    const published = new Map<string, Record<string, unknown>>();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200,
            data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        const id = path.split('/').at(-1)!;
        if (published.has(id)) return { status: 200, data: published.get(id) };
        const target = template.targetLinks.find(row => row.targetLink.contentArtifactId === id);
        if (id !== 'fork-content' && id !== 'fork-content-next' && id !== 'template-content' && id !== 'domain-content' && !target) throw new Error(`Unexpected read ${path}`);
        return { status: 200, data: { id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({
                kind: id === 'domain-content' ? DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 : target ? DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 : DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Fork preview' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(id === 'domain-content'
                ? { hostname: '*.preview.test', target: { service: 'app', containerPort: 8080, path: '/app' } }
                : target ? target.content : id === 'template-content' ? template.content
                : id === 'fork-content-next' ? { ...forkContent, definition: { ...forkContent.definition, ref: 'b'.repeat(40) } } : forkContent) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        if (url === `https://home.test${AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1}`) {
            const request = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(body);
            expect(request.previewEnvironmentId).toBe(template.environment.id);
            enrollmentReads.push(request.input.definition);
            if (request.input.definition !== undefined) expect(request.input.definition).toEqual(sourceEnrollment);
            return { status: 200, data: { kind: 'page', revision: '1', eventDeclarationRelease, nextCursor: null,
                definitions: [{ ...sourceEnrollment, eventRef, sourceContractVersion: 1, payloadSchema: { type: 'object' },
                    deploymentPreview: { serverId: template.environment.serverId, environmentId: template.environment.id },
                    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
                    storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain', binding: { v: 1, ...sourceEnrollment, triggerKind: 'pluginEvent', eventRef },
                        definition: { v: 1, sourceInstanceId: 'github:repository:41', sourceConfig: {},
                            displayLabel: 'GitHub PR previews', filter: null, maximumObservationAgeMs: null },
                    }) }] } };
        }
        if (url !== 'https://home.test/v1/artifacts' || !body || typeof body !== 'object'
            || !('id' in body) || typeof body.id !== 'string') throw new Error('Unexpected Artifact publication');
        mutations.push('POST /v1/artifacts');
        published.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(request.url!).pathname;
        const projection = new URL(request.url!).searchParams.get('projection');
        const sourceId = template.environment.projectSourceId;
        if (request.method === 'GET' && path === `/v1/projects/sources/${sourceId}`) return { status: 200,
            data: { ok: true, canManage: true, source: { id: sourceId, revision: 1, name: 'Project',
                owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner' } } };
        if (request.method === 'GET' && path === `/v1/projects/${sourceId}/deployment-defaults`) return { status: 200,
            data: { ok: true, projectSourceId: sourceId, sourceRevision: 1, revision: 0, content: null } };
        if (request.method === 'GET' && projection === 'approvalScope') {
            const environment = path.endsWith('/fork-child') ? forkEnvironment : template.environment;
            return { status: 200, data: { ok: true, environment: { id: environment.id, purpose: environment.purpose,
                projectSourceId: environment.projectSourceId,
                ...('previewTemplateEnvironmentId' in environment ? { previewTemplateEnvironmentId: environment.previewTemplateEnvironmentId } : {}) } } };
        }
        if (request.method === 'GET' && path === '/v1/deployments/environments/template') return { status: 200,
            data: { ok: true, environment: template.environment, targetLinks: template.targetLinks.map(row => row.targetLink) } };
        if (request.method === 'GET' && path === '/v1/deployments/environments/template/domains/template-domain' && scenario.domainRefused)
            return { status: 403, data: { error: 'action_forbidden' } };
        if (request.method === 'GET' && path === '/v1/deployments/environments/template/domains/template-domain')
            return { status: 200, data: { ok: true, environmentId: template.environment.id, revision: template.environment.revision,
                domain: { v: 1, id: 'template-domain', environmentId: 'template',
                targetLinkId: template.environment.runtimeTargetLinkId, revision: 1, state: 'active', contentArtifactId: 'domain-content',
                contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 } } };
        if (request.method === 'GET' && path === '/v1/deployments/environments/fork-child') return { status: 200,
            data: { ok: true, environment: forkEnvironment,
                secretScope: { status: 'ready', reason: 'secret_scope_current', requiredGrantCount: 0, missingGrantCount: 0 },
                targetLinks: template.targetLinks.map(row => ({ ...row.targetLink, environmentId: 'fork-child' })) } };
        if (request.method === 'GET' && path === '/v1/deployments/environments/fork-child/deployments') return { status: 200,
            data: { ok: true, items: [], nextCursor: null } };
        if (request.method === 'GET' && path === '/v1/deployments/environments') {
            const query = new URL(request.url!).searchParams;
            if (!query.has('machineId')) return { status: 200,
                data: { ok: true, items: scenario.existing ? [forkEnvironment] : [], nextCursor: null, coverage: 'complete' } };
            const builder = query.get('machineId') === 'builder';
            const secondPage = query.get('cursor') === 'production-page';
            return { status: 200, data: { ok: true,
                items: builder && scenario.productionPage && secondPage ? [{ ...template.environment, protection: 'production' }] : [],
                nextCursor: builder && scenario.productionPage && !secondPage ? 'production-page' : null,
                coverage: scenario.inventory } };
        }
        mutations.push(`${request.method} ${path}`);
        if (scenario.allowCreate && request.method === 'POST' && path === '/v1/deployments/environments') {
            const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = DeploymentEnvironmentCreateInputV1Schema.parse(request.data);
            forkEnvironment = { ...forkEnvironment, contentArtifactId, contentHeaderVersion, contentBodyVersion };
            return { status: 200, data: { ok: true, environmentId: forkEnvironment.id,
                revision: forkEnvironment.revision, runtimeTargetLinkId: forkEnvironment.runtimeTargetLinkId } };
        }
        if (scenario.allowCreate && request.method === 'POST' && path.endsWith('/secret-launch-admission')) {
            const admitted = { machineId: installation.machineId, installationId: installation.installationId,
                ...(await machineSecretGrantTestKeys(keys.secretKey)).wire };
            return { status: 200, data: { ok: true, grants: [], bindingPreparation: {
                runtimeInstallations: [admitted], buildInstallation: admitted,
            } } };
        }
        if (scenario.allowCreate && request.method === 'POST' && path.endsWith('/bindings')) {
            const bound = DeploymentBindingsSetStorageInputV1Schema.parse(request.data);
            forkEnvironment = { ...forkEnvironment, contentArtifactId: bound.contentArtifactId,
                contentHeaderVersion: bound.contentHeaderVersion, contentBodyVersion: bound.contentBodyVersion,
                revision: forkEnvironment.revision + 1 };
            return { status: 200, data: { ok: true, environmentId: forkEnvironment.id, revision: forkEnvironment.revision } };
        }
        throw new Error('Unapproved fork mutation');
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const owner = createDaemonDeploymentActionDeps({ credentials: { token, encryption: null }, serverId: 'srv_home',
        serverHttpBaseUrl: 'https://home.test', machineId: 'host', runtime: { acquire: native, acquireCandidate: native },
        acquirePluginRuntimeRegistryLease: async () => pluginLease,
        resolveRequesterIdentity: async () => ({ kind: 'owner_person', requester: { serverId: 'srv_home', accountId: 'owner',
            machineId: 'host', installationId: 'installation-host' } }) });
    // Approval persistence and HTTP/native/provider IO are the genuine boundaries.
    const approvals: ApprovalRequestV2[] = [];
    const stored = new Map<string, ApprovalRequestV2>();
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...owner,
        approvalsCreate: async ({ request }) => {
            const parsed = ApprovalRequestV2Schema.parse(structuredClone(request));
            const artifactId = approvals.length ? `fork-approval-${approvals.length + 1}` : 'fork-approval';
            approvals.push(parsed); stored.set(artifactId, parsed); return { artifactId, request: parsed };
        },
        approvalsGet: async ({ artifactId }) => structuredClone(stored.get(artifactId) ?? null),
        approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
            const prior = stored.get(artifactId);
            if (!prior) throw new Error('Missing approval Artifact');
            const next = ApprovalRequestV2Schema.parse(request);
            const transition = decideApprovalRequestTransition(prior, next, { expectedStatus });
            if (transition.ok) stored.set(artifactId, structuredClone(next));
            return transition;
        },
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
            accountId: 'owner', machineId: 'host', serverId: 'home',
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: scenario.originHome ?? 'srv_home', machineId: 'host' }),
            resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token, encryption: null }, serverApiUrl: 'https://home.test' }),
            isAccountCurrent: async () => (await axios.get('https://home.test/v1/account/encryption', {
                headers: { Authorization: `Bearer ${token}` },
            })).status === 200,
            listAccountApiTokens: async () => { throw new Error('A present person has no API-token origin'); },
        }),
    });
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner',
        actionRequestId: 'fork-invocation',
        actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home',
        externalActionTarget: { kind: 'machine', machineId: 'host' },
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'host',
            installationId: 'installation-host', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            'deployments.environments.create': ['cli'], 'deployments.deploy': ['cli'] } }) };
    return { executor, owner, root, forkContent, context, approvals, stored, mutations, native, provider, forkEnvironment, template,
        async reopenPreview() {
            const artifacts = createCredentialedAccountArtifactStore({ token, encryption: null }, { serverIdentityId: 'srv_home' });
            const artifact = await runWithServerHttpBaseUrl('https://home.test', () => artifacts.read(forkEnvironment.contentArtifactId, {
                prepareRecipients: false, includeSharedAudience: false,
            }));
            return readDeploymentEnvironmentArtifactV1(forkEnvironment, artifact);
        },
        setCurrentHead: (head: string) => { currentHead = head; }, readCurrentPullRequest, enrollmentReads };
}

it('refuses a stale fork Create before review or any mutation', async () => {
    const { executor, root, context, approvals, mutations, native, setCurrentHead } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true });
    setCurrentHead('b'.repeat(40));
    const result = await executor.execute('deployments.environments.create', root, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(approvals).toEqual([]);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('refuses a fork Create with a different reviewed author identity for the same head', async () => {
    const { executor, root, forkContent, context, approvals, mutations, native } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true });
    const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: root.serverId,
        projectSourceId: root.projectSourceId, requestKey: root.requestKey, mode: 'apply',
        purpose: root.purpose, protection: root.protection, deployerMode: root.deployerMode,
        preview: { ...root.preview, headSha: forkContent.definition.ref,
            provenance: { ...forkContent.previewProvenance, author: { id: 'different-author', login: 'contributor' } } },
    });
    const result = await executor.execute('deployments.environments.create', authored, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(approvals).toEqual([]);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('refuses an approved fork Create when the retained head moves before execution', async () => {
    const { executor, root, forkContent, context, stored, mutations, native, setCurrentHead, enrollmentReads } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true });
    const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: root.serverId,
        projectSourceId: root.projectSourceId, requestKey: root.requestKey, mode: 'apply',
        purpose: root.purpose, protection: root.protection, deployerMode: root.deployerMode,
        preview: { ...root.preview, provenance: forkContent.previewProvenance, headSha: forkContent.definition.ref } });
    const proposed = await executor.execute('deployments.environments.create', authored, context);
    expect(proposed).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const review = await executor.execute('approval.request.get', { artifactId: 'fork-approval' }, { ...context, surface: 'ui' });
    expect(review).toMatchObject({ ok: true, result: { request: { preview: { hostReviewedContent: {
        preview: { headSha: forkContent.definition.ref },
    } } } } });
    expect(enrollmentReads).toEqual([undefined]);
    const published = [...mutations];
    setCurrentHead('b'.repeat(40));
    await executor.execute('approval.request.decide', { artifactId: 'fork-approval', decision: 'approve' },
        { ...context, surface: 'ui' });
    expect(stored.get('fork-approval')?.execution).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(enrollmentReads).toEqual([undefined, sourceEnrollment]);
    expect(mutations).toEqual(published);
    expect(native).not.toHaveBeenCalled();
});

it('refuses an approved fork Create when its template moved to another owner after the review', async () => {
    const { executor, root, forkContent, context, stored, mutations, native, template } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true });
    const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: root.serverId,
        projectSourceId: root.projectSourceId, requestKey: root.requestKey, mode: 'apply',
        purpose: root.purpose, protection: root.protection, deployerMode: root.deployerMode,
        preview: { ...root.preview, provenance: forkContent.previewProvenance, headSha: forkContent.definition.ref,
            templateOwner: template.environment.owner } });
    const proposed = await executor.execute('deployments.environments.create', authored, context);
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const published = [...mutations];
    template.environment.owner = { kind: 'team', teamId: 'team' };
    await executor.execute('approval.request.decide', { artifactId: 'fork-approval', decision: 'approve' },
        { ...context, surface: 'ui' });
    expect(stored.get('fork-approval')?.execution).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
    expect(mutations).toEqual(published);
    expect(native).not.toHaveBeenCalled();
});

it('opens legacy protected preview content and refuses a prepared fork with no retained enrollment', async () => {
    const { executor, root, context, approvals, mutations, enrollmentReads } = fixture({ inventory: 'complete',
        productionPage: 0, omitEnrollment: true });
    const result = await executor.execute('deployments.environments.create', root, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
    expect(approvals).toEqual([]);
    expect(enrollmentReads).toEqual([]);
    expect(mutations).toEqual([]);
});

it('refuses replay on a different Home while keeping the local routing profile distinct from Home identity', async () => {
    const { executor, root, context, native, mutations } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true, originHome: 'srv_other' });
    const proposed = await executor.execute('deployments.environments.create', root, context);
    expect(proposed, proposed.ok ? undefined : proposed.errorCode).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    await executor.execute('approval.request.decide', { artifactId: 'fork-approval', decision: 'approve' },
        { ...context, surface: 'ui' });
    expect(native).not.toHaveBeenCalled();
    expect(mutations).toEqual([]);
});

it.each([false, true])('retains the real fork preparation person demand until its exact accepted replay (%s)', async accepted => {
    const { owner, root, forkContent, context, mutations, native, readCurrentPullRequest } = fixture({ inventory: 'complete', productionPage: 0 });
    const prepared = await prepareForkPreviewCreateForHost({ prepared: root, checkCurrentBeforeReview: !accepted,
        content: DeploymentEnvironmentContentV1Schema.parse(forkContent), context }, {
        storage: owner.deploymentAction!,
        readEnvironment: async () => { throw new Error('Fresh preview must not read an existing child'); },
        readCurrentPullRequest,
    });
    const retained = { prepared };
    const result = await prepareHostReviewedChildrenV1({ ...retained, actionId: 'deployments.environments.create',
        input: root, context: accepted ? { ...context,
            approvedActionReplay: { hostReviewedChildren: { children: prepared.children } } } : context,
        deps: owner, approvalReplay: accepted, approvalScope: { kind: 'environment', environmentId: 'template' },
        isSameHome: () => true,
        invokePreparationChild: async () => { throw new Error('Preparation must not invoke an effect'); },
        admitChildCredentialScope: async () => null,
    });
    expect(result).toMatchObject({ reviewRequired: !accepted,
        ...(accepted ? {} : { requiredByPolicy: true }) });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it.each([
    { name: 'requires exact-head review despite saved waivers', inventory: 'complete', productionPage: 0 },
    { name: 'refuses hidden co-resident workloads', inventory: 'partial', productionPage: 0 },
    { name: 'refuses a builder hosting Production on a later inventory page', inventory: 'complete', productionPage: 2 },
] as const)('$name before child/source/build/data effects', async scenario => {
    const { executor, root, context, approvals, mutations, native, provider } = fixture(scenario);
    const result = await executor.execute('deployments.environments.create', root, context);
    expect(result, JSON.stringify({ result, mutations })).toMatchObject(scenario.inventory === 'complete' && !scenario.productionPage
        ? { ok: true, result: { kind: 'approval_request_created', artifactId: 'fork-approval' } }
        : { ok: false, errorCode: 'deployment_access_denied' });
    expect(approvals).toHaveLength(scenario.inventory === 'complete' && !scenario.productionPage ? 1 : 0);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
});

it('requires a new approval for a new fork head', async () => {
    const { executor, root, context, approvals, mutations, native, setCurrentHead } = fixture({ inventory: 'complete', productionPage: 0 });
    const first = await executor.execute('deployments.environments.create', root, context);
    setCurrentHead('b'.repeat(40));
    const second = await executor.execute('deployments.environments.create', { ...root,
        requestKey: 'fork-create-b', contentArtifactId: 'fork-content-next' }, context);
    expect(first).toMatchObject({ ok: true, result: { artifactId: 'fork-approval' } });
    expect(second).toMatchObject({ ok: true, result: { artifactId: 'fork-approval-2' } });
    expect(approvals.map(request => request.actionArgs)).toMatchObject([
        { contentArtifactId: 'fork-content' }, { contentArtifactId: 'fork-content-next' },
    ]);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('carries fork consent through the existing UI review and rejects that review for another head', async () => {
    const { executor, root, context, approvals, mutations, native, setCurrentHead } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true, privateForkSelections: true });
    const ui = { ...context, surface: 'ui' as const, interactivePresentation: 'unavailable' as const };
    const review = await executor.execute('deployments.environments.create', root, ui);
    expect(review, JSON.stringify(review)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required',
        details: { review: expect.anything(), reviewDigest: expect.any(String) } });
    if (review.ok || !review.details || typeof review.details.reviewDigest !== 'string') throw new Error('Expected fork review');
    expect(mutations).toEqual([]);
    expect(approvals).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    const confirmation = { actionId: 'deployments.environments.create' as const,
        inputDigest: computeActionInputApprovalDigestV1('deployments.environments.create', root),
        reviewDigest: review.details.reviewDigest, requestId: ui.actionRequestId!, accountId: 'owner', serverId: ui.serverIdentityId!,
        target: ui.externalActionTarget! };
    const changed = { ...root, requestKey: 'fork-create-b', contentArtifactId: 'fork-content-next' };
    setCurrentHead('b'.repeat(40));
    const stale = await executor.execute('deployments.environments.create', changed, { ...ui,
        presentUserConfirmation: { ...confirmation,
            inputDigest: computeActionInputApprovalDigestV1('deployments.environments.create', changed) } });
    expect(stale, JSON.stringify(stale)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    setCurrentHead('a'.repeat(40));
    const accepted = await executor.execute('deployments.environments.create', root, { ...ui, presentUserConfirmation: confirmation });
    expect(native, JSON.stringify(accepted)).toHaveBeenCalledTimes(1);
    expect(native.mock.calls[0]?.[1]).toMatchObject({ content: {
        bindings: [{ purpose: 'variable', phase: 'runtime', name: 'PREVIEW_LABEL',
            source: { kind: 'value', value: 'reviewed-public-value' } }],
    } });
    expect(native.mock.calls[0]?.[1]).not.toMatchObject({ content: { template: expect.anything() } });
    expect(mutations.filter(path => path.endsWith('/bindings'))).toEqual(['POST /v1/deployments/environments/fork-child/bindings']);
    expect(approvals).toEqual([]);
});

it.each([
    { case: 'unavailable', inventory: 'partial', productionPage: 0 },
    { case: 'currentProduction', inventory: 'complete', productionPage: 2 },
    { case: 'proposedProduction', inventory: 'complete', productionPage: 0, protection: 'production' },
] as const)('refuses saving fork opt-in when execution eligibility is unavailable or Production ($case)', async scenario => {
    const { executor, context, template, mutations, native, stored } = fixture(scenario);
    const environment = template.environment;
    // Refused before anyone is asked, so there is no approval to decide.
    const result = await executor.execute('deployments.environments.update', { serverId: 'home', environmentId: environment.id,
        expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
        contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
        patch: { previewTemplate: template.content.previewTemplate,
            ...('protection' in scenario ? { protection: scenario.protection } : {}) } }, { ...context,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'deployments.environments.update': ['cli'] } }) });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    expect(mutations).toEqual([]);
    expect(stored.has('fork-approval')).toBe(false);
    expect(native).not.toHaveBeenCalled();
});

it.each([
    { action: 'opened', title: undefined },
    { action: 'opened', title: 'Add preview' },
    { action: 'synchronize', title: 'Add preview' },
] as const)('creates a same-repository PR preview for $action with title $title', async ({ action, title }) => {
    const { executor, context, template, approvals, mutations, native, reopenPreview } = fixture({
        inventory: 'complete', productionPage: 0, sameRepository: true, allowCreate: true,
    });
    const futureSettings = { schedule: ['once', null, { enabled: false }] };
    template.content = { ...template.content, futureSettings };
    const { environment, content } = template;
    environment.revision = 4;
    environment.protection = 'production';
    environment.controllerMachineId = 'host';
    const repository = content.previewTemplate!.repository;
    content.previewTemplate = { ...content.previewTemplate!, forkPreviews: 'off', bindingBlueprints: [] };
    const composed = await resolvePreviewWorkflowForHost({
        templateRef: { serverId: environment.serverId, environmentId: environment.id },
        occurrenceKey: action, sourceEnrollment, readCurrentPullRequest: async ({ event }) => event,
        event: { id: '17', number: 1, action, ...(title === undefined ? {} : { title }),
            headSha: (action === 'opened' ? 'a' : 'b').repeat(40), headRef: 'topic', baseRef: 'main',
            baseRepository: repository, headRepository: repository, author: { id: 'owner', login: 'owner', kind: 'human' } },
        readEnvironment: async () => ({ environment, content, targetLinks: template.targetLinks.map(row => row.targetLink) }),
        readTargetLink: async () => { throw new Error('No data targets selected'); },
        readTargetDeclaration: async () => { throw new Error('No data targets selected'); },
    });
    if (composed.kind !== 'available') throw new Error(composed.reason);
    const step = composed.definition.blocks[0];
    if (step?.kind !== 'action' || step.actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1) {
        throw new Error('Expected PR preview Create as the first Workflow step');
    }
    const input = Object.fromEntries(await Promise.all(Object.entries(step.input).map(async ([field, binding]) =>
        [field, await resolveWorkflowActionFieldBinding(binding, { inputs: {},
            resolveResult: async () => { throw new Error('Create is the first step'); },
            resolveWorkspace: async () => { throw new Error('Preview Create uses the template'); },
        })])));
    const workflowContext = {
        ...context, ...buildWorkflowActionContext({ runId: 'preview-run',
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } }),
    };
    const child = { action: step.actionId, role: 'workflow.step', input: normalizeStrictJsonValue(input) };
    const policy = prepareHostReviewedChildPolicyV1(child, workflowContext);
    if (!policy) throw new Error('Expected saved Workflow child policy');
    const port = createHostReviewedChildPortV1({ actionId: 'execution.run.action',
        input: { runId: 'preview-run', actionId: child.action, input }, context: workflowContext,
        plan: { children: [child] }, policies: [policy], reviewAdmitted: true,
        execute: (input, context, actionId) => executor.execute(actionId, input, context) });
    const created = await port.invoke(child);
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { ok: true, environmentId: 'fork-child' } });
    const reopened = await reopenPreview();
    expect(reopened).toMatchObject({ ok: true, content: { definition: { kind: 'repository' } } });
    if (!reopened.ok) throw new Error('Expected the opened preview Environment');
    expect(reopened.content).not.toHaveProperty('futureSettings');
    expect(mutations.filter(path => path === 'POST /v1/deployments/environments')).toHaveLength(1);
    expect(approvals).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('folds explicit same-repository preview blueprint binding policy into Create before allocating its child', async () => {
    const { executor, root, context, approvals, mutations, native } = fixture({
        inventory: 'complete', productionPage: 0, sameRepository: true,
    });
    const result = await executor.execute('deployments.environments.create', root, { ...context,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'deployments.environments.create': { approvalRequiredSurfaces: ['cli'] } } }) });
    expect(result, JSON.stringify({ result, mutations })).toMatchObject({ ok: true,
        result: { kind: 'approval_request_created', artifactId: 'fork-approval' } });
    expect(approvals[0]?.preview).toMatchObject({ hostReviewedChildren: { children: expect.arrayContaining([
        expect.objectContaining({ action: 'deployments.bindings.set', role: 'preview.bindings' }),
    ]) } });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('reviews the selected fork preview Domain before allocating the child or activating its route', async () => {
    const { executor, root, context, approvals, mutations, native } = fixture({
        inventory: 'complete', productionPage: 0, domain: true,
    });
    const result = await executor.execute('deployments.environments.create', root, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(approvals[0]?.preview).toMatchObject({ hostReviewedChildren: { children: expect.arrayContaining([
        expect.objectContaining({ action: 'deployments.domains.add', role: 'template.domain:preview' }),
    ]) } });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('preserves the Home Domain refusal through preview preparation before any child effect', async () => {
    const { executor, root, context, mutations, native } = fixture({
        inventory: 'complete', productionPage: 0, domain: true, domainRefused: true,
    });
    const result = await executor.execute('deployments.environments.create', root, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'action_forbidden',
        error: 'action_forbidden (home_deployment_http_forbidden)' });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('routes an existing fork child synchronization through a new Create review', async () => {
    const { executor, root, context, approvals, mutations, native } = fixture({ inventory: 'complete', productionPage: 0, existing: true });
    const result = await executor.execute('deployments.environments.create', root, context);
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(approvals).toHaveLength(1);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('refuses direct Deploy of a fork child before fetching source or building images', async () => {
    const { executor, context, mutations, native, forkEnvironment } = fixture({ inventory: 'complete', productionPage: 0, existing: true });
    const result = await executor.execute('deployments.deploy', { serverId: 'srv_home', environmentId: forkEnvironment.id,
        targetLinkId: forkEnvironment.runtimeTargetLinkId, requestKey: 'bypass', sha: 'a'.repeat(40) }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('keeps exact-head review when saved Workflow consent issues Create as a reviewed child', async () => {
    const { executor, root, context, approvals, mutations, native, stored } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true });
    const child = { action: 'deployments.environments.create' as const, role: 'workflow.step', input: normalizeStrictJsonValue(root) };
    const policy = prepareHostReviewedChildPolicyV1(child, context);
    if (!policy) throw new Error('Expected saved Workflow child policy');
    // The real APPR-CHILD issuer represents existing saved Workflow consent;
    // the fork's own current domain demand must still run at Create admission.
    const port = createHostReviewedChildPortV1({ actionId: 'execution.run.action',
        input: { runId: 'saved-workflow', actionId: child.action, input: root }, context,
        plan: { children: [child] }, policies: [policy], reviewAdmitted: true,
        execute: (input, context, actionId) => executor.execute(actionId, input, context) });
    const result = await port.invoke(child);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(approvals).toHaveLength(1);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    const decided = await executor.execute('approval.request.decide', { artifactId: 'fork-approval', decision: 'approve' },
        { ...context, surface: 'ui' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { ok: true } });
    expect(native, JSON.stringify({ execution: stored.get('fork-approval')?.execution, mutations })).toHaveBeenCalledTimes(1);
    expect(mutations).toEqual(['POST /v1/deployments/environments']);
});

it.each([false, true])('allows only the accepted exact-head Create to reach source preparation (existing child: %s)', async existing => {
    const { executor, root, context, mutations, native, stored } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true, existing });
    const requested = await executor.execute('deployments.environments.create', root, context);
    expect(requested).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    const decided = await executor.execute('approval.request.decide', { artifactId: 'fork-approval', decision: 'approve' },
        { ...context, surface: 'ui' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { ok: true } });
    expect(stored.get('fork-approval')?.decision).toMatchObject({ kind: 'approve', decidingAccountId: 'owner' });
    // Stop at the genuine native source/image acquisition boundary; the real
    // preparation and exact reviewed-child issuer must have reached it first.
    expect(native, JSON.stringify({ execution: stored.get('fork-approval')?.execution, mutations })).toHaveBeenCalledTimes(1);
    expect(mutations).toEqual(existing ? [] : ['POST /v1/deployments/environments']);
});

it('reports Production eligibility before trying to list watcher accounts', async () => {
    const { executor, context, template, mutations, approvals } = fixture({
        inventory: 'complete', productionPage: 2,
    });
    const environment = template.environment;
    const result = await executor.execute('deployments.environments.update', { serverId: 'home', environmentId: environment.id,
        expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
        contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
        mode: 'preview', previewWatcher: 'options', patch: { previewTemplate: template.content.previewTemplate } },
    { ...context, surface: 'ui' });
    expect(result).toMatchObject({ ok: false, errorCode: 'deployment_access_denied',
        details: { forkEligibility: { kind: 'ineligible', reason: 'production_workload' } } });
    expect(mutations).toEqual([]);
    expect(approvals).toEqual([]);
});

it('refuses an eligible fork policy without a watcher Event before saving', async () => {
    const { executor, context, template, mutations, approvals } = fixture({
        inventory: 'complete', productionPage: 0,
    });
    const environment = template.environment;
    const result = await executor.execute('deployments.environments.update', { serverId: 'home', environmentId: environment.id,
        expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
        contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
        patch: { previewTemplate: template.content.previewTemplate } }, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
    expect(mutations).toEqual([]);
    expect(approvals).toEqual([]);
});

it.each([
    { inventory: 'complete', productionPage: 0, kind: 'eligible' },
    { inventory: 'partial', productionPage: 0, kind: 'unavailable' },
    { inventory: 'complete', productionPage: 2, kind: 'ineligible' },
] as const)('prepares proposed fork policy with canonical $kind eligibility without saving', async scenario => {
    const { executor, context, template, mutations, native, approvals } = fixture(scenario);
    const environment = template.environment;
    const result = await executor.execute('deployments.environments.update', { serverId: 'home', environmentId: environment.id,
        expectedRevision: environment.revision, contentArtifactId: environment.contentArtifactId,
        contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
        mode: 'preview', patch: { previewTemplate: template.content.previewTemplate } }, { ...context, surface: 'ui' });
    expect(result).toMatchObject({ ok: true, result: { ok: true, forkEligibility: { kind: scenario.kind } } });
    expect(mutations).toEqual([]);
    expect(approvals).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

it('prepares approved fork Deploy with only reviewed public blueprints and no inherited secrets or data', async () => {
    const { executor, root, context, native, mutations, provider, stored } = fixture({ inventory: 'complete',
        productionPage: 0, allowCreate: true, privateForkSelections: true });
    const requested = await executor.execute('deployments.environments.create', root, context);
    expect(requested).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    await executor.execute('approval.request.decide', { artifactId: 'fork-approval', decision: 'approve' },
        { ...context, surface: 'ui' });
    expect(native, JSON.stringify({ execution: stored.get('fork-approval')?.execution, mutations })).toHaveBeenCalledTimes(1);
    expect(native.mock.calls[0]?.[1]).toMatchObject({ content: {
        bindings: [{ purpose: 'variable', phase: 'runtime', name: 'PREVIEW_LABEL',
            source: { kind: 'value', value: 'reviewed-public-value' } }],
    } });
    const snapshot = native.mock.calls[0]?.[1];
    expect(snapshot).not.toMatchObject({ content: { template: expect.anything() } });
    expect(mutations.filter(path => path.endsWith('/bindings'))).toEqual(['POST /v1/deployments/environments/fork-child/bindings']);
    // Ordinary Home feature metadata is not a provider/data acquisition.
    expect(provider.mock.calls.every(([url]) => String(url) === 'https://home.test/v1/features')).toBe(true);
});

it('enforces fork PR currentness before review and before admitted Create/Deploy effects', async () => {
    const { owner, root, forkContent, context, mutations, native } = fixture({ inventory: 'complete', productionPage: 0, allowCreate: true });
    const parsedContent = DeploymentEnvironmentContentV1Schema.parse(forkContent);
    const provenance = parsedContent.previewProvenance!;
    const openCurrent = {
        id: provenance.pullRequestId, number: provenance.pullRequestNumber, action: 'synchronize' as const,
        headSha: 'a'.repeat(40), baseRepository: provenance.repository, headRepository: provenance.headRepository,
        author: { ...provenance.author, login: 'renamed-contributor', kind: 'human' as const },
    };

    // Preparation refuses when the exact PR reader reports closed or a moved head SHA.
    await expect(prepareForkPreviewCreateForHost({ prepared: root, content: parsedContent, context, checkCurrentBeforeReview: true }, {
        storage: owner.deploymentAction!,
        readEnvironment: async () => { throw new Error('Unexpected existing environment read'); },
        readCurrentPullRequest: async () => ({ enrollment: sourceEnrollment, current: null }),
    })).rejects.toMatchObject({ code: 'approval_stale' });

    await expect(prepareForkPreviewCreateForHost({ prepared: root, content: parsedContent, context, checkCurrentBeforeReview: true }, {
        storage: owner.deploymentAction!,
        readEnvironment: async () => { throw new Error('Unexpected existing environment read'); },
        readCurrentPullRequest: async () => ({ enrollment: sourceEnrollment, current: { ...openCurrent, headSha: 'e'.repeat(40) } }),
    })).rejects.toMatchObject({ code: 'approval_stale' });

    // Admitted execution re-checks PR currentness before Create/Deploy.
    let currentPr: typeof openCurrent | null = openCurrent;
    const invoked: unknown[] = [];
    const prepared = await prepareForkPreviewCreateForHost({ prepared: root, content: parsedContent, context, checkCurrentBeforeReview: true }, {
        storage: owner.deploymentAction!,
        readEnvironment: async () => { throw new Error('Unexpected existing environment read'); },
        create: async () => ({ ok: true, result: { ok: true, environmentId: 'fork-child', revision: 1, runtimeTargetLinkId: 'runtime-1' } }),
        readCurrentPullRequest: async () => ({ enrollment: sourceEnrollment, current: currentPr }),
    });
    const child = { action: 'deployments.deploy' as const, role: 'preview.deploy', input: normalizeStrictJsonValue({
        serverId: root.serverId, environmentId: 'fork-child', targetLinkId: 'runtime-1',
        requestKey: `${root.requestKey}-deploy`, sha: 'a'.repeat(40), whenBusy: 'supersede',
    }) };
    const port = createHostReviewedChildPortV1({ actionId: 'deployments.environments.create',
        input: root, context, plan: { children: prepared.children }, policies: [{
            action: 'deployments.deploy', role: 'preview.deploy',
            admit: async () => true,
        }], reviewAdmitted: true,
        execute: async (input, _ctx, actionId) => {
            invoked.push({ action: actionId, input });
            return { ok: true as const, result: { ok: true, environmentId: 'fork-child', revision: 2, deploymentId: 'dep-1', deploymentRevision: 1, state: 'succeeded' } };
        } });
    const admittedContext: ActionExecutorContext = { ...context, hostReviewedChild: port };

    const okResult = await prepared.executeAdmittedAction!({ context: admittedContext, input: prepared.input ?? root });
    expect(okResult).toMatchObject({ ok: true });
    expect(invoked).toEqual([{
        action: 'deployments.deploy',
        input: child.input,
    }]);

    // If PR moves to a new SHA or closes after approval, admitted execution refuses before any Create/Deploy effect.
    invoked.length = 0;
    currentPr = { ...openCurrent, headSha: 'f'.repeat(40) };
    await expect(prepared.executeAdmittedAction!({ context: admittedContext, input: prepared.input ?? root }))
        .rejects.toMatchObject({ code: 'approval_stale' });
    expect(invoked).toEqual([]);

    currentPr = null;
    await expect(prepared.executeAdmittedAction!({ context: admittedContext, input: prepared.input ?? root }))
        .rejects.toMatchObject({ code: 'approval_stale' });
    expect(invoked).toEqual([]);
    expect(mutations).toEqual([]);
    expect(native).not.toHaveBeenCalled();
});

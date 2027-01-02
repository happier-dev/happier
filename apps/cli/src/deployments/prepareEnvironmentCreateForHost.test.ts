import axios from 'axios';
import { requireLiveDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { createHash, randomBytes } from 'node:crypto';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreateInputV1Schema,
    DeploymentEnvironmentGetResultV1Schema, signAccountContentKeyBindingV1, environmentSecretBindingIdentityV1,
    type ActionExecutorContext } from '@happier-dev/protocol';
import { ArtifactAccessGrantSetInputV1Schema, ArtifactAccessGrantMutationResponseV1Schema,
    ArtifactAccessRecipientCensusResponseV1Schema, ArtifactRecipientKeyEnvelopeCommitInputV1Schema,
    ArtifactRecipientKeyEnvelopeCommitResponseV1Schema,
    type ArtifactRecipientKeyEnvelopeCommitInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/deployment-protocol';
import { DeploymentTargetV1Schema } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { actionSchema as supabaseDataActionSchema } from '../../../../packages/plugins/deployment-supabase/src/data/schemas';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { buildItemSharesKvKeyV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { createEnvironmentCreatePlannerForHost, resolveEnvironmentCreateCopyForHost,
    resolveEnvironmentCreatePreviewForHost } from './prepareEnvironmentCreateForHost';
import { createPrepareEnvironmentContentForHost } from './prepareEnvironmentContentForHost';
import { createCliDeploymentActionDeps } from './createCliDeploymentActionDeps';
import { admitRequesterAccountActionContext, projectRequesterAccountActionAuthorization,
    readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { ExternalActionExecutionAuthorizationV1Schema,
    createDeploymentEnvironmentContentArtifactIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { createDeploymentArtifactForHost } from './createArtifactForHost';
import { environmentSecretMarkV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';

afterEach(() => vi.restoreAllMocks());

function createPrepareEnvironmentCreateForHost(host: Parameters<typeof createEnvironmentCreatePlannerForHost>[0]) {
    const planCreate = createEnvironmentCreatePlannerForHost(host);
    return async (request: Parameters<typeof planCreate>[0]) => {
        const plan = await planCreate(request, false);
        return 'errorCode' in plan ? plan : plan.publish(request.context);
    };
}

const environmentHomeId = 'srv_environment_create_test';

function createArtifactStore(credentials: StoredCredentials, homeId = environmentHomeId) {
    return createCredentialedAccountArtifactStore(credentials, { serverIdentityId: homeId });
}

async function currentnessForCredentials(mode: 'plain' | 'e2ee', credentials: StoredCredentials, homeId = environmentHomeId) {
    return mode === 'plain' || !credentials.encryption ? createAccountEncryptionCurrentnessFixture({ mode })
        : createAccountSealCurrentnessFixture(credentials, homeId);
}

it.each(['plain', 'e2ee'] as const)('prepares %s Environment content for a Session requester on another Account’s Machine', async mode => {
    const accountId = 'session-requester';
    const custodianAccountId = 'installed-account';
    const makeToken = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token: makeToken(accountId), encryption: mode === 'plain' ? null
        : { type: 'legacy', secret: new Uint8Array(32).fill(12) } };
    const installed: StoredCredentials = { token: makeToken(custodianAccountId), encryption: null };
    const currentness = await currentnessForCredentials(mode, credentials);
    const baseUrl = 'https://review-session.test';
    const machine = { kind: 'machine' as const, machineId: 'controller' };
    const installationId = 'controller-installation';
    const requestId = 'create-from-session';
    const sessionId = 'requester-session';
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
        accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: environmentHomeId, machineId: machine.machineId, installationId, accountEncryptionMode: mode,
        actionId: 'deployments.environments.create', requestId, requestEnvelopeDigest: 'a'.repeat(43), target: machine,
        sessionActionSource: { machineId: machine.machineId, installationId },
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'turn', callerPermissionMode: null, requestId },
    } });
    const headers = { Authorization: `Bearer ${credentials.token}` };
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        expect(config?.headers?.Authorization).toBe(headers.Authorization);
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
        throw new Error(`Unexpected read ${path}`);
    });
    const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
        expect(url).toBe(`${baseUrl}/v1/artifacts`);
        expect(config?.headers?.Authorization).toBe(headers.Authorization);
        if (!body || typeof body !== 'object' || !('id' in body)) throw new Error('Expected Artifact Create input');
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const authorization = await projectRequesterAccountActionAuthorization({ authorization: root, serverIdentityId: environmentHomeId,
        bootstrap: { credentials, serverHttpBaseUrl: baseUrl, isCurrent: async () => true, getBoundSessionId: () => sessionId,
            attribution: { accountId, serverId: 'home', machineId: machine.machineId, installationId } } });
    if (!authorization) throw new Error('Expected admitted Session requester');
    const artifacts = readRequesterDeploymentArtifactStore(authorization);
    if (!artifacts) throw new Error('Expected admitted requester Artifact store');
    const prepare = createPrepareEnvironmentCreateForHost({ credentials: installed, accountArtifacts: artifacts,
        serverHttpBaseUrl: baseUrl, async assertCurrent() {}, resolveRequestHeaders: () => headers });
    const request = { input: DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'source',
        name: 'Session draft', requestKey: requestId, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
        controllerMachineId: machine.machineId, retainPreviousDeployments: 1,
        definition: { from: 'compose', document: 'services:\n  web:\n    image: nginx:alpine\n', services: ['web'], profiles: [] },
    }), projectOwner: { kind: 'account' as const, accountId } };
    await expect(prepare({ ...request, context: { externalActionExecutionAuthorization: root } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'client_required' });
    expect(writes).not.toHaveBeenCalled();
    const prepared = await prepare({ ...request, context: { externalActionExecutionAuthorization: authorization } });
    expect(DeploymentEnvironmentCreateInputV1Schema.safeParse(prepared).success, JSON.stringify(prepared)).toBe(true);
    expect(prepared).toMatchObject({ definitionCommitment: expect.any(String), contentHeaderVersion: 1, contentBodyVersion: 1 });
    expect(writes).toHaveBeenCalledTimes(1);
});

it.each(['plain', 'e2ee'] as const)('prepares %s preview intent from the selected template before writing child content', async mode => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
        : { type: 'legacy', secret: new Uint8Array(32).fill(61) } };
    const currentness = await currentnessForCredentials(mode, credentials);
    const artifacts = new Map<string, Record<string, unknown>>();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200,
            data: currentness };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
        const artifact = artifacts.get(decodeURIComponent(path.slice('/v1/artifacts/'.length)));
        if (!artifact) throw new Error(`Unexpected Artifact read: ${path}`);
        return { status: 200, data: artifact };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        expect(url).toBe('https://home.test/v1/artifacts');
        if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected Artifact');
        artifacts.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
    const template = createDeploymentEnvironmentDetailV1();
    template.environment.id = 'preview-template';
    template.environment.owner = { kind: 'account', accountId: 'owner' };
    template.content.secretAnchor = { value: 'A'.repeat(43) };
    template.targetLinks[0]!.targetLink.environmentId = template.environment.id;
    template.environment.projectSourceId = 'source';
    template.environment.revision = 7;
    template.environment.runtimeTargetLinkId = template.targetLinks[0]!.targetLink.id;
    template.content.definition = { kind: 'repository', ref: 'main', compose: {
        path: 'deploy/compose.yaml', profiles: [], services: ['app'], primaryService: 'app' } };
    template.content.previewTemplate = { v: 1, enabled: true, forkPreviews: 'off', repository,
        runtimeTargetLinkId: template.environment.runtimeTargetLinkId,
        domain: { domainId: 'selected-domain', templateSlug: 'app', hostnamePattern: 'pr-{number}-{template-slug}' }, bindingBlueprints: [
            { purpose: 'variable', phase: 'runtime', name: 'PREVIEW_LABEL', source: { kind: 'value', value: 'review-app' } },
            { purpose: 'variable', phase: 'runtime', name: 'PREVIEW_URL', source: { kind: 'deploymentFact', fact: 'domainUrl', domainId: 'selected-domain' } },
        ], data: [] };
    const providerContent = DeploymentTargetLinkProviderContentV1Schema.parse({
        credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: {
            consumer: { pluginId: 'happier.deploy.supabase', localId: 'branches-create' }, purpose: 'deploy-manage' },
            target: { kind: 'account', account: { service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, accountId: 'connection' } } },
        providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'parent' },
        providerEnvironment: { kind: 'native', selection: { branchId: 'parent' } },
    });
    const sourceDataArtifact = await runWithServerHttpBaseUrl('https://home.test', () => createDeploymentArtifactForHost({
        artifacts: createArtifactStore(credentials), owner: { kind: 'account', accountId: 'owner' },
        projectSourceId: template.environment.projectSourceId, environmentId: template.environment.id,
        async assertCurrent() {}, content: { header: { kind: 'deployment-target-link.v1', title: 'Parent data' },
            body: JSON.stringify(providerContent) } }));
    const sourceDataLink = createDeploymentTargetLinkHeaderV1({ id: 'template-data', environmentId: template.environment.id,
        role: 'data', source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.supabase', localId: 'database' } },
        targetKind: 'postgres', machines: [], members: [], contentArtifactId: sourceDataArtifact.artifactId });
    template.targetLinks.push({ targetLink: sourceDataLink, content: providerContent });
    const managedSelection = { kind: 'managed' as const, dataTargetLinkId: sourceDataLink.id,
        ownership: 'happierManaged' as const, parentBranchRef: { providerProjectId: 'project', branchId: 'native-branch-id' } };
    template.content.previewTemplate.data.push(managedSelection);
    template.content.bindings = [createDeploymentSecretVariableBindingV1({ name: 'PRODUCTION_SECRET', phase: 'runtime',
        resourceId: 'production-secret', resourceRevision: 1 })];
    template.content.ingress = { kind: 'cloudflareTunnel' };
    const confirmedSecretRecipients = [{ accountId: 'owner', c: 'sealed-list' }];
    template.content.confirmedSecretRecipients = confirmedSecretRecipients;
    const provenance = { v: 1 as const, templateEnvironmentId: template.environment.id,
        runtimeTargetLinkId: template.environment.runtimeTargetLinkId, repository, headRepository: repository,
        pullRequestId: 'pr-identity', pullRequestNumber: 44, author: { id: 'contributor', login: 'contributor' } };
    const authored = { serverId: 'home', projectSourceId: 'source', requestKey: 'preview-create', purpose: 'preview',
        protection: 'nonProduction', deployerMode: 'managers', preview: {
            templateEnvironmentId: template.environment.id, expectedTemplateRevision: 7, pullRequestId: provenance.pullRequestId,
            runtimeTargetLinkId: provenance.runtimeTargetLinkId, headSha: 'a'.repeat(40), provenance } };
    const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse(authored);
    const host = { credentials, accountArtifacts: createArtifactStore(credentials), serverHttpBaseUrl: 'https://home.test', async assertCurrent() {},
        resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
        // Persistent Environment storage is the boundary; preparation and Artifact codecs stay real.
        async readPreviewTemplate() { return { ...template, environment: requireLiveDeploymentEnvironmentForHost(template.environment),
            targetLinks: template.targetLinks.map(row => row.targetLink) }; } };
    const previewRefusal = { ok: false as const, errorCode: 'action_forbidden', error: 'action_forbidden',
        requestId: 'preview-preparation-refusal', failureCause: { phase: 'deployment.preview.prepare',
            errorClass: 'Error' as const, errorCode: 'action_forbidden', httpStatus: 403 } };
    await expect(resolveEnvironmentCreatePreviewForHost({ input, context: {} }, { ...host,
        async readPreviewTemplate() { throw Object.assign(new Error(previewRefusal.errorCode, { cause: previewRefusal }),
            { code: previewRefusal.errorCode }); },
    })).resolves.toMatchObject(previewRefusal);
    const prepare = createPrepareEnvironmentCreateForHost(host);
    const materialize = async () => {
        const context = { executionRunWorkflowRunId: 'preview-creation-run' };
        const admittedPreview = await resolveEnvironmentCreatePreviewForHost({ input, context }, host);
        if ('errorCode' in admittedPreview) return admittedPreview;
        return prepare({ input: { ...input, buildMachineId: 'resolved-build', retainPreviousDeployments: 0 }, context,
            admittedPreview, projectOwner: { kind: 'account', accountId: 'owner' } });
    };
    const prepared = await materialize();
    if ('errorCode' in prepared) throw new Error(prepared.errorCode);
    expect(prepared.preview).toEqual({ templateEnvironmentId: template.environment.id, expectedTemplateRevision: 7,
        pullRequestId: provenance.pullRequestId, runtimeTargetLinkId: provenance.runtimeTargetLinkId });
    expect(prepared.firstTargetLink?.machines).toEqual(template.targetLinks[0]!.targetLink.members.map(member => ({
        machineId: member.machineId, installationId: member.installationId })));
    expect(prepared.firstTargetLink?.contentArtifactId).not.toBe(template.targetLinks[0]!.targetLink.contentArtifactId);
    const store = createArtifactStore(credentials);
    expect(prepared).toMatchObject({ previewDataTargetLinks: [{ templateDataTargetLinkId: sourceDataLink.id,
        expectedTemplateTargetLinkRevision: sourceDataLink.revision }] });
    const childData = 'previewDataTargetLinks' in prepared && Array.isArray(prepared.previewDataTargetLinks)
        ? prepared.previewDataTargetLinks[0] : undefined;
    expect(childData).toBeDefined();
    if (!childData) throw new Error('Expected prepared child data link');
    expect(childData.contentArtifactId).not.toBe(sourceDataArtifact.artifactId);
    const copiedData = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(childData.contentArtifactId,
        { prepareRecipients: false, includeSharedAudience: false }));
    expect(readDeploymentTargetLinkArtifactV1(childData, copiedData)).toMatchObject({ ok: true, content: providerContent });
    const runtimeLink = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(prepared.firstTargetLink!.contentArtifactId,
        { prepareRecipients: false, includeSharedAudience: false }));
    expect(prepared.preparedEnvironmentId).toBeDefined();
    for (const link of [copiedData, runtimeLink]) expect(link?.header.environmentId).toBe(prepared.preparedEnvironmentId);
    const artifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(prepared.contentArtifactId,
        { prepareRecipients: false, includeSharedAudience: false }));
    const opened = readDeploymentEnvironmentArtifactV1(prepared, artifact);
    // Explicit blueprints join the admitted bindings writer after child creation;
    // this private candidate cannot bypass its installation-grant admission.
    expect(opened).toMatchObject({ ok: true, content: { name: 'pr-44', bindings: [], previewProvenance: provenance,
        previewCreationRunId: 'preview-creation-run', confirmedSecretRecipients,
        definition: { kind: 'repository', ref: 'a'.repeat(40), compose: template.content.definition.compose } } });
    if (!opened.ok) throw new Error(opened.error);
    for (const key of ['backup', 'ingress', 'previewTemplate']) expect(opened.content).not.toHaveProperty(key);
    // The preview's targets are linked for the preview's own value, never for the template's.
    const anchor = opened.content.secretAnchor;
    expect(anchor === undefined).toBe(mode === 'plain');
    expect(anchor?.value).not.toBe(template.content.secretAnchor!.value);
    for (const link of [copiedData, runtimeLink]) expect(link?.header.secretMark).toBe(anchor && environmentSecretMarkV1(anchor, 'target'));
    // An automatic Create takes the data link from content protected like its Account.
    const automatic = () => resolveEnvironmentCreatePreviewForHost({ input, context: { authority: 'account_automation' } }, host);
    await expect(automatic()).resolves.toMatchObject({ dataTargetLinks: [{ content: providerContent }] });
    const savedLink = artifacts.get(sourceDataArtifact.artifactId)!;
    const { provenance: _provenance, provenanceDataEncryptionKey: _provenanceKey, ...linkRow } = savedLink;
    artifacts.set(sourceDataArtifact.artifactId, { ...linkRow, encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Parent data' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(providerContent) }) });
    const unprotected = await automatic();
    expect(unprotected, JSON.stringify(unprotected)).toMatchObject(mode === 'plain'
        ? { dataTargetLinks: [{ content: providerContent }] } : { ok: false, errorCode: 'artifact_account_mode_mismatch' });
    artifacts.set(sourceDataArtifact.artifactId, savedLink);
    const templateBuildMachineId = template.environment.buildMachineId;
    delete template.environment.buildMachineId;
    await expect(materialize()).resolves.toMatchObject({ buildMachineId: 'resolved-build' });
    template.environment.buildMachineId = templateBuildMachineId;
    const written = artifacts.size;
    template.content.previewTemplate.enabled = false;
    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    template.content.previewTemplate.enabled = true;
    template.environment.revision = 8;
    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
    template.environment.revision = 7;
    template.content.previewTemplate.runtimeTargetLinkId = 'other-runtime';
    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    template.content.previewTemplate.runtimeTargetLinkId = provenance.runtimeTargetLinkId;
    await expect(prepare({ input: { ...input, retainPreviousDeployments: 0, preview: {
        ...input.preview!, provenance: { ...provenance, headRepository: { ...repository, repository: 'fork/app' } } } },
        context: {}, projectOwner: { kind: 'account', accountId: 'owner' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    const providerNative = { ...managedSelection, ownership: 'providerNative' as const };
    template.content.previewTemplate.data = [managedSelection, providerNative];
    await expect(materialize()).resolves.toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
    expect(artifacts.size, 'failed template admission writes no child content').toBe(written);
    template.content.previewTemplate.data = [providerNative];
    await expect(materialize()).resolves.toMatchObject({ previewDataTargetLinks: [expect.anything()] });
});

it.each(['plain', 'e2ee'] as const)('prepares an opted-in %s fork without template data or inherited secret bindings', async mode => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
        : { type: 'legacy', secret: new Uint8Array(32).fill(61) } };
    const currentness = await currentnessForCredentials(mode, credentials);
    const artifacts = new Map<string, Record<string, unknown>>();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
        const artifact = artifacts.get(decodeURIComponent(path.slice('/v1/artifacts/'.length)));
        if (!artifact) throw new Error('Forks must not open any parent data or secret Artifact');
        return { status: 200, data: artifact };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body: unknown) => {
        if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected Artifact');
        artifacts.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
    const template = createDeploymentEnvironmentDetailV1();
    template.content.definition = { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } };
    template.content.previewTemplate = { v: 1, enabled: true, forkPreviews: 'approveEachCommit', repository,
        runtimeTargetLinkId: template.environment.runtimeTargetLinkId!, domain: null, bindingBlueprints: [
            createDeploymentSecretVariableBindingV1({ name: 'EXPLICIT_SECRET', phase: 'runtime', resourceId: 'private-secret', resourceRevision: 1 }),
            { purpose: 'variable', phase: 'runtime', name: 'EXPLICIT_VALUE', source: { kind: 'value', value: 'parent-value' } },
        ],
        data: [{ kind: 'managed', dataTargetLinkId: 'production-database', ownership: 'happierManaged',
            parentBranchRef: { providerProjectId: 'project', branchId: 'production' } }] };
    template.content.bindings = [createDeploymentSecretVariableBindingV1({ name: 'PRODUCTION_SECRET', phase: 'runtime',
        resourceId: 'production-secret', resourceRevision: 1 })];
    template.content.confirmedSecretRecipients = [{ accountId: 'owner', c: 'sealed-list' }];
    const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: template.environment.serverId,
        projectSourceId: template.environment.projectSourceId, requestKey: 'fork-create', mode: 'apply', name: 'pr-17',
        purpose: 'preview', protection: 'nonProduction', deployerMode: 'managers', preview: {
            templateEnvironmentId: template.environment.id, expectedTemplateRevision: template.environment.revision,
            runtimeTargetLinkId: template.environment.runtimeTargetLinkId, pullRequestId: '17', headSha: 'a'.repeat(40),
            provenance: { v: 1, templateEnvironmentId: template.environment.id,
                runtimeTargetLinkId: template.environment.runtimeTargetLinkId, repository,
                headRepository: { ...repository, repository: 'contributor/app' }, pullRequestId: '17', pullRequestNumber: 17,
                author: { id: 'contributor', login: 'contributor' } } } });
    const host = {
        credentials, accountArtifacts: createArtifactStore(credentials), serverHttpBaseUrl: 'https://home.test',
        assertCurrent: async () => {}, resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
        readPreviewTemplate: async () => ({
                ...template, environment: requireLiveDeploymentEnvironmentForHost(template.environment),
                targetLinks: template.targetLinks.map(row => row.targetLink),
            }),
    };
    const resolved = await resolveEnvironmentCreatePreviewForHost({ input, context: {} }, host);
    expect(resolved).not.toHaveProperty('errorCode');
    if ('errorCode' in resolved) throw new Error(resolved.errorCode);
    expect(resolved.dataTargetLinks).toEqual([]);
    expect(resolved.nativeTemplate).toMatchObject({ data: [], selections: [], preparations: [], explicitBindings: [
        { purpose: 'variable', phase: 'runtime', name: 'EXPLICIT_VALUE', source: { kind: 'value', value: 'parent-value' } },
    ] });
    const prepared = await createPrepareEnvironmentCreateForHost(host)({ input: { ...resolved.input, retainPreviousDeployments: 0 },
        context: {}, admittedPreview: resolved, projectOwner: { kind: 'account', accountId: 'owner' } });
    if ('errorCode' in prepared) throw new Error(prepared.errorCode);
    const store = createArtifactStore(credentials);
    const opened = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => readDeploymentEnvironmentArtifactV1(prepared,
        await store.read(prepared.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false })));
    expect(opened).toMatchObject({ ok: true, content: { bindings: [], definition: { ref: 'a'.repeat(40) } } });
    if (!opened.ok) throw new Error(opened.error);
    expect(opened.content.template).toBeUndefined();
    expect(opened.content.confirmedSecretRecipients).toBeUndefined();
    expect(prepared.previewDataTargetLinks).toBeUndefined();
});

describe('authored Environment creation through protected preparation and the existing storage carrier', () => {
    it.each(['plain', 'e2ee'] as const)('captures explicit %s copy choices through requester custody and creates independent configuration without inherited placement or authority', async mode => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const machineKey = new Uint8Array(32).fill(47);
        const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null : {
            type: 'dataKey', machineKey, publicKey: x25519.getPublicKey(machineKey), contentRoot: deriveAccountContentRootV2(machineKey) } };
        const homeId = 'srv_copy-home';
        const currentness = await currentnessForCredentials(mode, credentials, homeId);
        const channel = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => channel.close());
        const source = createDeploymentEnvironmentDetailV1();
        source.environment.revision = 7;
        source.content = { ...source.content, futureSettings: { enabled: false } };
        const document = [
            'services:', '  app:', '    image: example/source:7', '  db:', '    image: postgres:17',
            '    volumes:', '      - pgdata:/var/lib/postgresql/data', 'volumes:', '  pgdata: {}', '',
        ].join('\n');
        source.content.definition = { kind: 'stored', document, contentRevision: 9,
            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
            profiles: ['web'], services: ['app', 'db'], primaryService: 'app' };
        source.content.retainPreviousDeployments = 7;
        source.content.secretAnchor = { value: 'A'.repeat(43), repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'base/app', cloneUrl: 'https://github.com/base/app.git' }, protocol: 'https' } };
        source.content.ownServer = { rollout: 'startFirst', autoRestorePreviousRelease: false,
            migration: { service: 'app', argv: ['migrate'] },
            serviceExports: [{ key: 'db-read', service: 'app', containerPort: 5432, scheme: 'postgres', exposure: 'loopback',
                transport: { kind: 'iroh' } }] };
        source.content.backup = {
            configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'storage' },
            occurrenceId: 'source-storage', config: { bucket: 'source-recovery' },
            credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
            sources: [{ kind: 'dump', sourceId: 'database', service: 'db', consistency: 'logical' }],
            ownership: { environmentId: source.environment.id, prefix: 'source-only' },
            retention: { kind: 'keepEverything' },
        };
        const repository = { kind: 'github' as const, deployment: 'https://github.example', repository: 'base/app' };
        source.environment.purpose = 'preview';
        source.environment.previewTemplateEnvironmentId = 'original-template';
        source.environment.previewRepositoryId = 'original-repository';
        source.environment.previewPullRequestId = 'original-pr';
        source.environment.previewTargetLinkId = 'original-runtime';
        source.content.previewProvenance = { v: 1, templateEnvironmentId: 'original-template', runtimeTargetLinkId: 'original-runtime',
            repository, pullRequestId: 'original-pr', pullRequestNumber: 17, author: { id: 'contributor', login: 'contributor' },
            headRepository: { ...repository, repository: 'fork/app' } };
        const secret = createDeploymentSecretVariableBindingV1({ name: 'DATABASE_PASSWORD', phase: 'runtime',
            resourceId: 'private-copy-secret', resourceRevision: 3 });
        source.content.bindings = [secret,
            { purpose: 'variable', name: 'PUBLIC_VALUE', phase: 'runtime', source: { kind: 'value', value: 'review-redacted-value' } },
            { purpose: 'variable', name: 'REMOTE', phase: 'runtime', source: { kind: 'reference', environmentId: 'private-reference', export: 'api', via: 'auto' } },
            { purpose: 'variable', name: 'URL', phase: 'runtime', source: { kind: 'deploymentFact', fact: 'primaryUrl' } }];
        const dataLink = createDeploymentTargetLinkHeaderV1({ id: 'source-data', environmentId: source.environment.id, role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'example.data', localId: 'database' } },
            targetKind: 'database', machines: [], members: [] });
        const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
        const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : encodeBase64(encryptWithDataKey(value, resource.dataKey));
        const artifacts = new Map<string, Record<string, unknown>>();
        const sourceReads: string[] = [];
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: mode === 'plain'
                ? { t: 'plain', v: {} } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
                    material: { type: 'dataKey', machineKey }, payload: {}, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) }) } } };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
            const id = decodeURIComponent(path.slice('/v1/artifacts/'.length));
            if (id === source.environment.contentArtifactId) {
                sourceReads.push(path);
                return { status: 200, data: { id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
                    dataEncryptionKey: resource.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : resource.dataEncryptionKey,
                    header: encode({ kind: 'deployment-environment.v1', title: 'Source' }),
                    body: encode({ body: JSON.stringify(source.content) }), headerVersion: 1, bodyVersion: 1,
                    seq: 1, createdAt: 1, updatedAt: 1 } };
            }
            const created = artifacts.get(id);
            if (!created) throw new Error('Only exact selected source or destination Artifact may be opened');
            return { status: 200, data: created };
        });
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            expect(request.method).toBe('GET');
            expect(new URL(String(request.url)).pathname).toBe(`/v1/deployments/environments/${source.environment.id}`);
            sourceReads.push(new URL(String(request.url)).pathname);
            return { status: 200, data: { ok: true, environment: source.environment,
                targetLinks: [...source.targetLinks.map(item => item.targetLink), dataLink] } };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
            expect(url).toBe('https://home.test/v1/artifacts');
            if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected protected Artifact');
            artifacts.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
        });
        const resolveRequestHeaders = () => ({ Authorization: `Bearer ${token}` });
        const carrier = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://home.test', admitAccount: () => null,
            resolveRequestHeaders, async dispatchReceipt() { throw new Error('Copy preparation cannot execute a deployment'); } });
        const custodianKey = new Uint8Array(32).fill(91);
        const custodianCredentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`,
            encryption: mode === 'plain' ? null : { type: 'dataKey', machineKey: custodianKey,
                publicKey: deriveBoxPublicKeyFromSeed(custodianKey) } };
        const host = { credentials: custodianCredentials, accountArtifacts: createArtifactStore(credentials, homeId),
            serverHttpBaseUrl: 'https://home.test', async assertCurrent() {}, resolveRequestHeaders,
            async readMetadata({ environmentId, context }: Readonly<{ environmentId: string; context: ActionExecutorContext }>) {
                const loaded = await carrier.deploymentAction!('deployments.environments.get', { serverId: 'home', environmentId }, context);
                if ('errorCode' in loaded) throw Object.assign(new Error(loaded.errorCode), { code: loaded.errorCode });
                const detail = DeploymentEnvironmentGetResultV1Schema.parse(loaded);
                if (!detail.ok) throw Object.assign(new Error(detail.error), { code: detail.error });
                return detail;
            } };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-copy', binding: {
            accountId: 'owner', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 1 },
            serverIdentityId: homeId, machineId: 'controller', installationId: 'installed-controller',
            actionId: 'deployments.environments.create', requestId: 'copy-create', requestEnvelopeDigest: 'A'.repeat(43),
            target: { kind: 'machine', machineId: 'controller' }, accountEncryptionMode: mode,
        } });
        const requester = await admitRequesterAccountActionContext({ authorization, credentials,
            serverId: 'home', serverIdentityId: homeId, serverHttpBaseUrl: host.serverHttpBaseUrl, isCurrent: async () => true });
        if (!requester) throw new Error('Expected canonical admitted requester custody');
        onTestFinished(() => requester.dispose());
        const requesterContext: ActionExecutorContext = { runtimeAccountId: 'owner', externalActionExecutionAuthorization: requester.authorization };
        const variable = (name: string) => ({ purpose: 'variable' as const, name, phase: 'runtime' as const });
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'destination-source',
            requestKey: 'copy-create', name: 'Independent copy', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            copyFrom: { environmentId: source.environment.id, expectedRevision: 7, choices: {
                secrets: [{ binding: variable('DATABASE_PASSWORD'), kind: 'useSameReference' }],
                values: [{ binding: variable('PUBLIC_VALUE'), kind: 'include' },
                    { binding: variable('REMOTE'), kind: 'remap', source: { kind: 'value', value: 'remapped-value' } },
                    { binding: variable('URL'), kind: 'omit' }],
                data: [{ targetLinkId: dataLink.id, kind: 'omit' }], retainPreviousDeployments: 'copy' } } });
        const captured = await resolveEnvironmentCreateCopyForHost({ input, context: {} }, host);
        if ('errorCode' in captured) throw new Error(captured.errorCode);
        expect(captured.input).toMatchObject({ retainPreviousDeployments: 7, definition: { from: 'compose', document } });
        for (const key of ['controllerMachineId', 'buildMachineId', 'firstTargetLink', 'preview', 'deployerPrincipals'])
            expect(captured.input).not.toHaveProperty(key);
        expect(captured.copyPlan?.bindings).toEqual([secret, source.content.bindings[1],
            { ...source.content.bindings[2], source: { kind: 'value', value: 'remapped-value' } }]);
        const review = JSON.stringify(captured.review);
        for (const privateText of ['review-redacted-value', 'private-copy-secret', 'private-reference', 'remapped-value', document])
            expect(review).not.toContain(privateText);
        expect(captured.review).toMatchObject({ sourceEnvironmentId: source.environment.id, sourceRevision: 7 });
        expect(captured.review?.included).toEqual(expect.arrayContaining(['definition:stored',
            'serviceExport:app', 'retainPreviousDeployments:copy:7',
            `binding:${environmentSecretBindingIdentityV1(variable('PUBLIC_VALUE'))}:include`]));
        expect(artifacts.size).toBe(0);
        const prepared = await createPrepareEnvironmentCreateForHost(host)({ input: { ...captured.input,
            controllerMachineId: 'new-controller' }, context: requesterContext, projectOwner: { kind: 'account', accountId: 'owner' }, copy: captured });
        if ('errorCode' in prepared) throw new Error(prepared.errorCode);
        expect(prepared.contentArtifactId).toBe(createDeploymentEnvironmentContentArtifactIdV1({ ...authorization.binding,
            actionId: 'deployments.environments.create' }));
        expect(prepared.copyIntentCommitment).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        const store = createArtifactStore(credentials);
        const artifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(prepared.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        expect(prepared.contentArtifactId).not.toBe(source.environment.contentArtifactId);
        const opened = readDeploymentEnvironmentArtifactV1(prepared, artifact);
        expect(opened).toMatchObject({ ok: true, content: {
            name: 'Independent copy', definition: { kind: 'stored', contentRevision: 1, document }, bindings: [], ownServer: source.content.ownServer } });
        if (!opened.ok) throw new Error(opened.error);
        expect(artifact?.provenance?.savedBy).toEqual({ kind: 'person', accountId: 'owner' });
        expect(opened.content).not.toHaveProperty('futureSettings');
        expect(opened.content).not.toHaveProperty('previewProvenance');
        expect(opened.content).not.toHaveProperty('backup');
        expect(opened.content).not.toHaveProperty('pendingCopyRestores');
        expect(opened.content.secretAnchor).toEqual(mode === 'plain' ? undefined
            : { value: expect.not.stringMatching(new RegExp(source.content.secretAnchor!.value, 'u')) });
        for (const key of ['activeDeploymentId', 'runtimeTargetLinkId', 'preview', 'grants']) expect(prepared).not.toHaveProperty(key);
        expect(sourceReads).toEqual([`/v1/deployments/environments/${source.environment.id}`,
            `/v1/artifacts/${source.environment.contentArtifactId}`]);
        for (const badChoices of [{ ...input.copyFrom!.choices, secrets: [] },
            { ...input.copyFrom!.choices, values: input.copyFrom!.choices.values.slice(1) },
            { ...input.copyFrom!.choices, data: [] },
            { ...input.copyFrom!.choices, secrets: [...input.copyFrom!.choices.secrets, ...input.copyFrom!.choices.secrets] },
            { ...input.copyFrom!.choices, values: [...input.copyFrom!.choices.values, { binding: variable('FOREIGN'), kind: 'omit' as const }] }]) {
            await expect(resolveEnvironmentCreateCopyForHost({ input: { ...input,
                copyFrom: { ...input.copyFrom!, choices: badChoices } }, context: {} }, host))
                .resolves.toMatchObject({ ok: false, errorCode: 'deployment_invalid' });
        }
        const beforeStale = sourceReads.length;
        await expect(resolveEnvironmentCreateCopyForHost({ input: { ...input,
            copyFrom: { ...input.copyFrom!, expectedRevision: 6 } }, context: {} }, host))
            .resolves.toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
        expect(sourceReads.slice(beforeStale)).toEqual([`/v1/deployments/environments/${source.environment.id}`]);
        const explicitRetention = await resolveEnvironmentCreateCopyForHost({ input: { ...input, retainPreviousDeployments: 0 }, context: {} }, host);
        expect(explicitRetention).toMatchObject({ input: { retainPreviousDeployments: 0 } });
        const defaultRetention = await resolveEnvironmentCreateCopyForHost({ input: { ...input, copyFrom: { ...input.copyFrom!,
            choices: { ...input.copyFrom!.choices, retainPreviousDeployments: 'default' } } }, context: {} }, host);
        if ('errorCode' in defaultRetention) throw new Error(defaultRetention.errorCode);
        expect(defaultRetention.input.retainPreviousDeployments).toBeUndefined();
        // A copy of a repository Environment keeps how it builds, and runs the branch the person chose for it.
        const storedDefinition = source.content.definition;
        const compose = { path: 'deploy/compose.yaml', profiles: ['web'], services: ['app'], primaryService: 'app' };
        source.content.definition = { kind: 'repository', ref: 'main', compose };
        await expect(resolveEnvironmentCreateCopyForHost({ input, context: {} }, host))
            .resolves.toMatchObject({ input: { definition: { from: 'repository', ref: 'main', compose } } });
        await expect(resolveEnvironmentCreateCopyForHost({ input: DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input,
            definition: { from: 'repository', ref: 'feature/checkout' } }), context: {} }, host))
            .resolves.toMatchObject({ input: { definition: { from: 'repository', ref: 'feature/checkout', compose } } });
        source.content.definition = storedDefinition;
        const reboundSecret = createDeploymentSecretVariableBindingV1({ name: 'DATABASE_PASSWORD', phase: 'runtime',
            resourceId: 'explicit-replacement', resourceRevision: 4 });
        const rebound = await resolveEnvironmentCreateCopyForHost({ input: { ...input, copyFrom: { ...input.copyFrom!,
            choices: { ...input.copyFrom!.choices, secrets: [{ binding: variable('DATABASE_PASSWORD'), kind: 'rebind', source: reboundSecret.source }] } } },
            context: {} }, host);
        if ('errorCode' in rebound) throw new Error(rebound.errorCode);
        expect(rebound.copyPlan?.bindings[0]).toEqual({ ...secret, source: reboundSecret.source });
        const reusedInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input,
            copyFrom: { ...input.copyFrom!, choices: { ...input.copyFrom!.choices,
                data: [{ targetLinkId: dataLink.id, kind: 'reuse', bindings: [variable('DATABASE_PASSWORD')] }] } } });
        const reused = await resolveEnvironmentCreateCopyForHost({ input: reusedInput, context: {} }, host);
        if ('errorCode' in reused) throw new Error(reused.errorCode);
        expect(reused.copyPlan?.bindings).toEqual(captured.copyPlan?.bindings);
        expect(reused.review?.included).toContain(`data:${dataLink.targetKind}:reuse`);
        expect(JSON.stringify(reused.review)).not.toContain('private-copy-secret');
        const unselected = await resolveEnvironmentCreateCopyForHost({ input: {
            ...reusedInput, copyFrom: { ...reusedInput.copyFrom!, choices: { ...reusedInput.copyFrom!.choices,
                secrets: [{ binding: variable('DATABASE_PASSWORD'), kind: 'omit' }] } },
        }, context: {} }, host);
        expect(unselected).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        const missingConnection = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input,
            copyFrom: { ...input.copyFrom!, choices: { ...input.copyFrom!.choices,
                data: [{ targetLinkId: dataLink.id, kind: 'reuse' }] } } });
        expect(await resolveEnvironmentCreateCopyForHost({ input: missingConnection, context: {} }, host))
            .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        const credentialRef = { service: { pluginId: 'example.data', localId: 'account' }, accountId: 'fresh-account' };
        const provision = { action: { pluginId: 'example.data', localId: 'provision' }, input: {
            v: 1, serverId: 'home', environmentId: source.environment.id, expectedRevision: source.environment.revision,
            providerAccountId: 'organization', credentialRef,
            credentialPrincipal: { kind: 'account', accountId: 'owner',
                purpose: { consumer: { pluginId: 'example.data', localId: 'provision' }, purpose: 'deploy-manage' },
                target: { kind: 'account', account: credentialRef } }, providerEnvironment: { kind: 'native', selection: { branchId: 'parent-ref' } },
            name: 'private-project-name', password: { ref: 'secret:fresh-password', resourceRevision: 2 },
            regionSelection: { type: 'specific', code: 'eu-west-1' },
        } };
        const closed = { type: 'object', properties: {}, additionalProperties: false };
        const dataTarget = DeploymentTargetV1Schema.parse({ v: 1, id: 'database', source: dataLink.source,
            role: 'data', targetKind: 'database', title: 'Database', icon: 'server-outline', targetSchema: closed, linkSchema: closed,
            nativeSelectorSchema: closed,
            dataV1: { projects: { provision: { kind: 'plugin', actionId: 'example.data/actions/provision' } } } });
        const provisionHost = { ...host, async readDataProvisionDeclaration() { return {
            target: dataTarget, action: provision.action, inputSchema: supabaseDataActionSchema('projects-provision'),
        }; } };
        const emptyInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input,
            copyFrom: { ...input.copyFrom!, choices: { ...input.copyFrom!.choices,
                data: [{ targetLinkId: dataLink.id, kind: 'createEmpty', provision }] } } });
        const empty = await resolveEnvironmentCreateCopyForHost({ input: emptyInput, context: {} }, provisionHost);
        if ('errorCode' in empty) throw new Error(empty.errorCode);
        expect(empty.copyPlan?.data).toEqual([{ targetLinkId: dataLink.id, targetId: 'database', targetKind: 'database',
            contribution: { pluginId: 'example.data', localId: 'database' }, provision }]);
        expect(empty.review?.included).toContain('data:Database:createEmpty');
        expect(JSON.stringify(empty.review)).not.toMatch(/fresh-account|fresh-password|private-project-name|eu-west-1/u);
        const { name: _name, ...missingVendorField } = provision.input;
        const invalidProvision = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...emptyInput,
            copyFrom: { ...emptyInput.copyFrom!, choices: { ...emptyInput.copyFrom!.choices, data: [{
                targetLinkId: dataLink.id, kind: 'createEmpty', provision: { ...provision, input: missingVendorField },
            }] } } });
        expect(await resolveEnvironmentCreateCopyForHost({ input: invalidProvision, context: {} }, provisionHost))
            .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        const wrongAction = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...emptyInput,
            copyFrom: { ...emptyInput.copyFrom!, choices: { ...emptyInput.copyFrom!.choices, data: [{
                targetLinkId: dataLink.id, kind: 'createEmpty', provision: { ...provision,
                    action: { ...provision.action, localId: 'delete' } },
            }] } } });
        expect(await resolveEnvironmentCreateCopyForHost({ input: wrongAction, context: {} }, provisionHost))
            .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
        const materializeCopy = async (copy = captured, name = captured.input.name) => {
            const result = await createPrepareEnvironmentCreateForHost(host)({ input: { ...copy.input, name,
                controllerMachineId: 'new-controller' }, context: requesterContext,
                projectOwner: { kind: 'account', accountId: 'owner' }, copy });
            if ('errorCode' in result) throw new Error(result.errorCode);
            return result;
        };
        const retried = await materializeCopy();
        expect(retried.contentArtifactId).toBe(prepared.contentArtifactId);
        expect(retried.copyIntentCommitment).toBe(prepared.copyIntentCommitment);
        expect((await materializeCopy(captured, 'Changed copy')).copyIntentCommitment).not.toBe(prepared.copyIntentCommitment);
        expect((await materializeCopy(rebound)).copyIntentCommitment).not.toBe(prepared.copyIntentCommitment);
        const capture = { deploymentId: 'source-receipt', backupOperationId: 'verified-run', snapshotId: 'verified-snapshot' };
        await expect(resolveEnvironmentCreateCopyForHost({ input: { ...input, copyFrom: { ...input.copyFrom!,
            choices: { ...input.copyFrom!.choices, data: [{ targetLinkId: dataLink.id, kind: 'restoreBackup', service: 'db', ...capture }] } } }, context: {} }, host))
            .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        const runtimeLink = source.targetLinks[0]!.targetLink;
        source.environment.runtimeTargetLinkId = runtimeLink.id;
        source.content.template = {
            templateRef: { sourceId: 'registry', itemId: 'postgres', version: '17', ref: { kind: 'version', version: '17' } },
            definition: { kind: 'stored', contentRevision: source.content.definition.contentRevision,
                composeDigest: source.content.definition.composeDigest },
            services: ['db'],
            data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1' } }],
        };
        const emptyNativeCopy = await resolveEnvironmentCreateCopyForHost({ input, context: requesterContext }, host);
        expect(emptyNativeCopy).toMatchObject({ review: { included: expect.arrayContaining(['data:db:createEmpty']) } });
        const restoreChoice = { targetLinkId: runtimeLink.id, kind: 'restoreBackup', service: 'db', ...capture };
        const restoreInput = (choice = restoreChoice) => DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input,
            projectSourceId: source.environment.projectSourceId,
            copyFrom: { ...input.copyFrom!, choices: { ...input.copyFrom!.choices, data: [input.copyFrom!.choices.data[0], choice] } } });
        const restoreCopy = await resolveEnvironmentCreateCopyForHost({ input: restoreInput(), context: requesterContext }, host);
        expect(restoreCopy).toMatchObject({ copyPlan: { restores: [{ service: 'db', deploymentId: capture.deploymentId,
            source: { kind: 'repository', snapshotId: capture.snapshotId, backupOperationId: capture.backupOperationId,
                origin: { environmentId: source.environment.id, targetLinkId: runtimeLink.id } } }] },
            review: { included: expect.arrayContaining(['data:db:restoreBackup']) } });
        if ('errorCode' in restoreCopy) throw new Error(restoreCopy.errorCode);
        const copyPlan = restoreCopy.copyPlan;
        if (!copyPlan) throw new Error('Expected a restore copy plan');
        const preparedRestore = await materializeCopy(restoreCopy);
        const restoreArtifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(preparedRestore.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        expect(readDeploymentEnvironmentArtifactV1(preparedRestore, restoreArtifact)).toMatchObject({
            ok: true, content: { pendingCopyRestores: copyPlan.restores },
        });
        await expect(resolveEnvironmentCreateCopyForHost({ input: restoreInput({ ...restoreChoice, service: 'unattached' }),
            context: requesterContext }, host)).resolves.toMatchObject({ ok: false, errorCode: 'target_mismatch' });
        const platformRestore = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...restoreInput(),
            intendedPlatform: { pluginId: 'example.platform', localId: 'app' } });
        await expect(resolveEnvironmentCreateCopyForHost({ input: platformRestore, context: requesterContext }, host))
            .resolves.toMatchObject({ ok: false, errorCode: 'target_mismatch' });
        const otherProjectRestore = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...restoreInput(),
            projectSourceId: 'unrelated-project' });
        await expect(resolveEnvironmentCreateCopyForHost({ input: otherProjectRestore, context: requesterContext }, host))
            .resolves.toMatchObject({ ok: false, errorCode: 'target_mismatch' });
        const isolatedDefinition = source.content.definition;
        const isolatedTemplate = source.content.template;
        for (const volume of [{ name: 'live-postgres' }, { external: true },
            { driver_opts: { type: 'none', o: 'bind', device: '/fixture/shared' } }]) {
            const document = JSON.stringify({ services: { db: { image: 'postgres:17', volumes: ['pgdata:/var/lib/postgresql/data'] } },
                volumes: { pgdata: volume } });
            const composeDigest = `sha256:${createHash('sha256').update(document).digest('hex')}`;
            source.content.definition = { ...isolatedDefinition, document, composeDigest };
            source.content.template = { ...isolatedTemplate,
                definition: { kind: 'stored', composeDigest, contentRevision: source.content.definition.contentRevision } };
            await expect(resolveEnvironmentCreateCopyForHost({ input: restoreInput(), context: requesterContext }, host))
                .resolves.toMatchObject({ ok: false, errorCode: 'copy_volume_not_isolated', details: { volume: 'pgdata' } });
        }
        for (const [mount, outcome] of [
            ['/fixture/shared:/data', { ok: false, errorCode: 'copy_volume_not_isolated', details: { service: 'db' } }],
            ['/etc/localtime:/etc/localtime:ro', { review: { included: expect.arrayContaining(['definition:stored']) } }],
            [{ type: 'bind', source: '/etc/localtime', target: '/etc/localtime', read_only: true },
                { review: { included: expect.arrayContaining(['definition:stored']) } }],
            ['${DATA_DIR:-/fixture/default}:/data', { review: { storageNotices: [{ service: 'db', setting: 'DATA_DIR' }] } }],
        ] as const) {
            const document = JSON.stringify({ services: { db: { image: 'postgres:17', volumes: [mount] } } });
            const composeDigest = `sha256:${createHash('sha256').update(document).digest('hex')}`;
            source.content.definition = { ...isolatedDefinition, document, composeDigest };
            source.content.template = { ...isolatedTemplate,
                definition: { kind: 'stored', composeDigest, contentRevision: source.content.definition.contentRevision } };
            const result = await resolveEnvironmentCreateCopyForHost({ input: restoreInput(), context: requesterContext }, host);
            expect(result).toMatchObject(outcome);
            expect(JSON.stringify('errorCode' in result ? result : result.review)).not.toContain('/fixture/');
        }
        {
            const document = JSON.stringify({
                services: { db: { image: 'postgres:17', volumes: ['data:/var/lib/postgresql/data'] } },
                volumes: { data: { driver_opts: { type: 'none', o: 'bind', device: '${DATA_DIR}' } } },
            });
            const composeDigest = `sha256:${createHash('sha256').update(document).digest('hex')}`;
            source.content.definition = { ...isolatedDefinition, document, composeDigest };
            source.content.template = { ...isolatedTemplate,
                definition: { kind: 'stored', composeDigest, contentRevision: source.content.definition.contentRevision } };
            await expect(resolveEnvironmentCreateCopyForHost({ input: restoreInput(), context: requesterContext }, host))
                .resolves.toMatchObject({ review: { storageNotices: [{ service: 'data', setting: 'DATA_DIR' }] } });
        }
        source.content.definition = isolatedDefinition;
        source.content.template = isolatedTemplate;
        if (mode === 'e2ee') await expect(createPrepareEnvironmentCreateForHost({ ...host,
            credentials: { ...credentials, encryption: null },
            accountArtifacts: createArtifactStore({ ...credentials, encryption: null }) })({
                input: { ...captured.input, controllerMachineId: 'new-controller' }, context: {},
                projectOwner: { kind: 'account', accountId: 'owner' }, copy: captured }))
            .resolves.toMatchObject({ ok: false, errorCode: 'client_required' });
        if (mode === 'e2ee') await expect(createPrepareEnvironmentCreateForHost({ ...host,
            credentials: { ...credentials, encryption: { type: 'dataKey', machineKey, publicKey: new Uint8Array(32) } } })({
                input: { ...captured.input, controllerMachineId: 'new-controller' }, context: {},
                projectOwner: { kind: 'account', accountId: 'owner' }, copy: captured }))
            .resolves.toMatchObject({ ok: false, errorCode: 'client_required' });
        await expect(createPrepareEnvironmentCreateForHost({ ...host, credentials })({
            input: { ...captured.input, controllerMachineId: 'new-controller' },
            context: { externalActionExecutionAuthorization: authorization },
            projectOwner: { kind: 'account', accountId: 'owner' }, copy: captured }))
            .resolves.toMatchObject({ ok: false, errorCode: 'client_required' });
        if (mode === 'e2ee') await expect(resolveEnvironmentCreateCopyForHost({ input, context: {} }, { ...host,
            credentials: { ...credentials, encryption: null },
            accountArtifacts: createArtifactStore({ ...credentials, encryption: null }) }))
            .resolves.toMatchObject({ ok: false, errorCode: 'client_required' });
        expect(artifacts.size).toBe(1);
    });
    it.each((['plain', 'e2ee'] as const).flatMap(mode => [false, true].map(adopted => ({ mode, adopted }))))(
        'preserves $mode definition owners and protected origin (adopted=$adopted) on storage retry', async ({ mode, adopted }) => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
            : { type: 'legacy', secret: new Uint8Array(32).fill(23) } };
        const currentness = await currentnessForCredentials(mode, credentials);
        const artifacts = new Map<string, Record<string, unknown>>();
        const artifactWrites: unknown[] = [];
        const environmentWrites: unknown[] = [];
        // HTTP is the genuine external boundary. Source normalization, private
        // codecs, Artifact admission, and the prepared storage carrier stay real.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') return { status: 200,
                data: currentness };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
            if (!path.startsWith('/v1/artifacts/')) throw new Error('Prepared execution must not read defaults or Source again');
            const id = decodeURIComponent(path.slice('/v1/artifacts/'.length));
            const value = artifacts.get(id);
            if (!value) throw new Error('Only prepared Artifacts may be opened');
            return { status: 200, data: value };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
            expect(url).toBe('https://home.test/v1/artifacts');
            if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected Artifact create wire');
            artifactWrites.push(body);
            artifacts.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
        });
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            expect(request.method).toBe('POST');
            expect(request.url).toBe('https://home.test/v1/deployments/environments');
            environmentWrites.push(DeploymentEnvironmentCreateInputV1Schema.parse(request.data));
            return { status: 200, data: { ok: true, environmentId: 'created', revision: 2 } };
        });
        const host = { credentials, accountArtifacts: createArtifactStore(credentials), serverHttpBaseUrl: 'https://home.test', async assertCurrent() {},
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) };
        const projectOwner = { kind: 'account' as const, accountId: 'owner' };
        const materialize = createPrepareEnvironmentCreateForHost(host);
        const carrier = createCliDeploymentActionDeps({ ...host, admitAccount: () => null,
            prepareEnvironment: createPrepareEnvironmentContentForHost(host),
            async dispatchReceipt() { throw new Error('Create cannot execute a deployment'); } });
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'source',
            requestKey: 'image-create', name: 'Image app', protection: 'nonProduction', purpose: 'standard', deployerMode: 'chosen',
            deployerPrincipals: [{ kind: 'account', accountId: 'teammate' }],
            controllerMachineId: 'controller', buildMachineId: 'builder', retainPreviousDeployments: 0, managedRetention: 'keep',
            firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] },
            healthObserverMachineId: adopted ? 'watcher-b' : 'runtime',
            definition: adopted ? { from: 'compose', document: JSON.stringify({ services: { app: { image: 'example/app:1', expose: ['8080'] } } }),
                profiles: [], services: ['app'], primaryService: 'app' }
                : { from: 'image', image: 'example/app:1', port: 8080 } });
        await expect(carrier.deploymentAction!('deployments.environments.create', input, {}))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
                issues: expect.arrayContaining([expect.objectContaining({ path: ['contentArtifactId'] })]),
            } });
        expect(artifactWrites).toHaveLength(0);
        expect(environmentWrites).toHaveLength(0);
        const nativeOrigin = adopted ? { projectName: 'existing-app', dockerEndpoint: 'unix:///var/run/docker.sock',
            workingDirectory: '/srv/existing-app' } : undefined;
        const telemetry = { metrics: true, appLlmCost: false, exceptions: true };
        const prepared = await materialize({ input, context: {}, projectOwner, nativeOrigin, telemetry });
        if ('errorCode' in prepared) throw new Error(prepared.errorCode);
        expect(prepared.managedRetention).toBe('keep');
        expect(artifactWrites).toHaveLength(2);
        const store = createArtifactStore(credentials);
        const linkArtifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(prepared.firstTargetLink!.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        expect(readDeploymentTargetLinkArtifactV1(prepared.firstTargetLink!, linkArtifact)).toEqual({ ok: true,
            content: adopted ? { nativeOrigin } : {}, title: input.name });
        expect(JSON.stringify(prepared)).not.toContain('nativeOrigin');
        expect(JSON.stringify(prepared)).not.toContain('/srv/existing-app');
        if (adopted && mode === 'e2ee') expect(JSON.stringify(artifactWrites)).not.toContain('/srv/existing-app');
        const artifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(prepared.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        const opened = readDeploymentEnvironmentArtifactV1(prepared, artifact);
        if (!opened.ok || opened.content.definition.kind !== 'stored') throw new Error('Expected opened stored definition');
        const definition = opened.content.definition;
        expect(opened.content).toMatchObject({ name: input.name, retainPreviousDeployments: 0, bindings: [], telemetry });
        expect(prepared).not.toHaveProperty('telemetry');
        expect(prepared).not.toHaveProperty('healthObserverMachineId');
        if (mode === 'e2ee') expect(JSON.stringify(artifactWrites)).not.toContain('watcher-b');
        expect(opened.content.ownServer).toEqual({ rollout: 'recreate', autoRestorePreviousRelease: true,
            backupBeforeMigration: true, migrationFailurePolicy: 'ask', serviceExports: [] });
        expect(opened.content.healthObserverMachineId).toBe(adopted ? 'watcher-b' : undefined);
        // The file Happier writes for an image comes back after a restart, like the one it writes for built code. A person's own file stays as written.
        expect(JSON.parse(definition.document)).toEqual({ services: { app: { image: 'example/app:1', expose: ['8080'],
            ...(adopted ? {} : { restart: 'unless-stopped' }) } } });
        expect(definition).toMatchObject({ contentRevision: 1, profiles: [], services: ['app'], primaryService: 'app',
            composeDigest: `sha256:${createHash('sha256').update(definition.document).digest('hex')}` });
        expect(prepared).toMatchObject({ deployerPrincipals: input.deployerPrincipals, controllerMachineId: 'controller', buildMachineId: 'builder',
            firstTargetLink: { machines: input.firstTargetLink!.machines } });
        for (let retry = 0; retry < 2; retry += 1) {
            await expect(carrier.deploymentAction!('deployments.environments.create', prepared, {}))
                .resolves.toEqual({ ok: true, environmentId: 'created', revision: 2 });
        }
        expect(environmentWrites).toEqual([prepared, prepared]);
        expect(artifactWrites, 'prepared retry must not generate new content refs or reread defaults').toHaveLength(2);

        const document = 'services:\n  app:\n    image: example/app:2\nconfigs:\n  settings:\n    content: inline\n';
        const compose = await materialize({ input: { ...input, requestKey: 'compose-create',
            definition: { from: 'compose', document, profiles: ['web'], services: ['app'], primaryService: 'app' } }, context: {}, projectOwner });
        if ('errorCode' in compose) throw new Error(compose.errorCode);
        const composeArtifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(compose.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        expect(readDeploymentEnvironmentArtifactV1(compose, composeArtifact)).toMatchObject({ ok: true,
            content: { definition: { kind: 'stored', document, contentRevision: 1, profiles: ['web'], services: ['app'], primaryService: 'app' } } });
        const repositoryInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input, requestKey: 'repository-create',
            definition: { from: 'repository', ref: 'release/one', compose: {
                path: 'deploy/compose.yaml', profiles: ['web'], services: ['app'], primaryService: 'app' } } });
        const repository = await materialize({ input: repositoryInput, context: {}, projectOwner });
        if ('errorCode' in repository) throw new Error(repository.errorCode);
        const repositoryArtifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(repository.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        const openedRepository = readDeploymentEnvironmentArtifactV1(repository, repositoryArtifact);
        if (!openedRepository.ok) throw new Error(openedRepository.error);
        expect(openedRepository.content.definition).toEqual({ kind: 'repository', ref: 'release/one', compose: {
            path: 'deploy/compose.yaml', profiles: ['web'], services: ['app'], primaryService: 'app' } });
        expect(openedRepository.content.definition).not.toHaveProperty('document');
        expect(openedRepository.content.definition).not.toHaveProperty('contentRevision');
        await expect(carrier.deploymentAction!('deployments.environments.create', repository, {}))
            .resolves.toEqual({ ok: true, environmentId: 'created', revision: 2 });
        // Plan 43 Git integration builds at the provider; no native definition or target is fabricated.
        const intendedPlatform = { pluginId: 'happier.machine.railway', localId: 'runtime' };
        const platformInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ ...input, intendedPlatform,
            requestKey: 'platform-create', firstTargetLink: undefined, buildMachineId: undefined,
            definition: { from: 'repository', ref: 'release/static-site' } });
        const platform = await materialize({ input: platformInput, context: {}, projectOwner });
        if ('errorCode' in platform) throw new Error(platform.errorCode);
        expect(platform.firstTargetLink).toBeUndefined();
        expect(platform.buildMachineId).toBeUndefined();
        const platformArtifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(platform.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        const openedPlatform = readDeploymentEnvironmentArtifactV1(platform, platformArtifact);
        expect(openedPlatform).toMatchObject({ ok: true, content: {
            definition: { kind: 'repository', ref: 'release/static-site' }, bindings: [], intendedPlatform } });
        expect(platform).not.toHaveProperty('intendedPlatform');
        if (!openedPlatform.ok) throw new Error(openedPlatform.error);
        expect(openedPlatform.content.definition).not.toHaveProperty('compose');
        await expect(carrier.deploymentAction!('deployments.environments.create', platform, {}))
            .resolves.toEqual({ ok: true, environmentId: 'created', revision: 2 });
        const beforeRefusal = artifactWrites.length;
        await expect(materialize({ input: { ...input,
            definition: DeploymentEnvironmentCreateIntentInputV1Schema.shape.definition.parse({ from: 'catalogApp',
                templateRef: { sourceId: 'registry', itemId: 'app', version: '1', ref: { kind: 'version', version: '1' } } }) }, context: {}, projectOwner }))
            .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        await expect(materialize({ input: { ...input, definition: { from: 'compose', profiles: [], services: ['app'],
            document: 'services:\n  app:\n    image: example/app:1\n    env_file: .env\n' } }, context: {}, projectOwner }))
            .resolves.toMatchObject({ ok: false, errorCode: 'needs_repository' });
        expect(artifactWrites, 'sidecar refusal occurs before protecting or storing any create bytes').toHaveLength(beforeRefusal);
        const cancelled = new AbortController();
        cancelled.abort();
        await expect(materialize({ input, context: { signal: cancelled.signal }, projectOwner }))
            .resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
        await expect(materialize({ input: { ...input, retainPreviousDeployments: undefined }, context: {}, projectOwner }))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
                issues: expect.arrayContaining([expect.objectContaining({ path: ['retainPreviousDeployments'] })]),
            } });
        await expect(materialize({ input: { ...input, controllerMachineId: undefined }, context: {}, projectOwner }))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
                issues: expect.arrayContaining([expect.objectContaining({ path: ['controllerMachineId'] })]),
            } });
        await expect(materialize({ input: { ...input, copyFrom: { environmentId: 'source-environment', expectedRevision: 3,
            choices: { secrets: [], values: [], data: [] } } }, context: {}, projectOwner }))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
                issues: expect.arrayContaining([expect.objectContaining({ path: ['copyFrom'] })]),
            } });
        expect(artifactWrites, 'cancellation and unresolved defaults cannot author private content').toHaveLength(beforeRefusal);
    });

    it.each(['plain', 'e2ee'] as const)('protects %s Environment and first-link content for the admitted Team before returning prepared refs', async mode => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
            : { type: 'legacy', secret: new Uint8Array(32).fill(31) } };
        const currentness = await currentnessForCredentials(mode, credentials);
        const artifacts = new Map<string, Record<string, unknown>>();
        const grants = new Map<string, unknown>();
        const keyCommits = new Map<string, ArtifactRecipientKeyEnvelopeCommitInputV1>();
        const projectOwner = { kind: 'team' as const, teamId: 'source-team' };
        const peerToken = `header.${Buffer.from(JSON.stringify({ sub: 'peer' })).toString('base64url')}.signature`;
        const peerMachineKey = new Uint8Array(32).fill(37);
        const peerPublicKey = x25519.getPublicKey(peerMachineKey);
        const peerSigningSeed = new Uint8Array(32).fill(41);
        const peerSigningPublicKey = ed25519.getPublicKey(peerSigningSeed);
        const peerCredentials: StoredCredentials = { token: peerToken,
            encryption: { type: 'dataKey', machineKey: peerMachineKey, publicKey: peerPublicKey,
                contentRoot: deriveAccountContentRootV2(peerMachineKey) } };
        const peerCurrentness = await currentnessForCredentials('e2ee', peerCredentials);
        const { signedXWingRecipient, recipientEd25519Pk } = peerCurrentness;
        if (!signedXWingRecipient) throw new Error('Expected Team recipient custody');
        const peerFingerprint = projectVerifiedOtherResourceRecipientV1(signedXWingRecipient.binding).bindingFingerprint;
        const peerContentKey = { status: 'available' as const,
            accountSigningPublicKey: Buffer.from(peerSigningPublicKey).toString('hex'),
            contentPublicKey: Buffer.from(peerPublicKey).toString('base64'),
            contentPublicKeySignature: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: new Uint8Array([...peerSigningSeed, ...peerSigningPublicKey]),
                contentPublicKey: peerPublicKey,
            })).toString('base64') };
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') return { status: 200,
                data: currentness };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
            if (path === `/v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1('artifact'))}`) {
                return { status: 404, data: { error: 'not_found' } };
            }
            const id = decodeURIComponent(path.split('/')[3]!);
            const artifact = artifacts.get(id);
            if (!artifact) throw new Error('Only newly prepared Team Artifacts may be opened');
            if (path.endsWith('/access/recipients')) {
                expect(grants.get(id)).toEqual({ principal: projectOwner, accessLevel: 'admin' });
                const peerEnvelope = keyCommits.get(id)?.recipientKeyEnvelopes[0];
                return { status: 200, data: ArtifactAccessRecipientCensusResponseV1Schema.parse({ artifactId: id,
                    ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
                    dataEncryptionKey: artifact.dataEncryptionKey, callerDataEncryptionKey: artifact.dataEncryptionKey,
                    provenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null,
                    callerProvenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null,
                    recipients: [{ recipientAccountId: 'peer', contentKey: peerContentKey, signedXWingRecipient, recipientEd25519Pk,
                        contentPublicKeyFingerprint: peerFingerprint,
                        encryptedDataKey: peerEnvelope?.encryptedDataKey ?? null,
                        encryptedProvenanceDataKey: peerEnvelope?.encryptedProvenanceDataKey ?? null,
                        recipientContentPublicKeyFingerprint: peerEnvelope?.recipientContentPublicKeyFingerprint ?? null }] }) };
            }
            expect(path).toBe(`/v1/artifacts/${id}`);
            if (config?.headers?.Authorization === `Bearer ${peerToken}`) {
                const envelope = keyCommits.get(id)?.recipientKeyEnvelopes[0];
                if (!envelope) throw new Error('The peer content key must be committed before disclosure');
                return { status: 200, data: { ...artifact, access: 'admin', dataEncryptionKey: envelope.encryptedDataKey,
                    provenanceDataEncryptionKey: envelope.encryptedProvenanceDataKey ?? null } };
            }
            return { status: 200, data: artifact };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
            if (new URL(url).pathname.endsWith('/access/key-envelopes')) {
                const input = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(body);
                expect(url).toBe(`https://home.test/v1/artifacts/${input.artifactId}/access/key-envelopes`);
                expect(mode).toBe('e2ee');
                expect(grants.get(input.artifactId)).toEqual({ principal: projectOwner, accessLevel: 'admin' });
                const artifact = artifacts.get(input.artifactId);
                expect(input.expectedDataEncryptionKey).toBe(artifact?.dataEncryptionKey);
                // Nothing here is for managers only, so there is no second key to hand over.
                expect(artifact?.provenanceDataEncryptionKey).toBeUndefined();
                expect(input.expectedProvenanceDataEncryptionKey ?? null).toBeNull();
                expect(input.recipientKeyEnvelopes).toEqual([{ recipientAccountId: 'peer',
                    recipientContentPublicKeyFingerprint: peerFingerprint,
                    encryptedDataKey: expect.any(String) }]);
                keyCommits.set(input.artifactId, input);
                return { status: 200, data: ArtifactRecipientKeyEnvelopeCommitResponseV1Schema.parse({
                    appliedRecipientAccountIds: ['peer'], skippedRecipientAccountIds: [],
                }) };
            }
            expect(url).toBe('https://home.test/v1/artifacts');
            if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected Artifact create wire');
            artifacts.set(body.id, { ...body, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
        });
        vi.spyOn(axios, 'put').mockImplementation(async (url, body: unknown) => {
            const input = ArtifactAccessGrantSetInputV1Schema.parse(body);
            expect(url).toBe(`https://home.test/v1/artifacts/${input.artifactId}/access/grants`);
            expect(input.principal).toEqual(projectOwner);
            grants.set(input.artifactId, { principal: input.principal, accessLevel: input.accessLevel });
            return { status: 200, data: ArtifactAccessGrantMutationResponseV1Schema.parse({
                artifactId: input.artifactId, ownerAccountId: 'owner', access: 'owner', changed: true,
                grants: [{ principal: input.principal, accessLevel: input.accessLevel,
                    createdByAccountId: 'owner', createdAt: 1, display: { name: null } }],
            }) };
        });
        const host = { credentials, accountArtifacts: createArtifactStore(credentials), serverHttpBaseUrl: 'https://home.test', async assertCurrent() {},
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) };
        const materialize = createPrepareEnvironmentCreateForHost(host);
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'team-source',
            requestKey: 'team-create', name: 'Team app', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: 'controller', buildMachineId: 'builder', retainPreviousDeployments: 0,
            firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] },
            definition: { from: 'image', image: 'example/app:1', port: 8080 } });
        const prepared = await materialize({ input, context: {}, projectOwner });
        if ('errorCode' in prepared) throw new Error(prepared.errorCode);
        expect(prepared.firstTargetLink).toBeDefined();
        expect(grants).toEqual(new Map([prepared.contentArtifactId, prepared.firstTargetLink!.contentArtifactId]
            .map(id => [id, { principal: projectOwner, accessLevel: 'admin' }])));
        const store = createArtifactStore(credentials);
        const artifact = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.read(prepared.contentArtifactId,
            { prepareRecipients: false, includeSharedAudience: false }));
        expect(readDeploymentEnvironmentArtifactV1(prepared, artifact)).toMatchObject({ ok: true,
            content: { name: input.name, retainPreviousDeployments: 0, definition: { kind: 'stored' } } });
        if (mode === 'plain') expect(keyCommits.size).toBe(0);
        else {
            expect(new Set(keyCommits.keys())).toEqual(new Set([prepared.contentArtifactId, prepared.firstTargetLink!.contentArtifactId]));
            const peerStore = createArtifactStore(peerCredentials);
            const readPeer = (id: string) => runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => peerStore.read(id,
                { prepareRecipients: false, includeSharedAudience: false }));
            const peerEnvironment = await readPeer(prepared.contentArtifactId);
            expect(readDeploymentEnvironmentArtifactV1(prepared, peerEnvironment)).toMatchObject({ ok: true,
                content: { name: input.name, retainPreviousDeployments: 0, definition: { kind: 'stored' } } });
            const peerLink = await readPeer(prepared.firstTargetLink!.contentArtifactId);
            expect(readDeploymentTargetLinkArtifactV1(prepared.firstTargetLink!, peerLink)).toEqual({ ok: true, content: {}, title: input.name });
            expect(peerEnvironment?.provenance?.savedBy).toEqual({ kind: 'person', accountId: 'owner' });
            expect(peerLink?.provenance?.savedBy).toEqual({ kind: 'person', accountId: 'owner' });
        }
    });

    it.each(['plain', 'e2ee'] as const)('refuses %s captured authority retirement during content preparation before any Artifact write', async mode => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: `retiring-${mode}` })).toString('base64url')}.signature`;
        const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
            : { type: 'legacy', secret: new Uint8Array(32).fill(29) } };
        const currentness = await currentnessForCredentials(mode, credentials);
        let current = true;
        let retireDuringPreparation = false;
        const refusal = { ok: false as const, errorCode: 'action_forbidden', error: 'action_forbidden',
            requestId: 'create-preparation-refusal', failureCause: { phase: 'deployment.content.prepare',
                errorClass: 'Error' as const, errorCode: 'action_forbidden', httpStatus: 403 } };
        const writes: unknown[] = [];
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/captured-authority') return { status: 200, data: { current } };
            if (path === '/v1/account/encryption/currentness') {
                retireDuringPreparation = true;
                current = false;
                return { status: 200, data: currentness };
            }
            if (path === '/v1/account/encryption') {
                retireDuringPreparation = true;
                current = false;
                return { status: 200, data: { mode, updatedAt: 0 } };
            }
            throw new Error('Unexpected content preparation read');
        });
        vi.spyOn(axios, 'post').mockImplementation(async (_url, body: unknown) => {
            writes.push(body);
            return { status: 500, data: {} };
        });
        const materialize = createPrepareEnvironmentCreateForHost({ credentials, accountArtifacts: createArtifactStore(credentials), serverHttpBaseUrl: 'https://home.test',
            async assertCurrent() {
                const captured = await axios.get<{ current: boolean }>('https://home.test/captured-authority');
                if (!captured.data.current) throw Object.assign(new Error(refusal.errorCode, { cause: refusal }), { code: refusal.errorCode });
            },
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
        });
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'source', requestKey: 'retired',
            name: 'Retired', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: 'controller', retainPreviousDeployments: 1,
            definition: { from: 'compose', document: 'services: {app: {image: nginx:1}}', profiles: [], services: ['app'] } });
        await expect(materialize({ input, context: {}, projectOwner: { kind: 'account', accountId: `retiring-${mode}` } }))
            .resolves.toMatchObject(refusal);
        expect(retireDuringPreparation, 'the initially admitted caller retires while real private-content preparation is underway').toBe(true);
        expect(writes).toHaveLength(0);
    });

    it('B5.2: borrows live Account encryption currentness observation for own-Account definitionCommitment (0 HTTP) while keeping fresh signed HTTP for external actions', async () => {
        const { createCredentialAccountEncryptionCurrentness, registerConnectedAccountEncryptionCurrentness } = await import('@/api/client/accountEncryptionCurrentnessObservation');
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner-b5' })).toString('base64url')}.signature`;
        const credentials: StoredCredentials = { token, encryption: null };
        const serverHttpBaseUrl = 'https://b5-prepare.test';
        let currentnessGetCount = 0;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') {
                currentnessGetCount += 1;
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            }
            throw new Error(`Unexpected GET ${path}`);
        });

        // Prime a live push-maintained currentness observation for (owner-b5, serverHttpBaseUrl)
        const held = createCredentialAccountEncryptionCurrentness({
            accountId: 'owner-b5',
            serverBaseUrl: serverHttpBaseUrl,
            readToken: () => token,
        });
        held.connected({ refresh: false });
        await held.read(); // 1 initial lifetime read to populate the live observation
        expect(currentnessGetCount).toBe(1);
        const unregister = registerConnectedAccountEncryptionCurrentness({ accountId: 'owner-b5', token, serverBaseUrl: serverHttpBaseUrl }, held);
        onTestFinished(() => {
            unregister();
            held.disconnected();
        });

        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({
            serverId: 'home',
            projectSourceId: 'source',
            requestKey: 'b5-commit',
            name: 'Staging',
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: 'controller',
            retainPreviousDeployments: 1,
            definition: { from: 'compose', document: 'services: {app: {image: nginx:1}}', profiles: [], services: ['app'] },
        });

        // Case 1: Own-Account preparation borrows the live observation (0 additional HTTP currentness reads)
        const ownPlanner = createEnvironmentCreatePlannerForHost({
            credentials,
            serverHttpBaseUrl,
            assertCurrent: async () => {},
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
        });
        const ownPlan = await ownPlanner({ input, context: {}, projectOwner: { kind: 'account', accountId: 'owner-b5' } }, true);
        expect(ownPlan).not.toHaveProperty('errorCode');
        if ('errorCode' in ownPlan) throw new Error(ownPlan.errorCode);
        expect(ownPlan.definitionCommitment).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(currentnessGetCount, 'own-Account definitionCommitment must borrow live observation (0 fresh HTTP)').toBe(1);

        // Case 2: Signed external action headers (non-Bearer) still perform fresh HTTP currentness (1 additional HTTP read)
        const signedPlanner = createEnvironmentCreatePlannerForHost({
            credentials,
            serverHttpBaseUrl,
            assertCurrent: async () => {},
            resolveRequestHeaders: () => ({ 'x-happier-action-proof': 'signed-action-proof' }),
        });
        const signedPlan = await signedPlanner({ input, context: {}, projectOwner: { kind: 'account', accountId: 'owner-b5' } }, true);
        expect(signedPlan).not.toHaveProperty('errorCode');
        if ('errorCode' in signedPlan) throw new Error(signedPlan.errorCode);
        expect(signedPlan.definitionCommitment).toBe(ownPlan.definitionCommitment);
        expect(currentnessGetCount, 'signed Action request must retain fresh authenticated HTTP transport').toBe(2);
    });

    it('refuses a named Environment retry without the original Account key before publication', async () => {
        const accountId = 'rotated-owner';
        const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const contentRoot = new Uint8Array(32).fill(17);
        const credentials: StoredCredentials = { token, encryption: {
            type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32),
        } };
        const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', accountScopedWriteV2At: 1 });
        const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
            await deriveAccountXWingDraft11PublicKey(contentRoot));
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { ...currentness, rotatedContentKeyFingerprint } });
        const post = vi.spyOn(axios, 'post');
        const prepare = createPrepareEnvironmentCreateForHost({
            credentials, serverHttpBaseUrl: 'https://home.test', async assertCurrent() {},
            resolveRequestHeaders: () => ({ 'x-happier-action-proof': 'signed-action-proof' }),
        });
        const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({
            serverId: 'home', projectSourceId: 'source', requestKey: 'environment-retry',
            name: 'Staging after rotation', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: 'controller', retainPreviousDeployments: 1,
            definition: { from: 'compose', document: 'services: {app: {image: nginx:1}}', profiles: [], services: ['app'] },
        });

        await expect(prepare({ input, context: {}, projectOwner: { kind: 'account', accountId } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'rotation_requires_fresh_create', effectAttempted: false,
                details: { environmentName: input.name } });
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['plain', 'e2ee'] as const)('computes and attaches deterministic definitionCommitment for ordinary %s Create without copyFrom', async mode => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const credentials: StoredCredentials = { token, encryption: mode === 'plain' ? null
            : { type: 'legacy', secret: new Uint8Array(32).fill(53) } };
        const currentness = await currentnessForCredentials(mode, credentials);
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness') return { status: 200,
                data: currentness };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
            throw new Error(`Unexpected GET ${path}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
            expect(url).toBe('https://home.test/v1/artifacts');
            if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('Expected Artifact');
            return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
        });
        const host = { credentials, accountArtifacts: createArtifactStore(credentials), serverHttpBaseUrl: 'https://home.test', async assertCurrent() {},
            resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) };
        const materialize = createPrepareEnvironmentCreateForHost(host);
        const projectOwner = { kind: 'account' as const, accountId: 'owner' };
        const baseInput = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: 'home', projectSourceId: 'source',
            requestKey: 'ordinary-create-replay', name: 'Production', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: 'controller', buildMachineId: 'builder', retainPreviousDeployments: 1,
            firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] },
            definition: { from: 'compose', document: 'services:\n  app:\n    image: nginx:1\n', profiles: [], services: ['app'] } });

        const first = await materialize({ input: baseInput, context: {}, projectOwner });
        if ('errorCode' in first) throw new Error(first.errorCode);
        const replay = await materialize({ input: { ...baseInput, expectedOwner: projectOwner }, context: {}, projectOwner });
        if ('errorCode' in replay) throw new Error(replay.errorCode);
        const changed = await materialize({ input: { ...baseInput,
            definition: { from: 'compose', document: 'services:\n  app:\n    image: nginx:2\n', profiles: [], services: ['app'] } },
            context: {}, projectOwner });
        if ('errorCode' in changed) throw new Error(changed.errorCode);

        expect(first.contentArtifactId).not.toBe(replay.contentArtifactId);
        expect(first.definitionCommitment).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(replay.definitionCommitment).toBe(first.definitionCommitment);
        expect(changed.definitionCommitment).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(changed.definitionCommitment).not.toBe(first.definitionCommitment);
        expect(first.copyIntentCommitment).toBeUndefined();
    });
});

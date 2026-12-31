import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ExternalActionExecutionAuthorizationV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealExternalActionTransportCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { createDeploymentTargetRoleAdmissionHost } from './createDeploymentTargetRoleAdmissionHost';
import { admitDeploymentTargetRoleForHost, readDeploymentTargetEnvironmentForHost } from './admitDeploymentTargetRoleForHost';
import { createDeploymentDatabasesServiceForHost } from './createDeploymentDatabasesServiceForHost';
import { resolveOwnServerDataQueryDefinitionForHost } from './ownServer/dataQueryScope';

it.each(['controller', 'native-member'])('opens live data Link content only on its controller (%s)', async machineId => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const header = stored.state.environment.environment;
    const detached = createDeploymentTargetLinkHeaderV1({ ...selected.targetLink, id: 'detached-data',
        contentArtifactId: 'unopened-detached-content', detachedAtMs: 1 });
    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    artifacts.seed(selected.targetLink.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Selected data' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(selected.content) }));
    // Metadata and Artifact HTTP are the boundaries; host selection and document codecs stay real.
    app.get('/v1/deployments/environments/:environmentId', async () => ({ ok: true, environment: header,
        targetLinks: [...stored.state.environment.targetLinks.map(row => row.targetLink), detached] }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'https://discovery.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => machineId,
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://discovery.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const scope = { serverId: 'home', environmentId: header.id, projectSourceId: header.projectSourceId, context: {} };
        const metadata = await readDeploymentTargetEnvironmentForHost(scope, host);
        expect(metadata.targetLinks.every(row => row.content === undefined)).toBe(true);
        const discovered = await readDeploymentTargetEnvironmentForHost({ ...scope, includeDataTargetLinkContent: true }, host);
        expect(discovered.targetLinks.find(row => row.targetLink.id === selected.targetLink.id)?.content)
            .toEqual(machineId === 'controller' ? selected.content : undefined);
        expect(discovered.targetLinks.filter(row => row.targetLink.id !== selected.targetLink.id)
            .every(row => row.content === undefined)).toBe(true);
    } finally { restore(); await app.close(); }
});

it('opens Environment and needed Link artifacts concurrently without reading unneeded Links', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const header = stored.state.environment.environment;
    const unneededRuntime = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'unneeded-runtime', role: 'runtime', contentArtifactId: 'unneeded-runtime-artifact',
    });
    const detached = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'detached-data', contentArtifactId: 'unneeded-detached-artifact', detachedAtMs: 1,
    });
    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    artifacts.seed(selected.targetLink.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Selected data' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(selected.content) }));
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment: header,
        targetLinks: [selected.targetLink, unneededRuntime, detached],
    }));

    const requestedArtifactIds: string[] = [];
    const expectedConcurrent = new Set([header.contentArtifactId, selected.targetLink.contentArtifactId]);
    const arrived = new Set<string>();
    let releaseBarrier!: () => void;
    let barrierTimer: ReturnType<typeof setTimeout> | undefined;
    const barrier = new Promise<void>((resolve, reject) => {
        barrierTimer = setTimeout(() => reject(new Error('sequential_artifact_read_waterfall')), 1_000);
        releaseBarrier = () => { clearTimeout(barrierTimer); resolve(); };
    });
    app.addHook('preHandler', async request => {
        const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
        if (!match) return;
        const artifactId = decodeURIComponent(match[1]!);
        requestedArtifactIds.push(artifactId);
        if (expectedConcurrent.has(artifactId)) {
            arrived.add(artifactId);
            if (arrived.size === expectedConcurrent.size) releaseBarrier();
            await barrier;
        }
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://concurrent.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://concurrent.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const result = await readDeploymentTargetEnvironmentForHost({
            serverId: 'home', environmentId: header.id, projectSourceId: header.projectSourceId,
            targetLinkId: selected.targetLink.id, context: {},
        }, host);
        expect(result.content).toEqual(stored.state.environment.content);
        expect(result.targetLinks.find(row => row.targetLink.id === selected.targetLink.id)?.content).toEqual(selected.content);
        expect(result.targetLinks.filter(row => row.targetLink.id !== selected.targetLink.id)
            .every(row => row.content === undefined)).toBe(true);
        expect(new Set(requestedArtifactIds)).toEqual(expectedConcurrent);
    } finally { clearTimeout(barrierTimer); restore(); await app.close(); }
});

it('uses the selected Account owner for batched deployment Links', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const accountId = 'custody-account';
    const owner = { kind: 'account' as const, accountId };
    const environment = { ...stored.state.environment.environment, owner };
    const second = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'second-data-link', contentArtifactId: 'second-data-link-artifact',
    });
    const app = fastify();
    registerAccountHomeHttp(app, { accountId, serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode: 'plain' });
    const encode = encodePlainArtifactStoredContent;
    const linkHeader = encode({ kind: 'deployment-target-link.v1', title: 'Data', environmentId: environment.id });
    const linkBody = encode({ body: JSON.stringify(selected.content) });
    artifacts.seed(environment.contentArtifactId,
        encode({ kind: 'deployment-environment.v1', title: 'Environment', environmentId: environment.id }),
        encode({ body: JSON.stringify(stored.state.environment.content) }));
    artifacts.seed(selected.targetLink.contentArtifactId, linkHeader, linkBody);
    artifacts.seed(second.contentArtifactId, linkHeader, linkBody, undefined, { ownerAccountId: 'colleague', access: 'edit' });
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment, targetLinks: [selected.targetLink, second],
    }));

    const origin = 'https://link-batch.test';
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: { credentials: { token, encryption: null }, serverUrl: origin,
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const scope = { serverId: 'home', environmentId: environment.id, includeDataTargetLinkContent: true as const };
        const manual = await readDeploymentTargetEnvironmentForHost({ ...scope, context: { authority: 'present_user' } }, host);
        expect(manual.targetLinks.map(row => row.content)).toEqual([selected.content, selected.content]);
        await expect(readDeploymentTargetEnvironmentForHost({ ...scope, context: {
            authority: 'account_automation', runtimeAccountId: accountId,
            automaticDeploymentOwner: { environmentId: environment.id, owner },
        } }, host)).rejects.toMatchObject({ code: 'deployment_content_unavailable' });
    } finally { restore(); await app.close(); }
});

it('preserves Environment failure precedence over Link failure and Link array-order failure precedence', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const selected = stored.state.environment.targetLinks[0]!;
    const secondDataLink = createDeploymentTargetLinkHeaderV1({
        ...selected.targetLink, id: 'second-data-link', contentArtifactId: 'second-data-link-artifact',
    });
    const header = stored.state.environment.environment;
    let mode: 'env-fails-slowly' | 'links-fail-out-of-order' = 'env-fails-slowly';

    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment: header,
        targetLinks: [selected.targetLink, secondDataLink],
    }));
    app.addHook('preHandler', async (request, reply) => {
        if (request.method === 'POST' && request.url.split('?')[0] === '/v1/artifacts/read') {
            const body = request.body as { artifactIds?: string[] } | undefined;
            const ids = body?.artifactIds ?? [];
            if (mode === 'links-fail-out-of-order') {
                return reply.code(200).send({
                    items: ids.map(artifactId => artifactId === selected.targetLink.contentArtifactId
                        ? { artifactId, ok: false, status: 500, error: 'artifact_access_unavailable', retryable: true }
                        : { artifactId, ok: false, status: 403, error: 'artifact_access_forbidden', retryable: false }),
                });
            }
            return;
        }
        const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
        if (!match) return;
        const artifactId = decodeURIComponent(match[1]!);
        if (mode === 'env-fails-slowly') {
            if (artifactId === header.contentArtifactId) {
                await new Promise(resolve => setTimeout(resolve, 25));
                return reply.code(500).send({ error: 'env_unavailable' });
            }
            if (artifactId === selected.targetLink.contentArtifactId) {
                return reply.code(403).send({ error: 'forbidden' });
            }
        } else {
            if (artifactId === selected.targetLink.contentArtifactId) {
                await new Promise(resolve => setTimeout(resolve, 25));
                return reply.code(500).send({ error: 'first_link_unavailable' });
            }
            if (artifactId === secondDataLink.contentArtifactId) {
                return reply.code(403).send({ error: 'second_link_forbidden' });
            }
        }
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://precedence.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: { credentials: { token, encryption: null }, serverUrl: 'https://precedence.test',
                serverIdentityId: 'home', isCurrent: async () => true },
        });
        if (!host) throw new Error('Expected captured Account host');
        const scope = { serverId: 'home', environmentId: header.id, projectSourceId: header.projectSourceId, context: {} };

        mode = 'env-fails-slowly';
        await expect(readDeploymentTargetEnvironmentForHost({ ...scope, targetLinkId: selected.targetLink.id }, host))
            .rejects.toMatchObject({ errorCode: 'artifact_read_unavailable' });

        mode = 'links-fail-out-of-order';
        await expect(readDeploymentTargetEnvironmentForHost({ ...scope, includeDataTargetLinkContent: true }, host))
            .rejects.toMatchObject({ errorCode: 'artifact_read_unavailable' });
    } finally { restore(); await app.close(); }
});

it.each(['read', 'write'] as const)('lends only the installed purpose reader for a Restricted guest’s exact managed database (%s)', async mode => {
    const target = {
        kind: 'managed_deployment' as const,
        environment: { serverId: 'home', projectSourceId: 'source', environmentId: 'environment' },
        targetLinkId: 'data-link',
        contribution: { pluginId: 'happier.neon', contributionId: 'database' },
        platformProjectId: 'project', branchId: 'branch', database: 'selected',
    };
    const deploymentReadAdmission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, {
        action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
        input: { target, mode, ...(mode === 'read' ? { statement: 'select 1' } : { statements: [{ sql: 'update fixture set value = 1' }] }) },
    });
    let current = true;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'guest-admission',
        binding: {
            serverIdentityId: 'home', accountId: 'guest', custodianAccountId: 'owner',
            authentication: { kind: 'account', tokenEpoch: 0 }, restrictedTarget: true, accountEncryptionMode: 'plain',
            actionId: ACTION_INVOKE_ACTION_ID_V1, machineId: 'controller', installationId: 'installation',
            requestId: 'guest-database', requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: 'controller' },
            deploymentReadAdmission,
            deploymentDatabaseAccess: {
                agentLevel: 'read', policyEnvironmentId: 'environment', policyRevision: 1,
                summary: { canRead: true, canWrite: mode === 'write', ...(mode === 'read' ? { reason: 'database_not_an_editor' } : {}) },
            },
        },
    });
    Object.defineProperty(authorization, 'requesterHttpProjection', { value: {
        accountId: 'guest', serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://guest-db.test',
        accountEncryptionMode: 'plain', isCurrent: async () => current, createRequestHeaders: async () => ({}),
    } });
    const ownerPurposes = { owner: {} } as unknown as NonNullable<Awaited<ReturnType<NonNullable<
        NonNullable<Awaited<ReturnType<typeof createDeploymentTargetRoleAdmissionHost>>>['readConnectedAccountPurposes']>>>>;
    const host = await createDeploymentTargetRoleAdmissionHost({ externalActionExecutionAuthorization: authorization }, {
        resolveRequesterIdentity: createDeploymentTargetRoleAdmissionFixture('inspect').host.resolveRequesterIdentity,
        readCurrentMachineId: () => 'controller',
        accountExecution: {
            credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null },
            serverUrl: 'https://guest-db.test', serverIdentityId: 'home', connectedAccountPurposes: ownerPurposes,
            isCurrent: async () => current,
        },
    });
    if (!host?.readConnectedAccountPurposes) throw new Error('Expected the guest read host');
    expect(await host.readConnectedAccountPurposes()).toBeNull();
    expect(await host.readConnectedAccountPurposes(undefined, { ...target, database: 'sibling' })).toBeNull();
    expect(await host.readConnectedAccountPurposes(undefined, target)).toBe(ownerPurposes);
    current = false;
    await expect(host.readConnectedAccountPurposes(undefined, target)).rejects.toMatchObject({ code: 'authorityChanged' });
});

it.each([false, true])('keeps Link and receipt reads on the foreign Guest projection and redacts the Environment (Restricted: %s)', async restricted => {
    const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
    const header = {
        ...stored.state.environment.environment,
        controllerMachineId: 'controller',
        dataEditorMode: 'chosen' as const,
        capabilities: { ...stored.state.environment.environment.capabilities, read: true, editData: false, manage: false, deploy: false },
    };
    const runtimeLink = stored.state.environment.targetLinks[0]!;
    runtimeLink.targetLink.role = 'runtime';
    runtimeLink.targetLink.targetKind = 'ownServer';
    runtimeLink.targetLink.source = { kind: 'host', id: 'own-server' };
    runtimeLink.targetLink.activeDeploymentId = 'deployment-a';
    runtimeLink.targetLink.machines = ['controller'];
    runtimeLink.targetLink.members = [{ machineId: 'controller', installationId: 'installation-controller', state: 'active' }];
    header.runtimeTargetLinkId = runtimeLink.targetLink.id;

    const secretEnvName = 'secret-env-name-must-not-leak';
    const secretRefId = formatSharedSavedSecretRefV1('secret-do-not-leak-q020-m1');
    const siblingBindingValue = 'sibling-link-secret-value-q020-m1';
    const envContent = {
        ...stored.state.environment.content,
        name: secretEnvName,
        template: {
            templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version' as const, version: '1' } },
            definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
            services: ['db'],
            data: [{ engine: 'postgres' as const, service: 'db', version: '17', variables: { database: 'DB_NAME' } }],
        },
        bindings: [
            { purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'pending' } },
            { purpose: 'variable' as const, name: 'APP_SECRET', phase: 'runtime' as const, source: { kind: 'secret' as const, ref: secretRefId, resourceRevision: 1 } },
            { purpose: 'variable' as const, name: 'SIBLING_ONLY', phase: 'runtime' as const, source: { kind: 'value' as const, value: siblingBindingValue } },
        ],
    };

    const receiptFixture = createDeploymentReceiptDetailV1();
    const activeBindings = [{ purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'deployed' } }];
    const basis = OwnServerDeploymentInputBasisV1Schema.parse({
        v: 1,
        environmentId: header.id,
        environmentRevision: header.revision,
        targetLinkId: runtimeLink.targetLink.id,
        targetLinkRevision: runtimeLink.targetLink.revision,
        sourceIntent: receiptFixture.content.sourceIntent,
        manifestFingerprint: 'manifest-q020-m1',
        configInputDigests: [],
        physicalProjectName: 'native-q020-m1',
        toolVersion: '2.40.1',
        services: ['db'],
        profiles: [],
        bindings: activeBindings,
        images: receiptFixture.content.images,
        ownServer: envContent.ownServer,
        members: [{ machineId: 'controller', installationId: 'installation-controller' }],
    });
    const receiptHeader = {
        ...receiptFixture.deployment,
        id: 'deployment-a',
        environmentId: header.id,
        targetLinkId: runtimeLink.targetLink.id,
        contentArtifactId: 'receipt-a-artifact',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    };
    const receiptContent = {
        ...receiptFixture.content,
        ownServer: { ...receiptFixture.content.ownServer!, approvedInputBasis: basis },
    };

    const guestToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'guest-account' })).toString('base64url')}.signature`;
    const custodianToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
    const authObservations: Array<{ url: string; authKind: 'guest-projection' | 'custodian-bearer' | 'other' }> = [];

    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(envContent) }));
    artifacts.seed(runtimeLink.targetLink.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Runtime Link A' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(runtimeLink.content) }));
    artifacts.seed(receiptHeader.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-receipt.v1', title: 'Receipt A' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(receiptContent) }));

    app.addHook('preHandler', async (request, reply) => {
        const isGuestProjection = request.headers['x-guest-projection'] === 'guest-signed';
        const isCustodianBearer = request.headers.authorization === `Bearer ${custodianToken}` && !isGuestProjection;
        const authKind = isGuestProjection ? 'guest-projection' : isCustodianBearer ? 'custodian-bearer' : 'other';
        authObservations.push({ url: request.url.split('?')[0]!, authKind });
        if (restricted && isGuestProjection && request.headers.authorization !== undefined) {
            return reply.code(403).send({ error: 'unexpected_sign_in' });
        }
        const artifactMatch = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
        if (artifactMatch) {
            const artifactId = decodeURIComponent(artifactMatch[1]!);
            if (artifactId === header.contentArtifactId) {
                // Q020 M1: Guest signed projection ALWAYS gets 404 on Environment artifact; custodian Bearer gets 200.
                if (!isCustodianBearer) return reply.code(404).send({ error: 'not_found' });
                return;
            }
            if (artifactId === runtimeLink.targetLink.contentArtifactId || artifactId === receiptHeader.contentArtifactId) {
                // Link and Receipt artifacts MUST be opened under Guest's projection, never custodian Bearer.
                if (!isGuestProjection) return reply.code(404).send({ error: 'not_found' });
                return;
            }
        }
    });

    app.get('/v1/deployments/environments/:environmentId', async (request, reply) => {
        if (request.headers['x-guest-projection'] !== 'guest-signed') return reply.code(403).send({ error: 'forbidden' });
        return { ok: true, environment: header, targetLinks: [runtimeLink.targetLink] };
    });
    app.get('/v1/deployments/receipts/:deploymentId', async (request, reply) => {
        if (request.headers['x-guest-projection'] !== 'guest-signed') return reply.code(403).send({ error: 'forbidden' });
        return { ok: true, deployment: receiptHeader, cancellable: false };
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://q020-m1.test' });
    const owners = createProductionPluginInvocationServiceOwners({ loggerSink: { write() {} } });
    try {
        const listAction = parseQualifiedPluginActionId(DATABASE_TARGETS_LIST_ACTION_ID_V1)!;
        const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
        const environmentRef = { serverId: 'home', projectSourceId: header.projectSourceId, environmentId: header.id };
        const listInput = { action: listAction, input: { scope: { kind: 'environment' as const, environment: environmentRef } } };

        const buildForeignAuth = (
            deploymentReadAdmission: ReturnType<typeof projectDeploymentReadAdmissionV1>,
            includeDatabaseAccess: boolean,
        ) => {
            const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1,
                token: 'guest-admitted-token',
                binding: {
                    serverIdentityId: 'home',
                    accountId: 'guest-account',
                    authentication: { kind: 'account', tokenEpoch: 0 },
                    accountEncryptionMode: 'plain',
                    ...(restricted ? { restrictedTarget: true } : {}),
                    machineId: 'controller',
                    installationId: 'installation-controller',
                    custodianAccountId: 'custody-account',
                    actionId: ACTION_INVOKE_ACTION_ID_V1,
                    requestId: 'q020-m1-req',
                    requestEnvelopeDigest: 'a'.repeat(43),
                    target: { kind: 'machine', machineId: 'controller' },
                    deploymentReadAdmission,
                    ...(includeDatabaseAccess ? {
                        deploymentDatabaseAccess: {
                            agentLevel: 'read',
                            policyEnvironmentId: header.id,
                            policyRevision: header.revision,
                            summary: { canRead: true, canWrite: false, reason: 'database_not_an_editor' },
                        },
                    } : {}),
                },
            });
            const requesterAccountProjection = {
                accountId: 'guest-account',
                serverIdentityId: 'home',
                accountEncryptionMode: 'plain' as const,
                isCurrent: async () => true,
                [requesterActionContext]: {
                    authorization: parsed,
                    credentials: { token: guestToken, encryption: null },
                    serverHttpBaseUrl: 'https://q020-m1.test',
                    isCurrent: async () => true,
                    resolveEncryption: async () => ({ mode: 'plain' as const }),
                },
            };
            return {
                ...parsed,
                ...(!restricted ? { requesterAccountProjection } : {}),
                requesterHttpProjection: {
                    accountId: 'guest-account',
                    serverId: 'home',
                    serverIdentityId: 'home',
                    serverHttpBaseUrl: 'https://q020-m1.test',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    createRequestHeaders: async () => ({ 'x-guest-projection': 'guest-signed',
                        ...(!restricted ? { Authorization: `Bearer ${guestToken}` } : {}) }),
                },
            } as unknown as NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
        };

        const listAuth = buildForeignAuth(projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, listInput), false);
        const listContext: ActionExecutorContext = {
            authority: 'present_user',
            externalActionExecutionAuthorization: listAuth,
        };
        const host = await createDeploymentTargetRoleAdmissionHost(listContext, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://q020-m1.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
            },
        });
        if (!host) throw new Error('Expected foreign Link-only Guest admission host');

        const service = createDeploymentDatabasesServiceForHost({
            seed: {
                correlationId: 'q020-m1-list',
                surface: 'cli',
                signal: new AbortController().signal,
                approvalContext: listContext,
                isOccurrenceCurrent: () => true,
            },
            contributes: { deploymentTargets: [], activationTargets: [] },
            targetRegistrations: [],
            readHost: async () => ({ ...host, installationId: 'installation-controller' } as never),
            createServices: owners.createServices,
            resolveInvocationHostPolicy: owners.resolveInvocationHostPolicy,
        });

        const listed = await service.listTargets({ scope: { kind: 'environment', environment: environmentRef } });
        expect(listed.completeness).toEqual({ complete: true });
        expect(listed.targets).toHaveLength(1);
        expect(listed.targets[0]).toMatchObject({
            target: {
                kind: 'deployment_service',
                environment: environmentRef,
                deploymentId: 'deployment-a',
                targetLinkId: runtimeLink.targetLink.id,
                serviceId: 'db',
                database: 'deployed',
            },
            engine: 'postgresql',
            access: { canRead: true, canWrite: false },
        });
        // ZERO leakage of Environment content (including `environment.content.name`), SavedSecret ref ids, or sibling Link bindings to the Guest (H1).
        const serializedResult = JSON.stringify(listed);
        expect(serializedResult).not.toContain(secretEnvName);
        expect(serializedResult).not.toContain(secretRefId);
        expect(serializedResult).not.toContain(siblingBindingValue);
        expect(serializedResult).not.toContain('APP_SECRET');
        expect(serializedResult).not.toContain('SIBLING_ONLY');
        expect(listed.targets[0]!.origin.label).toBe('Database');

        // Verify exact auth separation (M1): tries Guest projection first (gets 404 on Environment artifact),
        // then falls back to custodian Bearer; metadata & Receipt remain on Guest projection!
        expect(authObservations).toContainEqual({ url: `/v1/deployments/environments/${header.id}`, authKind: 'guest-projection' });
        expect(authObservations).toContainEqual({ url: `/v1/artifacts/${header.contentArtifactId}`, authKind: 'guest-projection' });
        expect(authObservations).toContainEqual({ url: `/v1/artifacts/${header.contentArtifactId}`, authKind: 'custodian-bearer' });
        expect(authObservations).toContainEqual({ url: `/v1/artifacts/${receiptHeader.contentArtifactId}`, authKind: 'guest-projection' });
        const guestEnvAttemptIndex = authObservations.findIndex(
            obs => obs.url === `/v1/artifacts/${header.contentArtifactId}` && obs.authKind === 'guest-projection',
        );
        const custodianEnvFallbackIndex = authObservations.findIndex(
            obs => obs.url === `/v1/artifacts/${header.contentArtifactId}` && obs.authKind === 'custodian-bearer',
        );
        expect(guestEnvAttemptIndex).toBeGreaterThanOrEqual(0);
        expect(custodianEnvFallbackIndex).toBeGreaterThan(guestEnvAttemptIndex);

        // Also verify `databaseTarget` read + Link artifact opening under Guest projection + `resolveOwnServerDataQueryDefinitionForHost`.
        authObservations.length = 0;
        const targetInput = {
            action: statementAction,
            input: {
                operation: 'statement.run' as const,
                mode: 'read' as const,
                target: {
                    kind: 'deployment_service' as const,
                    environment: environmentRef,
                    deploymentId: 'deployment-a',
                    targetLinkId: runtimeLink.targetLink.id,
                    serviceId: 'db',
                    database: 'deployed',
                },
                statement: { sql: 'SELECT 1', parameters: [] },
            },
        };
        const targetAuth = buildForeignAuth(projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, targetInput), true);
        const targetContext: ActionExecutorContext = {
            authority: 'present_user',
            externalActionExecutionAuthorization: targetAuth,
        };
        const targetHost = await createDeploymentTargetRoleAdmissionHost(targetContext, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://q020-m1.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
            },
        });
        if (!targetHost) throw new Error('Expected foreign Link-only Guest target host');
        const envDetail = await readDeploymentTargetEnvironmentForHost({
            ...environmentRef,
            targetLinkId: runtimeLink.targetLink.id,
            context: targetContext,
        }, targetHost);
        if (!envDetail.content) throw new Error('Expected opened Environment content');
        const queryDef = resolveOwnServerDataQueryDefinitionForHost(envDetail.content, 'db', basis.bindings);
        expect(queryDef).toEqual({ engine: 'postgresql', database: 'deployed', service: 'db', variables: { database: 'DB_NAME' } });
        expect(envDetail.custodianOpenedEnvironmentContent).toBe(true);
        expect(authObservations).toContainEqual({ url: `/v1/artifacts/${header.contentArtifactId}`, authKind: 'custodian-bearer' });
        expect(authObservations).toContainEqual({ url: `/v1/artifacts/${runtimeLink.targetLink.contentArtifactId}`, authKind: 'guest-projection' });
    } finally {
        await owners.dispose();
        restore();
        await app.close();
    }
});

it('Q020 M1 (M1 fallback guard): foreign requester WITH Source access opens Environment artifact under own credentials without invoking custodian credentials', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
    const header = {
        ...stored.state.environment.environment,
        controllerMachineId: 'controller',
        capabilities: { ...stored.state.environment.environment.capabilities, read: true, editData: false, manage: false, deploy: false },
    };
    const runtimeLink = stored.state.environment.targetLinks[0]!;
    runtimeLink.targetLink.role = 'runtime';
    runtimeLink.targetLink.targetKind = 'ownServer';
    runtimeLink.targetLink.source = { kind: 'host', id: 'own-server' };
    runtimeLink.targetLink.activeDeploymentId = 'deployment-a';
    runtimeLink.targetLink.machines = ['controller'];
    runtimeLink.targetLink.members = [{ machineId: 'controller', installationId: 'installation-controller', state: 'active' }];
    header.runtimeTargetLinkId = runtimeLink.targetLink.id;

    const envContent = {
        ...stored.state.environment.content,
        name: 'Team Staging Env',
        template: {
            templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version' as const, version: '1' } },
            definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
            services: ['db'],
            data: [{ engine: 'postgres' as const, service: 'db', version: '17', variables: { database: 'DB_NAME' } }],
        },
        bindings: [{ purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const, source: { kind: 'value' as const, value: 'deployed' } }],
    };

    const foreignMemberToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'source-member-account' })).toString('base64url')}.signature`;
    const custodianToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
    let custodianRequests = 0;

    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(envContent) }));
    artifacts.seed(runtimeLink.targetLink.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Runtime Link A' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(runtimeLink.content) }));

    app.addHook('preHandler', async (request, reply) => {
        if (request.headers.authorization === `Bearer ${custodianToken}`) {
            custodianRequests += 1;
            return reply.code(404).send({ error: 'custodian_not_a_source_reader' });
        }
    });
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment: header, targetLinks: [runtimeLink.targetLink],
    }));

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://q020-m1-source-member.test' });
    try {
        const statementAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
        const environmentRef = { serverId: 'home', projectSourceId: header.projectSourceId, environmentId: header.id };
        const targetInput = {
            action: statementAction,
            input: {
                operation: 'statement.run' as const,
                mode: 'read' as const,
                target: {
                    kind: 'deployment_service' as const,
                    environment: environmentRef,
                    deploymentId: 'deployment-a',
                    targetLinkId: runtimeLink.targetLink.id,
                    serviceId: 'db',
                    database: 'deployed',
                },
                statement: { sql: 'SELECT 1', parameters: [] },
            },
        };
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'member-admitted-token',
            binding: {
                serverIdentityId: 'home',
                accountId: 'source-member-account',
                authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: 'controller',
                installationId: 'installation-controller',
                custodianAccountId: 'custody-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                requestId: 'q020-m1-member-req',
                requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId: 'controller' },
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, targetInput),
                deploymentDatabaseAccess: {
                    agentLevel: 'read',
                    policyEnvironmentId: header.id,
                    policyRevision: header.revision,
                    summary: { canRead: true, canWrite: false, reason: 'database_not_an_editor' },
                },
            },
        });
        const memberContext: ActionExecutorContext = {
            authority: 'present_user',
            externalActionExecutionAuthorization: {
                ...parsed,
                requesterAccountProjection: {
                    accountId: 'source-member-account',
                    serverId: 'home',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    [requesterActionContext]: {
                        authorization: parsed,
                        credentials: { token: foreignMemberToken, encryption: null },
                        serverHttpBaseUrl: 'https://q020-m1-source-member.test',
                        isCurrent: async () => true,
                        resolveEncryption: async () => ({ mode: 'plain' as const }),
                    },
                } as never,
                requesterHttpProjection: {
                    accountId: 'source-member-account',
                    serverId: 'home',
                    serverIdentityId: 'home',
                    serverHttpBaseUrl: 'https://q020-m1-source-member.test',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    createRequestHeaders: async () => ({ Authorization: `Bearer ${foreignMemberToken}` }),
                },
            },
        };
        const host = await createDeploymentTargetRoleAdmissionHost(memberContext, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://q020-m1-source-member.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
            },
        });
        if (!host) throw new Error('Expected foreign Source-member admission host');

        const detail = await readDeploymentTargetEnvironmentForHost({
            ...environmentRef,
            targetLinkId: runtimeLink.targetLink.id,
            context: memberContext,
        }, host);
        if (!detail.content) throw new Error('Expected opened Environment content');
        expect(detail.content.name).toBe('Team Staging Env');
        expect(detail.custodianOpenedEnvironmentContent).toBeUndefined();
        expect(custodianRequests).toBe(0);
    } finally {
        restore();
        await app.close();
    }
});

it('falls back to custodian credentials when a Link-only Guest gets 409 artifact_content_unavailable on an E2EE pre-share Receipt', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('inspect');
    const header = {
        ...stored.state.environment.environment,
        id: 'env-e2ee-receipt',
        projectSourceId: 'source-e2ee-receipt',
        controllerMachineId: 'controller',
        contentArtifactId: 'env-e2ee-artifact',
    };
    const runtimeLink = stored.state.environment.targetLinks[0]!;
    runtimeLink.targetLink.id = 'link-e2ee-a';
    runtimeLink.targetLink.environmentId = header.id;
    runtimeLink.targetLink.contentArtifactId = 'link-e2ee-artifact';
    runtimeLink.targetLink.activeDeploymentId = 'deployment-e2ee-a';
    runtimeLink.targetLink.members = [{ machineId: 'controller', installationId: 'installation-controller', state: 'active' }];
    const receiptFixture = createDeploymentReceiptDetailV1();
    const receiptHeader = {
        ...receiptFixture.deployment,
        id: 'deployment-e2ee-a',
        environmentId: header.id,
        targetLinkId: runtimeLink.targetLink.id,
        contentArtifactId: 'receipt-e2ee-artifact',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
    };

    const guestToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'guest-account' })).toString('base64url')}.signature`;
    const custodianToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
    let guestReceiptArtifactCalls = 0;
    let custodianReceiptArtifactCalls = 0;

    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(receiptHeader.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-receipt.v1', title: 'Receipt E2EE' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(receiptFixture.content) }));

    app.addHook('preHandler', async (request, reply) => {
        const isGuestProjection = request.headers['x-guest-projection'] === 'guest-signed';
        const isCustodianBearer = request.headers.authorization === `Bearer ${custodianToken}` && !isGuestProjection;
        const artifactMatch = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
        if (artifactMatch && decodeURIComponent(artifactMatch[1]!) === receiptHeader.contentArtifactId) {
            if (isGuestProjection) {
                guestReceiptArtifactCalls += 1;
                return reply.code(409).send({ error: 'artifact_content_unavailable', retryable: false });
            }
            if (isCustodianBearer) {
                custodianReceiptArtifactCalls += 1;
                return;
            }
            return reply.code(403).send({ error: 'forbidden' });
        }
    });
    app.get('/v1/deployments/receipts/:deploymentId', async (request, reply) => {
        if (request.headers['x-guest-projection'] !== 'guest-signed') return reply.code(403).send({ error: 'forbidden' });
        return { ok: true, deployment: receiptHeader, cancellable: false };
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://q020-e2ee-receipt.test' });
    try {
        const environmentRef = { serverId: 'home', projectSourceId: header.projectSourceId, environmentId: header.id };
        const statementAction = { pluginId: 'happier.database', localId: 'statement/run' };
        const targetInput = {
            action: statementAction,
            input: {
                operation: 'statement.run' as const,
                mode: 'read' as const,
                target: {
                    kind: 'deployment_service' as const,
                    environment: environmentRef,
                    deploymentId: receiptHeader.id,
                    targetLinkId: runtimeLink.targetLink.id,
                    serviceId: 'db',
                    database: 'deployed',
                },
                statement: { sql: 'SELECT 1', parameters: [] },
            },
        };
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'guest-e2ee-token',
            binding: {
                serverIdentityId: 'home',
                accountId: 'guest-account',
                authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: 'controller',
                installationId: 'installation-controller',
                custodianAccountId: 'custody-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                requestId: 'q020-e2ee-receipt-req',
                requestEnvelopeDigest: 'b'.repeat(43),
                target: { kind: 'machine', machineId: 'controller' },
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, targetInput),
                deploymentDatabaseAccess: {
                    agentLevel: 'read',
                    policyEnvironmentId: header.id,
                    policyRevision: header.revision,
                    summary: { canRead: true, canWrite: false, reason: 'database_not_an_editor' },
                },
            },
        });
        const guestContext: ActionExecutorContext = {
            authority: 'present_user',
            externalActionExecutionAuthorization: {
                ...parsed,
                requesterAccountProjection: {
                    accountId: 'guest-account',
                    serverId: 'home',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    [requesterActionContext]: {
                        authorization: parsed,
                        credentials: { token: guestToken, encryption: null },
                        serverHttpBaseUrl: 'https://q020-e2ee-receipt.test',
                        isCurrent: async () => true,
                        resolveEncryption: async () => ({ mode: 'plain' as const }),
                    },
                } as never,
                requesterHttpProjection: {
                    accountId: 'guest-account',
                    serverId: 'home',
                    serverIdentityId: 'home',
                    serverHttpBaseUrl: 'https://q020-e2ee-receipt.test',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    createRequestHeaders: async () => ({
                        Authorization: `Bearer ${guestToken}`,
                        'x-guest-projection': 'guest-signed',
                    }),
                },
            },
        };
        const host = await createDeploymentTargetRoleAdmissionHost(guestContext, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://q020-e2ee-receipt.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
            },
        });
        if (!host) throw new Error('Expected Link-only Guest admission host');

        const receipt = await host.readReceipt({
            environmentId: header.id,
            deploymentId: receiptHeader.id,
            context: guestContext,
        });
        expect(receipt.deployment.id).toBe(receiptHeader.id);
        expect(guestReceiptArtifactCalls).toBe(1);
        expect(custodianReceiptArtifactCalls).toBe(1);
    } finally {
        restore();
        await app.close();
    }
});

it('forwards executeTeamCredentialBrokerAction into requester purpose bindings for foreign-requester brokered Team shares without custodian fallback', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const foreignToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'foreign-member-account' })).toString('base64url')}.signature`;
    const custodianToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian-account' })).toString('base64url')}.signature`;
    const brokerCalls: Array<Record<string, unknown>> = [];
    const executeTeamCredentialBrokerAction = async (input: Record<string, unknown>) => {
        brokerCalls.push(input);
        const resolveHeaders = input.resolveRequestHeaders as ((req: { method: string; path: string }) => Promise<Record<string, string> | null>) | undefined;
        const headers = await resolveHeaders?.({ method: 'POST', path: '/v1/teams/credentials/provider-broker/open' });
        return { ok: true as const, result: { workspaces: ['ws_1'], headers } };
    };
    const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'fixture-signed-external-action-token',
        binding: {
            serverIdentityId: 'home',
            accountId: 'foreign-member-account',
            authentication: { kind: 'account', tokenEpoch: 0 },
            machineId: 'controller',
            installationId: 'installation-controller',
            custodianAccountId: 'custodian-account',
            actionId: ACTION_INVOKE_ACTION_ID_V1,
            requestId: 'req_railway_broker_1',
            requestEnvelopeDigest: 'd'.repeat(43),
            target: { kind: 'machine', machineId: 'controller' },
        },
    });
    const foreignContext: ActionExecutorContext = {
        authority: 'present_user',
        externalActionExecutionAuthorization: {
            ...parsed,
            requesterAccountProjection: {
                accountId: 'foreign-member-account',
                serverIdentityId: 'home',
                accountEncryptionMode: 'plain' as const,
                isCurrent: async () => true,
                [requesterActionContext]: {
                    authorization: parsed,
                    credentials: { token: foreignToken, encryption: null },
                    serverHttpBaseUrl: 'https://railway-broker-purpose.test',
                    isCurrent: async () => true,
                    resolveEncryption: async () => ({ mode: 'plain' as const }),
                    savedSecretOperationContext: {
                        credentials: { token: foreignToken, encryption: null },
                        serverHttpBaseUrl: 'https://railway-broker-purpose.test',
                        snapshot: { source: 'network', settings: {}, settingsVersion: 1, secrets: [] } as never,
                        isCurrent: async () => true,
                    },
                },
            },
            requesterHttpProjection: {
                accountId: 'foreign-member-account',
                serverIdentityId: 'home',
                accountEncryptionMode: 'plain' as const,
                isCurrent: async () => true,
                createRequestHeaders: async () => ({ 'x-happier-action-proof': 'foreign-signed-proof' }),
            },
        } as never,
    };
    const host = await createDeploymentTargetRoleAdmissionHost(foreignContext, {
        resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
        readCurrentMachineId: () => 'controller',
        connectedAccountRuntimeRegistry: {
            acquireRuntimeRegistry: async () => ({ registry: {} as never, release() {} }),
            acquireExecutableRuntimeRegistry: async () => ({ registry: {} as never, release() {} }),
            tryAcquireRuntimeRegistry: () => null,
            isRuntimeRegistryCurrent: () => true,
            subscribe: () => () => {},
        } as never,
        accountExecution: {
            credentials: { token: custodianToken, encryption: null },
            serverUrl: 'https://railway-broker-purpose.test',
            serverIdentityId: 'home',
            isCurrent: async () => true,
        },
        executeTeamCredentialBrokerAction: executeTeamCredentialBrokerAction as never,
    });
    if (!host?.readConnectedAccountPurposes) throw new Error('Expected readConnectedAccountPurposes');
    expect(host.credentialOwnerAccountId).toBe('foreign-member-account');
    const purposes = await host.readConnectedAccountPurposes();
    if (!purposes) throw new Error('Expected requester purpose binding runtime');
    const admitted = await purposes.admitActionPurposeBindings({
        subject: { kind: 'action', actionId: 'happier.deploy.railway/target-options-read' } as never,
        bindings: [],
        teamResourceSelections: [{
            purposeId: 'railway',
            service: { pluginId: 'happier.deploy.railway', localId: 'railway' },
            selection: {
                kind: 'team_resource',
                teamId: 'team_railway',
                resourceId: 'res_railway',
                deliveryMode: 'brokered',
            },
        } as never],
        resolveRequestHeaders: async () => ({ 'x-happier-action-proof': 'foreign-signed-proof' }),
        signal: new AbortController().signal,
    } as never);
    expect(admitted.kind).toBe('brokered');
    if (admitted.kind !== 'brokered') throw new Error('Expected brokered admission');
    const result = await admitted.execute({
        actionId: 'happier.deploy.railway/target-options-read',
        input: { kind: 'workspaces' },
    } as never);
    expect(result).toEqual({
        ok: true,
        result: { workspaces: ['ws_1'], headers: { 'x-happier-action-proof': 'foreign-signed-proof' } },
    });
    expect(brokerCalls).toHaveLength(1);
    expect(JSON.stringify(brokerCalls)).not.toContain('custodian-account');
});

it('B5.1: reuses daemon connectedAccountPurposes & serverFeaturesSnapshot for own-Account custodian while preserving non-custodian & foreign-requester isolation', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const custodianToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian-account' })).toString('base64url')}.signature`;
    const foreignToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'foreign-member-account' })).toString('base64url')}.signature`;
    const daemonPurposes = {
        owner: { listAccounts: vi.fn() },
        admitActionPurposeBindings: vi.fn(),
    } as unknown as NonNullable<Awaited<ReturnType<NonNullable<NonNullable<Awaited<ReturnType<typeof createDeploymentTargetRoleAdmissionHost>>>['readConnectedAccountPurposes']>>>>;
    const resolveServerFeaturesSnapshot = vi.fn(() => ({
        status: 'ready' as const,
        provenance: 'authenticated' as const,
        features: {
            capabilities: {
                connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
            },
        },
    }) as never);
    const runtimeRegistry = {
        acquireRuntimeRegistry: async () => ({ registry: {} as never, release() {} }),
        acquireExecutableRuntimeRegistry: async () => ({ registry: {} as never, release() {} }),
        tryAcquireRuntimeRegistry: () => null,
        isRuntimeRegistryCurrent: () => true,
        subscribe: () => () => {},
    } as never;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
        capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    try {
        // Case 1: Own-Account custodian reuses daemon's push-maintained connectedAccountPurposes directly (0 duplicate runtime, 0 /v1/features fetches)
        const ownHost = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            connectedAccountRuntimeRegistry: runtimeRegistry,
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://b5-purposes.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
                connectedAccountPurposes: daemonPurposes,
                resolveServerFeaturesSnapshot,
                savedSecretOperationContext: {
                    credentials: { token: custodianToken, encryption: null },
                    serverHttpBaseUrl: 'https://b5-purposes.test',
                    machineAdmission: { actorAccountId: 'custodian-account', custodianAccountId: 'custodian-account', role: 'custodian' },
                    readSnapshot: () => ({ source: 'network', settings: {}, settingsVersion: 1, secrets: [] } as never),
                    isCurrent: async () => true,
                } as never,
            } as never,
        });
        if (!ownHost?.readConnectedAccountPurposes) throw new Error('Expected own-Account readConnectedAccountPurposes');
        const reusedPurposes = await ownHost.readConnectedAccountPurposes();
        expect(reusedPurposes).toBe(daemonPurposes);
        expect(fetchSpy).toHaveBeenCalledTimes(0);

        // Case 2: Same-Account non-custodian MUST NOT reuse daemonPurposes (would grant allowNativeAccountCredentials),
        // but still reuses daemon's resolveServerFeaturesSnapshot when negotiating v4 support (0 /v1/features fetches)
        const nonCustodianHost = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            connectedAccountRuntimeRegistry: runtimeRegistry,
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://b5-purposes.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
                connectedAccountPurposes: daemonPurposes,
                resolveServerFeaturesSnapshot,
                savedSecretOperationContext: {
                    credentials: { token: custodianToken, encryption: null },
                    serverHttpBaseUrl: 'https://b5-purposes.test',
                    machineAdmission: { actorAccountId: 'custodian-account', custodianAccountId: 'other-custodian', role: 'member' },
                    readSnapshot: () => ({ source: 'network', settings: {}, settingsVersion: 1, secrets: [] } as never),
                    isCurrent: async () => true,
                } as never,
            } as never,
        });
        if (!nonCustodianHost?.readConnectedAccountPurposes) throw new Error('Expected non-custodian readConnectedAccountPurposes');
        const nonCustodianPurposes = await nonCustodianHost.readConnectedAccountPurposes();
        expect(nonCustodianPurposes).not.toBe(daemonPurposes);
        expect(fetchSpy).toHaveBeenCalledTimes(0);

        // Case 3: Distinct/foreign requester NEVER reuses daemonPurposes or daemon's resolveServerFeaturesSnapshot
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'fixture-signed-external-action-token',
            binding: {
                serverIdentityId: 'home',
                accountId: 'foreign-member-account',
                authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: 'controller',
                installationId: 'installation-controller',
                custodianAccountId: 'custodian-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                requestId: 'req-b5-foreign',
                requestEnvelopeDigest: 'd'.repeat(43),
                target: { kind: 'machine', machineId: 'controller' },
            },
        });
        const foreignContext: ActionExecutorContext = {
            externalActionExecutionAuthorization: {
                ...parsed,
                requesterAccountProjection: {
                    accountId: 'foreign-member-account',
                    serverIdentityId: 'home',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    [requesterActionContext]: {
                        authorization: parsed,
                        credentials: { token: foreignToken, encryption: null },
                        serverHttpBaseUrl: 'https://b5-purposes.test',
                        isCurrent: async () => true,
                        resolveEncryption: async () => ({ mode: 'plain' as const }),
                        savedSecretOperationContext: {
                            credentials: { token: foreignToken, encryption: null },
                            serverHttpBaseUrl: 'https://b5-purposes.test',
                            machineAdmission: { actorAccountId: 'foreign-member-account', custodianAccountId: 'custodian-account', role: 'member' },
                            readSnapshot: () => ({ source: 'network', settings: {}, settingsVersion: 1, secrets: [] } as never),
                            isCurrent: async () => true,
                        },
                    },
                },
                requesterHttpProjection: {
                    accountId: 'foreign-member-account',
                    serverIdentityId: 'home',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    createRequestHeaders: async () => ({ 'x-happier-action-proof': 'foreign-signed-proof' }),
                },
            } as never,
        };
        const foreignHost = await createDeploymentTargetRoleAdmissionHost(foreignContext, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            connectedAccountRuntimeRegistry: runtimeRegistry,
            accountExecution: {
                credentials: { token: custodianToken, encryption: null },
                serverUrl: 'https://b5-purposes.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
                connectedAccountPurposes: daemonPurposes,
                resolveServerFeaturesSnapshot,
            } as never,
        });
        if (!foreignHost?.readConnectedAccountPurposes) throw new Error('Expected foreign readConnectedAccountPurposes');
        const foreignPurposes = await foreignHost.readConnectedAccountPurposes();
        expect(foreignPurposes).not.toBe(daemonPurposes);
        expect(resolveServerFeaturesSnapshot).not.toHaveBeenCalled();
    } finally {
        fetchSpy.mockRestore();
    }
});

it('carries admitted requesterAccountEncryptionMode on signed requesterHttpProjection owner Artifact reads (ODEPLOY-FIX-W2C-PLATFORMS)', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('projects.provisionOptions');
    const header = { ...stored.state.environment.environment, controllerMachineId: 'controller' };
    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'owner-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'owner-account', { encryptionMode: 'plain' });
    artifacts.seed(header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }));
    app.get('/v1/deployments/environments/:environmentId', async () => ({ ok: true, environment: header, targetLinks: [] }));
    const restore = installAxiosFastifyAdapter({ app, origin: 'https://signed-owner-artifact.test' });
    try {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner-account' })).toString('base64url')}.signature`;
        const parsed = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'fixture-signed-external-action-token',
            binding: {
                serverIdentityId: 'home',
                accountId: 'owner-account',
                authentication: { kind: 'account', tokenEpoch: 0 },
                accountEncryptionMode: 'plain',
                machineId: 'controller',
                installationId: 'installation-controller',
                custodianAccountId: 'owner-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                requestId: 'req-signed-owner-artifact',
                requestEnvelopeDigest: 'e'.repeat(43),
                target: { kind: 'machine', machineId: 'controller' },
            },
        });
        const context: ActionExecutorContext = {
            externalActionExecutionAuthorization: {
                ...parsed,
                requesterHttpProjection: {
                    accountId: 'owner-account',
                    serverId: 'home',
                    serverIdentityId: 'home',
                    serverHttpBaseUrl: 'https://signed-owner-artifact.test',
                    accountEncryptionMode: 'plain' as const,
                    isCurrent: async () => true,
                    // Real signed projections return proof headers without a Bearer Authorization header.
                    createRequestHeaders: async () => ({ 'x-happier-action-proof': 'signed-proof' }),
                },
            } as never,
        };
        const host = await createDeploymentTargetRoleAdmissionHost(context, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: {
                credentials: { token, encryption: null },
                serverUrl: 'https://signed-owner-artifact.test',
                serverIdentityId: 'home',
                isCurrent: async () => true,
            },
        });
        if (!host) throw new Error('Expected signed Account host');
        const detail = await readDeploymentTargetEnvironmentForHost({
            serverId: 'home',
            environmentId: header.id,
            context,
        }, host);
        expect(detail.content).toEqual(stored.state.environment.content);
    } finally {
        restore();
        await app.close();
    }
});

it('batches managed data target link reads and shares their Account mode check (F3)', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const baseLink = stored.state.environment.targetLinks[0]!;
    const header = stored.state.environment.environment;
    const dataLinks = [0, 1, 2].map(index => ({
        targetLink: createDeploymentTargetLinkHeaderV1({
            ...baseLink.targetLink,
            id: `managed-data-link-${index}`,
            contentArtifactId: `managed-data-artifact-${index}`,
        }),
        content: baseLink.content,
    }));
    const detached = createDeploymentTargetLinkHeaderV1({
        ...baseLink.targetLink,
        id: 'detached-data-link',
        contentArtifactId: 'detached-data-artifact',
        detachedAtMs: 1,
    });

    const app = fastify();
    registerAccountHomeHttp(app, { accountId: 'custody-account', serverId: 'home' });
    const artifacts = registerAccountArtifactRoutes(app, 'custody-account', { encryptionMode: 'plain' });
    artifacts.seed(
        header.contentArtifactId,
        encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }),
    );
    for (const link of dataLinks) {
        artifacts.seed(
            link.targetLink.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: link.targetLink.id }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(link.content) }),
        );
    }
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true,
        environment: header,
        targetLinks: [...dataLinks.map(link => link.targetLink), detached],
    }));

    const linkArtifactIds = new Set(dataLinks.map(link => link.targetLink.contentArtifactId));
    let singleLinkGetCount = 0;
    const batchReadPayloads: string[][] = [];
    app.addHook('preHandler', async request => {
        if (request.method === 'GET') {
            const match = /^\/v1\/artifacts\/([^/?]+)$/.exec(request.url);
            if (match && linkArtifactIds.has(decodeURIComponent(match[1]!))) {
                singleLinkGetCount += 1;
            }
        } else if (request.method === 'POST' && request.url.split('?')[0] === '/v1/artifacts/read') {
            const body = request.body as { artifactIds?: string[] } | undefined;
            batchReadPayloads.push(body?.artifactIds ?? []);
        }
    });

    const restore = installAxiosFastifyAdapter({ app, origin: 'https://f3-batch.test' });
    try {
        const isCurrent = vi.fn(async () => true);
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
        const host = await createDeploymentTargetRoleAdmissionHost({}, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            accountExecution: {
                credentials: { token, encryption: null },
                serverUrl: 'https://f3-batch.test',
                serverIdentityId: 'home',
                isCurrent,
            },
        });
        if (!host) throw new Error('Expected captured Account host');

        const detail = await readDeploymentTargetEnvironmentForHost({
            serverId: 'home',
            environmentId: header.id,
            projectSourceId: header.projectSourceId,
            includeDataTargetLinkContent: true,
            context: {},
        }, host);

        for (const link of dataLinks) {
            expect(detail.targetLinks.find(row => row.targetLink.id === link.targetLink.id)?.content).toEqual(link.content);
        }
        expect(detail.targetLinks.find(row => row.targetLink.id === detached.id)?.content).toBeUndefined();
        // F3: One Link batch authorization and one shared Account mode lookup.
        // The metadata and Environment reads and the final authority check account for the other six calls.
        expect(singleLinkGetCount).toBe(0);
        expect(batchReadPayloads).toEqual([dataLinks.map(link => link.targetLink.contentArtifactId)]);
        expect(isCurrent).toHaveBeenCalledTimes(8);
    } finally {
        restore();
        await app.close();
    }
});

it('does not give a same-Account Session source installed purposes or standalone options admission', async ({ onTestFinished }) => {
    const directory = await mkdtemp(join(tmpdir(), 'deployment-role-session-source-'));
    const identityPath = join(directory, 'installation.json');
    const originalIdentityPath = configuration.installationIdentityFile;
    onTestFinished(async () => {
        Reflect.set(configuration, 'installationIdentityFile', originalIdentityPath);
        await rm(directory, { recursive: true, force: true });
    });
    const { installationId } = await readOrCreateInstallationIdentity(identityPath);
    expect(Reflect.set(configuration, 'installationIdentityFile', identityPath)).toBe(true);

    const accountId = 'custody-account';
    const machineId = 'controller';
    const serverIdentityId = 'home';
    const serverUrl = 'https://session-source.test';
    const target = { kind: 'machine', machineId } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'signed-session-action',
        binding: {
            accountId, custodianAccountId: accountId, machineId, installationId, serverIdentityId,
            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'session-source-request',
            requestEnvelopeDigest: 'f'.repeat(43), target, accountEncryptionMode: 'plain',
            authentication: { kind: 'account', tokenEpoch: 0 },
            sessionActionSource: { machineId, installationId },
            sessionActionOrigin: {
                v: 1, caller: { kind: 'session', sessionId: 'owner-session', starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'owner-turn', callerPermissionMode: null, requestId: 'session-source-request',
            },
        },
    });
    Object.defineProperty(authorization, 'requesterHttpProjection', {
        value: {
            accountId, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl: serverUrl,
            accountEncryptionMode: 'plain',
            isCurrent: async () => true,
            createRequestHeaders: async () => ({ 'x-happier-action-proof': 'signed-session-action' }),
        },
    });
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    type Host = NonNullable<Awaited<ReturnType<typeof createDeploymentTargetRoleAdmissionHost>>>;
    type Purposes = NonNullable<Awaited<ReturnType<NonNullable<Host['readConnectedAccountPurposes']>>>>;
    const installedPurposes = { owner: { listAccounts: vi.fn() }, admitActionPurposeBindings: vi.fn() } as unknown as Purposes;
    const host = await createDeploymentTargetRoleAdmissionHost({
        authority: 'present_user',
        externalActionExecutionAuthorization: authorization,
    }, {
        resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
        readCurrentMachineId: () => machineId,
        connectedAccountRuntimeRegistry: {} as never,
        accountExecution: {
            credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null },
            serverUrl, serverIdentityId, machineId, connectedAccountPurposes: installedPurposes,
            isCurrent: async () => true,
        },
    });
    if (!host) throw new Error('Expected the deployment role admission host');
    expect({
        purposes: await host.readConnectedAccountPurposes?.(),
        admitActionOptions: host.admitActionOptions,
    }).toEqual({ purposes: null, admitActionOptions: undefined });
});

it.each<readonly [string, 'plain' | 'e2ee', NonNullable<ActionExecutorContext['externalActionCredential']>['grant']]>([
    ['full-grant plain', 'plain', API_TOKEN_FULL_GRANT_V1],
    ['scoped-grant plain', 'plain', { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [ACTION_INVOKE_ACTION_ID_V1] }, approve: false }],
    ['full-grant e2ee', 'e2ee', API_TOKEN_FULL_GRANT_V1],
])('admits same-Account PAT provider deployment target-role Actions (%s) via token artifact store and signed HTTP projection', async (_label, mode, grant) => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const serverIdentityId = 'srv_pat_role_test';
    const selected = stored.state.environment.targetLinks[0]!;
    const header = { ...stored.state.environment.environment, serverId: serverIdentityId };
    const origin = `https://pat-role-${mode}.test`;
    const accountId = 'custody-account';
    const credentialId = '00000000-0000-4000-8000-000000000099';
    const principalId = 'pat-principal-1';
    const machineKey = new Uint8Array(32).fill(23);
    const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey);
    const wrappingSecret = new Uint8Array(32).fill(29);
    const contentRoot = new Uint8Array(32).fill(51);
    const encryption = { type: 'dataKey' as const, machineKey, contentRoot,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey };
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
    const wrappedAccess = await wrapApiTokenEncryptionAccessV2({
        context: { serverIdentityId, accountId, tokenId: credentialId, contentPublicKey, accountXWingPublicKey },
        wrappingSecret,
        contentPrivateKey: machineKey,
        contentRoot,
        randomBytes: length => new Uint8Array(length).fill(11),
    });

    const app = fastify();
    registerAccountHomeHttp(app, { accountId, serverId: serverIdentityId, encryptionMode: mode,
        ...(mode === 'e2ee' ? { sealRecipient: await createAccountSealCurrentnessFixture({ token, encryption }, serverIdentityId) } : {}) });
    const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode: mode });
    const seenHeaders: Array<Record<string, unknown>> = [];
    let recordingHeaders = false;
    app.addHook('preHandler', async request => {
        if (recordingHeaders && (request.url.startsWith('/v1/deployments/') || request.url.startsWith('/v1/artifacts/'))) {
            seenHeaders.push({ ...request.headers });
        }
    });
    app.post(ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, async () => ({
        v: 1, accountId, tokenId: credentialId, encryptionAccess: wrappedAccess,
    }));
    app.get('/v1/deployments/environments/:environmentId', async () => ({
        ok: true, environment: header, targetLinks: [selected.targetLink],
    }));
    if (mode === 'plain') {
        artifacts.seed(
            header.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Environment' }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(stored.state.environment.content) }),
        );
        artifacts.seed(
            selected.targetLink.contentArtifactId,
            encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: selected.targetLink.id }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(selected.content) }),
        );
    } else {
        const { createAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
        const seeder = createAccountArtifactStore({
            serverIdentityId,
            accountContent: { accountId, encryption },
            getAccountEncryptionMode: async () => 'e2ee',
        });
        const restoreSeed = installAxiosFastifyAdapter({ app, origin });
        try {
            const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
            await runWithServerHttpBaseUrl(origin, async () => {
                const envCreated = await seeder.create({
                    header: { kind: 'deployment-environment.v1', title: 'Environment' },
                    body: JSON.stringify(stored.state.environment.content),
                    authorizationHeaders: async () => ({ Authorization: 'Bearer seed-token' }),
                });
                const linkCreated = await seeder.create({
                    header: { kind: 'deployment-target-link.v1', title: selected.targetLink.id },
                    body: JSON.stringify(selected.content),
                    authorizationHeaders: async () => ({ Authorization: 'Bearer seed-token' }),
                });
                header.contentArtifactId = envCreated.artifactId;
                selected.targetLink.contentArtifactId = linkCreated.artifactId;
            });
        } finally {
            restoreSeed();
        }
    }
    recordingHeaders = true;

    const restore = installAxiosFastifyAdapter({ app, origin });
    let releaseAccess: (() => void) | undefined;
    let disposeProjection: (() => void) | undefined;
    try {
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: `pat-signed-root-${mode}`,
            binding: {
                serverIdentityId,
                accountId,
                principalId,
                credentialId,
                grant,
                accountEncryptionMode: mode,
                machineId: 'controller',
                installationId: 'installation-controller',
                custodianAccountId: accountId,
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                requestId: `req-pat-role-${mode}`,
                requestEnvelopeDigest: 'f'.repeat(43),
                target: { kind: 'machine', machineId: 'controller' },
            },
        });
        let patCurrent = true;
        Object.defineProperty(authorization, 'requesterHttpProjection', {
            enumerable: false,
            value: {
                accountId,
                serverId: serverIdentityId,
                serverIdentityId,
                serverHttpBaseUrl: origin,
                accountEncryptionMode: mode,
                isCurrent: async () => patCurrent,
                createRequestHeaders: async () => ({ 'x-happier-action-proof': `pat-proof-${mode}` }),
            },
        });
        if (mode === 'e2ee') {
            releaseAccess = retainApiTokenDeploymentContentAccess(authorization, {
                contentPublicKey,
                wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
            }, {
                resolveAccountId: () => accountId,
                contentRoot,
                requestCiphertext: sealExternalActionTransportCiphertext({ material: { type: 'contentRoot', contentRoot },
                    framing: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), payload: {},
                    randomBytes: tweetnacl.randomBytes }),
            });
        }
        const projected = await prepareApiTokenDeploymentAccountProjection(authorization);
        if (!projected) throw new Error(`Expected PAT account projection for ${mode}`);
        disposeProjection = projected.dispose;

        const daemonPurposes = { owner: { id: 'daemon-purposes' } } as unknown as NonNullable<Awaited<ReturnType<NonNullable<NonNullable<Awaited<ReturnType<typeof createDeploymentTargetRoleAdmissionHost>>>['readConnectedAccountPurposes']>>>>;
        const context: ActionExecutorContext = {
            externalActionExecutionAuthorization: authorization,
            externalActionCredential: { accountId, principalId, credentialId, grant },
        };
        const host = await createDeploymentTargetRoleAdmissionHost(context, {
            resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
            readCurrentMachineId: () => 'controller',
            connectedAccountRuntimeRegistry: {} as never,
            accountExecution: {
                // Intentionally null encryption even in e2ee mode to prove tokenArtifacts opens E2EE artifacts, not captured.credentials.
                credentials: { token, encryption: null },
                serverUrl: origin,
                serverIdentityId,
                connectedAccountPurposes: daemonPurposes,
                isCurrent: async () => true,
            },
        });
        expect(host).not.toBeNull();
        const patRequest = { ...stored.request, input: { ...stored.input, serverId: serverIdentityId }, context };
        const admitted = await admitDeploymentTargetRoleForHost(patRequest, host!);
        expect(admitted.role).toBe('branches.list');
        expect(admitted.environment?.targetLinks.find(row => row.targetLink.id === selected.targetLink.id)?.content).toEqual(selected.content);
        expect(seenHeaders.length).toBeGreaterThanOrEqual(2);
        expect(seenHeaders.every(h => h['x-happier-action-proof'] === `pat-proof-${mode}` && h.authorization === undefined)).toBe(true);
        expect(await host!.readConnectedAccountPurposes?.()).toBe(daemonPurposes);

        // Revoked PAT fails closed with authorityChanged on subsequent reads.
        patCurrent = false;
        await expect(host!.readConnectedAccountPurposes?.()).rejects.toMatchObject({ code: 'authorityChanged' });
        await expect(admitDeploymentTargetRoleForHost(patRequest, host!)).rejects.toMatchObject({ code: 'authorityChanged' });
    } finally {
        releaseAccess?.();
        disposeProjection?.();
        restore();
        await app.close();
    }
});

it('refuses deployment target-role host for foreign-Account PAT, unprojected E2EE PAT, mismatched credential, or rpcSessionAuthorization', async () => {
    const stored = createDeploymentTargetRoleAdmissionFixture('branches.list');
    const origin = 'https://pat-refusal.test';
    const custodianToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
    const makePatAuth = (accountId: string, mode: 'plain' | 'e2ee') => {
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: `pat-refuse-${accountId}-${mode}`,
            binding: {
                serverIdentityId: 'home',
                accountId,
                principalId: `principal-${accountId}`,
                credentialId: '00000000-0000-4000-8000-000000000088',
                grant: API_TOKEN_FULL_GRANT_V1,
                accountEncryptionMode: mode,
                machineId: 'controller',
                installationId: 'installation-controller',
                custodianAccountId: 'custody-account',
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                requestId: `req-refuse-${accountId}-${mode}`,
                requestEnvelopeDigest: 'd'.repeat(43),
                target: { kind: 'machine', machineId: 'controller' },
            },
        });
        Object.defineProperty(authorization, 'requesterHttpProjection', {
            enumerable: false,
            value: {
                accountId,
                serverId: 'home',
                serverIdentityId: 'home',
                serverHttpBaseUrl: origin,
                accountEncryptionMode: mode,
                isCurrent: async () => true,
                createRequestHeaders: async () => ({ 'x-happier-action-proof': 'proof' }),
            },
        });
        return authorization;
    };
    const config = {
        resolveRequesterIdentity: stored.host.resolveRequesterIdentity,
        readCurrentMachineId: () => 'controller',
        accountExecution: {
            credentials: { token: custodianToken, encryption: null },
            serverUrl: origin,
            serverIdentityId: 'home',
            isCurrent: async () => true,
        },
    };

    // 1. Foreign-Account PAT (cross-person) with its own plain projection must be refused.
    const foreignAuth = makePatAuth('foreign-account', 'plain');
    const foreignProjected = await prepareApiTokenDeploymentAccountProjection(foreignAuth);
    try {
        expect(foreignProjected).not.toBeNull();
        expect(await createDeploymentTargetRoleAdmissionHost({
            externalActionExecutionAuthorization: foreignAuth,
            externalActionCredential: { accountId: 'foreign-account', principalId: 'principal-foreign-account',
                credentialId: '00000000-0000-4000-8000-000000000088', grant: API_TOKEN_FULL_GRANT_V1 },
        }, config)).toBeNull();
    } finally {
        foreignProjected?.dispose();
    }

    // 2. Same-Account E2EE PAT without apiTokenContentAccess (no tokenArtifacts) must be refused.
    const unprojectedE2ee = makePatAuth('custody-account', 'e2ee');
    expect(await prepareApiTokenDeploymentAccountProjection(unprojectedE2ee)).toBeNull();
    expect(await createDeploymentTargetRoleAdmissionHost({
        externalActionExecutionAuthorization: unprojectedE2ee,
        externalActionCredential: { accountId: 'custody-account', principalId: 'principal-custody-account',
            credentialId: '00000000-0000-4000-8000-000000000088', grant: API_TOKEN_FULL_GRANT_V1 },
    }, config)).toBeNull();

    // 3. Mismatched externalActionCredential.accountId must be refused.
    const ownPlain = makePatAuth('custody-account', 'plain');
    const ownProjected = await prepareApiTokenDeploymentAccountProjection(ownPlain);
    try {
        expect(await createDeploymentTargetRoleAdmissionHost({
            externalActionExecutionAuthorization: ownPlain,
            externalActionCredential: { accountId: 'other-account', principalId: 'principal-other',
                credentialId: '00000000-0000-4000-8000-000000000088', grant: API_TOKEN_FULL_GRANT_V1 },
        }, config)).toBeNull();

        // 4. rpcSessionAuthorization present must be refused.
        expect(await createDeploymentTargetRoleAdmissionHost({
            externalActionExecutionAuthorization: ownPlain,
            externalActionCredential: { accountId: 'custody-account', principalId: 'principal-custody-account',
                credentialId: '00000000-0000-4000-8000-000000000088', grant: API_TOKEN_FULL_GRANT_V1 },
            rpcSessionAuthorization: { sessionId: 'sess-1' } as never,
        }, config)).toBeNull();
    } finally {
        ownProjected?.dispose();
    }
});

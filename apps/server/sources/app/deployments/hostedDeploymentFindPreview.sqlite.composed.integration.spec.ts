import { randomBytes, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, formatSharedSavedSecretRefV1 } from '@happier-dev/protocol';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentListWithArtifactsInputV1Schema, type DeploymentNativePreviewBrokerCandidateV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { BROKER_JOBS_PATH_V1, HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1, sealSavedSecretResourceStoredContentV1,
    type SavedSecretBrokerEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { buildDeploymentPreviewEnvironmentQueryV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { updateSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { listDeploymentEnvironmentsInTx } from './deploymentReadService';
import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { readHostedNativePreviewsForRepository } from './hostedDeploymentFindPreview';

import { prepareInstalledBrokerEntry, prepareInstalledBrokerPress } from '../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';

const serverId = `srv_${'e'.repeat(32)}`;
const secretsPath = '/v1/account/saved-secrets/resources';
const headSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const sourceRepository = {
    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'example/backend' },
    protocol: 'https' as const,
};
const previewRepository = {
    kind: 'github' as const,
    deployment: 'https://github.com',
    repository: 'example/backend',
};

describe('Home-hosted PF-02 nativePreviewAvailable opt-in & typed findPreview refusals', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-hosted-find-preview-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function setupHostedVercelEnvironment(
        app: Parameters<typeof registerDeploymentRoutes>[0],
        options: Readonly<{
            repositoryAccessStatus?: 'ready' | 'needsGitAccess';
            brokerEntry?: (accountId: string, token: string, resourceId: string) => Promise<SavedSecretBrokerEntryV1>;
        }> = {},
    ) {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerToken = await createAccountTokenForTests(owner.id, {
            kind: 'account', authority: 'present_user', ...(options.brokerEntry ? { signIn: 'new' } : {}),
        });
        const sourceResult = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Hosted backend', audience: [], repository: sourceRepository,
        }));
        if (!sourceResult.ok) throw new Error(sourceResult.error);
        const { source } = sourceResult;

        const resourceId = randomUUID();
        const brokerEntry = await options.brokerEntry?.(owner.id, ownerToken, resourceId);
        const secretRes = await app.inject({
            method: 'POST',
            url: secretsPath,
            headers: { authorization: `Bearer ${ownerToken}` },
            payload: {
                resourceId,
                displayName: 'Vercel token',
                kind: 'token',
                encryptionMode: 'plain',
                storedContent: brokerEntry ? {
                    t: 'plain',
                    v: { v: 4, name: 'Vercel token', kind: 'token', brokerEntry },
                    broker: { entryDigest: brokerEntry.entryDigest },
                } : {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Vercel token',
                        kind: 'token',
                        value: 'vercel-test-secret',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
                    },
                },
            },
        });
        expect(secretRes.statusCode, secretRes.body).toBe(200);
        const secret = secretRes.json<{ resourceId: string; revision: number }>();

        const linkContent = {
            credentialPrincipal: {
                kind: 'account',
                accountId: owner.id,
                purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'hosted', hostedCredential: { resourceId: secret.resourceId, resourceRevision: secret.revision } },
            },
            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            sourceMethod: 'gitIntegration' as const,
            repositoryAccess: options.repositoryAccessStatus === 'needsGitAccess'
                ? { status: 'needsGitAccess' as const, repository: previewRepository }
                : { status: 'ready' as const, repository: previewRepository },
            preparedNative: { projectName: 'backend', gitSource: { type: 'github', repoId: '123' } },
        };
        async function linkEnvironment() {
            const createdEnvRes = await app.inject({
                method: 'POST',
                url: '/v1/deployments/environments',
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: {
                    serverId,
                    projectSourceId: source.id,
                    requestKey: randomUUID(),
                    controllerMachineId: null,
                    name: 'Production',
                    purpose: 'standard',
                    protection: 'nonProduction',
                    deployerMode: 'managers',
                    definition: { from: 'repository', ref: 'main' },
                },
            });
            expect(createdEnvRes.statusCode, createdEnvRes.body).toBe(200);
            const createdEnv = createdEnvRes.json<{ ok: true; environmentId: string; revision: number }>();
            expect(createdEnv.ok).toBe(true);

            const linkedRes = await app.inject({
                method: 'POST',
                url: `/v1/deployments/environments/${createdEnv.environmentId}/targets`,
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: {
                    serverId,
                    environmentId: createdEnv.environmentId,
                    expectedRevision: createdEnv.revision,
                    requestKey: randomUUID(),
                    role: 'runtime',
                    targetId: 'runtime',
                    targetKind: 'vercel',
                    machines: [],
                    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
                    hostedProvider: { t: 'plain', v: linkContent },
                },
            });
            expect(linkedRes.statusCode, linkedRes.body).toBe(200);
            const linked = linkedRes.json<{ ok: true; targetLinkId: string }>();
            expect(linked.ok).toBe(true);

            return { environment: { id: createdEnv.environmentId }, targetLink: { id: linked.targetLinkId } };
        }
        return { owner, ownerToken, source, ...await linkEnvironment(), linkContent, secret, linkEnvironment };
    }

    it('skips hosted lookup when the response closes during the Environment snapshot', async () => {
        let closeResponse: (() => void) | undefined;
        const settled = Promise.withResolvers<void>();
        await withAuthenticatedTestApp(app => {
            app.addHook('onRequest', async (request, reply) => {
                if (request.headers['x-test-close-response']) closeResponse = () => { reply.raw.emit('close'); };
            });
            app.addHook('onSend', async request => {
                if (request.headers['x-test-close-response']) settled.resolve();
            });
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            const { ownerToken } = await setupHostedVercelEnvironment(app);
            const provider = vi.fn(async () => new Response(JSON.stringify({
                deployments: [], pagination: { count: 0, next: null, prev: null },
            })));
            vi.stubGlobal('fetch', provider);
            const transactions = new Set<string>();
            const stop = observeSqliteRequests({ before: request => {
                if (!request.transactionId || !closeResponse) return;
                if (transactions.size === 0) closeResponse();
                transactions.add(request.transactionId);
            } });
            try {
                const spec = getActionSpec(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1);
                if (!spec.serverTransport) throw new Error('Missing Home transport');
                const bound = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport, inputSchema: spec.inputSchema, input: {
                    ...buildDeploymentPreviewEnvironmentQueryV1(serverId, previewRepository, ['42']),
                    projection: 'findPreview',
                    findPreview: { pullRequestNumber: 42, headBranch: 'feat/pf02', headSha },
                } });
                const headers = { authorization: `Bearer ${ownerToken}` };
                expect((await app.inject({ method: 'GET', url: bound.path, headers })).json()).toMatchObject({ ok: true, nativePreviews: [expect.anything()] });
                expect(provider).toHaveBeenCalledOnce();
                provider.mockClear();

                await expect(app.inject({ method: 'GET', url: bound.path, headers: { ...headers, 'x-test-close-response': '1' } }))
                    .rejects.toMatchObject({ code: 'LIGHT_ECONNRESET' });
                await settled.promise;
                expect({ providerCalls: provider.mock.calls.length, snapshots: transactions.size }).toEqual({ providerCalls: 0, snapshots: 1 });
            } finally {
                stop();
                vi.unstubAllGlobals();
            }
        }, { authentication: 'real' });
    });

    it('projects only the signed Reports purpose through the Home’s Broker-only Saved Secret catalog', async () => {
        await withAuthenticatedTestApp(registerSavedSecretResourceRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const credentials = { token, secret: encodeBase64(randomBytes(32), 'base64url') };
            const { publicKey } = await createXWingDraft11Recipient(randomBytes(32));
            const wrappingKey = { keyId: 'broker-report-fixture', publicKey: encodeBase64(publicKey, 'base64url') };
            const headers = { authorization: `Bearer ${token}` };
            const brokerPurposeByRef = new Map<string, string>();
            for (const purpose of ['data_view_query', 'telegram_automation_result'] as const) {
                const resourceId = randomUUID();
                const prepared = await prepareInstalledBrokerEntry({
                    homeId: serverId, accountId: owner.id, credentials, isCurrent: () => true,
                }, {
                    brokerId: 'private-broker', wrappingKey, secret: 'private-report-fixture',
                    entry: { entryVersion: 1, entryId: randomUUID(), ref: { savedSecret: resourceId, revision: 1, purpose },
                        authenticationModeId: 'savedSecret', destination: null, settings: {} },
                });
                if (!prepared) throw new Error('Expected the App to sign the Reports Saved Secret entry');
                const brokerEntry = { signedEntry: prepared.signedEntry, entryDigest: prepared.entryDigest };
                const name = `Broker ${purpose}`;
                const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
                    content: { v: 4, name, kind: 'token', brokerEntry } });
                const created = await app.inject({ method: 'POST', url: secretsPath, headers,
                    payload: { resourceId, displayName: name, kind: 'token', encryptionMode: 'plain', storedContent } });
                expect(created.statusCode, created.body).toBe(200);
                brokerPurposeByRef.set(formatSharedSavedSecretRefV1(resourceId), purpose);
            }

            const legacyId = randomUUID();
            const legacyName = 'Home-readable key';
            const legacy = await app.inject({ method: 'POST', url: secretsPath, headers,
                payload: { resourceId: legacyId, displayName: legacyName, kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: legacyName, kind: 'token', value: 'legacy-report-fixture',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'data_view_query' }] } } } });
            expect(legacy.statusCode, legacy.body).toBe(200);
            for (const custody of ['broker', 'true']) {
                const catalog = await app.inject({ method: 'GET', url: `${secretsPath}?includeHostedWorkerConsents=${custody}`, headers });
                expect(catalog.statusCode, catalog.body).toBe(200);
                expect(catalog.body).not.toContain('legacy-report-fixture');
                const { resources } = SharedSavedSecretListOutputV1Schema.parse(catalog.json());
                const expected = new Map(brokerPurposeByRef);
                if (custody === 'true') expected.set(formatSharedSavedSecretRefV1(legacyId), 'data_view_query');
                expect(new Map(resources.flatMap(row => 'ref' in row
                    ? (row.hostedWorkerConsents ?? []).map(consent => [row.ref, consent.purpose] as const) : []))).toEqual(expected);
            }
        }, { authentication: 'real' });
    });

    it('projects an Account-owned Broker credential only for a native preview caller that opts in', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
            registerExternalActionRoutes(app);
            registerHomeBrokerRoutes(app);
        }, async app => {
            const recoverySecret = encodeBase64(randomBytes(32), 'base64url');
            const { publicKey } = await createXWingDraft11Recipient(randomBytes(32));
            const brokerId = 'private-broker';
            const installed: { entry?: NonNullable<Awaited<ReturnType<typeof prepareInstalledBrokerEntry>>> } = {};
            const linked = await setupHostedVercelEnvironment(app, {
                brokerEntry: async (accountId, token, resourceId) => {
                    const entry = await prepareInstalledBrokerEntry({
                        accountId, homeId: serverId, isCurrent: () => true,
                        credentials: { token, secret: recoverySecret },
                    }, {
                        brokerId,
                        wrappingKey: { keyId: 'broker-preview-fixture', publicKey: encodeBase64(publicKey, 'base64url') },
                        entry: {
                            entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                            ref: { savedSecret: resourceId, revision: 1 }, destination: null, settings: {},
                        },
                        secret: 'broker-preview-test-secret',
                    });
                    if (!entry) throw new Error('Expected the App to sign the Saved Secret entry');
                    installed.entry = entry;
                    return { entryDigest: entry.entryDigest, signedEntry: entry.signedEntry };
                },
            });
            const entry = installed.entry;
            if (!entry) throw new Error('Missing Saved Secret entry');

            // The same Home can retain a previous Home-readable deploy consent beside a Broker key.
            const legacyResourceId = randomUUID();
            const credentialHeaders = { authorization: `Bearer ${linked.ownerToken}` };
            const created = await app.inject({ method: 'POST', url: secretsPath, headers: credentialHeaders,
                payload: { resourceId: legacyResourceId, displayName: 'Legacy deploy key', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Legacy deploy key', kind: 'token', value: 'legacy-picker-test-secret',
                        hostedWorkerConsents: [HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1] } } },
            });
            expect(created.statusCode, created.body).toBe(200);
            const readDeployConsentRefs = async (custody: 'true' | 'broker') => {
                const catalog = await app.inject({ method: 'GET', url: `${secretsPath}?includeHostedWorkerConsents=${custody}`,
                    headers: credentialHeaders });
                expect(catalog.statusCode, catalog.body).toBe(200);
                expect(catalog.body).not.toContain('legacy-picker-test-secret');
                const { resources } = SharedSavedSecretListOutputV1Schema.parse(catalog.json());
                return resources.flatMap(row => 'ref' in row && row.hostedWorkerConsents?.length ? [row.ref] : []).sort();
            };
            const brokerRef = formatSharedSavedSecretRefV1(linked.secret.resourceId);
            const legacyRef = formatSharedSavedSecretRefV1(legacyResourceId);
            expect(await readDeployConsentRefs('true')).toEqual([brokerRef, legacyRef].sort());
            expect(await readDeployConsentRefs('broker')).toEqual([brokerRef]);
            const anotherLink = await linked.linkEnvironment();
            const anotherRef = { environmentId: anotherLink.environment.id, targetLinkId: anotherLink.targetLink.id };
            const brokerOrigin = 'https://broker.preview.test';
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'preview-fixture-submit-token');
            const provider = vi.fn<typeof fetch>();
            vi.stubGlobal('fetch', provider);
            try {
                const actionId = DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1;
                const selector = { pullRequestNumber: 42, headBranch: 'feat/pf02', headSha };
                const input = {
                    ...buildDeploymentPreviewEnvironmentQueryV1(serverId, previewRepository, ['42']),
                    projection: 'findPreview' as const,
                    findPreview: selector,
                };
                const spec = getActionSpec(actionId);
                if (!spec.serverTransport) throw new Error('Missing Home transport');
                const bound = bindHomeDomainHttpRequestV1({
                    transport: spec.serverTransport, inputSchema: spec.inputSchema, input,
                });
                const headers = { authorization: `Bearer ${linked.ownerToken}` };
                const legacy = await app.inject({ method: 'GET', url: bound.path, headers });
                const optedIn = await app.inject({
                    method: 'GET', url: `${bound.path}&includeNativePreviewCandidates=true`, headers,
                });
                const ref = { environmentId: linked.environment.id, targetLinkId: linked.targetLink.id };
                expect(optedIn.statusCode, optedIn.body).toBe(200);
                const page = optedIn.json<{ nativePreviews: Array<{
                    targetLinkId: string; candidate: DeploymentNativePreviewBrokerCandidateV1;
                }> }>();
                expect(page).toMatchObject({ ok: true, nativePreviewAccountCurrentness: { mode: 'plain' } });
                expect(page.nativePreviews).toHaveLength(2);
                const selected = page.nativePreviews.find(row => row.targetLinkId === ref.targetLinkId);
                expect(selected).toMatchObject({
                    ...ref,
                    repository: previewRepository,
                    selector,
                    entryMaterial: {
                        resourceId: linked.secret.resourceId,
                        encryptionMode: 'plain',
                        entry: { relationship: 'owner', revision: linked.secret.revision },
                        recipientEnvelope: null,
                        storedContent: { t: 'plain', v: { v: 4, brokerEntry: { signedEntry: entry.signedEntry } } },
                    },
                    candidate: {
                        entryDigest: entry.entryDigest,
                        target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
                        operands: {
                            ...ref, expectedRevision: 2, expectedTargetLinkRevision: 1,
                            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact' },
                        },
                    },
                });
                expect(page.nativePreviews.find(row => row.targetLinkId === anotherRef.targetLinkId))
                    .toMatchObject({ ...anotherRef, candidate: expect.any(Object) });
                expect(optedIn.body).not.toContain('broker-preview-test-secret');
                expect(legacy.statusCode, legacy.body).toBe(200);
                expect(legacy.json()).not.toHaveProperty('nativePreviewAccountCurrentness');
                expect(legacy.json()).toMatchObject({
                    ok: true, nativePreviews: expect.arrayContaining([
                        expect.objectContaining({ ...ref, failure: expect.objectContaining({ ok: false, errorCode: 'broker_operation_unavailable' }) }),
                        expect.objectContaining({ ...anotherRef, failure: expect.objectContaining({ ok: false, errorCode: 'broker_operation_unavailable' }) }),
                    ]),
                });
                expect(provider).not.toHaveBeenCalled();

                if (!selected) throw new Error('Missing selected Broker preview row');
                const { candidate } = selected;
                const sign = async (candidates: unknown[]) => {
                    const job = await prepareInstalledBrokerPress({
                        accountId: linked.owner.id, homeId: serverId, isCurrent: () => true,
                        credentials: { token: linked.ownerToken, secret: recoverySecret },
                    }, {
                        brokerId, proofLifetimeMs: 55_000, entries: [entry], actionId,
                        input: StrictJsonValueSchema.parse({ kind: 'findPreview', repository: previewRepository, selector, candidates }),
                    });
                    if (!job) throw new Error('Expected the App to sign the native preview lookup');
                    return job;
                };
                const repeat = async (job: Awaited<ReturnType<typeof sign>>) => {
                    const response = await app.inject({
                        method: 'POST', url: `/v1/actions/${actionId}`, headers,
                        payload: { v: 1, requestId: randomUUID(), input: {
                            ...input, includeNativePreviewCandidates: true, previewBrokerJob: job,
                        } },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().execution;
                };
                const good = await sign([candidate]);
                const duplicate = await sign([candidate, candidate]);
                const changed = await sign([{
                    ...candidate, operands: { ...candidate.operands, expectedTargetLinkRevision: 10 },
                }]);
                const direct = await app.inject({ method: 'POST', url: HOME_BROKER_JOBS_PATH_V1, headers, payload: good });
                expect(direct.statusCode, direct.body).toBe(403);
                expect(await repeat(duplicate)).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                expect(await repeat(changed)).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                expect(provider).not.toHaveBeenCalled();

                const result = { v: 1, kind: 'unmatched' };
                provider.mockImplementation(async (url, init) => {
                    expect(String(url)).toBe(`${brokerOrigin}${BROKER_JOBS_PATH_V1}`);
                    expect(JSON.parse(String(init?.body))).toEqual(good);
                    return Response.json({ ok: true, result: [{ ...ref, result }] });
                });
                expect(await repeat(good)).toMatchObject({ ok: true, result: { ok: true, nativePreviews: [{ ...ref, result }] } });
                expect(provider).toHaveBeenCalledTimes(1);
            } finally {
                vi.unstubAllGlobals();
                vi.unstubAllEnvs();
            }
        }, { authentication: 'real' });
    });

    it('reports a rotated hosted credential through both preview list consumers', async () => {
        await withAuthenticatedTestApp(app => {
            app.addHook('onRequest', async (request, reply) => { reply.header('x-test-request-id', request.id); });
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
            registerExternalActionRoutes(app);
        }, async app => {
            const linked = await setupHostedVercelEnvironment(app);
            const foreign = await setupHostedVercelEnvironment(app);
            const provider = vi.fn(async () => new Response(JSON.stringify({
                deployments: [], pagination: { count: 0, next: null, prev: null },
            }), { status: 200 }));
            vi.stubGlobal('fetch', provider);
            try {
                const actionId = DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1;
                const input = {
                    ...buildDeploymentPreviewEnvironmentQueryV1(serverId, previewRepository, ['42']),
                    projection: 'findPreview' as const,
                    findPreview: { pullRequestNumber: 42, headBranch: 'feat/pf02', headSha },
                };
                const spec = getActionSpec(actionId);
                if (!spec.serverTransport) throw new Error('Missing Home transport');
                const bound = bindHomeDomainHttpRequestV1({
                    transport: spec.serverTransport, inputSchema: spec.inputSchema, input,
                });
                const headers = { authorization: `Bearer ${linked.ownerToken}` };
                const readBoth = async () => {
                    const list = await app.inject({ method: 'GET', url: bound.path, headers });
                    const action = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`, headers,
                        payload: { v: 1, requestId: randomUUID(), input } });
                    expect(list.statusCode, list.body).toBe(200);
                    expect(action.statusCode, action.body).toBe(200);
                    expect(action.json().execution, action.body).toMatchObject({ ok: true });
                    return [
                        { result: list.json(), requestId: list.headers['x-test-request-id'] },
                        { result: action.json().execution.result, requestId: action.headers['x-test-request-id'] },
                    ];
                };
                const ref = { environmentId: linked.environment.id, targetLinkId: linked.targetLink.id };
                for (const { result } of await readBoth()) {
                    expect(result).toMatchObject({ ok: true, nativePreviews: [{ ...ref, result: { kind: 'unmatched' } }] });
                }
                expect(provider).toHaveBeenCalledTimes(2);
                provider.mockClear();
                expect(await inTx(tx => updateSavedSecretResourceInTx(tx, {
                    accountId: linked.owner.id, resourceId: linked.secret.resourceId, expectedRevision: linked.secret.revision,
                    displayName: 'Vercel token', kind: 'token', storedContent: { t: 'plain', v: {
                        v: 1, name: 'Vercel token', kind: 'token', value: 'rotated-test-secret',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
                    } },
                }))).toMatchObject({ ok: true, value: { revision: linked.secret.revision + 1 } });
                const failed = await readBoth();
                expect(provider).not.toHaveBeenCalled();
                for (const { result, requestId } of failed) {
                    expect(result.nativePreviews).not.toContainEqual(expect.objectContaining({ targetLinkId: foreign.targetLink.id }));
                    expect(result).toMatchObject({ ok: true, nativePreviews: [{ ...ref,
                        failure: { ok: false, errorCode: 'resource_changed', error: 'resource_changed', requestId },
                    }] });
                }
            } finally {
                vi.unstubAllGlobals();
            }
        }, { authentication: 'real' });
    });

    it('omits nativePreviewAvailable on ordinary PR-filtered list and includes it only when includeNativePreviewAvailability is true', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            const { owner, ownerToken } = await setupHostedVercelEnvironment(app);

            // (a) Ordinary PR-filtered list WITHOUT includeNativePreviewAvailability -> omitted for legacy strict parsers
            const legacy = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, {
                serverId,
                previewRepository,
                previewPullRequestIds: ['42'],
            }));
            expect(legacy.ok).toBe(true);
            if (legacy.ok) {
                expect('nativePreviewAvailable' in legacy).toBe(false);
            }

            const legacyHttp = await app.inject({
                method: 'GET',
                url: `/v1/deployments/environments?${new URLSearchParams({
                    serverId,
                    previewRepository: JSON.stringify(previewRepository),
                    previewPullRequestIds: '42',
                })}`,
                headers: { authorization: `Bearer ${ownerToken}` },
            });
            expect(legacyHttp.statusCode, legacyHttp.body).toBe(200);
            expect('nativePreviewAvailable' in legacyHttp.json<Record<string, unknown>>()).toBe(false);

            // (b) Opt-in includeNativePreviewAvailability: true -> included
            const optIn = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, {
                serverId,
                previewRepository,
                previewPullRequestIds: ['42'],
                includeNativePreviewAvailability: true,
            }));
            expect(optIn).toMatchObject({ ok: true, nativePreviewAvailable: true });

            const optInHttp = await app.inject({
                method: 'GET',
                url: `/v1/deployments/environments?${new URLSearchParams({
                    serverId,
                    previewRepository: JSON.stringify(previewRepository),
                    previewPullRequestIds: '42',
                    includeNativePreviewAvailability: 'true',
                })}`,
                headers: { authorization: `Bearer ${ownerToken}` },
            });
            expect(optInHttp.statusCode, optInHttp.body).toBe(200);
            expect(optInHttp.json<Record<string, unknown>>().nativePreviewAvailable).toBe(true);
        }, { authentication: 'real' });
    });

    it('returns unmatched for 0 or ambiguous matches and preserves typed provider refusals unchanged', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            const { owner, source, environment, targetLink } = await setupHostedVercelEnvironment(app);
            const call = async (fetchProvider: typeof fetch) => (await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: source.id,
                repository: previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/pf02', headSha },
                requesterAccountId: owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider,
            })).nativePreviews;

            // 0 matches -> unmatched
            const zero = await call(async () => new Response(JSON.stringify({ deployments: [] }), { status: 200 }));
            expect(zero).toEqual([{
                environmentId: environment.id,
                targetLinkId: targetLink.id,
                result: { v: 1, kind: 'unmatched' },
            }]);

            // >1 matches (ambiguous) -> unmatched
            const ambiguous = await call(async () => new Response(JSON.stringify({
                deployments: [
                    { uid: 'dpl_1', url: 'one.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '42', githubCommitSha: headSha } },
                    { uid: 'dpl_2', url: 'two.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '42', githubCommitSha: headSha } },
                ],
            }), { status: 200 }));
            expect(ambiguous).toEqual([{
                environmentId: environment.id,
                targetLinkId: targetLink.id,
                result: { v: 1, kind: 'unmatched' },
            }]);

            // Typed provider refusal (HTTP 403) -> preserved as typed failure, NEVER downgraded to unmatched
            const denied = await call(async () => new Response(JSON.stringify({
                error: { code: 'forbidden', message: 'Forbidden' },
            }), { status: 403 }));
            expect(denied).toHaveLength(1);
            expect(denied[0]).toMatchObject({
                environmentId: environment.id,
                targetLinkId: targetLink.id,
                failure: {
                    ok: false,
                    errorCode: 'deployment_platform_key_refused',
                    error: 'deployment_platform_key_refused',
                },
            });
            expect('result' in denied[0]).toBe(false);
        }, { authentication: 'real' });
    });

    it('batches N=4 visible PRs into 1 hosted provider read and emits needs_git_access without calling provider (C9)', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerSavedSecretResourceRoutes(app);
        }, async app => {
            // 1. Batch N=4 PRs -> exactly 1 provider HTTP read
            const ready = await setupHostedVercelEnvironment(app);
            const sha41 = '1'.repeat(40);
            const sha42 = '2'.repeat(40);
            const sha43 = '3'.repeat(40);
            const sha44 = '4'.repeat(40);
            let readyCalls = 0;
            const { nativePreviews: batched } = await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: ready.source.id,
                repository: previewRepository,
                findPreview: {
                    environmentId: ready.environment.id,
                    pullRequests: [
                        { key: 'pr:41', pullRequestNumber: 41, headBranch: 'feat/41', headSha: sha41 },
                        { key: 'pr:42', pullRequestNumber: 42, headBranch: 'feat/42', headSha: sha42 },
                        { key: 'pr:43', pullRequestNumber: 43, headBranch: 'feat/43', headSha: sha43 },
                        { key: 'pr:44', pullRequestNumber: 44, headBranch: 'feat/44', headSha: sha44 },
                    ],
                },
                requesterAccountId: ready.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: async () => {
                    readyCalls += 1;
                    return new Response(JSON.stringify({
                        deployments: [
                            { uid: 'dpl_41', url: 'pr41.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '41', githubCommitSha: sha41 } },
                            { uid: 'dpl_42', url: 'pr42.vercel.app', readyState: 'READY', target: 'preview', meta: { githubPrId: '42', githubCommitSha: sha42 } },
                        ],
                        pagination: { count: 2, next: null, prev: null },
                    }), { status: 200 });
                },
            });
            expect(readyCalls).toBe(1);
            expect(batched).toEqual([{
                environmentId: ready.environment.id,
                targetLinkId: ready.targetLink.id,
                result: {
                    v: 1,
                    kind: 'batch',
                    results: [
                        { key: 'pr:41', result: { v: 1, kind: 'matched', providerDeploymentId: 'dpl_41', url: 'https://pr41.vercel.app', state: 'succeeded' } },
                        { key: 'pr:42', result: { v: 1, kind: 'matched', providerDeploymentId: 'dpl_42', url: 'https://pr42.vercel.app', state: 'succeeded' } },
                        { key: 'pr:43', result: { v: 1, kind: 'unmatched' } },
                        { key: 'pr:44', result: { v: 1, kind: 'unmatched' } },
                    ],
                },
            }]);

            // 2. needsGitAccess link -> returns { kind: 'needs_git_access' } with 0 provider HTTP calls
            const needsGit = await setupHostedVercelEnvironment(app);
            const linkRow = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: needsGit.targetLink.id }, select: { contentArtifactId: true } });
            if (linkRow.contentArtifactId === null) throw new Error('Expected live Target Link content');
            await db.artifact.update({
                where: { id: linkRow.contentArtifactId },
                data: {
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                        body: JSON.stringify({ ...needsGit.linkContent, repositoryAccess: { status: 'needsGitAccess', repository: previewRepository } }),
                    })),
                },
            });
            // The mounted App requests the receipt Artifacts and the native result on the same page.
            const serverTransport = getActionSpec(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1).serverTransport;
            if (!serverTransport) throw new Error('Missing Home transport for deployments.environments.list');
            const bound = bindHomeDomainHttpRequestV1({
                transport: serverTransport,
                inputSchema: DeploymentEnvironmentListWithArtifactsInputV1Schema,
                input: {
                    ...buildDeploymentPreviewEnvironmentQueryV1(serverId, previewRepository, ['42']),
                    projectSourceId: needsGit.source.id, includeArtifacts: true, projection: 'findPreview',
                    findPreview: { environmentId: needsGit.environment.id,
                        pullRequests: [{ key: '42', pullRequestNumber: 42, headBranch: 'feat/pf02', headSha }] },
                },
            });
            const appLookup = await app.inject({
                method: 'GET',
                url: bound.path,
                headers: { authorization: `Bearer ${needsGit.ownerToken}` },
            });
            expect(appLookup.statusCode, appLookup.body).toBe(200);
            expect(appLookup.json()).toMatchObject({ ok: true, artifacts: [], nativePreviews: [{
                environmentId: needsGit.environment.id, targetLinkId: needsGit.targetLink.id,
                result: { v: 1, kind: 'needs_git_access' },
            }] });

            let needsGitCalls = 0;
            const { nativePreviews: needsGitResult } = await readHostedNativePreviewsForRepository({
                serverId,
                projectSourceId: needsGit.source.id,
                repository: previewRepository,
                findPreview: { pullRequestNumber: 42, headBranch: 'feat/pf02', headSha },
                requesterAccountId: needsGit.owner.id,
                requestId: randomUUID(),
                authentication: { authenticationAuthority: 'present_user' },
                signal: new AbortController().signal,
                fetchProvider: async () => {
                    needsGitCalls += 1;
                    throw new Error('Provider must not be called when needsGitAccess');
                },
            });
            expect(needsGitCalls).toBe(0);
            expect(needsGitResult).toEqual([{
                environmentId: needsGit.environment.id,
                targetLinkId: needsGit.targetLink.id,
                result: { v: 1, kind: 'needs_git_access' },
            }]);
        }, { authentication: 'real' });
    });
});

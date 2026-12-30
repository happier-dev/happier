import { createServer } from 'node:http';
import { once } from 'node:events';
import { initFilesLocalFromEnv, loadFiles, readPrivateFile } from '@/storage/blob/files';
import { createOtlpRequestHandler } from '../../../../../packages/plugins/telemetry/src/otlp/receiver';
import { deploymentPagePublisherFileUrl } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import nacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
    DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
    ArtifactHttpReadV1Schema,
    openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { sealSessionDataKeyBundleV0, openSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deploymentPageFileAddress, prepareDeploymentPageFiles } from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import { readDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { DeploymentVersionDraftV1Schema, DeploymentVersionServingV1Schema, DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { enablePublicFiles } from '@/app/api/utils/enablePublicFiles';
import { redactHttpRequestUrlForLog } from '@/utils/logging/redactHttpRequestUrlForLog';
import { redactSentryEvent } from '@/app/monitoring/sentryLogRedaction';
import { resolveLightPublicFilesDir } from '@/flavors/light/files';
import { purgeRetiredAccountDeploymentGraphInTx } from './deploymentAccountPurge';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { repository } from './hostedDeploymentTargetRead.testFixture';
import { createPreparedBrowserRequests } from '../../../../cli/src/daemon/browser/sidecar/preparedRequests';

const serverId = `srv_${'c'.repeat(32)}`;
const visitOrigin = 'https://visitor.example.test';

describe('Deployment page publication', () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'deployment-page-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterAll(async () => { if (database) await database.close(); });

    it('reopens the encrypted draft and serves its exact prepared bytes only after a guarded publish', async () => {
        const chromiumPath = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;
        const installed = chromiumPath && await build({
            entryPoints: [fileURLToPath(new URL('../../../../../packages/visitor-script/src/auto.ts', import.meta.url))],
            conditions: ['happier-source'], bundle: true, write: false, format: 'iife',
        });
        let collectorUrl: string | undefined;
        let homeUrl: string;
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            artifactsRoutes(app);
            if (!installed) return;
            app.get('/visitor.js', (_, reply) => reply.type('text/javascript').send(installed.outputFiles[0]!.text));
            app.get<{ Querystring: { env: string; collector?: string } }>('/', (request, reply) => {
                const origin = request.query.collector ? collectorUrl : homeUrl;
                reply.header('Content-Security-Policy',
                    `default-src 'none'; script-src ${origin}; style-src ${origin}; img-src ${origin}; connect-src ${homeUrl} ${origin}`);
                return reply.type('text/html').send(`<!doctype html>
                <h1 id="heading">Original</h1><img id="picture" alt="">
                <script src="${origin}/visitor.js" data-versions-url="${homeUrl}/v1/deployments/environments/${encodeURIComponent(request.query.env)}/versions/answer"
                    data-versions-consent="refused"></script>`);
            });
        }, async app => {
            homeUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            process.env.HAPPIER_PUBLIC_SERVER_URL = homeUrl;
            const keys = nacl.box.keyPair();
            const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
            const outsider = await db.account.create({ data: { encryptionMode: 'e2ee' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Visitors', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
            const scope = { homeUrl, environmentId: environment.id };
            const key = 'promotion';
            const action = (id: typeof DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1
                | typeof DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_START_ACTION_ID_V1
                | typeof DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
                input: object, bearer = ownerToken) => {
                const { serverTransport, inputSchema } = getActionSpec(id);
                if (!serverTransport) throw new Error(`Expected a transport for ${id}`);
                const bound = bindHomeDomainHttpRequestV1({ transport: serverTransport,
                    inputSchema: serverTransport.inputSchema ?? inputSchema, input: { serverId, ...input } });
                if (bound.method !== 'POST' || !bound.body || typeof bound.body !== 'object') {
                    throw new Error(`Expected a JSON POST for ${id}`);
                }
                return app.inject({ method: bound.method, url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body });
            };
            const write = (input: object, bearer?: string) =>
                action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { environmentId: environment.id, key, ...input }, bearer);
            const get = (address: string) => app.inject({ method: 'GET', url: new URL(address).pathname });
            const answer = () => app.inject({
                method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                payload: { path: '/', consent: 'refused', pins: [] },
            });
            const addScript = (text: string) => {
                const script = { contentType: 'text/javascript' as const, bytesBase64: encodeBase64(new TextEncoder().encode(text)) };
                const css = { contentType: 'text/css' as const, bytesBase64: encodeBase64(new TextEncoder().encode('h1 { color: rgb(255, 0, 0) }')) };
                const image = { contentType: 'image/png' as const, bytesBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYZ0AAAAASUVORK5CYII=' };
                return { revision: { v: 1 as const, paths: ['/'], edits: [{ id: 'hero-picture', kind: 'image' as const, target: { kind: 'id' as const, id: 'picture', matchCount: 1 },
                        src: deploymentPageFileAddress({ ...scope, file: image }) }], events: [],
                    css: deploymentPageFileAddress({ ...scope, file: css }), script: deploymentPageFileAddress({ ...scope, file: script }),
                }, files: [css, script, image] };
            };
            const unused = { contentType: 'text/css' as const, bytesBase64: 'dW51c2Vk' };
            const unusedAddress = deploymentPageFileAddress({ ...scope, file: unused });
            const draft = addScript("export function start() { document.title = 'Published'; } export function cleanup() {}");
            draft.files.push(unused);
            const broken = addScript('export function start( {');
            const corrected = addScript('export function start() {} export function cleanup() {}');
            const draftDocument = { title: 'Private draft', sentence: null, choices: [], pages: [{ versionId: 'original', draft }] };
            const encoded = {
                header: { environmentId: environment.id, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: draftDocument.title },
                body: JSON.stringify(draftDocument),
            };
            const storeEncrypted = async (kind: string, value: typeof encoded) => {
                const dataKey = randomBytes(32);
                try {
                    const artifact = await createArtifact({
                        artifactId: randomUUID(), actorUserId: owner.id, kind,
                        header: await sealSessionDataKeyBundleV0(value.header, dataKey),
                        body: await sealSessionDataKeyBundleV0({ body: value.body }, dataKey),
                        dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({
                            purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: keys.publicKey, randomBytes,
                        }),
                    });
                    if (!artifact.ok) throw new Error(artifact.error);
                    return { artifactId: artifact.artifact.id, headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion };
                } finally { dataKey.fill(0); }
            };
            const content = await storeEncrypted(DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, encoded);
            const domainId = randomUUID();
            const originDomains = chromiumPath ? [{ origin: visitOrigin, domainId }] : [];
            if (chromiumPath) {
                // A captured provider observation is the system boundary for the verified site's address.
                const domainContent = await storeEncrypted(DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, {
                    header: { ...encoded.header, kind: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 },
                    body: JSON.stringify({ hostname: new URL(visitOrigin).hostname }),
                });
                const reference = { contentArtifactId: domainContent.artifactId,
                    contentHeaderVersion: domainContent.headerVersion, contentBodyVersion: domainContent.bodyVersion };
                const link = await db.deploymentTargetLink.create({ data: {
                    ...reference, environmentId: environment.id, role: 'runtime', sourceKind: 'plugin',
                    pluginId: 'fixture', contributionLocalId: 'fixture', targetKind: 'service',
                    state: 'configured', createdByAccountId: owner.id,
                } });
                const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
                await db.deploymentDomain.create({ data: {
                    ...reference, id: domainId, environmentId: environment.id, targetLinkId: link.id,
                    state: 'active', createdByAccountId: owner.id, capturedPlacements: {
                        kind: 'provider', publicHttpsVerified: true, content: reference,
                        environmentContent: reference, targetLinkContent: reference, installationPublicKey: 'fixture-key',
                        placement: { serverId, accountId: owner.id, environmentId: environment.id, targetLinkId: link.id,
                            domainId, controller: { machineId: machine.id, installationId: 'fixture-installation' },
                            actionOperationId: 'fixture-operation', requestId: 'fixture-request' },
                    },
                } });
            }
            const saved = await write({ expectedRevision: null, content });
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await answer()).json()).toEqual({ versions: [] });

            // Reopen via the version list and authenticated Artifact route with only the Account key.
            const listed = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
            expect(listed.json()).toMatchObject({ items: [{ content }] });
            const { artifactId, ...revision } = listed.json().items[0].content as typeof content;
            const exact = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`,
                headers: { authorization: `Bearer ${ownerToken}` } });
            expect(exact.statusCode, exact.body).toBe(200);
            const stored = ArtifactHttpReadV1Schema.parse(exact.json());
            expect(stored.encryptionMode).toBe('e2ee');
            const reopenedKey = openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(stored.dataEncryptionKey), recipientSecretKeyOrSeed: keys.secretKey,
            });
            if (!reopenedKey || !stored.body) throw new Error('Expected the encrypted draft body');
            const [header, body] = await Promise.all([
                openSessionDataKeyBundleV0(decodeBase64(stored.header), reopenedKey),
                openSessionDataKeyBundleV0(decodeBase64(stored.body), reopenedKey),
            ]).finally(() => reopenedKey.fill(0));
            if (header.status !== 'authenticated' || body.status !== 'authenticated') throw new Error('Expected authenticated draft content');
            const reopened = readDeploymentArtifactContentV1({
                contentArtifactId: artifactId, contentHeaderVersion: revision.headerVersion, contentBodyVersion: revision.bodyVersion,
            }, {
                artifactId: stored.id, revision: { headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion },
                header: header.value as Record<string, unknown>, body: (body.value as { body: string }).body,
            }, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DeploymentVersionDraftV1Schema);
            expect(reopened).toMatchObject({ ok: true, content: draftDocument });
            if (!reopened.ok || !reopened.content?.pages?.[0]) throw new Error('Expected the reopened page draft');
            const preview = prepareDeploymentPageFiles({ ...scope, draft: reopened.content.pages[0].draft });
            const unavailableFile = await get(preview.address);
            expect.soft(unavailableFile.statusCode).toBe(503);
            expect.soft(unavailableFile.json()).toEqual({ error: 'private_storage_unavailable', reason: 'backend_unavailable' });
            expect.soft(unavailableFile.body).not.toContain(preview.address);

            const publication = (address: string) => ({
                originalVersionId: 'original',
                versions: [
                    { id: 'original', value: { kind: 'page', address } },
                    { id: 'other', value: { kind: 'text', text: 'Other' } },
                ],
                rules: [{ id: 'everyone', kind: 'everyone', versionId: 'original', off: false }],
                allowedOrigins: chromiumPath ? [visitOrigin] : [],
            });
            const publish = (next: typeof draft, expectedRevision: number, bearer?: string) => {
                const prepared = prepareDeploymentPageFiles({ ...scope, draft: next });
                return write({ expectedRevision, serving: publication(prepared.address), originDomains,
                    pageFiles: [{ versionId: 'original', draft: next }] }, bearer);
            };
            const forbidden = await publish(draft, 1, outsiderToken);
            expect(forbidden.statusCode).toBe(403);
            expect(forbidden.body).not.toContain(preview.address);
            const withoutStorage = await publish(draft, 1);
            expect.soft(withoutStorage.statusCode, withoutStorage.body).toBe(503);
            expect.soft(withoutStorage.json()).toEqual({ error: 'private_storage_unavailable', reason: 'backend_unavailable' });
            expect.soft(withoutStorage.body).not.toContain(preview.address);
            expect((await answer()).json()).toEqual({ versions: [] });
            initFilesLocalFromEnv();
            await loadFiles();
            expect(await Promise.all(preview.files.map(async file => (await get(file.address)).statusCode)))
                .toEqual(preview.files.map(() => 404));
            const publishAndRead = async () => {
                const published = await publish(draft, 1);
                expect(published.statusCode, published.body).toBe(200);
                expect((await get(unusedAddress)).statusCode).toBe(404);
                const observed = (await answer()).json();
                expect(observed).toMatchObject({ versions: [{ value: { kind: 'page', address: preview.address } }] });
                for (const file of preview.files) {
                    const served = await get(file.address);
                    expect(served.statusCode).toBe(200);
                    expect(served.headers['content-type']?.split(';')[0]).toBe(file.contentType);
                    expect(served.rawPayload).toEqual(Buffer.from(decodeBase64(file.bytesBase64)));
                    const digest = createHash('sha256').update(served.rawPayload).digest('hex');
                    expect(new URL(file.address).pathname.split('/').at(-1)?.split('.')[0]).toBe(digest);
                }
                return observed;
            };

            let before: unknown;
            if (chromiumPath) {
                const { chromium } = await import('playwright');
                const receiver = createOtlpRequestHandler({
                    context: null, normalizeStatement: () => ({ shape: null, fingerprint: null, statementKind: 'unknown', maskedSql: null }), onBatch: () => ({ accepted: true }),
                    analytics: {
                        allowsOrigin: () => false,
                        admit: () => ({ accepted: false, code: 'not_found', message: '', status: 404 }),
                        ingest: async () => ({ accepted: 0 }),
                        readPublicPageFile: ({ environmentId, filename }, signal) =>
                            fetch(deploymentPagePublisherFileUrl({ homeUrl, environmentId }, filename), { signal, redirect: 'error' }),
                    },
                });
                const collector = createServer((request, response) => {
                    // Build the real installed tag from this candidate. The remaining requests use the production receiver.
                    if (request.url === '/visitor.js') {
                        response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(installed ? installed.outputFiles[0]!.text : undefined);
                    } else {
                        void receiver(request, response);
                    }
                }).listen(0, '127.0.0.1');
                await once(collector, 'listening');
                const listenAddress = collector.address();
                if (!listenAddress || typeof listenAddress === 'string') throw new Error('Expected collector address');
                collectorUrl = `http://127.0.0.1:${listenAddress.port}`;
                const browser = await chromium.launch({ executablePath: chromiumPath, chromiumSandbox: true }).catch(error => {
                    collector.close();
                    collector.closeAllConnections();
                    throw error;
                });
                try {
                    const checkBrowser = async (page: Awaited<ReturnType<typeof browser.newPage>>, origin = homeUrl) => {
                        const exactResponses = preview.files.map(async file => {
                            const response = await page.waitForResponse(new URL(new URL(file.address).pathname, origin).href);
                            expect(await response.body(), file.address).toEqual(Buffer.from(decodeBase64(file.bytesBase64)));
                        });
                        await Promise.all([
                            ...exactResponses,
                            page.goto(`${homeUrl}/?env=${encodeURIComponent(environment.id)}${origin === homeUrl ? '' : '&collector=1'}`).then(() =>
                                page.waitForFunction(() => {
                                    // This callback runs in the browser. The Server's TypeScript project has no DOM library.
                                    const pageGlobal = globalThis as typeof globalThis & {
                                        document: { title: string; getElementById(id: string): object | null };
                                        getComputedStyle(element: object): { color: string };
                                    };
                                    const heading = pageGlobal.document.getElementById('heading');
                                    return pageGlobal.document.title === 'Published' && heading !== null &&
                                        pageGlobal.getComputedStyle(heading).color === 'rgb(255, 0, 0)';
                                })),
                        ]);
                    };
                    const editor = await browser.newPage();
                    const prepared = createPreparedBrowserRequests({ v: 1, services: [{
                        id: 'preview', name: 'Preview', mode: 'answers', unanswered: 'pass', origins: [homeUrl],
                        answers: preview.files.map(file => ({ method: 'GET', path: new URL(file.address).pathname,
                            status: 200, headers: { 'content-type': file.contentType, 'access-control-allow-origin': '*' },
                            body: { encoding: 'base64', data: file.bytesBase64 },
                        })),
                    }] });
                    await editor.route('**/versions/answer', route => route.fulfill({ json: { versions: [
                        { key, revision: 1, versionId: 'original', value: { kind: 'page', address: preview.address } },
                    ] } }));
                    await editor.route('**/versions/files/**', route => {
                        const decision = prepared.answerRequest({ address: route.request().url(), method: route.request().method() });
                        if (decision.kind === 'pass') return route.continue();
                        if (decision.kind !== 'answer') return route.abort();
                        const { body, status, headers } = decision.answer;
                        return route.fulfill({ status, headers, body: body && Buffer.from(body.data, body.encoding) });
                    });
                    await checkBrowser(editor);
                    await editor.close();
                    before = await publishAndRead();
                    for (const scriptOrigin of [homeUrl, collectorUrl]) {
                        const visitor = await browser.newPage();
                        // The live local fixture represents the verified HTTPS site at Home's HTTP boundary.
                        await visitor.route('**/versions/answer', async route => {
                            const response = await route.fetch({ headers: { ...route.request().headers(), origin: visitOrigin } });
                            await route.fulfill({ response });
                        });
                        await checkBrowser(visitor, scriptOrigin);
                        await visitor.close();
                    }
                } finally {
                    await browser.close();
                    collector.close();
                    collector.closeAllConnections();
                }
            } else {
                before = await publishAndRead();
            }

            expect((await publish(broken, 2)).statusCode).toBe(400);
            expect((await get(prepareDeploymentPageFiles({ ...scope, draft: broken }).address)).statusCode).toBe(404);
            expect((await answer()).json()).toEqual(before);
            const start = await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                environmentId: environment.id, key, expectedRevision: 2, ruleId: 'everyone',
                shares: [{ versionId: 'original', percent: 50 }, { versionId: 'other', percent: 50 }],
                newVisitorsUntilMs: null, resultOnMs: null,
            });
            expect(start.statusCode, start.body).toBe(200);
            const where = { environmentId_key: { environmentId: environment.id, key } };
            const running = await db.deploymentVersion.findUniqueOrThrow({ where });
            const fresh = prepareDeploymentPageFiles({ ...scope, draft: corrected });
            const denied = await publish(corrected, 3);
            expect(denied.statusCode, denied.body).toBe(409);
            expect(denied.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } });
            expect(denied.body).not.toContain(fresh.address);
            expect((await answer()).body).not.toContain(fresh.address);
            const freshFilename = new URL(fresh.address).pathname.split('/').at(-1)!;
            expect.soft(redactHttpRequestUrlForLog(new URL(fresh.address).pathname)).not.toContain(freshFilename);
            expect.soft(JSON.stringify(redactSentryEvent({
                request: { url: fresh.address },
                spans: [{ data: { 'url.full': fresh.address } }],
            }))).not.toContain(freshFilename);
            expect((await get(fresh.address)).statusCode).toBe(404);
            expect(await db.deploymentVersion.findUniqueOrThrow({ where })).toMatchObject({ serving: running.serving, revision: 3 });

            const unchanged = await write({ expectedRevision: 3, serving: publication(preview.address) });
            expect(unchanged.statusCode, unchanged.body).toBe(200);
            const stopped = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { environmentId: environment.id, key, expectedRevision: 4 });
            expect(stopped.statusCode, stopped.body).toBe(200);
            const replaced = await publish(corrected, 5);
            expect(replaced.statusCode, replaced.body).toBe(200);
            for (const file of preview.files) {
                const prior = await get(file.address);
                expect(prior.statusCode).toBe(200);
                expect(prior.rawPayload).toEqual(Buffer.from(decodeBase64(file.bytesBase64)));
            }
            const fileKey = (id: string, address: string) =>
                `deployment-pages/${Buffer.from(id).toString('base64url')}/${new URL(address).pathname.split('/').at(-1)}`;
            const originalFile = fileKey(environment.id, fresh.address);
            await withAuthenticatedTestApp(enablePublicFiles, async light => {
                expect.soft((await light.inject({ method: 'GET', url: `/files/${originalFile}` })).statusCode).toBe(404);
                expect.soft((await light.inject({ method: 'GET', url: `/files/${originalFile.split('/').slice(0, -1).join('/')}/` })).statusCode).toBe(404);
            });

            // As the real cleanup is asynchronous, put the row in its intermediate state with full bytes on disk.
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { deletedAt: new Date() } });
            expect.soft((await get(fresh.address)).statusCode).toBe(404);
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { deletedAt: null } });

            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
                metadata: '{}', installationId: randomUUID() } });
            const copyInput = async () => {
                const artifact = await storeEncrypted(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, {
                    header: { ...encoded.header, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 },
                    body: JSON.stringify({ name: 'Copied page', retainPreviousDeployments: 1, bindings: [],
                        definition: { kind: 'repository', ref: 'main' } }),
                });
                return { requestKey: randomUUID(), projectSourceId: source.source.id, purpose: 'standard',
                    protection: 'nonProduction', deployerMode: 'managers', controllerMachineId: machine.id,
                    copyIntentCommitment: createHash('sha256').update('copy-page-fixture').digest('base64url'),
                    contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.headerVersion, contentBodyVersion: artifact.bodyVersion,
                    copyFrom: { environmentId: environment.id, expectedRevision: environment.revision } };
            };
            const copy = (payload: object) => app.inject({ method: 'POST', url: '/v1/deployments/environments',
                headers: { authorization: `Bearer ${ownerToken}` }, payload: { serverId, ...payload } });
            const copied = await copy(await copyInput());
            expect(copied.statusCode, copied.body).toBe(200);
            const copyId = copied.json().environmentId;
            const copiedVersion = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: copyId, key } } });
            const copyValue = DeploymentVersionServingV1Schema.parse(copiedVersion.serving).versions[0]!.value;
            if (copyValue.kind !== 'page') throw new Error('Expected copied page');
            expect.soft(new URL(copyValue.address).pathname).toContain(`/environments/${copyId}/`);
            const copiedPage = await get(copyValue.address);
            expect(copiedPage.statusCode, copiedPage.body).toBe(200);
            const copiedRevision = copiedPage.json();
            for (const address of [copiedRevision.css, copiedRevision.script, copiedRevision.edits[0].src]) {
                expect.soft(new URL(address).pathname).toContain(`/environments/${copyId}/`);
                expect.soft((await get(address)).statusCode).toBe(200);
            }

            const withoutPrivateStorage = { ...process.env, HAPPIER_SERVER_LIGHT_PRIVATE_FILES_DIR: resolveLightPublicFilesDir(process.env) };
            initFilesLocalFromEnv(withoutPrivateStorage);
            await loadFiles();
            const fallbackInput = await copyInput();
            const fallback = await copy(fallbackInput);
            expect(fallback.statusCode, fallback.body).toBe(200);
            const fallbackId = fallback.json().environmentId;
            expect.soft(fallback.json()).toMatchObject({ pageFilesKeptFromSource: true });
            const fallbackVersion = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: fallbackId, key } } });
            expect.soft(fallbackVersion.serving).toMatchObject({ versions: [{ value: { kind: 'page', address: fresh.address } }, { id: 'other' }] });
            initFilesLocalFromEnv();
            await loadFiles();
            const replay = await copy(fallbackInput);
            expect.soft(replay.json()).toMatchObject({ environmentId: fallbackId, replayed: true, pageFilesKeptFromSource: true });

            const removed = await action(DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1, {
                environmentId: environment.id, requestKey: randomUUID(), expectedRevision: environment.revision,
                detachKeepRunning: true,
            });
            expect(removed.statusCode, removed.body).toBe(200);
            await expect.poll(async () => Promise.all(preview.files.map(async file => (await get(file.address)).statusCode)))
                .toEqual(preview.files.map(() => 404));
            await expect.poll(async () => readPrivateFile(originalFile).then(() => true, () => false)).toBe(false);
            expect.soft((await get(copyValue.address)).statusCode).toBe(200);
            const copyFile = fileKey(copyId, copyValue.address);
            expect.soft(await readPrivateFile(copyFile).then(() => true, () => false)).toBe(true);
            const purge = await inTx(tx => purgeRetiredAccountDeploymentGraphInTx(tx, { accountId: owner.id }));
            expect(purge.status).toBe('ok');
            expect.soft((await get(copyValue.address)).statusCode).toBe(404);
            await expect.poll(async () => readPrivateFile(copyFile).then(() => true, () => false)).toBe(false);
        }, { authentication: 'real' });
    }, 120_000);
});

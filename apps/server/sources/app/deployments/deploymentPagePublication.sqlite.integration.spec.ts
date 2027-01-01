import { createServer } from 'node:http';
import { once } from 'node:events';
import { initFilesLocalFromEnv, loadFiles, readPrivateFile } from '@/storage/blob/files';
import { createOtlpRequestHandler } from '../../../../../packages/plugins/telemetry/src/otlp/receiver';
import { deploymentPagePublisherFileUrl } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import nacl from 'tweetnacl';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
    DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
    ArtifactHttpReadV1Schema,
    openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { BROWSER_ELEMENT_POSITION_RUNTIME, BROWSER_ELEMENT_REFERENCE_RUNTIME } from '@happier-dev/protocol/browser/automation/locators';
import { DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { sealSessionDataKeyBundleV0, openSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deploymentPageFileAddress, prepareDeploymentPageFiles } from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import { readDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { type DeploymentVersionDraftV1, DeploymentVersionDraftV1Schema, DeploymentVersionHostedCountedPlanV1Schema, DeploymentVersionStartResultV1Schema, DeploymentVersionListResultV1Schema, DeploymentVersionServingV1Schema, DeploymentVersionWriteResultV1Schema, DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1, DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1, DeploymentVersionOnlyUsOpenResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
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
import { createPageEditorRecordTransport, type AdmittedPageEditorVersionActions } from '../../../../ui/sources/sync/domains/browser/pageEdits/recordTransport';
import { preparePageEditorPage, preparePageEditorServing } from '../../../../ui/sources/sync/domains/browser/pageEdits/publication';
import type { PageEditorPick } from '../../../../ui/sources/sync/domains/browser/pageEdits/types';
import { createPageEditorVersions } from '../../../../ui/sources/sync/domains/browser/pageEdits/versions';
import { pageEditorInstalledTagsExpression, preparePageEditorPreviewRules } from '../../../../ui/sources/sync/domains/browser/pageEdits/previewDelivery';
import { createPreparedBrowserRequests } from '../../../../cli/src/daemon/browser/sidecar/preparedRequests';

const serverId = `srv_${'c'.repeat(32)}`;
const visitOrigin = 'https://visitor.example.test';

// These run in the browser. The Server's TypeScript project has no DOM library.
type PageGlobal = typeof globalThis & {
    document: { title: string; documentElement: { dataset: Record<string, string | undefined> }; getElementById(id: string): { textContent: string | null } | null };
    getComputedStyle(element: object): { color: string };
};
const editedInBlue = () => {
    const { document, getComputedStyle } = globalThis as PageGlobal;
    const heading = document.getElementById('heading');
    return document.title === 'Edited' && heading?.textContent === 'Edited' && getComputedStyle(heading).color === 'rgb(0, 0, 255)';
};
const titleEdited = () => (globalThis as PageGlobal).document.title === 'Edited';
const styleRefused = () => (globalThis as PageGlobal).document.documentElement.dataset.blockedStyle === 'style-src-elem';

describe('Deployment page publication', () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'deployment-page-', initEncrypt: true, initAuth: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: serverId,
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CATALOG_V1.config),
                HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
            } });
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
            app.get<{ Querystring: { env: string; collector?: string; rejectStyle?: string } }>('/', (request, reply) => {
                const origin = request.query.collector ? collectorUrl : homeUrl;
                reply.header('Content-Security-Policy',
                    `default-src 'none'; script-src ${origin}; style-src ${request.query.rejectStyle ? "'none'" : origin}; img-src ${origin}; connect-src ${homeUrl} ${origin}`);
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
                | typeof DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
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
            const answer = (fromSite = !!chromiumPath) => app.inject({
                method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                headers: fromSite ? { origin: visitOrigin } : {}, payload: { path: '/', consent: 'refused', pins: [] },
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
            {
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
            expect((await answer(false)).json()).toEqual({ versions: [] });

            // Reopen via the version list and authenticated Artifact route with only the Account key.
            const listed = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
            expect(listed.json()).toMatchObject({ items: [{ content }] });
            async function openDraft({ artifactId, ...revision }: typeof content) {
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
                const reopened = readDeploymentArtifactContentV1<DeploymentVersionDraftV1>({
                    contentArtifactId: artifactId, contentHeaderVersion: revision.headerVersion, contentBodyVersion: revision.bodyVersion,
                }, {
                    artifactId: stored.id, revision: { headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion },
                    header: header.value as Record<string, unknown>, body: (body.value as { body: string }).body,
                }, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DeploymentVersionDraftV1Schema);
                return reopened;
            }
            const reopened = await openDraft(listed.json().items[0].content as typeof content);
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
            delete process.env.HAPPIER_PUBLIC_SERVER_URL;
            try {
                const withoutPublicAddress = await publish(draft, 1);
                expect.soft(withoutPublicAddress.statusCode).toBe(400);
                expect.soft(withoutPublicAddress.json()).toMatchObject({ error: 'public_origin_unavailable' });
                expect.soft((await answer(false)).json()).toEqual({ versions: [] });
            } finally {
                process.env.HAPPIER_PUBLIC_SERVER_URL = homeUrl;
            }
            const withoutStorage = await publish(draft, 1);
            expect.soft(withoutStorage.statusCode, withoutStorage.body).toBe(503);
            expect.soft(withoutStorage.json()).toEqual({ error: 'private_storage_unavailable', reason: 'backend_unavailable' });
            expect.soft(withoutStorage.body).not.toContain(preview.address);
            expect((await answer(false)).json()).toEqual({ versions: [] });
            initFilesLocalFromEnv();
            await loadFiles();
            expect(await Promise.all(preview.files.map(async file => (await get(file.address)).statusCode)))
                .toEqual(preview.files.map(() => 404));
            const publishAndRead = async () => {
                const published = await publish(draft, 1);
                expect(published.statusCode, published.body).toBe(200);
                expect((await get(unusedAddress)).statusCode).toBe(404);
                const observed = (await answer()).json();
                expect(observed.versions).toContainEqual(expect.objectContaining({ key, value: { kind: 'page', address: preview.address } }));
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

                    const editedPage = await browser.newPage();
                    let draftAnswers: ReturnType<typeof createPreparedBrowserRequests> | undefined;
                    await editedPage.route('**/versions/**', route => {
                        const decision = draftAnswers?.answerRequest({ address: route.request().url(), method: route.request().method() });
                        if (decision?.kind !== 'answer') return decision?.kind === 'block' ? route.abort() : route.continue();
                        const { body, status, headers } = decision.answer;
                        return route.fulfill({ status, headers, body: body && Buffer.from(body.data, body.encoding) });
                    });
                    try {
                        await editedPage.goto(`${homeUrl}/?env=${encodeURIComponent(environment.id)}`);
                        const heading = editedPage.locator('#heading');
                        const bounds = await heading.boundingBox();
                        if (!bounds) throw new Error('Expected the heading box');
                        const picker = await build({
                            entryPoints: [fileURLToPath(new URL('../../../../ui/sources/sync/domains/browser/pageEdits/previewPage.ts', import.meta.url))],
                            conditions: ['happier-source'], bundle: true, write: false, format: 'iife', globalName: 'happierPageEditPreview',
                        });
                        const request = { kind: 'pick', owner: 'editor', selectionId: 'press',
                            point: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } };
                        const cdp = await editedPage.context().newCDPSession(editedPage);
                        const result = await cdp.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(async () => {
                            ${picker.outputFiles[0]!.text}
                            ${BROWSER_ELEMENT_POSITION_RUNTIME}
                            ${BROWSER_ELEMENT_REFERENCE_RUNTIME}
                            return happierPageEditPreview.runPageEditPreview(document, ${JSON.stringify(request)}, collectBrowserElementReferences);
                        })()` });
                        const press = result.result.value as PageEditorPick;
                        expect(press).toMatchObject({ kind: 'picked', part: { words: 'Original' } });
                        if (press.kind !== 'picked') throw new Error('Expected a pressed part');
                        const editorVersions = createPageEditorVersions([{ id: 'a', entries: [] }]);
                        const author = { kind: 'person' } as const;
                        const entry = { hidden: false, device: 'both', partKind: null, partName: null } as const;
                        editorVersions.change({ kind: 'put', entry: {
                            ...entry, id: 'heading-change', partKind: press.part.kind, partName: press.part.partName,
                            payload: { kind: 'text', target: press.part.target, text: 'Edited' },
                        } }, author);
                        editorVersions.change({ kind: 'put', entry: {
                            ...entry, id: 'heading-style', payload: { kind: 'css', text: 'h1 { color: rgb(0, 0, 255) }' },
                        } }, author);
                        editorVersions.change({ kind: 'put', entry: {
                            ...entry, id: 'title-script', payload: { kind: 'script', start: "document.title = 'Edited';", cleanup: '' },
                        } }, author);

                        const target = { environmentId: environment.id, key: 'page-editor' };
                        const recordDraft = { name: 'Editor draft', pageAddress: visitOrigin + '/', where: 'thisPage' as const,
                            versions: editorVersions.getSnapshot().versions };
                        const tags = JSON.parse(await editedPage.evaluate(pageEditorInstalledTagsExpression));
                        const draftRules = preparePageEditorPreviewRules({ tags, environmentId: environment.id,
                            pageAddress: recordDraft.pageAddress, entries: recordDraft.versions[0]!.entries });
                        if (!draftRules) throw new Error('Expected the editor to prepare exact draft answers');
                        draftAnswers = createPreparedBrowserRequests(draftRules);
                        for (const service of draftRules.services) {
                            for (const file of service.answers?.filter(item => item.method === 'GET') ?? []) {
                                expect((await get(new URL(file.path, service.origins[0]).href)).statusCode).toBe(404);
                            }
                        }
                        await editedPage.reload();
                        await editedPage.waitForFunction(editedInBlue);
                        await editedPage.addInitScript({ content: "document.addEventListener('securitypolicyviolation', event => { document.documentElement.dataset.blockedStyle = event.effectiveDirective; });" });
                        await editedPage.goto(`${homeUrl}/?env=${encodeURIComponent(environment.id)}&rejectStyle=1`);
                        await editedPage.waitForFunction(styleRefused);
                        expect(await heading.textContent()).toBe('Original');
                        expect(await editedPage.title()).toBe('');
                        draftAnswers = undefined;
                        const actions: AdmittedPageEditorVersionActions = {
                            read: async ({ key: requestedKey }) => {
                                const response = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
                                const list = DeploymentVersionListResultV1Schema.parse(response.json());
                                const row = list.items.find(row => row.mayChange && row.environmentId === target.environmentId && row.key === requestedKey);
                                return { ok: true, result: row?.mayChange ? row : null };
                            },
                            prepareDraft: async (_environmentId, value) => ({ ok: true, result: { content: await storeEncrypted(
                                DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, { ...encoded, body: JSON.stringify(value) },
                            ) } }),
                            openDraft: async (_environmentId, ref) => openDraft(ref),
                            save: async input => {
                                const response = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, input);
                                if (response.statusCode !== 200) {
                                    const { error } = z.object({ error: z.string() }).parse(response.json());
                                    return { ok: false, error, errorCode: error };
                                }
                                return { ok: true, result: DeploymentVersionWriteResultV1Schema.parse(response.json()) };
                            },
                            turnOff: async input => {
                                const response = await action(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, input);
                                if (response.statusCode !== 200) {
                                    const { error } = z.object({ error: z.string() }).parse(response.json());
                                    return { ok: false, error, errorCode: error };
                                }
                                return { ok: true, result: DeploymentVersionWriteResultV1Schema.parse(response.json()) };
                            },
                        };
                        const record = createPageEditorRecordTransport(target, actions);
                        expect(await record.save(null, recordDraft)).toMatchObject({ kind: 'ok', value: { revision: 1 } });
                        expect((await answer(false)).json()).toEqual({ versions: [] });
                        const afterReopen = await createPageEditorRecordTransport(target, actions).reopen();
                        expect(afterReopen).toMatchObject({ kind: 'ok', value: { revision: 1, draft: recordDraft } });
                        if (afterReopen.kind !== 'ok' || !afterReopen.value) throw new Error('Expected the saved editor draft');
                        const candidate = preparePageEditorPage({ ...scope, draft: afterReopen.value.draft, versionId: 'a' });
                        if (!candidate) throw new Error('Expected prepared editor files');
                        const publishRecord = createPageEditorRecordTransport(target, actions, async (input, current) => ({ ok: true, result:
                            preparePageEditorServing({ ...input, pages: [candidate], domainId, current }),
                        }));
                        const publication = { share: null, name: 'Editor draft', compareWithToday: false } as const;
                        expect(await publishRecord.publish(1, afterReopen.value.draft, 'a', { ...publication, audience: 'onlyUs' }))
                            .toMatchObject({ kind: 'ok', value: { revision: 2 } });
                        expect((await answer()).json()).toMatchObject({ versions: [{ key: target.key, versionId: 'today' }] });
                        const onlyUs = await app.inject({ method: 'POST',
                            url: DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1.replace(':environmentId', environment.id),
                            headers: { authorization: `Bearer ${ownerToken}` }, payload: { url: visitOrigin + '/' } });
                        expect(onlyUs.statusCode, onlyUs.body).toBe(200);
                        const privateVisit = new URL(DeploymentVersionOnlyUsOpenResultV1Schema.parse(onlyUs.json()).url);
                        await editedPage.route('**/versions/only-us/exchange', async route => {
                            const response = await route.fetch({ headers: { ...route.request().headers(), origin: visitOrigin } });
                            await route.fulfill({ response });
                        });
                        await editedPage.route('**/versions/answer', async route => {
                            const response = await route.fetch({ headers: { ...route.request().headers(), origin: visitOrigin } });
                            await route.fulfill({ response });
                        });
                        await editedPage.goto(`${homeUrl}/?env=${encodeURIComponent(environment.id)}${privateVisit.hash}`);
                        await editedPage.waitForFunction(titleEdited);
                        expect(await publishRecord.publish(2, afterReopen.value.draft, 'a', { ...publication, audience: 'everybody' }))
                            .toMatchObject({ kind: 'ok', value: { revision: 3 } });
                        const visitorAnswers = await answer();
                        expect(visitorAnswers.json()).toMatchObject({ versions: [{ key: target.key, value: {
                            kind: 'page', address: candidate.prepared.address,
                        } }] });
                        await editedPage.route('**/versions/answer', async route => {
                            const response = await route.fetch({ headers: { ...route.request().headers(), origin: visitOrigin } });
                            await route.fulfill({ response });
                        });
                        await editedPage.reload();
                        await editedPage.waitForFunction(editedInBlue);
                        for (const file of candidate.prepared.files) {
                            expect((await get(file.address)).rawPayload).toEqual(Buffer.from(decodeBase64(file.bytesBase64)));
                        }
                        expect(await record.turnOff(3)).toMatchObject({ kind: 'ok', value: { revision: 4 } });
                        expect((await answer()).json().versions.find((item: { key: string }) => item.key === target.key)?.value.kind).not.toBe('page');
                    } finally {
                        await editedPage.close();
                    }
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

            await db.account.update({ where: { id: owner.id }, data: { plan: HAPPIER_CLOUD_PLANS_CATALOG_V1.alwaysOnPlanId } });
            await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { telemetryEventsEnabled: true } });
            const comparisonKey = 'page-editor-comparison';
            const comparisonPage = (text: string) => {
                const page = preparePageEditorPage({ ...scope, versionId: 'b',
                    draft: { name: null, pageAddress: visitOrigin + '/', where: 'thisPage', versions: [{ id: 'b', entries: [{
                        id: 'heading', by: { kind: 'person' }, device: 'both', hidden: false, partKind: 'heading', partName: null,
                        payload: { kind: 'text', target: { kind: 'id', id: 'heading', matchCount: 1 }, text },
                    }] }] },
                });
                if (!page) throw new Error('Expected the comparison page');
                return page;
            };
            const oldPage = comparisonPage('Live B');
            const edited = comparisonPage('Edited B');
            const beforeServing = preparePageEditorServing({
                pages: [oldPage], versionId: 'b', domainId, current: null,
                audience: 'everybody', share: null, compareWithToday: false,
            });
            const published = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                environmentId: environment.id, key: comparisonKey, expectedRevision: null, ...beforeServing,
            });
            expect(published.statusCode, published.body).toBe(200);
            const whereComparison = { environmentId_key: { environmentId: environment.id, key: comparisonKey } };
            const readComparison = () => db.deploymentVersion.findUniqueOrThrow({ where: whereComparison });
            const askComparison = async (visitorId: string) => {
                const response = await app.inject({
                    method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                    headers: { origin: visitOrigin }, payload: { path: '/', consent: 'allowed', visitorId, pins: [] },
                });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().versions.find((item: { key: string }) => item.key === comparisonKey);
            };
            const visitors = Array.from({ length: 32 }, (_, index) => `comparison-visitor-${index}`);
            const beforeStart = await Promise.all(visitors.map(askComparison));
            expect(beforeStart).toEqual(visitors.map(() => expect.objectContaining({
                versionId: 'b', value: { kind: 'page', address: oldPage.prepared.address },
            })));
            const live = await readComparison();
            const history = () => db.deploymentVersionHistory.findMany({ where: { versionId: live.id }, orderBy: { revision: 'asc' } });
            const beforeHistory = await history();
            const oldFiles = await Promise.all(oldPage.prepared.files.map(async file => (await get(file.address)).rawPayload));
            const comparisonPublication = (expectedRevision: number | null, current: Parameters<typeof preparePageEditorServing>[0]['current']) => ({
                expectedRevision, ...preparePageEditorServing({
                    pages: [edited], versionId: 'b', domainId, current,
                    audience: 'share', share: 40, compareWithToday: true,
                }),
            });
            const revision = live.revision + 2;
            const enrollmentEndsAt = Date.now() + 60_000;
            const evidenceEndsAt = enrollmentEndsAt + 60_000;
            const shares = [{ versionId: 'today', percent: 75 }, { versionId: 'b', percent: 25 }];
            const versionOperands = shares.map(({ versionId, percent }) => ({ version: versionId, share: percent * 100, needed: 50 }));
            const comparison = {
                versions: versionOperands,
                goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000, step: { event: 'signed_up' } },
                furtherGoals: [], limits: [],
            } as const;
            const stageCountedContent = () => storeEncrypted(DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, {
                header: { ...encoded.header, title: 'Private comparison' },
                body: JSON.stringify({ title: 'Private comparison', sentence: null, choices: [], pages: edited.pageFiles,
                    testReading: { decision: 'manual', comparison, measures: { goal: { title: 'Sign-ups', kind: 'rate' } }, allocationRevision: revision } }),
            });
            const countedContent = await stageCountedContent();
            const counted = { kind: 'hosted', decision: 'manual', content: countedContent, comparison } as const;
            const startComparison = (key: string, expectedRevision: number, publication: ReturnType<typeof comparisonPublication>,
                plan?: object) =>
                action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                    environmentId: environment.id, key, expectedRevision, shares, publication,
                    newVisitorsUntilMs: plan ? enrollmentEndsAt : null, resultOnMs: plan ? evidenceEndsAt : null,
                    ...(plan ? { counted: plan } : {}),
                });
            const edit = comparisonPublication(live.revision, DeploymentVersionServingV1Schema.parse(live.serving));
            const wrongRevision = await startComparison(comparisonKey, live.revision + 2, edit, counted);
            expect(wrongRevision.json()).toMatchObject({ error: 'deployment_invalid' });
            // The plan is schema-valid, but Start must refuse it because the edited page is not the baseline.
            const refused = await startComparison(comparisonKey, live.revision + 1, edit, {
                ...counted, comparison: { ...comparison, versions: [...versionOperands].reverse() },
            });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toMatchObject({ error: 'deployment_invalid' });
            expect(await readComparison()).toEqual(live);
            expect(await history()).toEqual(beforeHistory);
            expect(await Promise.all(oldPage.prepared.files.map(async file => (await get(file.address)).rawPayload))).toEqual(oldFiles);
            expect((await get(edited.prepared.address)).statusCode).toBe(404);
            expect(await Promise.all(visitors.map(askComparison))).toEqual(beforeStart);

            const started = await startComparison(comparisonKey, live.revision + 1, edit, counted);
            expect(started.statusCode, started.body).toBe(200);
            const runningComparison = await readComparison();
            expect(runningComparison).toMatchObject({ revision, contentArtifactId: countedContent.artifactId,
                contentHeaderVersion: countedContent.headerVersion, contentBodyVersion: countedContent.bodyVersion,
                serving: { test: { round: 1, state: 'running', allocationRevision: revision, shares } } });
            const comparisonTest = DeploymentVersionServingV1Schema.parse(runningComparison.serving).test!;
            // The answer was lost and the same request comes again: it is told about the test it started.
            const startedHistory = await history();
            const repeated = await startComparison(comparisonKey, live.revision + 1, edit, { ...counted, content: await stageCountedContent() });
            expect.soft(repeated.statusCode, repeated.body).toBe(200);
            expect.soft(DeploymentVersionStartResultV1Schema.safeParse(repeated.json())).toMatchObject({
                success: true, data: DeploymentVersionStartResultV1Schema.parse(started.json()),
            });
            const otherGoal = await startComparison(comparisonKey, live.revision + 1, edit, {
                ...counted, content: await stageCountedContent(),
                comparison: { ...comparison, goal: { ...comparison.goal, step: { event: 'paid' } } },
            });
            expect(otherGoal.statusCode, otherGoal.body).toBe(409);
            expect(otherGoal.json()).toMatchObject({ error: 'deployment_conflict' });
            expect(await readComparison()).toEqual(runningComparison);
            expect(await history()).toEqual(startedHistory);
            expect(DeploymentVersionHostedCountedPlanV1Schema.parse(runningComparison.countedPlan)).toMatchObject({
                decision: 'manual',
                comparison: { ...comparison, testId: comparisonTest.id, round: 1, allocationRevision: revision,
                    state: 'running', enrollmentEndsAt, evidenceEndsAt },
            });
            expect((await history()).map(entry => entry.revision)).toEqual([...beforeHistory.map(entry => entry.revision), live.revision + 1, live.revision + 2]);
            const afterStart = await Promise.all(visitors.map(askComparison));
            expect(new Set(afterStart.map(answer => answer?.versionId))).toEqual(new Set(['today', 'b']));
            expect(afterStart.find(answer => answer?.versionId === 'b')).toMatchObject({
                value: { kind: 'page', address: edited.prepared.address },
            });
            for (const file of edited.prepared.files) {
                const delivered = await get(file.address);
                expect(delivered.statusCode, delivered.body).toBe(200);
                expect(delivered.rawPayload).toEqual(Buffer.from(decodeBase64(file.bytesBase64)));
            }

            // Somebody else published one revision meanwhile: their change is not put into a test.
            const elsewhere = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                environmentId: environment.id, key: 'published-meanwhile', expectedRevision: null, ...beforeServing,
            });
            expect(elsewhere.statusCode, elsewhere.body).toBe(200);
            const overtaken = await startComparison('published-meanwhile', 1, comparisonPublication(null, null));
            expect(overtaken.statusCode, overtaken.body).toBe(409);
            expect(await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
                environmentId: environment.id, key: 'published-meanwhile',
            } } })).toMatchObject({ revision: 1, serving: { test: null } });

            const first = await startComparison('first-comparison', 1, comparisonPublication(null, null));
            expect(first.statusCode, first.body).toBe(200);
            expect(await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
                environmentId: environment.id, key: 'first-comparison',
            } } })).toMatchObject({ revision: 2, serving: { test: { round: 1, state: 'running' } } });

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

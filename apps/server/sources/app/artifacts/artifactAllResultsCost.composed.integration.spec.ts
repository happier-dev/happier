import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import * as privacyKit from 'privacy-kit';
import { expect, it, vi } from 'vitest';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { deriveArtifactStoredKindV1, resolveArtifactDataKeyPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import * as clientConstruction from '@/storage/prismaClientConstruction';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createServedHomeAccountToken } from '../../../../ui/sources/dev/testkit/harness/actionHomesHttpHarness';
import { serveSessionActionHome } from '../../../../ui/sources/dev/testkit/harness/sessionActionHome';
import { installDisconnectedServerSocketBoundary } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async original =>
    (await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
const { createFrontDoorActionExecute } = await import('../../../../ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { sync } = await import('../../../../ui/sources/sync/syncEngine');
const { storage } = await import('../../../../ui/sources/sync/domains/state/storage');
const { selectArtifactInventoryRows } = await import('../../../../ui/sources/sync/store/domains/artifactInventoryIndex');
const { prepareWarmCacheStorage } = await import('../../../../ui/sources/sync/domains/state/warmCachePersistence');
const { Encryption } = await import('../../../../ui/sources/sync/encryption/encryption');
const { ArtifactEncryption } = await import('../../../../ui/sources/sync/encryption/artifactEncryption');
const { sealArtifactPrivateRevisionMetadata } = await import('../../../../ui/sources/sync/domains/artifacts/accountArtifactEnvelope');
const { sealArtifactHeader } = await import('../../../../ui/sources/sync/domains/artifacts/artifactSealedHeader');

type PageRead = { method: string; path: string; query: URLSearchParams; bytes: number; status: number;
    payload: string; sql: string[] };

it('reads All results with page-bounded HTTP and SQL work and without transferring Artifact bodies', async () => {
    if (process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID && !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
        await import('../../../../../packages/tests/scripts/dbContractDatabase.mjs');
    }
    const postgres = process.env.HAPPIER_DB_PROVIDER === 'postgres' && Boolean(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID);
    const listRead = new AsyncLocalStorage<PageRead[]>();
    let activeStatements: string[] | undefined;
    const record = (sql: string) => activeStatements?.push(sql);
    // The real SQLite read snapshot lazily creates its own client.
    const createClient = clientConstruction.createGeneratedPrismaClient;
    const observeSQLite = postgres ? undefined : vi.spyOn(clientConstruction, 'createGeneratedPrismaClient')
        .mockImplementation((provider, url, options) => createClient(provider, url, {
            ...options, onSqliteStatementAttempt: record,
        }));
    try {
        const harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'artifact-all-results-cost-',
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'none' },
            onPostgresStatement: statement => record(statement.query),
        });
        try {
            await prepareWarmCacheStorage();
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                for (const accountMode of ['plain', 'e2ee'] as const) {
                    // The App's own list also asks who accepted a version, so each kind of list is compared with its own first page.
                    const singlePageSql = new Map<string, number>();
                    const comparisons = new Map<number, { requests: number; sql: number; openings: number }>();
                    for (const [resultCount, unrelatedCount, includeProvenance, actionList] of
                        [[2, 0, false, true], [20, 0, false, true], [2, 0, true, true], [20, 0, true, true],
                            [2, 0, true, false], [200, 0, true, false], [200, 1000, true, false]] as const) {
                        const account = await db.account.create({ data: { encryptionMode: accountMode } });
                        const secret = randomBytes(32);
                        const encryption = accountMode === 'e2ee' ? await Encryption.create(secret) : null;
                        const projectKey = randomUUID();
                        const otherProject = randomUUID();
                        const kind = 'cost.result.v1';
                        const body = { body: 'Private document content that the list should never return.' };
                        const rows = await Promise.all(Array.from({ length: resultCount + unrelatedCount }, async (_, index) => {
                            const id = randomUUID();
                            const header = { kind, title: `Document ${index}` };
                            const details = {
                                projectKey: index < resultCount || index % 2 === 0 ? projectKey : otherProject,
                                ...(index < resultCount || index % 2 === 1 ? {
                                    returned: { v: 1 as const, at: 1_800_000_000_000 + index,
                                        by: { kind: 'session' as const, id: 'worker', sessionId: 'worker' },
                                        forSessionId: 'lead' },
                                } : {}),
                            };
                            let storedKey = ARTIFACT_PLAIN_DATA_KEY_MARKER;
                            let storedHeader: string;
                            let storedBody: string;
                            const dataKey = encryption ? ArtifactEncryption.generateDataEncryptionKey() : undefined;
                            if (encryption && dataKey) {
                                const codec = new ArtifactEncryption(dataKey);
                                storedKey = privacyKit.encodeBase64(await encryption.encryptEncryptionKey(dataKey, {
                                    suite: 'legacy', purpose: resolveArtifactDataKeyPurposeV1(kind),
                                }));
                                storedHeader = await sealArtifactHeader(codec, id, header, { ownerAccountId: account.id });
                                storedBody = await codec.encryptBody(body);
                            } else {
                                storedHeader = encodePlainArtifactStoredContent(header);
                                storedBody = encodePlainArtifactStoredContent(body);
                            }
                            const provenance = await sealArtifactPrivateRevisionMetadata({
                                mode: accountMode, artifactId: id, bodyVersion: 1, contentDataKey: dataKey, provenance: details,
                            });
                            // Unrelated rows are newer, so the real result IDs can be behind them.
                            return { id, accountId: account.id, kind: deriveArtifactStoredKindV1(header),
                                header: privacyKit.decodeBase64(storedHeader), body: privacyKit.decodeBase64(storedBody),
                                dataEncryptionKey: privacyKit.decodeBase64(storedKey), updatedAt: new Date(1_800_000_000_000 + index),
                                headerVersion: 1, bodyVersion: 1, provenance: provenance && privacyKit.decodeBase64(provenance) };
                        }));
                        await db.artifact.createMany({ data: rows });

                        const requests: PageRead[] = [];
                        const home = await serveSessionActionHome({
                            homes: [{ key: 'artifacts', serverUrl: `https://artifacts-${account.id}.test`,
                                accountId: account.id, currentAccount: true, accountMode,
                                ...(encryption ? { credentials: { token: createServedHomeAccountToken(account.id, true),
                                    secret: privacyKit.encodeBase64(secret) } } : {}) }],
                            route: async request => {
                                if (!request.path.startsWith('/v1/artifacts')) return undefined;
                                // The Home has independent encrypted-resource repairs at boot.
                                // Only the measured list acquisition uses this real Artifact route.
                                const capture = listRead.getStore();
                                if (!capture) return undefined;
                                const { method } = request;
                                if (method !== 'GET' && method !== 'POST') throw new Error(`Unexpected Artifact method: ${method}`);
                                // The Postgres driver can run outside the requesting async context.
                                // This fixture gives it only one database-backed request at a time.
                                if (activeStatements) throw new Error('Artifact requests overlapped');
                                const sql: string[] = [];
                                activeStatements = sql;
                                try {
                                    const response = await app.inject({
                                        method, url: request.url.pathname + request.url.search,
                                        headers: { ...Object.fromEntries(request.headers), 'x-test-user-id': request.accountId ?? '' },
                                        ...(request.body === undefined ? {} : { payload: request.body }),
                                    });
                                    capture.push({ method, path: request.path, query: request.url.searchParams,
                                        bytes: response.rawPayload.byteLength, status: response.statusCode, payload: response.body, sql });
                                    return new Response(response.body, {
                                        status: response.statusCode, headers: { 'Content-Type': 'application/json' },
                                    });
                                } finally {
                                    activeStatements = undefined;
                                }
                            },
                        });
                        try {
                            const scope = storage.getState().profileScope;
                            if (!scope) throw new Error('Artifact test has no active Account');
                            const list = `${actionList}:${includeProvenance}`;
                            const release = actionList ? undefined : sync.observeArtifactInventory(scope, 'browserListed', { includeProvenance });
                            const openedCiphertexts = vi.spyOn(ArtifactEncryption.prototype, 'decryptHeaderRaw');
                            const started = performance.now();
                            let openings: number;
                            let openedIds: string[];
                            let returnedIds: string[];
                            try {
                                if (actionList) {
                                    const execute = createFrontDoorActionExecute();
                                    const outcome = await listRead.run(requests, () => execute('artifact.list',
                                        includeProvenance ? { returned: { sessionIds: ['lead'] }, projectKey } : {},
                                        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                                            serverId: home.serverId, runtimeAccountId: account.id }));
                                    if (!outcome.ok) throw new Error(JSON.stringify(outcome));
                                    const { items } = ArtifactActionOutputSchemasV1['artifact.list'].parse(outcome.result);
                                    openedIds = items.map(item => item.artifactId);
                                    returnedIds = items.filter(item => item.returned !== undefined).map(item => item.artifactId);
                                    openings = openedCiphertexts.mock.calls.length;
                                    for (const item of items) {
                                        expect(item.filing).toEqual(includeProvenance ? { projectKey } : undefined);
                                        expect(item.header).not.toHaveProperty('returned');
                                        expect(item.header).not.toHaveProperty('projectKey');
                                    }
                                    if (!includeProvenance) {
                                        // Asking for the Project opens what the page already carried: the same requests and SQL.
                                        const list = async (input: object) => {
                                            const reads: PageRead[] = [], before = openedCiphertexts.mock.calls.length;
                                            const listed = await listRead.run(reads, () => execute('artifact.list', input,
                                                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                                                    serverId: home.serverId, runtimeAccountId: account.id }));
                                            if (!listed.ok) throw new Error(JSON.stringify(listed));
                                            return { cost: reads.map(read => ({ sql: read.sql.length, payload: read.payload.length })),
                                                opened: openedCiphertexts.mock.calls.length - before,
                                                filings: ArtifactActionOutputSchemasV1['artifact.list'].parse(listed.result).items.map(item => item.filing) };
                                        };
                                        // Both after the first list, which also read what this Account keeps warm.
                                        const unfiled = await list({}), filed = await list({ includeFiling: true });
                                        expect(unfiled.filings).toEqual(rows.map(() => undefined));
                                        expect(filed.filings).toEqual(rows.map(() => ({ projectKey })));
                                        expect(filed.cost).toEqual(unfiled.cost);
                                        expect(filed.opened).toBe(unfiled.opened + (accountMode === 'e2ee' ? resultCount : 0));
                                    }
                                } else {
                                    await listRead.run(requests, () => sync.fetchArtifactsList({ selection: 'browserListed' }));
                                    const state = storage.getState();
                                    expect(state.artifactBrowserLoaded).toBe(true);
                                    const opened = Object.values(selectArtifactInventoryRows(state, 'browserListed'))
                                        .filter(item => item.isDecrypted && item.rawHeader);
                                    openedIds = opened.map(item => item.id);
                                    returnedIds = opened.filter(item => item.provenance?.projectKey === projectKey && item.provenance.returned)
                                        .map(item => item.id);
                                    openings = openedCiphertexts.mock.calls.length;
                                }
                            } finally {
                                openedCiphertexts.mockRestore();
                                release?.();
                            }
                            const wallMs = performance.now() - started;

                            const pages = Math.ceil(rows.length / ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
                            const statements = requests.flatMap(request => request.sql);
                            console.info('ALL_RESULTS_COST', JSON.stringify({
                                db: postgres ? 'postgres' : 'sqlite', accountMode, resultCount, unrelatedCount, includeProvenance, actionList,
                                requests: requests.length, openings, sql: statements.length, sqlPerPage: requests.map(request => request.sql.length),
                                bytes: requests.reduce((sum, request) => sum + request.bytes, 0), wallMs: Number(wallMs.toFixed(1)),
                            }));
                            expect(new Set(openedIds)).toEqual(new Set(rows.map(row => row.id)));
                            expect(new Set(returnedIds)).toEqual(new Set(includeProvenance ? rows.slice(0, resultCount).map(row => row.id) : []));
                            expect.soft(requests.map(request => request.path + '?' + request.query)).toHaveLength(pages);
                            let nonSizeSql = 0;
                            const sizeChunk = portableQueryMaxChunkSize({ bindingsPerValue: 3 });
                            for (const request of requests) {
                                expect.soft([request.method, request.path, request.status, request.query.get('browserListed')])
                                    .toEqual(['GET', '/v1/artifacts', 200, 'true']);
                                expect.soft(request.query.has('includeBody')).toBe(false);
                                expect.soft(request.payload).not.toMatch(/"body"\s*:/);
                                const sizeQueries = request.sql.filter(query => /\bAS\s+"storedSizeBytes"/i.test(query));
                                expect.soft(sizeQueries.length).toBeLessThanOrEqual(Math.ceil(ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 / sizeChunk));
                                nonSizeSql += request.sql.length - sizeQueries.length;
                            }
                            expect.soft(statements.length).toBeGreaterThan(0);
                            for (const statement of statements) {
                                // The browser projects stored byte lengths. The SQL must never return body content.
                                expect.soft(statement.replace(/\b(?:octet_length|length)\s*\([^)]*\)/gi, ''))
                                    .not.toMatch(/["`]body["`]/i);
                            }
                            if (resultCount === 2) singlePageSql.set(list, nonSizeSql);
                            else expect.soft(nonSizeSql).toBeLessThanOrEqual(singlePageSql.get(list)! * pages);
                            if (actionList) {
                                const counts = { requests: requests.length, sql: statements.length, openings };
                                if (!includeProvenance) comparisons.set(resultCount, counts);
                                else {
                                    const unfiltered = comparisons.get(resultCount)!;
                                    expect(counts.requests).toBe(unfiltered.requests);
                                    expect(counts.sql).toBeLessThanOrEqual(unfiltered.sql);
                                    expect(counts.openings).toBe(unfiltered.openings + (accountMode === 'e2ee' ? resultCount : 0));
                                }
                            }
                        } finally {
                            await home.dispose();
                        }
                    }
                }
            });
        } finally {
            await harness.close();
        }
    } finally {
        observeSQLite?.mockRestore();
    }
}, 180_000);

it('measures a cold Built pair through the App action, Home routes and SQLite', async () => {
    const { createPluginSurfaceDesignBuildsService } = await import('../../../../ui/sources/components/plugins/surfaces/pluginSurfaceDesignBuildsService');
    const { designBuildActions } = await import('../../../../../packages/plugins/design/src/actions/designBuildActions');
    const { DESIGN_ACTION_IDS } = await import('@happier-dev/plugins-design/action-ids');
    const { loadDesignBuildPairModel } = await import('@happier-dev/plugins-design/build-result');
    const { designBuiltPairPicture } = await import('@happier-dev/plugins-design/build-pair');
    const { designBuiltActions, createDesignBuiltSource } = await import('../../../../../packages/plugins/design/src/ui/built/designBuiltSource');
    const { createPricingWork } = await import('../../../../../packages/plugins/design/src/testkit/pricingWork');
    const { iterateBinaryUploadFrameV1, ARTIFACT_UPLOAD_CONTENT_TYPE_V1 } = await import('@happier-dev/transfers');
    const { createArtifact } = await import('@/app/artifacts/artifactWriteService');
    let activeStatements: string[] | undefined;
    const record = (sql: string) => activeStatements?.push(sql);
    const createClient = clientConstruction.createGeneratedPrismaClient;
    const spy = vi.spyOn(clientConstruction, 'createGeneratedPrismaClient').mockImplementation((provider, url, options) =>
        createClient(provider, url, { ...options, onSqliteStatementAttempt: record }));
    const harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'built-pair-cost-', initEncrypt: true, initAuth: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SQL_TELEMETRY: '1' },
        onSqliteStatementAttempt: record,
    });
    try {
        await prepareWarmCacheStorage();
        const { enableMonitoring } = await import('@/app/api/utils/enableMonitoring');
        await withAuthenticatedTestApp(app => { enableMonitoring(app); artifactsRoutes(app); }, async app => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            const artifactId = randomUUID();
            const base = `/v1/artifacts/${artifactId}`;
            let observation: Array<{ route: string; bytes: number; sql: number; status: number; ms: number }> | undefined;
            const home = await serveSessionActionHome({
                homes: [{ key: 'built', currentAccount: true, accountId: account.id, serverUrl: 'https://built-cost.test' }],
                route: async request => {
                    const { method, path } = request;
                    const artifactRoute = path.startsWith(base) && (method === 'GET' || method === 'DELETE');
                    if (!artifactRoute && !(method === 'POST' && path === '/v1/artifacts/read')) return undefined;
                    const reads = observation;
                    const start = performance.now();
                    const reply = await app.inject({
                        method,
                        ...(method === 'POST' ? { payload: request.body } : {}),
                        url: request.url.pathname + request.url.search,
                        headers: { ...Object.fromEntries(request.headers), 'x-test-user-id': request.accountId ?? '' },
                    });
                    const sql = Number(String(reply.headers['x-happier-sql-stats'] ?? '').match(/sql=(\d+)/)?.[1] ?? 0);
                    reads?.push({ route: (path.startsWith(base) ? path.slice(base.length) : path) + request.url.search,
                        bytes: reply.rawPayload.byteLength, status: reply.statusCode, sql, ms: performance.now() - start });
                    return new Response(reply.rawPayload, { status: reply.statusCode, headers: { 'Content-Type': 'application/json' } });
                },
            });
            try {
                const designArtifactRef = { kind: 'artifact' as const, serverId: home.serverId, artifactId };
                const stored = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
                expect(await createArtifact({
                    artifactId, actorUserId: account.id,
                    header: stored({ kind: 'design_work.v1', title: 'Cost fixture' }),
                    body: stored({ body: 'Design' }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                })).toMatchObject({ ok: true });
                const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
                const captureBytes = Buffer.concat([bytes, Buffer.from('phone capture')]);
                const pictureRef = (content: Buffer) => ({ blobId: randomUUID(), width: 1, height: 1, mime: 'image/png',
                    sizeBytes: content.length, sha256: createHash('sha256').update(content).digest('hex') });
                const reference = pictureRef(bytes);
                const built = pictureRef(captureBytes);
                const work = createPricingWork();
                const manifest = { v: 1, design: designArtifactRef, author: { kind: 'person', accountId: account.id },
                    selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } }, views: [{
                        id: 'phone', frameId: Object.keys(work.frames)[0]!, viewportId: 'narrow', modeId: 'light', reference, built,
                    }] };
                type BuildView = Omit<(typeof manifest.views)[number], 'reference'> & { reference?: typeof reference };
                const saveBuild = async (number: number, views: readonly BuildView[], uploads: readonly (readonly [string, Buffer])[],
                    retained: readonly string[] = []) => {
                    const chunks = [];
                    for await (const chunk of iterateBinaryUploadFrameV1({
                        requestId: randomUUID(), manifest: { t: 'plain', v: { ...manifest, views } },
                        blobs: [...uploads.map(([blobId, content]) => ({ blobId, upload: { t: 'plain', storedSizeBytes: content.length } })),
                            ...retained.map(blobId => ({ blobId }))],
                    }, uploads.map(([, content]) => ({ bytes: content, storedSizeBytes: content.length })))) chunks.push(chunk);
                    const saved = await app.inject({ method: 'POST', url: `${base}/design-builds`, payload: Buffer.concat(chunks),
                        headers: { 'x-test-user-id': account.id, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 } });
                    expect(saved.statusCode, saved.body).toBe(200);
                    expect(saved.json()).toEqual({ number });
                };
                await saveBuild(1, manifest.views, [[reference.blobId, bytes], [built.blobId, captureBytes]]);
                const signal = new AbortController().signal;
                const service = createPluginSurfaceDesignBuildsService({ serverId: home.serverId, accountId: account.id }, signal);
                const context = { services: { designBuilds: service }, signal } as import('@happier-dev/plugin-sdk/actions').PluginAccountActionContext;
                const action = designBuildActions[DESIGN_ACTION_IDS.builtRead];
                const actions = designBuiltActions((id, input) => {
                    if (id !== DESIGN_ACTION_IDS.builtRead) throw Error(id);
                    return Promise.resolve(action.run(input, context));
                }, designArtifactRef, { mayDelete: false, mayAnswer: false,
                    readList: () => Promise.resolve({ builds: [{ number: 1, createdAt: 1, bytes: 1 }] }),
                });
                const page = createDesignBuiltSource({ actions, work: () => work, signal, onChange: () => {} });
                await page.refresh();
                for (const surface of ['page', 'card'] as const) {
                    const openPair = async () => {
                        if (surface === 'page') {
                            const controls = page.controls()!;
                            const opened = await controls.open(1, signal);
                            const pair = opened.pairs[0]!;
                            return Promise.all((['design', 'built'] as const).map(side => controls.picture(1, pair.id,
                                side, signal)));
                        }
                        const model = await loadDesignBuildPairModel({ designArtifactRef, number: 1 }, {
                            readBuild: input => Promise.resolve(action.run(input, context)), canOpenDesign: async () => true,
                        });
                        expect(model.kind).toBe('ready');
                        if (model.kind !== 'ready' || !model.build) throw Error('Card unavailable');
                        const pair = designBuiltPairPicture(model.build)!;
                        return Promise.all((['reference', 'built'] as const).map(kind => action.run({
                            designArtifactRef, number: 1, picture: { viewId: pair.viewId, kind },
                        }, context)));
                    };
                    const samples = [];
                    for (let i = 0; i < 7; i++) {
                        const requests: NonNullable<typeof observation> = [];
                        observation = requests;
                        const statements: string[] = [];
                        activeStatements = statements;
                        const start = performance.now();
                        const pictures = await openPair();
                        expect(pictures).toHaveLength(2);
                        for (const [index, content] of [bytes, captureBytes].entries()) {
                            const data = content.toString('base64');
                            if (surface === 'page') expect(pictures[index]).toBe(`data:image/png;base64,${data}`);
                            else expect(pictures[index]).toMatchObject({ picture: { data, mime: 'image/png' } });
                        }
                        const wallMs = performance.now() - start;
                        observation = undefined;
                        activeStatements = undefined;
                        expect.soft(requests).toHaveLength(7);
                        expect.soft(requests.filter(({ route }) => route === '')).toHaveLength(2);
                        expect.soft(requests.reduce((sum, item) => sum + item.sql, 0)).toBe(statements.length);
                        expect.soft(statements.filter(sql => /ArtifactDesignBuild/.test(sql)
                            && /SELECT/i.test(sql) && /manifest/i.test(sql))).toHaveLength(surface === 'page' ? 5 : 3);
                        expect.soft(requests.filter(({ route }) => route === '/design-builds/1')).toHaveLength(surface === 'page' ? 2 : 3);
                        expect.soft(requests.filter(({ route }) => route === '/design-builds/1?includeDecisions=withLaterBuilds'))
                            .toHaveLength(surface === 'page' ? 1 : 0);
                        expect.soft(requests.filter(({ route }) => route.startsWith('/blobs/'))).toHaveLength(2);
                        expect.soft(requests.every(({ status }) => status === 200)).toBe(true);
                        samples.push(Number(wallMs.toFixed(2)));
                        if (i === 0) console.info('BUILT_PAIR_COST', JSON.stringify({
                            surface, requests: requests.length, sql: requests.reduce((sum, item) => sum + item.sql, 0), observedSql: statements.length,
                            bytes: requests.reduce((sum, item) => sum + item.bytes, 0), wallMs: Number(wallMs.toFixed(2)),
                            reads: requests.map(({ route, bytes, sql, status, ms }) => [route, status, bytes, sql, Number(ms.toFixed(2))]),
                        }));
                    }
                    console.info('BUILT_PAIR_TIMES', JSON.stringify({ surface, samples }));
                }

                const desktopReferenceBytes = Buffer.concat([bytes, Buffer.from('desktop reference')]);
                const desktopBuiltBytes = Buffer.concat([bytes, Buffer.from('desktop capture')]);
                const unrelatedBytes = Buffer.concat([bytes, Buffer.from('unrelated view')]);
                const desktopReference = pictureRef(desktopReferenceBytes);
                const desktopBuilt = pictureRef(desktopBuiltBytes);
                const unrelated = pictureRef(unrelatedBytes);
                const { frameId, modeId } = manifest.views[0]!;
                const view = (id: string, picture: typeof built, designPicture?: typeof reference) => ({
                    id, frameId, viewportId: id, modeId, built: picture, ...(designPicture ? { reference: designPicture } : {}),
                });
                await saveBuild(2, [view('desktop', desktopBuilt, desktopReference), view('unrelated', unrelated), view('retained', built)], [
                    [desktopReference.blobId, desktopReferenceBytes], [desktopBuilt.blobId, desktopBuiltBytes], [unrelated.blobId, unrelatedBytes],
                ], [built.blobId]);
                const legacyReference = ({ blobId, sha256, sizeBytes, mime }: typeof built) => ({ blobId, sha256, sizeBytes, mime });
                const read = async (number: number, viewId: string, kind: 'reference' | 'built', reference?: typeof built) =>
                    action.run({ designArtifactRef, number, picture: { viewId, kind, ...(reference ? { reference: legacyReference(reference) } : {}) } }, context);
                const picture = (content: Buffer) => ({ picture: { data: content.toString('base64'), mime: 'image/png' } });
                await expect(read(2, 'desktop', 'reference')).resolves.toMatchObject(picture(desktopReferenceBytes));
                await expect(read(2, 'desktop', 'built')).resolves.toMatchObject(picture(desktopBuiltBytes));
                await expect.soft(read(1, 'phone', 'built', unrelated)).resolves.toMatchObject(picture(captureBytes));
                await expect.soft(read(1, 'desktop', 'built', unrelated)).rejects.toMatchObject({ code: 'artifact_design_build_picture_not_found' });
                await expect.soft(read(2, 'unrelated', 'reference', unrelated)).rejects.toMatchObject({ code: 'artifact_design_build_picture_not_found' });
                await expect(service.delete(designArtifactRef, 1)).resolves.toEqual({ number: 1 });
                await expect.soft(read(1, 'phone', 'built', built)).rejects.toMatchObject({ code: 'artifact_design_build_deleted' });
                await expect(read(2, 'unrelated', 'built')).resolves.toMatchObject(picture(unrelatedBytes));
                await expect(read(2, 'retained', 'built')).resolves.toMatchObject(picture(captureBytes));

                const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
                await home.switchAccount('built', stranger.id);
                const strangerService = createPluginSurfaceDesignBuildsService({ serverId: home.serverId, accountId: stranger.id }, signal);
                await expect(Promise.resolve().then(() => action.run({ designArtifactRef, number: 2,
                    picture: { viewId: 'desktop', kind: 'built', reference: legacyReference(unrelated) } },
                { ...context, services: { ...context.services, designBuilds: strangerService } })))
                    .rejects.toMatchObject({ code: 'artifact_not_found' });
            } finally { await home.dispose(); }
        });
    } finally { await harness.close(); spy.mockRestore(); }
}, 180_000);

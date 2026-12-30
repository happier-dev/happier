import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import * as privacyKit from 'privacy-kit';
import { expect, it, vi } from 'vitest';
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
const { sync } = await import('../../../../ui/sources/sync/syncEngine');
const { storage } = await import('../../../../ui/sources/sync/domains/state/storage');
const { selectArtifactInventoryRows } = await import('../../../../ui/sources/sync/store/domains/artifactInventoryIndex');
const { prepareWarmCacheStorage } = await import('../../../../ui/sources/sync/domains/state/warmCachePersistence');
const { Encryption } = await import('../../../../ui/sources/sync/encryption/encryption');
const { ArtifactEncryption } = await import('../../../../ui/sources/sync/encryption/artifactEncryption');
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
                    let singlePageSql = 0;
                    for (const [resultCount, unrelatedCount] of [[2, 0], [200, 0], [200, 1000]] as const) {
                        const account = await db.account.create({ data: { encryptionMode: accountMode } });
                        const secret = randomBytes(32);
                        const encryption = accountMode === 'e2ee' ? await Encryption.create(secret) : null;
                        const projectKey = 'all-results-project';
                        const kind = 'cost.result.v1';
                        const body = { body: 'Private document content that the list should never return.' };
                        const rows = await Promise.all(Array.from({ length: resultCount + unrelatedCount }, async (_, index) => {
                            const id = randomUUID();
                            const header = {
                                kind, title: `Document ${index}`,
                                projectKey: index < resultCount || index % 2 === 0 ? projectKey : 'another-project',
                                ...(index < resultCount || index % 2 === 1 ? {
                                    returned: { v: 1, at: 1_800_000_000_000 + index,
                                        by: { kind: 'session', id: 'worker', sessionId: 'worker' },
                                        forSessionId: 'lead', summary: 'Returned document' },
                                } : {}),
                            };
                            let storedKey = ARTIFACT_PLAIN_DATA_KEY_MARKER;
                            let storedHeader: string;
                            let storedBody: string;
                            if (encryption) {
                                const dataKey = ArtifactEncryption.generateDataEncryptionKey();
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
                            // Unrelated rows are newer, so the real result IDs can be behind them.
                            return { id, accountId: account.id, kind: deriveArtifactStoredKindV1(header),
                                header: privacyKit.decodeBase64(storedHeader), body: privacyKit.decodeBase64(storedBody),
                                dataEncryptionKey: privacyKit.decodeBase64(storedKey), updatedAt: new Date(1_800_000_000_000 + index),
                                headerVersion: 1, bodyVersion: 1 };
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
                            const started = performance.now();
                            await listRead.run(requests, () => sync.fetchArtifactsList({ selection: 'browserListed' }));
                            const state = storage.getState();
                            const opened = Object.values(selectArtifactInventoryRows(state, 'browserListed'))
                                .filter(item => item.isDecrypted && item.rawHeader);
                            const results = opened.filter(item => item.rawHeader?.projectKey === projectKey && item.rawHeader.returned);
                            const wallMs = performance.now() - started;

                            const pages = Math.ceil(rows.length / ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
                            const statements = requests.flatMap(request => request.sql);
                            console.info('ALL_RESULTS_COST', JSON.stringify({
                                db: postgres ? 'postgres' : 'sqlite', accountMode, resultCount, unrelatedCount,
                                requests: requests.length, sql: statements.length, sqlPerPage: requests.map(request => request.sql.length),
                                bytes: requests.reduce((sum, request) => sum + request.bytes, 0), wallMs: Number(wallMs.toFixed(1)),
                            }));
                            expect(state.artifactBrowserLoaded).toBe(true);
                            expect(new Set(opened.map(item => item.id))).toEqual(new Set(rows.map(row => row.id)));
                            expect(new Set(results.map(item => item.id))).toEqual(new Set(rows.slice(0, resultCount).map(row => row.id)));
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
                            if (resultCount === 2) singlePageSql = nonSizeSql;
                            else expect.soft(nonSizeSql).toBeLessThanOrEqual(singlePageSql * pages);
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

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactRevisionTrimResultV1Schema, ArtifactStorageUsageV1Schema, STORAGE_INVENTORY_PAGE_ACCEPT_V1, StorageInventoryContinuationV1Schema,
    StorageInventoryV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { checkArtifactBlobUploadBudgetInSnapshot, readStorageInventoryInTx } from './artifactStorageService';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { publicProfilePictureAppliedReuseKey } from '@/storage/privateFiles/accountPrivateFileCustody';
import { initFilesLocalFromEnv, loadFiles, readPrivateFile, writePrivateFile } from '@/storage/blob/files';
import * as privateFiles from '@/storage/blob/files';

describe('Account storage and admitted Artifact page', () => {
    it('measures only the authenticated Account while including admitted shared rows in the page', async () => {
        const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        const mysqlUrl = process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
        const testDatabaseUrl = postgresUrl ?? mysqlUrl;
        if (testDatabaseUrl && process.env.DATABASE_URL !== testDatabaseUrl) {
            throw new Error('The inventory contract requires a disposable provider test database');
        }
        const harness = testDatabaseUrl ? { close: shutdownDbClient } : await createLightSqliteHarness({
            tempDirPrefix: 'artifact-storage-inventory-', initAuth: false, initFiles: true,
        });
        const filesDir = testDatabaseUrl ? await mkdtemp(join(tmpdir(), 'artifact-storage-inventory-pg-')) : undefined;
        if (postgresUrl) initDbPostgres();
        else if (mysqlUrl) await initDbMysql();
        vi.stubEnv('HANDY_MASTER_SECRET', 'test-storage-inventory-secret');
        vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', undefined);
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        try {
            if (filesDir) {
                vi.stubEnv('HAPPIER_SERVER_LIGHT_DATA_DIR', filesDir);
                initFilesLocalFromEnv(process.env);
                await loadFiles();
            }
            artifactsRoutes(app);
            await auth.init();
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
            const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${token}` };
            const encoded = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
            const makeArtifact = (accountId: string, title: string, bodyVersion = 2) => db.artifact.create({ data: {
                id: randomUUID(), accountId, header: encoded({ title }), body: encoded({ body: title }),
                headerVersion: 1, bodyVersion, dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            } });
            const own = await makeArtifact(owner.id, 'Own');
            const currentBlob = await db.artifactBlob.create({ data: { id: randomUUID(), artifactId: own.id, storedSizeBytes: 13n,
                storageKey: `artifacts/${own.id}/${randomUUID()}`, encryptionMode: 'plain' } });
            const historicalBlob = await db.artifactBlob.create({ data: { id: randomUUID(), artifactId: own.id, storedSizeBytes: 17n,
                storageKey: `artifacts/${own.id}/${randomUUID()}`, encryptionMode: 'plain' } });
            const currentBytes = new Uint8Array(13).fill(1);
            await writePrivateFile(currentBlob.storageKey, currentBytes);
            await writePrivateFile(historicalBlob.storageKey, Buffer.alloc(17, 2));
            const revision = await db.artifactRevision.create({ data: { artifactId: own.id, bodyVersion: 1,
                body: encoded({ body: 'Earlier' }), blobId: historicalBlob.id } });
            await db.artifact.update({ where: { id: own.id }, data: { currentBlobId: currentBlob.id } });
            const plugin = await makeArtifact(owner.id, 'Plugin package');
            await db.accountPluginRelease.create({ data: { accountId: owner.id, pluginId: 'test.inventory', version: '1.0.0',
                archiveDigestSha256: '0'.repeat(64), normalizedManifest: {}, collectionContracts: [], uiSlots: [],
                packageAssetArtifactId: plugin.id } });
            await db.pluginCollectionUsage.createMany({ data: [owner.id, foreign.id].map(accountId => ({
                accountId, pluginId: 'test.inventory', collectionId: 'fixtures', encodedBytes: 23n, rows: 1n,
            })) });
            await db.accountPetPackage.createMany({ data: [
                { accountId: owner.id, sizeBytes: 29, deletedAt: null },
                { accountId: owner.id, sizeBytes: 31, deletedAt: new Date() },
                { accountId: foreign.id, sizeBytes: 37, deletedAt: null },
            ].map(row => ({ ...row, id: randomUUID(), packageFormat: 'fixture', manifest: {}, digest: randomUUID(), origin: {} })) });
            const discussionIds = [];
            for (const [accountId, bytes] of [[owner.id, 41n], [foreign.id, 43n]] as const) {
                const discussion = await db.discussion.create({ data: { ownerAccountId: accountId, encryptionMode: 'plain',
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    creationLocalId: randomUUID(), creationEqualityEvidenceV1: {},
                    titleContent: {}, lastMessageAt: new Date() } });
                discussionIds.push(discussion.id);
                const message = await db.discussionMessage.create({ data: { discussionId: discussion.id, localId: randomUUID(),
                    requestEqualityEvidenceV1: {}, seq: 1, authorAccountId: foreign.id, content: {} } });
                const blobId = randomUUID();
                await db.discussionAttachment.create({ data: { blobId, messageId: message.id, storageKey: blobId,
                    encryptionMode: 'plain', storedSizeBytes: bytes } });
            }
            const shared = await makeArtifact(foreign.id, 'Shared');
            const hidden = await makeArtifact(foreign.id, 'Hidden');
            await db.artifactGrant.create({ data: { artifactId: shared.id, principalKind: 'account', accountId: owner.id,
                accessLevel: 'view', createdByAccountId: foreign.id } });
            const inventoryPath = '/v1/artifacts/storage/usage?inventory=true';
            expect((await app.inject({ url: inventoryPath })).statusCode).toBe(401);
            const artifactItems = await app.inject({ url: `${inventoryPath}&paged=true&kinds=artifacts,artifactOldVersions,pluginArtifacts`, headers });
            expect(artifactItems.statusCode, artifactItems.body).toBe(200);
            expect(artifactItems.json().page.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: own.id, kind: 'artifacts', viewerMayTrim: true }),
                expect.objectContaining({ id: own.id, kind: 'artifactOldVersions', viewerMayTrim: true }),
                expect.objectContaining({ id: plugin.id, kind: 'pluginArtifacts', viewerMayTrim: false }),
            ]));
            expect(artifactItems.json().page.items).toHaveLength(3);
            await db.uploadedFile.create({ data: { accountId: foreign.id, path: 'foreign-profile',
                reuseKey: publicProfilePictureAppliedReuseKey } });
            await db.uploadedFile.create({ data: { accountId: owner.id, path: 'own-artifact-custody',
                reuseKey: 'artifact-blob-rejected-v1:unrelated' } });
            const historyBytes = revision.body.byteLength + 17;
            const artifacts = own.header.byteLength + own.body.byteLength + historyBytes + 13;
            const pluginArtifacts = plugin.header.byteLength + plugin.body.byteLength;
            const breakdown = { artifacts, pluginArtifacts, discussionAttachments: 41, accountPets: 29, pluginCollections: 23 };
            const totalBytes = Object.values(breakdown).reduce((total, bytes) => total + bytes, 0);
            const biggest = await app.inject({
                url: `${inventoryPath}&paged=true&kinds=artifacts,artifactOldVersions,discussionAttachments&sort=size_desc`,
                headers,
            });
            expect(biggest.statusCode, biggest.body).toBe(200);
            expect(biggest.json().page.items.map(({ kind, storedSizeBytes }: { kind: string; storedSizeBytes: number }) =>
                ({ kind, storedSizeBytes }))).toEqual([
                { kind: 'artifacts', storedSizeBytes: artifacts - historyBytes },
                { kind: 'discussionAttachments', storedSizeBytes: 41 },
                { kind: 'artifactOldVersions', storedSizeBytes: historyBytes },
            ].sort((left, right) => right.storedSizeBytes - left.storedSizeBytes));
            const biggestItems = StorageInventoryV1Schema.parse(biggest.json()).page?.items;
            expect(biggestItems?.find(item => item.kind === 'artifactOldVersions')?.trimPreviewBytes).toBe(historyBytes);
            expect(biggestItems?.filter(item => item.trimPreviewBytes !== undefined).map(item => item.kind))
                .toEqual(['artifactOldVersions']);
            const cursor = Buffer.from(JSON.stringify([Number.MAX_SAFE_INTEGER, 'artifacts', '', ''])).toString('base64url');
            const continuationUrl = `${inventoryPath}&paged=true&kinds=artifacts&cursor=${cursor}`;
            let continuationQueries = 0;
            const stopContinuation = observePrismaRequests(db, { before: ({ action }) => {
                if (action === 'queryRaw') continuationQueries += 1;
            } });
            const continuation = await app.inject({ url: continuationUrl, headers: {
                ...headers, accept: 'application/vnd.happier.storage-inventory-page+json',
            } }).finally(stopContinuation);
            expect(continuation.statusCode, continuation.body).toBe(200);
            expect(continuationQueries).toBe(1);
            expect(continuation.json()).toEqual({ page: { items: [
                expect.objectContaining({ id: own.id, kind: 'artifacts' }),
            ] } });
            expect((await app.inject({ url: continuationUrl, headers })).json()).toMatchObject({ totalBytes });
            expect((await app.inject({ url: `${inventoryPath}&paged=true&cursor=invalid`, headers: {
                ...headers, accept: 'application/vnd.happier.storage-inventory-page+json',
            } })).statusCode).toBe(400);
            const inventoryResults: unknown[] = [];
            const stop = observePrismaRequests(db, { after: ({ action }, result) => {
                if (action === 'queryRaw' && Array.isArray(result) && result.some(row => row && Object.hasOwn(row, 'kind'))) {
                    inventoryResults.push(result);
                }
            } });
            const usage = await app.inject({ url: inventoryPath, headers }).finally(stop);
            expect(usage.statusCode).toBe(200);
            expect(usage.json()).toEqual({ totalBytes, byKind: breakdown, artifactLimitBytes: null,
                unmeasuredKinds: [] });
            expect(inventoryResults).toEqual([expect.arrayContaining(Object.keys(breakdown).map(kind => expect.objectContaining({ kind })))]);
            let summaryOnlyQueries = 0;
            const stopSummaryOnly = observePrismaRequests(db, { after: ({ action }, result) => {
                if (action === 'queryRaw' && Array.isArray(result) && result.some(row => row && Object.hasOwn(row, 'measuredBytes'))) {
                    summaryOnlyQueries += 1;
                }
            } });
            const summaryOnly = await app.inject({ url: `${inventoryPath}&paged=true&kinds=`, headers }).finally(stopSummaryOnly);
            expect(summaryOnly.statusCode, summaryOnly.body).toBe(200);
            const parsedSummary = StorageInventoryV1Schema.parse(summaryOnly.json());
            expect(parsedSummary).toMatchObject({ totalBytes, byKind: breakdown, page: { items: [] } });
            expect(parsedSummary.page?.nextCursor).toBeUndefined();
            expect(summaryOnlyQueries).toBe(1);
            vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1000');
            const quota = await app.inject({ url: '/v1/artifacts/storage/usage', headers });
            expect(quota.statusCode, quota.body).toBe(200);
            expect(quota.json()).toMatchObject({ usedBytes: artifacts, limitBytes: 1000 });
            let artifactRevisionReads = 0;
            const stopQuotaInventory = observePrismaRequests(db, { before: ({ action, rawSql }) => {
                if (action === 'queryRaw') {
                    // Count the byte aggregation, excluding the correlated blob-history lookup.
                    artifactRevisionReads += [...(rawSql ?? '').matchAll(/\bFROM ["`]ArtifactRevision["`] r INNER JOIN/gi)].length;
                }
            } });
            const quotaInventory = await app.inject({ url: `${inventoryPath}&paged=true&kinds=`, headers }).finally(stopQuotaInventory);
            expect(quotaInventory.statusCode, quotaInventory.body).toBe(200);
            expect(StorageInventoryV1Schema.parse(quotaInventory.json())).toMatchObject({
                totalBytes, byKind: breakdown, artifactLimitBytes: 1000, artifactBilledBytes: artifacts, page: { items: [] },
            });
            expect(artifactRevisionReads).toBe(1);
            await db.uploadedFile.create({ data: { accountId: owner.id, path: 'own-profile',
                reuseKey: publicProfilePictureAppliedReuseKey } });
            const logo = { path: 'public/teams/test/logo.png', width: 10, height: 10, thumbhash: 'test' };
            const team = await db.team.create({ data: { name: 'Owned Team', logo,
                memberships: { create: { accountId: owner.id, role: 'owner' } } } });
            await db.team.create({ data: { name: 'Foreign Team', logo, memberships: { create: [
                { accountId: foreign.id, role: 'owner' }, { accountId: owner.id, role: 'member' },
            ] } } });
            expect((await app.inject({ url: inventoryPath, headers })).json())
                .toMatchObject({ totalBytes, byKind: breakdown, artifactLimitBytes: 1000,
                    unmeasuredKinds: ['profilePictures', 'teamLogos'] });
            await db.uploadedFile.create({ data: { accountId: owner.id, path: `public/users/${owner.id}/avatars/avatar.png`,
                reuseKey: 'image-url:https://example.invalid/avatar' } });
            await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: owner.id } },
                data: { role: 'member' } });
            expect((await app.inject({ url: inventoryPath, headers })).json())
                .toMatchObject({ unmeasuredKinds: ['profilePictures', 'avatars'] });
            const inventoryStatements: string[] = [];
            const stopInventory = observePrismaRequests(db, { before: ({ action, args }) => {
                if (action === 'queryRaw' && args && typeof args === 'object' && 'query' in args
                    && typeof args.query === 'string' && /\bWITH\s+artifactUsage\s+AS/i.test(args.query)) {
                    inventoryStatements.push(args.query);
                }
            } });
            const allKinds = await inReadSnapshot(tx => readStorageInventoryInTx(tx, owner.id, {})).finally(stopInventory);
            expect.soft(inventoryStatements.length).toBe(1);
            expect.soft(inventoryStatements.flatMap(query => [...query.matchAll(/\bFROM ["`]UploadedFile["`]/gi)]).length)
                .toBe(1);
            const { page } = allKinds;
            const tablesPerStatement: string[][] = [];
            const stopItems = observePrismaRequests(db, { before: ({ action, args }) => {
                if (action !== 'queryRaw' || !args || typeof args !== 'object' || !('query' in args)
                    || typeof args.query !== 'string') return;
                tablesPerStatement.push([...new Set(Array.from(
                    args.query.matchAll(/\b(?:FROM|JOIN) ["`](\w+)["`]/gi), match => match[1]!,
                ))]);
            } });
            try {
                const pets = await inReadSnapshot(tx => readStorageInventoryInTx(tx, owner.id, { kinds: ['accountPets'], cursor }, true));
                expect(pets).toEqual({ page: { items: page?.items.filter(item => item.kind === 'accountPets') } });
                expect(pets.page?.items).toMatchObject([{ kind: 'accountPets', storedSizeBytes: 29 }]);
                const first = await inReadSnapshot(tx => readStorageInventoryInTx(tx, owner.id, { kinds: ['accountPets'] }, true));
                expect(first).toEqual(pets);
                expect(tablesPerStatement).toEqual([['AccountPetPackage'], ['AccountPetPackage']]);
            } finally { stopItems(); }
            const crossed = await app.inject({ url: `${inventoryPath}&accountId=${foreign.id}`, headers });
            expect(crossed.statusCode).toBe(400);
            const pagedPath = `${inventoryPath}&paged=true&kinds=accountPets`;
            const databasePages: number[] = [];
            const databaseSummaries: number[] = [];
            const stopPages = observePrismaRequests(db, { after: ({ action }, result) => {
                if (action !== 'queryRaw' || !Array.isArray(result)) return;
                const pageRows = result.filter(row => row?.itemId != null);
                const summaryRows = result.filter(row => row?.rowType === 'summary');
                if (pageRows.length) databasePages.push(pageRows.length);
                if (summaryRows.length) databaseSummaries.push(summaryRows.length);
            } });
            try {
                const small = await app.inject({ url: pagedPath, headers });
                expect(small.statusCode, small.body).toBe(200);
                expect(small.json()).toMatchObject({ totalBytes, page: { items: [{ kind: 'accountPets', storedSizeBytes: 29 }] } });
                await db.accountPetPackage.createMany({ data: Array.from({ length: 25 }, (_, index) => ({
                    id: randomUUID(), accountId: owner.id, sizeBytes: 100 + index,
                    packageFormat: 'fixture', manifest: {}, digest: randomUUID(), origin: {},
                })) });
                const first = await app.inject({ url: pagedPath, headers });
                expect(first.statusCode, first.body).toBe(200);
                expect.soft(first.json().kinds).toMatchObject({
                    accountPets: { itemCount: 26 },
                    discussionAttachments: { itemCount: 1 },
                    profilePictures: { itemCount: 1, storedSizeBytes: null },
                    teamLogos: { itemCount: 0, storedSizeBytes: 0 },
                });
                expect(first.json().page.items.map((item: { storedSizeBytes: number }) => item.storedSizeBytes))
                    .toEqual(Array.from({ length: 10 }, (_, index) => 124 - index));
                const second = await app.inject({ url: `${pagedPath}&cursor=${first.json().page.nextCursor}`, headers });
                expect.soft(second.json().kinds).toEqual(first.json().kinds);
                expect(second.json().page.items.map((item: { storedSizeBytes: number }) => item.storedSizeBytes))
                    .toEqual(Array.from({ length: 10 }, (_, index) => 114 - index));
                expect(databasePages).toEqual([1, 11, 11]);
                expect(databaseSummaries).toEqual([8, 8, 8]);
            } finally { stopPages(); }
            const scopePath = `${inventoryPath}&paged=true&discussionId=`;
            expect((await app.inject({ url: scopePath + discussionIds[1], headers })).statusCode).toBe(404);
            const scoped = await app.inject({ url: scopePath + discussionIds[0], headers });
            expect(scoped.statusCode, scoped.body).toBe(200);
            expect.soft(scoped.json().kinds).toEqual({ discussionAttachments: { itemCount: 1, storedSizeBytes: 41 } });
            expect(scoped.json()).toMatchObject({ totalBytes: 41, artifactLimitBytes: null,
                page: { items: [{ kind: 'discussionAttachments', storedSizeBytes: 41,
                    location: { kind: 'discussion', discussionId: discussionIds[0] } }] } });
            const scopedContinuationUrl = `${scopePath}${discussionIds[0]}&cursor=${cursor}`;
            const legacyScoped = await app.inject({ url: scopedContinuationUrl, headers });
            expect(legacyScoped.statusCode, legacyScoped.body).toBe(200);
            const legacyScopedInventory = StorageInventoryV1Schema.parse(legacyScoped.json());
            expect(legacyScopedInventory).toMatchObject({ totalBytes: 41, page: scoped.json().page });
            let scopedSummaryRows = 0;
            const stopScopedContinuation = observePrismaRequests(db, { after: ({ action }, result) => {
                if (action === 'queryRaw' && Array.isArray(result)) {
                    scopedSummaryRows += result.filter(row => row?.rowType === 'summary').length;
                }
            } });
            const scopedContinuation = await app.inject({ url: scopedContinuationUrl, headers: {
                ...headers, accept: STORAGE_INVENTORY_PAGE_ACCEPT_V1,
            } }).finally(stopScopedContinuation);
            expect(scopedContinuation.statusCode, scopedContinuation.body).toBe(200);
            expect(StorageInventoryContinuationV1Schema.parse(scopedContinuation.json()))
                .toEqual({ page: legacyScopedInventory.page });
            expect(scopedSummaryRows).toBe(0);
            const sizeResults: unknown[] = [];
            const stopListing = observePrismaRequests(db, { after: ({ action }, result) => {
                if (action === 'queryRaw' && Array.isArray(result) && result.some(row => row && Object.hasOwn(row, 'storedSizeBytes'))) {
                    sizeResults.push(result);
                }
            } });
            const listing = await app.inject({ url: '/v1/artifacts?includeStoredSize=true', headers }).finally(stopListing);
            expect(listing.statusCode).toBe(200);
            expect(listing.json()).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: own.id, storedSizeBytes: artifacts }),
                expect.objectContaining({ id: shared.id, storedSizeBytes: shared.header.byteLength + shared.body.byteLength }),
            ]));
            expect(listing.json()).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: hidden.id })]));
            expect(sizeResults).toEqual([expect.arrayContaining([
                expect.objectContaining({ artifactId: own.id }), expect.objectContaining({ artifactId: shared.id }),
            ])]);
            const revisionsUrl = `/v1/artifacts/${own.id}/revisions?projection=headers`;
            const storageReads: unknown[] = [];
            const stopRevisions = observePrismaRequests(db, { before: ({ model, args }) => {
                if (model === 'ArtifactRevision') storageReads.push(args);
            } });
            const revisions = await app.inject({ url: revisionsUrl, headers }).finally(stopRevisions);
            expect.soft(revisions.statusCode, revisions.body).toBe(200);
            expect.soft(revisions.json().revisions).toEqual([{
                bodyVersion: 1, createdAt: revision.createdAt.getTime(), sizeBytes: historyBytes,
            }]);
            expect.soft(storageReads).toEqual([]);
            const fullHistory = await app.inject({ url: `/v1/artifacts/${own.id}/revisions`, headers });
            expect(fullHistory.statusCode, fullHistory.body).toBe(200);
            expect(fullHistory.json().revisions).toMatchObject([{
                bodyVersion: 1, body: expect.any(String), sizeBytes: revision.body.byteLength,
            }]);
            expect((await app.inject({ url: `/v1/artifacts/${hidden.id}/revisions?projection=headers`, headers })).statusCode).toBe(404);
            const forbidden = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${shared.id}/revisions`, headers });
            expect.soft(forbidden.statusCode).toBe(404);
            const trim = () => app.inject({ method: 'DELETE', url: `/v1/artifacts/${own.id}/revisions`, headers });
            await db.artifact.update({ where: { id: own.id },
                data: { kind: deriveArtifactStoredKindV1({ kind: APPROVAL_ARTIFACT_KINDS_V1.builtIn }) } });
            const protectedItems = await app.inject({ url: `${inventoryPath}&paged=true&kinds=artifacts,artifactOldVersions`, headers });
            expect(protectedItems.statusCode, protectedItems.body).toBe(200);
            expect(protectedItems.json().page.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: own.id, kind: 'artifacts', viewerMayTrim: false }),
                expect.objectContaining({ id: own.id, kind: 'artifactOldVersions', viewerMayTrim: false }),
            ]));
            expect((await trim()).statusCode).toBe(404);
            await db.artifact.update({ where: { id: own.id }, data: { kind: encodeArtifactKindV1({
                kind: 'other', kindHint: `${APPROVAL_ARTIFACT_KINDS_V1.builtIn}#${randomUUID()}`,
            }) } });
            vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', String(artifacts - 1));
            const exemptUsage = await app.inject({ url: '/v1/artifacts/storage/usage', headers });
            expect(exemptUsage.statusCode, exemptUsage.body).toBe(200);
            expect(ArtifactStorageUsageV1Schema.parse(exemptUsage.json())).toMatchObject({ usedBytes: 0, limitBytes: artifacts - 1 });
            const exemptInventory = await app.inject({ url: inventoryPath, headers });
            expect(exemptInventory.statusCode, exemptInventory.body).toBe(200);
            expect(StorageInventoryV1Schema.parse(exemptInventory.json())).toMatchObject({
                totalBytes: totalBytes + 25 * 112, byKind: { artifacts }, artifactBilledBytes: 0,
            });
            vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1000');
            await db.artifact.update({ where: { id: own.id }, data: { kind: own.kind, deletedAt: new Date() } });
            const retiringItems = await app.inject({ url: `${inventoryPath}&paged=true&kinds=artifacts,artifactOldVersions`, headers });
            expect(retiringItems.statusCode, retiringItems.body).toBe(200);
            expect(retiringItems.json().page.items).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: own.id, kind: 'artifacts', viewerMayTrim: false }),
                expect.objectContaining({ id: own.id, kind: 'artifactOldVersions', viewerMayTrim: false }),
            ]));
            expect((await trim()).statusCode).toBe(404);
            await db.artifact.update({ where: { id: own.id }, data: { deletedAt: null } });
            const trimmed = await trim();
            expect(trimmed.statusCode, trimmed.body).toBe(200);
            expect(trimmed.json()).toMatchObject({ artifactId: own.id, freedBytes: historyBytes,
                storageUsage: { usedBytes: artifacts - historyBytes, limitBytes: 1000 } });
            const retainedArtifact = await db.artifact.findUniqueOrThrow({ where: { id: own.id }, select: { bodyVersion: true, body: true } });
            expect(retainedArtifact.bodyVersion).toBe(own.bodyVersion);
            expect(Array.from(retainedArtifact.body)).toEqual(Array.from(own.body));
            expect(await db.artifactRevision.count({ where: { artifactId: own.id } })).toBe(0);
            expect(Array.from(await readPrivateFile(currentBlob.storageKey))).toEqual(Array.from(currentBytes));
            await expect(readPrivateFile(historicalBlob.storageKey)).rejects.toThrow();
            const profiles = [7n, null];
            await db.uploadedFile.createMany({ data: profiles.map((storedSizeBytes, index) => ({ accountId: owner.id,
                path: `picture-${index}`, reuseKey: publicProfilePictureAppliedReuseKey, storedSizeBytes })) });
            const measured = await app.inject({ url: `${inventoryPath}&paged=true&kinds=profilePictures`, headers });
            expect(measured.statusCode, measured.body).toBe(200);
            expect(measured.json()).toMatchObject({ totalBytes: totalBytes + 25 * 112 - historyBytes + 7,
                kinds: { profilePictures: { storedSizeBytes: null } },
                page: { items: [{ storedSizeBytes: 7 }, { storedSizeBytes: null }, { storedSizeBytes: null }] } });

            const currentBody = Buffer.alloc(128 * 1024, 1);
            const currentProvenance = Buffer.alloc(128 * 1024, 2);
            await db.artifact.update({ where: { id: own.id }, data: { body: currentBody, provenance: currentProvenance } });
            vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', undefined);
            vi.stubEnv('HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT', '1');
            const body = Buffer.alloc(32, 3);
            const candidateBlobBytes = 29;
            const projectedBytes = own.header.byteLength + body.byteLength + currentBody.byteLength + currentProvenance.byteLength
                + Number(currentBlob.storedSizeBytes) + candidateBlobBytes;
            const limitBytes = projectedBytes - 1;
            vi.stubEnv('HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES', String(limitBytes));
            const budgetInput = { accountId: owner.id, artifactId: own.id, plain: false,
                update: { expectedHeaderVersion: own.headerVersion, expectedBodyVersion: own.bodyVersion }, body, candidateBlobBytes };
            let downloadedBytes = 0;
            const stopBudget = observePrismaRequests(db, { after: ({ action, model }, result) => {
                if (model !== 'Artifact' && action !== 'queryRaw') return;
                for (const row of Array.isArray(result) ? result : [result]) {
                    if (row === null || typeof row !== 'object') continue;
                    for (const value of Object.values(row)) if (ArrayBuffer.isView(value)) downloadedBytes += value.byteLength;
                }
            } });
            const preflight = await checkArtifactBlobUploadBudgetInSnapshot(budgetInput).finally(stopBudget);
            expect.soft(preflight).toEqual({ error: 'quota_exceeded', budget: 'document', limitBytes, usedBytes: projectedBytes });
            expect.soft(downloadedBytes).toBe(0);
            await expect(checkArtifactBlobUploadBudgetInSnapshot({ ...budgetInput,
                update: { expectedBodyVersion: own.bodyVersion - 1 } })).resolves.toBeNull();
            await expect(checkArtifactBlobUploadBudgetInSnapshot({ ...budgetInput, artifactId: plugin.id,
                candidateBlobBytes: projectedBytes })).resolves.toBeNull();

            const failedCleanupArtifact = await makeArtifact(owner.id, 'Trim with unavailable blob storage', 3);
            const failedBlobId = randomUUID();
            const failedBlobKey = `artifacts/${failedCleanupArtifact.id}/${failedBlobId}`;
            const failedBlobBytes = Buffer.alloc(17, 3);
            await writePrivateFile(failedBlobKey, failedBlobBytes);
            await db.artifactBlob.create({ data: { id: failedBlobId, artifactId: failedCleanupArtifact.id, storedSizeBytes: 17n,
                storageKey: failedBlobKey, encryptionMode: 'plain' } });
            const removableBlobId = randomUUID();
            const removableBlobKey = `artifacts/${failedCleanupArtifact.id}/${removableBlobId}`;
            const removableBlobBytes = Buffer.alloc(23, 4);
            await writePrivateFile(removableBlobKey, removableBlobBytes);
            await db.artifactBlob.create({ data: { id: removableBlobId, artifactId: failedCleanupArtifact.id,
                storedSizeBytes: BigInt(removableBlobBytes.length), storageKey: removableBlobKey, encryptionMode: 'plain' } });
            const clearedBody = encoded({ body: 'Revision with an orphaned blob' });
            const removableBody = encoded({ body: 'Revision with a removable blob' });
            await db.artifactRevision.createMany({ data: [
                { artifactId: failedCleanupArtifact.id, bodyVersion: 1, body: clearedBody, blobId: failedBlobId },
                { artifactId: failedCleanupArtifact.id, bodyVersion: 2, body: removableBody, blobId: removableBlobId },
            ] });
            const deleteFile = privateFiles.deletePrivateFile;
            const failBlobDelete = vi.spyOn(privateFiles, 'deletePrivateFile').mockImplementation(async key => {
                if (key === failedBlobKey) throw new Error('simulated trim blob cleanup failure');
                await deleteFile(key);
            });
            let orphanScans = 0;
            const stopObserving = observePrismaRequests(db, { before: ({ model, action, args }) => {
                if (model === 'ArtifactBlob' && action === 'findMany'
                    && args && typeof args === 'object' && 'where' in args
                    && args.where && typeof args.where === 'object' && 'artifactId' in args.where
                    && args.where.artifactId === failedCleanupArtifact.id && !('id' in args.where)) orphanScans++;
            } });
            const committedTrim = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${failedCleanupArtifact.id}/revisions`, headers })
                .finally(() => { stopObserving(); failBlobDelete.mockRestore(); });
            expect(await db.artifactRevision.count({ where: { artifactId: failedCleanupArtifact.id } })).toBe(0);
            expect(await db.artifactBlob.findUnique({ where: { id: failedBlobId } })).not.toBeNull();
            expect(Buffer.from(await readPrivateFile(failedBlobKey))).toEqual(failedBlobBytes);
            expect(await db.artifactBlob.findUnique({ where: { id: removableBlobId } })).toBeNull();
            await expect(readPrivateFile(removableBlobKey)).rejects.toThrow();
            expect.soft(committedTrim.statusCode, committedTrim.body).toBe(200);
            expect.soft(committedTrim.json()).toMatchObject({ artifactId: failedCleanupArtifact.id,
                freedBytes: clearedBody.byteLength + removableBody.byteLength + removableBlobBytes.length,
                storageUsage: { usedBytes: expect.any(Number), limitBytes: null } });
            expect.soft(orphanScans, 'the committed candidate list drives cleanup without a second orphan scan').toBe(1);

            const participantDiscussionId = discussionIds[0]!;
            await db.discussionGrant.create({ data: {
                discussionId: participantDiscussionId, principalKind: 'account', accountId: foreign.id,
                accessLevel: 'view', createdByAccountId: owner.id,
            } });
            const participantToken = await auth.createToken(foreign.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            const participantHeaders = { authorization: `Bearer ${participantToken}` };
            async function addAttachments(start: number, count: number, firstSize: number, quotePrivateDoc = false) {
                for (let seq = start; seq < start + count; seq++) {
                    const message = await db.discussionMessage.create({ data: { discussionId: participantDiscussionId, localId: randomUUID(),
                        requestEqualityEvidenceV1: {}, seq, authorAccountId: owner.id, content: {},
                        ...(quotePrivateDoc ? { replyTargetV1: { kind: 'doc_passage', doc: {
                            ref: { kind: 'doc', artifactId: failedCleanupArtifact.id, serverId: 'test-home' },
                            revision: { headerVersion: failedCleanupArtifact.headerVersion, bodyVersion: failedCleanupArtifact.bodyVersion },
                        } } } : {}) } });
                    const blobId = randomUUID();
                    await db.discussionAttachment.create({ data: { blobId, messageId: message.id, storageKey: blobId,
                        encryptionMode: 'plain', storedSizeBytes: BigInt(quotePrivateDoc ? firstSize : firstSize + seq - start) } });
                }
            }
            await addAttachments(2, 25, 52);
            const firstParticipant = await app.inject({ url: scopePath + participantDiscussionId, headers: participantHeaders });
            expect(firstParticipant.statusCode, firstParticipant.body).toBe(200);
            const nextParticipant = StorageInventoryV1Schema.parse(firstParticipant.json()).page?.nextCursor;
            expect(nextParticipant).toBeTruthy();
            const pageSize = 10;
            const participantContinuationUrl = `${scopePath}${participantDiscussionId}&cursor=${nextParticipant}`;
            async function participantContinuation() {
                let candidateRows = 0;
                const stop = observePrismaRequests(db, { after: ({ model, action }, result) => {
                    if (!Array.isArray(result)) return;
                    if (model === 'DiscussionMessage' && action === 'findMany') candidateRows += result.length;
                    if (action === 'queryRaw') candidateRows += result.filter(row => row && Object.hasOwn(row, 'replyTargetV1')).length;
                } });
                const continued = await app.inject({
                    url: participantContinuationUrl,
                    headers: { ...participantHeaders, accept: STORAGE_INVENTORY_PAGE_ACCEPT_V1 },
                }).finally(stop);
                expect(continued.statusCode, continued.body).toBe(200);
                const page = StorageInventoryContinuationV1Schema.parse(continued.json()).page;
                expect(page.items).toHaveLength(pageSize);
                return { candidateRows, items: page.items.map(({ id }) => id), nextCursor: page.nextCursor };
            }
            const beforeGrowth = await participantContinuation();
            await addAttachments(27, 24, 77);
            const afterEarlierGrowth = await participantContinuation();
            expect(afterEarlierGrowth.items).toEqual(beforeGrowth.items);
            await addAttachments(51, 24, 1);
            const afterLaterGrowth = await participantContinuation();
            expect(afterLaterGrowth.items).toEqual(beforeGrowth.items);
            for (const [label, { candidateRows }] of Object.entries({ beforeGrowth, afterEarlierGrowth, afterLaterGrowth })) {
                expect.soft(candidateRows, `Message candidates for one fully readable page with lookahead (${label})`)
                    .toBeLessThanOrEqual(pageSize + 1);
            }
            const fullContinuation = async () => {
                const response = await app.inject({ url: participantContinuationUrl, headers: participantHeaders });
                expect(response.statusCode, response.body).toBe(200);
                return StorageInventoryV1Schema.parse(response.json());
            };
            const beforeWithholding = await fullContinuation();
            await addAttachments(75, 13, 66, true);
            const sparse = await participantContinuation();
            expect(sparse.items).toEqual(beforeGrowth.items);
            expect(sparse.nextCursor).toBe(beforeGrowth.nextCursor);
            expect(await fullContinuation()).toEqual(beforeWithholding);

            const keptBody = encoded({ body: 'Pinned design version' });
            const trimmableBody = encoded({ body: 'Old design version' });
            const blobBytes = 17;
            async function makeDesignHistory(label: string, pin: boolean, blobUse?: 'shared' | 'head' | 'orphan' | 'removed') {
                const design = await makeArtifact(owner.id, label);
                let blob: { id: string; storageKey: string } | undefined;
                if (blobUse) {
                    const id = randomUUID();
                    const storageKey = `artifacts/${design.id}/${id}`;
                    await writePrivateFile(storageKey, Buffer.alloc(blobBytes, 4));
                    blob = await db.artifactBlob.create({ data: { id, artifactId: design.id,
                        storedSizeBytes: BigInt(blobBytes), storageKey, encryptionMode: 'plain' } });
                }
                await db.artifact.update({ where: { id: design.id }, data: {
                    header: encoded({ v: 1, title: label, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 }),
                    kind: deriveArtifactStoredKindV1({ kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 }),
                    bodyVersion: 3,
                    currentBlobId: blobUse === 'head' ? blob?.id : null,
                } });
                await db.artifactRevision.createMany({ data: [
                    { artifactId: design.id, bodyVersion: 1, body: keptBody,
                        blobId: blobUse === 'shared' ? blob?.id : null },
                    { artifactId: design.id, bodyVersion: 2, body: trimmableBody,
                        blobId: blobUse === 'shared' || blobUse === 'head' || blobUse === 'removed' ? blob?.id : null },
                ] });
                if (pin) {
                    const serverId = 'home';
                    const openedSource = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                        serverId, name: 'Design project', requestKey: randomUUID(),
                    }));
                    if (!openedSource.ok) throw new Error(openedSource.error);
                    expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
                        serverId, sourceId: openedSource.source.id, expectedRevision: openedSource.source.revision,
                        patch: { attachment: { kind: 'attach', attachment: {
                            purpose: 'design_system', ref: { kind: 'design_system', artifactId: design.id, serverId },
                            revision: { kind: 'pinned', bodyVersion: 1 },
                        } } },
                    }))).toMatchObject({ ok: true });
                }
                return { design, blob };
            }

            async function readHistoryPage() {
                let queries = 0;
                const stop = observePrismaRequests(db, { before: ({ action }) => { if (action === 'queryRaw') queries += 1; } });
                const result = await app.inject({ url: `${inventoryPath}&paged=true&kinds=artifactOldVersions`,
                    headers: { ...headers, accept: STORAGE_INVENTORY_PAGE_ACCEPT_V1 } }).finally(stop);
                expect(result.statusCode, result.body).toBe(200);
                return { items: StorageInventoryContinuationV1Schema.parse(result.json()).page.items, queries };
            }
            const emptyHistory = await readHistoryPage();
            expect(emptyHistory).toEqual({ items: [], queries: 1 });
            const pinned = await makeDesignHistory('Pinned design', true);
            const oneHistory = await readHistoryPage();
            expect(oneHistory.items).toHaveLength(1);
            const cases = [
                { label: 'pinned version', target: pinned, pin: true, extraFrees: 0, extraHistory: 0 },
                { label: 'shared retained blob', target: await makeDesignHistory('Shared blob', true, 'shared'),
                    pin: true, extraFrees: 0, extraHistory: blobBytes },
                { label: 'head blob', target: await makeDesignHistory('Head blob', true, 'head'),
                    pin: true, extraFrees: 0, extraHistory: 0 },
                { label: 'pre-orphaned blob', target: await makeDesignHistory('Orphan blob', true, 'orphan'),
                    pin: true, extraFrees: blobBytes, extraHistory: 0 },
                { label: 'removed revision owns the blob', target: await makeDesignHistory('Removed revision blob', true, 'removed'),
                    pin: true, extraFrees: blobBytes, extraHistory: blobBytes },
                { label: 'design with no pins', target: await makeDesignHistory('Unpinned design', false),
                    pin: false, extraFrees: keptBody.byteLength, extraHistory: 0 },
            ];
            const designInventory = await app.inject({ url: `${inventoryPath}&paged=true&kinds=artifactOldVersions`, headers });
            expect(designInventory.statusCode, designInventory.body).toBe(200);
            const designRows = StorageInventoryV1Schema.parse(designInventory.json()).page?.items;
            expect(designRows).toHaveLength(cases.length);
            for (const { label, target: { design, blob }, pin, extraFrees, extraHistory } of cases) {
                const designTrim = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${design.id}/revisions`, headers });
                expect(designTrim.statusCode, designTrim.body).toBe(200);
                const trimmedDesign = ArtifactRevisionTrimResultV1Schema.parse(designTrim.json());
                expect(trimmedDesign).toMatchObject({ artifactId: design.id, freedBytes: trimmableBody.byteLength + extraFrees });
                expect(await db.artifactRevision.findMany({ where: { artifactId: design.id }, select: { bodyVersion: true } }))
                    .toEqual(pin ? [{ bodyVersion: 1 }] : []);
                if (blob) {
                    if (extraFrees === blobBytes) await expect(readPrivateFile(blob.storageKey)).rejects.toThrow();
                    else await expect(readPrivateFile(blob.storageKey)).resolves.toEqual(new Uint8Array(blobBytes).fill(4));
                }
                expect.soft(designRows?.find(row => row.id === design.id), label).toMatchObject({
                    kind: 'artifactOldVersions', viewerMayTrim: true,
                    storedSizeBytes: keptBody.byteLength + trimmableBody.byteLength + extraHistory,
                    trimPreviewBytes: trimmedDesign.freedBytes,
                });
            }
            // Five pinned rows remain after trim. Add five more pinned designs to fill the page.
            for (let index = 0; index < 5; index++) await makeDesignHistory(`Pinned page design ${index}`, true);
            const fullHistoryPage = await readHistoryPage();
            expect(fullHistoryPage.items).toHaveLength(10);
            expect.soft(oneHistory.queries, 'one history row adds one pin and one grouped bytes query').toBe(emptyHistory.queries + 2);
            expect.soft(fullHistoryPage.queries, 'ten history rows use the same query count').toBe(oneHistory.queries);
            expect.soft(fullHistoryPage.items).toEqual(Array.from({ length: 10 }, () => expect.objectContaining({
                kind: 'artifactOldVersions', viewerMayTrim: true, trimPreviewBytes: expect.any(Number),
            })));
        } finally {
            await app.close();
            await harness.close();
            if (filesDir) await rm(filesDir, { recursive: true, force: true });
            vi.unstubAllEnvs();
        }
    });
});

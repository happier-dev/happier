import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageItemV1Schema, type PileItemRefV1, type StorageItemV1, type StorageReasonV1 } from '@happier-dev/protocol/storage/storageV1';
import { openProtectedSqliteDatabaseSync } from '@/daemon/persistence/sqliteSync';
import type { StorageCategoryItem } from './categories/types';

// Transparent pass-through counters on zod/mini schema constructors; all validation remains 100% real.
const zodCounters = vi.hoisted(() => ({ object: 0, array: 0 }));
vi.mock('zod/mini', async importOriginal => {
    const actual = await importOriginal<typeof import('zod/mini')>();
    const wrappedObject: typeof actual.z.object = (...args) => {
        zodCounters.object += 1;
        return actual.z.object(...args);
    };
    const wrappedArray: typeof actual.z.array = (...args) => {
        zodCounters.array += 1;
        return actual.z.array(...args);
    };
    return {
        ...actual,
        z: { ...actual.z, object: wrappedObject, array: wrappedArray },
    };
});

import { publicStorageItem } from './categoryCatalog';
import { pileFactsExpect, type PileChildFact } from './reviewPile';
import { createStorageScanIndex } from './scan/scanIndex';
import { seedRetainedScanIndex } from './scan/scanIndex.retained.testkit';

const cleanupDirs: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(cleanupDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    cleanupDirs.push(dir);
    return dir;
}

function makeReason(code: StorageReasonV1['code'], path?: string): StorageReasonV1 {
    return path ? { code, detail: { path } } : { code };
}

type SizedStorageCategoryItem = StorageCategoryItem & Pick<StorageItemV1, 'size'>;
function makeCategoryItem(index: number): SizedStorageCategoryItem {
    return {
        itemId: `cat-item-${index}`,
        kind: 'category-item',
        categoryId: 'caches',
        title: `Cache item ${index}`,
        evidence: ['verified_cache_location', 'recognizer:test-cache'],
        path: `/tmp/storage-cost/cache-${index}`,
        size: {
            allocatedBytes: 4096 * (index + 1),
            freesBytes: 4096 * (index + 1),
            sharedBytes: 0,
            sharedExtentsUnmeasured: false,
            atLeast: false,
        },
        lastChangedAt: 1_700_000_000_000 + index,
        verdict: 'safe',
        reason: makeReason('rebuilds'),
        collectable: true,
        // Private fields that publicStorageItem must strip
        categoryGroup: { id: 'old', olderThanDays: 30 },
        ownFingerprint: `sha256:own-${index}`,
        fingerprint: `sha256:fp-${index}`,
        referenceOwnerData: { internal: index },
        additionalPaths: [`/tmp/storage-cost/cache-${index}-extra`],
    };
}

function makePileRef(index: number): PileItemRefV1 {
    return {
        itemId: `child-${String(index).padStart(4, '0')}`,
        path: `/tmp/pile-root/child-${String(index).padStart(4, '0')}`,
        title: `Child ${index}`,
        identity: { dev: '1', ino: String(10_000 + index), kind: 'directory' },
        collectedAt: 1_700_000_000_000,
        collectedBy: { accountId: 'acct-1', kind: 'person' },
    };
}

function makePileChild(index: number): PileChildFact {
    const ref = makePileRef(index);
    const reason = makeReason('rebuilds', ref.path);
    const item: StorageCategoryItem = {
        ...makeCategoryItem(index),
        itemId: ref.itemId,
        path: ref.path,
        verdict: index % 3 === 0 ? 'keep' : 'safe',
        reason,
        loses: index % 3 === 0 ? [makeReason('changed_files', `${ref.path}/a`), makeReason('unpushed_commits', `${ref.path}/b`)] : undefined,
        collectable: index % 3 !== 0,
    };
    return {
        ref,
        item,
        ownFingerprint: `sha256:child-${index}`,
        ownVerdict: { verdict: item.verdict, reason: item.reason, loses: item.loses },
    };
}

function referencePileFactsExpect(
    facts: Parameters<typeof pileFactsExpect>[0],
    completedChildren: ReadonlySet<string> = new Set(),
    reviewedFacts: NonNullable<Parameters<typeof pileFactsExpect>[2]> = facts,
): string {
    const identity = (ref: PileItemRefV1) => [ref.itemId, ref.path, ref.identity.dev, ref.identity.ino ?? ref.identity.fileId, ref.identity.kind];
    const completedPaths = reviewedFacts.children.filter(child => completedChildren.has(child.ref.itemId)).map(child => child.ref.path);
    const reasons = (classification: PileChildFact['ownVerdict']) => classification.loses?.length ? classification.loses : [classification.reason];
    const completedReasons = new Set(reasons(reviewedFacts.ownClassification).filter(reason => {
        const path = reason.detail?.path;
        return typeof path === 'string' && completedPaths.some(completed => path === completed || path.startsWith(`${completed}/`));
    }).map(reason => JSON.stringify(reason)));
    const verdict = (own: PileChildFact['ownVerdict'], classified: PileChildFact['ownVerdict'], expectedOwn = own) => {
        const ownReasons = new Set(reasons(own).map(reason => JSON.stringify(reason)));
        const extraReasons = reasons(classified).map(reason => JSON.stringify(reason))
            .filter(reason => !completedReasons.has(reason) && !ownReasons.has(reason));
        return [expectedOwn.verdict, [...new Set(reasons(expectedOwn).map(reason => JSON.stringify(reason)))].sort(), [...new Set(extraReasons)].sort()];
    };
    const ownVerdict = completedPaths.length && reviewedFacts.ownVerdict.verdict === 'caution'
        && reviewedFacts.ownVerdict.reason.code === 'not_rebuildable' && !reviewedFacts.ownVerdict.loses?.length
        && facts.ownVerdict.verdict === 'safe' && facts.item.evidence.includes('empty_folder_relisted')
        ? reviewedFacts.ownVerdict : facts.ownVerdict;
    return createHash('sha256').update(JSON.stringify([
        identity(facts.ref), facts.ownFingerprint ?? null, verdict(facts.ownVerdict, facts.ownClassification, ownVerdict),
        facts.children.filter(child => !completedChildren.has(child.ref.itemId))
            .map(child => [identity(child.ref), child.ownFingerprint ?? null, verdict(child.ownVerdict, child.item)])
            .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    ])).digest('hex');
}

describe('CLI storage hotpath cost contracts', () => {
    it('buffers writePriorProjection NDJSON into bounded chunks with zero per-row dynamic z.object builds', async () => {
        const activeServerDir = await makeTempDir('w39b-prior-');
        const volumeId = 'vol-prior';
        const root = '/scan-prior';
        const index = createStorageScanIndex({ activeServerDir });
        const dbPath = join(activeServerDir, 'storage', 'scans', `${createHash('sha256').update(volumeId).digest('hex')}.sqlite`);
        try {
            await index.initialize([], true);
            await index.begin({
                volumeId,
                root,
                target: { folderPath: root },
                usedBytes: 0,
                fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: process.execPath } },
            });
            const db = openProtectedSqliteDatabaseSync(dbPath);
            try {
                // Seed 600 entries (199 folders + 401 files) + directory identity observations + frontier
                seedRetainedScanIndex(db, root, 600);
                db.exec("UPDATE entries SET data = json_set(data, '$.verdict', 'check', '$.collectable', json('false'))");
                db.exec(`INSERT OR IGNORE INTO allocation_observations
                    SELECT ref, ref, 'dir-identity:' || ref, allocated, 2000, 0
                    FROM entries WHERE kind = 'folder' AND ref > 1`);
                const insertFrontier = db.prepare('INSERT OR IGNORE INTO frontier(path) VALUES(?)');
                for (let i = 0; i < 40; i++) insertFrontier.run(`${root}/pending-${i}`);
            } finally {
                db.close();
            }
            index.recordSkip(volumeId, `${root}/pending-0`);
            index.recordSkip(volumeId, `${root}/pending-1`);

            let writeCalls = 0;
            const originalOpen = fsPromises.open;
            const openSpy = vi.spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
                const handle = await originalOpen(...args);
                if (typeof args[0] === 'string' && basename(args[0]) === 'prior.ndjson') {
                    const origWrite = handle.write.bind(handle);
                    vi.spyOn(handle, 'write').mockImplementation(async (...writeArgs: Parameters<typeof handle.write>) => {
                        writeCalls += 1;
                        return origWrite(...writeArgs);
                    });
                }
                return handle;
            });
            // Warm lazy StoredDiskNodeV1Schema once before measuring per-row schema builds.
            expect(index.readNode(root)).not.toBeNull();
            const objectBuildsBefore = zodCounters.object;

            const projection = await index.writePriorProjection(volumeId, { resume: true });
            const objectBuildsDelta = zodCounters.object - objectBuildsBefore;
            openSpy.mockRestore();
            expect(projection).toBeDefined();

            const rawNdjson = await readFile(projection!.path, 'utf8');
            await projection!.dispose();

            const lines = rawNdjson.trimEnd().split('\n');
            const parsed = lines.map(line => JSON.parse(line) as { type: string; id: string });
            const dirLines = parsed.filter(r => r.type === 'prior-dir');
            const childLines = parsed.filter(r => r.type === 'prior-child');
            const obsLines = parsed.filter(r => r.type === 'prior-observation');
            const frontierLines = parsed.filter(r => r.type === 'prior-frontier');

            expect(lines.length).toBeGreaterThan(1_000);
            expect(dirLines.length).toBe(199);
            expect(childLines.length).toBe(198);
            expect(obsLines.length).toBe(599);
            expect(frontierLines).toHaveLength(39);
            expect(frontierLines.some(r => r.id === `${root}/pending-0` || r.id === `${root}/pending-1`)).toBe(false);
            expect(rawNdjson.endsWith('\n')).toBe(true);

            // Cost contracts: bounded chunked writes (NOT 1 per line) and 0 dynamic z.object builds
            expect(writeCalls).toBeGreaterThan(0);
            expect(writeCalls).toBeLessThan(20);
            expect(objectBuildsDelta).toBe(0);
        } finally {
            index.close();
        }
    });

    it('stores skipped paths incrementally without O(N^2) JSON rewrites, supports batch recordSkips, and migrates legacy meta.skippedPaths', async () => {
        const activeServerDir = await makeTempDir('w39b-skips-');
        const volumeId = 'vol-skips';
        const root = '/scan-skips';
        const index = createStorageScanIndex({ activeServerDir });
        try {
            await index.initialize([], true);
            await index.begin({
                volumeId,
                root,
                target: { folderPath: root },
                usedBytes: 0,
                fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: process.execPath } },
            });

            const jsonParseSpy = vi.spyOn(JSON, 'parse');
            const jsonStringifySpy = vi.spyOn(JSON, 'stringify');
            const arrayBuildsBefore = zodCounters.array;

            const N = 200;
            for (let i = 0; i < N; i++) {
                index.recordSkip(volumeId, `${root}/skip-${i}`);
            }
            // Duplicate skip remains deduplicated
            index.recordSkip(volumeId, `${root}/skip-0`);

            expect(jsonParseSpy).toHaveBeenCalledTimes(0);
            expect(jsonStringifySpy).toHaveBeenCalledTimes(0);
            expect(zodCounters.array - arrayBuildsBefore).toBe(0);

            // Batch skip helper commits multiple skips in one transaction without JSON rewrites
            const batchPaths = Array.from({ length: 50 }, (_, i) => `${root}/batch-skip-${i}`);
            let execCalls = 0;
            const origExec = DatabaseSync.prototype.exec;
            const execSpy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
                execCalls += 1;
                return origExec.call(this, sql);
            });
            index.recordSkips(volumeId, [...batchPaths, batchPaths[0]]);
            execSpy.mockRestore();

            expect(execCalls).toBe(2); // BEGIN IMMEDIATE + COMMIT (1 transaction for all 50 paths)
            expect(jsonParseSpy).toHaveBeenCalledTimes(0);
            expect(jsonStringifySpy).toHaveBeenCalledTimes(0);

            const skipped = index.skippedPaths(volumeId);
            expect(skipped).toHaveLength(N + 50);
            expect(skipped[0]).toBe(`${root}/skip-0`);
            expect(skipped[N - 1]).toBe(`${root}/skip-${N - 1}`);
            expect(skipped[N]).toBe(`${root}/batch-skip-0`);
            expect(skipped[N + 49]).toBe(`${root}/batch-skip-49`);
            expect(jsonParseSpy).toHaveBeenCalledTimes(0);

            // Reopen after migrating a legacy meta.skippedPaths JSON array
            index.close();
            const scanDir = join(activeServerDir, 'storage', 'scans');
            const sqliteFile = (await readdir(scanDir)).find(name => name.endsWith('.sqlite'))!;
            const db = openProtectedSqliteDatabaseSync(join(scanDir, sqliteFile));
            try {
                db.exec('DELETE FROM skipped_paths');
                db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('skippedPaths',?)")
                    .run(JSON.stringify([`${root}/legacy-a`, `${root}/legacy-b`]));
                db.exec('DELETE FROM frontier');
                db.prepare('INSERT OR IGNORE INTO frontier(path) VALUES(?)').run(`${root}/legacy-a`);
            } finally {
                db.close();
            }

            const reopened = createStorageScanIndex({ activeServerDir });
            try {
                await reopened.initialize([{ id: volumeId, mountPath: root, usedBytes: 0 }], true);
                expect(reopened.skippedPaths(volumeId)).toEqual([`${root}/legacy-a`, `${root}/legacy-b`]);
                expect(reopened.hasRunnableFrontier(volumeId)).toBe(false);
            } finally {
                reopened.close();
            }
        } finally {
            index.close();
        }
    });

    it('avoids per-row dynamic z.object builds and per-row db.prepare in readView', async () => {
        const activeServerDir = await makeTempDir('w39b-readview-');
        const volumeId = 'vol-readview';
        const root = '/scan-view';
        const index = createStorageScanIndex({ activeServerDir });
        const dbPath = join(activeServerDir, 'storage', 'scans', `${createHash('sha256').update(volumeId).digest('hex')}.sqlite`);
        try {
            await index.initialize([], true);
            await index.begin({
                volumeId,
                root,
                target: { folderPath: root },
                usedBytes: 0,
                fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: process.execPath } },
            });
            const db = openProtectedSqliteDatabaseSync(dbPath);
            try {
                seedRetainedScanIndex(db, root, 400);
                db.exec("UPDATE entries SET data = json_set(data, '$.verdict', 'check', '$.collectable', json('false'))");
            } finally {
                db.close();
            }
            index.finish(volumeId, 'complete');

            const objectBuildsBefore = zodCounters.object;
            let prepareCount = 0;
            const origPrepare = DatabaseSync.prototype.prepare;
            vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
                prepareCount += 1;
                return origPrepare.call(this, sql);
            });

            const page = index.readView({ view: { tab: 'folders', depth: 2, pageSize: 50 } });
            const objectBuildsDelta = zodCounters.object - objectBuildsBefore;
            expect(page.nodes.length).toBeGreaterThanOrEqual(40);
            expect(page.coverage.length).toBeGreaterThan(0);
            expect(objectBuildsDelta).toBe(0);
            expect(prepareCount).toBeLessThan(20);
        } finally {
            index.close();
        }
    });

    it('reuses a single hoisted publicStorageItem Zod schema across N=500 calls while stripping private fields', () => {
        const items = Array.from({ length: 500 }, (_, i) => makeCategoryItem(i));
        // Warm up once in case module schema is lazily initialized on first call
        const first = publicStorageItem(items[0]);
        expect(StorageItemV1Schema.parse(first)).toEqual(first);
        expect('ownFingerprint' in first).toBe(false);
        expect('fingerprint' in first).toBe(false);
        expect('referenceOwnerData' in first).toBe(false);
        expect('additionalPaths' in first).toBe(false);

        const objectBuildsBefore = zodCounters.object;
        const projected: StorageItemV1[] = [];
        for (const item of items) {
            projected.push(publicStorageItem(item));
        }
        const objectBuildsDelta = zodCounters.object - objectBuildsBefore;

        expect(projected).toHaveLength(500);
        expect(objectBuildsDelta).toBe(0);

        // Unknown evidence code still normalizes to unknown via StorageItemV1Schema.shape
        const withUnknownEvidence = publicStorageItem({
            ...items[0],
            evidence: ['future_unrecognized_code' as unknown as StorageItemV1['evidence'][number]],
        });
        expect(withUnknownEvidence.evidence).toEqual(['unknown']);
    });

    it('precomputes pileFactsExpect child sort keys in O(N) instead of O(N log N) JSON.stringify inside sort', () => {
        const N = 300;
        // Deterministic pseudo-random permutation forces full O(N log N) comparisons inside .sort()
        const children = Array.from({ length: N }, (_, i) => makePileChild((i * 197 + 13) % N));
        const rootRef: PileItemRefV1 = {
            itemId: 'pile-root',
            path: '/tmp/pile-root',
            title: 'Pile Root',
            identity: { dev: '1', ino: '999', kind: 'directory' },
            collectedAt: 1_700_000_000_000,
            collectedBy: { accountId: 'acct-1', kind: 'person' },
        };
        const rootItem: StorageCategoryItem = {
            ...makeCategoryItem(0),
            itemId: rootRef.itemId,
            path: rootRef.path,
            verdict: 'caution',
            reason: makeReason('not_rebuildable'),
        };
        const facts = {
            ref: rootRef,
            item: rootItem,
            ownFingerprint: 'sha256:root',
            ownVerdict: { verdict: rootItem.verdict, reason: rootItem.reason },
            ownClassification: { verdict: rootItem.verdict, reason: rootItem.reason },
            children,
        };

        const expectedDigest = referencePileFactsExpect(facts);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const actualDigest = pileFactsExpect(facts);
        const stringifyCalls = stringifySpy.mock.calls.length;
        stringifySpy.mockRestore();

        // 100% bit-for-bit identical SHA-256 digest
        expect(actualDigest).toBe(expectedDigest);

        // Permutation invariance: ascending vs shuffled order produces identical digest
        const ascendingChildren = Array.from({ length: N }, (_, i) => makePileChild(i));
        expect(pileFactsExpect({ ...facts, children: ascendingChildren })).toBe(expectedDigest);

        // Completed children + empty_folder_relisted transition preserves exact digest
        const completed = new Set([children[0].ref.itemId, children[1].ref.itemId]);
        const updatedFacts = {
            ...facts,
            item: { ...rootItem, evidence: [...rootItem.evidence, 'empty_folder_relisted' as const] },
            ownVerdict: { verdict: 'safe' as const, reason: makeReason('rebuilds') },
        };
        expect(pileFactsExpect(updatedFacts, completed, facts)).toBe(referencePileFactsExpect(updatedFacts, completed, facts));

        // Cost contract: O(N) JSON.stringify calls (0 inside .sort() comparator)
        // Before fix: >5,000 calls for N=300; after Schwartzian transform: <= 1,220 calls
        expect(stringifyCalls).toBeLessThanOrEqual(4 * N + 20);
    });
});

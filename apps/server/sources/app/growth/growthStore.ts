import { z } from 'zod';

import { ACCOUNT_SCOPED_KV_RESERVED_PREFIX } from '@/app/kv/accountScopedKv';
import { acquireUserKvRowLockInTx } from '@/app/kv/kvMutate';
import { assertUserKvKeyStorageAdmission } from '@/app/kv/userKvKeyStorage';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { decryptString, encryptString } from '@/modules/encrypt';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';

const destinationSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('machine'), machineId: z.string().min(1) }),
    z.object({ kind: z.literal('cloud') }),
]);
const placementSchema = z.discriminatedUnion('kind', [
    ...destinationSchema.options,
    z.object({ kind: z.literal('moving'), from: destinationSchema, to: destinationSchema, imported: z.boolean() }),
]);
const storedPlacementSchema = z.object({ v: z.literal(1), placement: placementSchema });
const snapshotRefSchema = z.object({
    storageKey: z.string().min(1),
    encoding: z.literal('gzip'),
    byteLength: z.number().int().positive(),
});
const crawlValueSchema = z.object({
    header: z.json(), summary: z.json(), snapshot: snapshotRefSchema.optional(),
});
const rowSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('crawl'), id: z.string().min(1), value: crawlValueSchema }),
    z.object({ kind: z.enum(['site', 'finding', 'diff', 'cruxWeek', 'gscDay', 'gscDimension']), id: z.string().min(1), value: z.json() }),
]);
const storedRowSchema = z.object({ v: z.literal(1), row: rowSchema });

export type GrowthPlacementDestination = z.infer<typeof destinationSchema>;
export type GrowthPlacement = z.infer<typeof placementSchema>;
export type GrowthRow = z.infer<typeof rowSchema>;
export type GrowthSnapshotRef = z.infer<typeof snapshotRefSchema>;
type PlacementRecord = Readonly<{ revision: number; placement: GrowthPlacement }>;
type PlacementRefusal = Readonly<{ ok: false; error: 'placement_conflict' | 'import_required' | 'destination_unavailable' }>;
type PlacementResult = Readonly<{ ok: true } & PlacementRecord> | PlacementRefusal;
type WriteResult = Readonly<{ ok: true }> | PlacementRefusal;
type Page = Readonly<{ take: number; afterId?: string }>;

export interface GrowthStore {
    createPlacement(siteId: string, placement: GrowthPlacementDestination): Promise<PlacementResult>;
    readPlacement(siteId: string): Promise<PlacementRecord | null>;
    beginMove(siteId: string, revision: number, destination: GrowthPlacementDestination): Promise<PlacementResult>;
    importSite(siteId: string, revision: number, rows: readonly GrowthRow[]): Promise<WriteResult>;
    finishMove(siteId: string, revision: number): Promise<PlacementResult>;
    writeSiteRows(siteId: string, revision: number, rows: readonly GrowthRow[]): Promise<WriteResult>;
    listSiteRows(siteId: string, kind: GrowthRow['kind'], page: Page): Promise<GrowthRow[]>;
}

const namespace = `${ACCOUNT_SCOPED_KV_RESERVED_PREFIX}growth/v1/`;
// LIKE prefixes contain only literal characters, including when a site ID contains '%' or '_'.
const encodeId = (id: string) => Buffer.from(id, 'utf8').toString('hex');
const placementKey = (siteId: string) => `${namespace}placement/${encodeId(siteId)}`;
const historyPrefix = (siteId: string) => `${namespace}history/${encodeId(siteId)}/`;
const conflict = { ok: false, error: 'placement_conflict' } as const;
const keyPath = (accountId: string, storageKey: string) => ['storage', 'growth', accountId, storageKey];

async function readGrowthPlacementInTx(tx: Tx, accountId: string, siteId: string): Promise<PlacementRecord | null> {
    const row = await tx.userKVStore.findUnique({
        where: { accountId_key: { accountId, key: placementKey(siteId) } },
        select: { version: true, value: true },
    });
    if (!row?.value) return null;
    const { placement } = storedPlacementSchema.parse(JSON.parse(new TextDecoder().decode(row.value)));
    return { placement, revision: row.version };
}

async function lockGrowthPlacementInTx(tx: Tx, accountId: string, siteId: string) {
    if (!await acquireUserKvRowLockInTx(tx, { accountId, key: placementKey(siteId) })) return null;
    return readGrowthPlacementInTx(tx, accountId, siteId);
}

/**
 * Reserved UserKV keys reuse Account FK, indexed keys and transactional storage on all providers.
 * Placement contains non-content JSON. Consented Cloud history uses a separate at-rest key path;
 * rows are outside the Account E2EE content namespace and absent from generic KV routes.
 * Site rows carry Keyword List attachments. Account Collections own the lists themselves.
 */
export function createHostedGrowthStore(accountId: string): GrowthStore {
    const placementBytes = (placement: GrowthPlacement) =>
        new TextEncoder().encode(JSON.stringify({ v: 1, placement }));
    const provider = () => getDbProviderFromEnv(process.env, 'postgres');

    function encodeRow(siteId: string, input: GrowthRow) {
        const row = rowSchema.parse(input);
        const key = `${historyPrefix(siteId)}${row.kind}/${encodeId(row.id)}`;
        assertUserKvKeyStorageAdmission(key, provider());
        const value = encryptString(keyPath(accountId, key), JSON.stringify({ v: 1, row }));
        return { accountId, key, version: 1, value };
    }

    async function move(
        siteId: string, revision: number,
        next: (placement: GrowthPlacement) => GrowthPlacement | PlacementRefusal,
    ): Promise<PlacementResult> {
        return inTx(async tx => {
            const key = placementKey(siteId);
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision) return conflict;
            const placement = next(current.placement);
            if ('error' in placement) return placement;
            const updated = await tx.userKVStore.updateMany({
                where: { accountId, key, version: revision },
                data: { value: placementBytes(placement), version: { increment: 1 } },
            });
            return updated.count ? { ok: true, placement, revision: revision + 1 } : conflict;
        });
    }

    async function list(prefix: string, page: Page): Promise<GrowthRow[]> {
        const afterKey = page.afterId === undefined ? undefined : prefix + encodeId(page.afterId);
        return inReadSnapshot(async tx => {
            const rows = await tx.userKVStore.findMany({
                where: { accountId, key: { startsWith: prefix, gt: afterKey } },
                orderBy: { key: 'asc' }, take: page.take, select: { key: true, value: true },
            });
            return rows.map(({ key, value }) => {
                if (!value) throw new Error('Growth history row is missing content');
                return storedRowSchema.parse(JSON.parse(decryptString(keyPath(accountId, key), new Uint8Array(value)))).row;
            });
        });
    }

    return {
        async createPlacement(siteId, requested) {
            const placement = destinationSchema.parse(requested);
            const key = placementKey(siteId);
            assertUserKvKeyStorageAdmission(key, provider());
            try {
                await inTx(tx => tx.userKVStore.create({
                    data: { accountId, key, version: 1, value: placementBytes(placement) }, select: { id: true },
                }));
                return { ok: true, revision: 1, placement };
            } catch (error) {
                if (isPrismaErrorCode(error, 'P2002')) return conflict;
                throw error;
            }
        },
        readPlacement: siteId => inReadSnapshot(tx => readGrowthPlacementInTx(tx, accountId, siteId)),
        beginMove(siteId, revision, requested) {
            const to = destinationSchema.parse(requested);
            return move(siteId, revision, from => {
                if (to.kind !== 'cloud') return { ok: false, error: 'destination_unavailable' };
                return from.kind === 'machine' ? { kind: 'moving', from, to, imported: false } : conflict;
            });
        },
        async importSite(siteId, revision, rows) {
            const prefix = historyPrefix(siteId);
            return inTx(async tx => {
                const key = placementKey(siteId);
                const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
                if (!current || current.revision !== revision || current.placement.kind !== 'moving'
                    || current.placement.to.kind !== 'cloud') return conflict;
                if (current.placement.imported) return { ok: true };
                const inserts = rows.map(row => encodeRow(siteId, row));
                await tx.userKVStore.deleteMany({ where: { accountId, key: { startsWith: prefix } } });
                await tx.userKVStore.createMany({ data: inserts });
                await tx.userKVStore.update({
                    where: { accountId_key: { accountId, key } },
                    data: { value: placementBytes({ ...current.placement, imported: true }) },
                });
                return { ok: true };
            });
        },
        finishMove: (siteId, revision) => move(siteId, revision, current => {
            if (current.kind !== 'moving') return conflict;
            if (!current.imported) return { ok: false, error: 'import_required' };
            return current.to;
        }),
        writeSiteRows: (siteId, revision, rows) => inTx(async tx => {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'cloud') return conflict;
            for (const row of rows) {
                const data = encodeRow(siteId, row);
                await tx.userKVStore.upsert({
                    where: { accountId_key: { accountId, key: data.key } },
                    create: data, update: { value: data.value, version: { increment: 1 } }, select: { id: true },
                });
            }
            return { ok: true };
        }),
        listSiteRows: (siteId, kind, page) => list(`${historyPrefix(siteId)}${kind}/`, page),
    };
}

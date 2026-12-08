import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { canEditFailedScheduledPost, canReconcileScheduledPostOutcome, scheduledPosts } from '@happier-dev/plugins-social/scheduled-posts';

import { ACCOUNT_SCOPED_KV_RESERVED_PREFIX } from '@/app/kv/accountScopedKv';
import { acquireUserKvRowLockInTx } from '@/app/kv/kvMutate';
import { assertUserKvKeyStorageAdmission } from '@/app/kv/userKvKeyStorage';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { decryptString, encryptString } from '@/modules/encrypt';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';
import { resolveGrantableTeamForActorInTx } from '@/app/teams/queries';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';

export const growthPlacementDestinationSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('machine'), machineId: z.string().min(1) }),
    z.object({ kind: z.literal('cloud') }),
]);
const placementSchema = z.discriminatedUnion('kind', [
    ...growthPlacementDestinationSchema.options,
    z.object({
        kind: z.literal('moving'), from: growthPlacementDestinationSchema, to: growthPlacementDestinationSchema, imported: z.boolean(),
    }),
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
export const growthRowSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('crawl'), id: z.string().min(1), value: crawlValueSchema }),
    z.object({ kind: z.enum(['site', 'finding', 'diff', 'cruxWeek', 'gscDay', 'gscDimension']), id: z.string().min(1), value: z.json() }),
]);
const rowSchema = growthRowSchema;
const storedRowSchema = z.object({ v: z.literal(1), row: rowSchema });
const placementRevisionSchema = z.number().int().positive();
export const growthPlacementRecordSchema = z.object({ revision: placementRevisionSchema, placement: placementSchema });
const placementRefusalSchema = z.object({
    ok: z.literal(false),
    error: z.enum(['placement_conflict', 'import_required', 'destination_unavailable']),
});
export const growthPlacementResultSchema = z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), revision: placementRevisionSchema, placement: placementSchema }),
    placementRefusalSchema,
]);
export const growthPlacementTransferSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cloud'), revision: placementRevisionSchema, rows: z.array(rowSchema) }),
    z.strictObject({ kind: z.literal('machine'), revision: placementRevisionSchema }),
]);

export type GrowthPlacementDestination = z.infer<typeof growthPlacementDestinationSchema>;
export type GrowthPlacement = z.infer<typeof placementSchema>;
export type GrowthRow = z.infer<typeof rowSchema>;
export type GrowthSnapshotRef = z.infer<typeof snapshotRefSchema>;
export type CloudScheduledSocialPost = ReturnType<typeof scheduledPosts.schema.parse>;
export type CloudScheduledSocialPostRow = Readonly<{ value: CloudScheduledSocialPost; revision: number }>;
type ScheduledPostRefusal = Readonly<{ ok: false; error: 'placement_conflict' | 'plugin_collection_conflict' | 'scheduled_occurrence_mismatch' | 'team_forbidden' | 'scheduled_post_active' | 'scheduled_post_outcome_forbidden' }>;
type PlacementRecord = Readonly<{ revision: number; placement: GrowthPlacement }>;
type PlacementRefusal = Readonly<z.infer<typeof placementRefusalSchema>>;
type PlacementResult = Readonly<z.infer<typeof growthPlacementResultSchema>>;
type WriteResult = Readonly<{ ok: true }> | PlacementRefusal;
type Page = Readonly<{ take: number; afterId?: string }>;
type HistoryTransfer = Readonly<{ kind: 'cloud'; rows: readonly GrowthRow[] }> | Readonly<{ kind: 'machine' }>;
type MoveSitePlacementInput = Readonly<{
    siteId: string;
    revision: number;
    destination: GrowthPlacementDestination;
    /** A transfer coordinated outside Home acknowledges the already-started move revision. */
    transfer?: z.infer<typeof growthPlacementTransferSchema>;
    /**
     * Wait for admitted runs to settle, then transfer committed history. The Machine
     * acknowledges only after its import commits and uses (siteId, revision) to dedupe.
     */
    transferHistory?: (move: Readonly<{
        siteId: string;
        revision: number;
        from: GrowthPlacementDestination;
        to: GrowthPlacementDestination;
    }>) => Promise<HistoryTransfer>;
}>;

export interface GrowthStore {
    createScheduledSocialPost(value: CloudScheduledSocialPost): Promise<Readonly<{ ok: true; revision: number }> | ScheduledPostRefusal>;
    readScheduledSocialPost(id: string, scope?: Readonly<{ siteId: string; teamId: string | null }>): Promise<CloudScheduledSocialPostRow | null>;
    listScheduledSocialPosts(page: Page): Promise<Readonly<{ rows: CloudScheduledSocialPostRow[]; nextAfterId?: string }>>;
    putScheduledSocialPost(value: CloudScheduledSocialPost, expectedRevision: number): Promise<Readonly<{ ok: true; revision: number }> | ScheduledPostRefusal>;
    putAuthoringScheduledSocialPost(value: CloudScheduledSocialPost, expectedRevision: number): Promise<Readonly<{ ok: true; revision: number }> | ScheduledPostRefusal>;
    deleteScheduledSocialPost(id: string, expectedRevision: number): Promise<Readonly<{ ok: true }> | ScheduledPostRefusal>;
    createPlacement(siteId: string, placement: GrowthPlacementDestination): Promise<PlacementResult>;
    readPlacement(siteId: string): Promise<PlacementRecord | null>;
    beginMove(siteId: string, revision: number, destination: GrowthPlacementDestination): Promise<PlacementResult>;
    importSite(siteId: string, revision: number, rows: readonly GrowthRow[]): Promise<WriteResult>;
    finishMove(siteId: string, revision: number): Promise<PlacementResult>;
    moveSitePlacement(input: MoveSitePlacementInput): Promise<PlacementResult>;
    writeSiteRows(siteId: string, revision: number, rows: readonly GrowthRow[]): Promise<WriteResult>;
    readSiteRow(siteId: string, kind: GrowthRow['kind'], id: string): Promise<GrowthRow | null>;
    writeGscSnapshot(siteId: string, revision: number, property: string, rows: readonly GrowthRow[]): Promise<WriteResult>;
    listSiteRows(siteId: string, kind: GrowthRow['kind'], page: Page): Promise<GrowthRow[]>;
}

const namespace = `${ACCOUNT_SCOPED_KV_RESERVED_PREFIX}growth/v1/`;
// LIKE prefixes contain only literal characters, including when a site ID contains '%' or '_'.
const encodeId = (id: string) => Buffer.from(id, 'utf8').toString('hex');
const placementKey = (siteId: string) => `${namespace}placement/${encodeId(siteId)}`;
const historyPrefix = (siteId: string) => `${namespace}history/${encodeId(siteId)}/`;
const scheduledSocialPrefix = `${namespace}scheduled-social/`;
const scheduledSocialKey = (id: string) => `${scheduledSocialPrefix}${encodeId(id)}`;
const conflict = { ok: false, error: 'placement_conflict' } as const;
const keyPath = (accountId: string, storageKey: string) => ['storage', 'growth', accountId, storageKey];
/** Read the sealed scheduled post inside the Automation claim transaction for receipt recovery. */
export async function readScheduledSocialPostInTx(tx: Tx, accountId: string, id: string): Promise<CloudScheduledSocialPostRow | null> {
    const key = scheduledSocialKey(id);
    const row = await tx.userKVStore.findUnique({ where: { accountId_key: { accountId, key } },
        select: { version: true, value: true } });
    return row?.value ? { value: scheduledPosts.schema.parse(JSON.parse(decryptString(keyPath(accountId, key),
        new Uint8Array(row.value)))), revision: row.version } : null;
}

const sameDestination = (placement: GrowthPlacement, destination: GrowthPlacementDestination) =>
    placement.kind === 'cloud' ? destination.kind === 'cloud'
        : placement.kind === 'machine' && destination.kind === 'machine' && placement.machineId === destination.machineId;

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
/** Freeze the placement decision in the same transaction that admits a due occurrence. */
export function readGrowthPlacementForAdmissionInTx(tx: Tx, accountId: string, siteId: string) {
    return lockGrowthPlacementInTx(tx, accountId, siteId);
}

export function createHostedGrowthStore(accountId: string): GrowthStore {
    const placementBytes = (placement: GrowthPlacement) =>
        new TextEncoder().encode(JSON.stringify({ v: 1, placement }));
    const provider = () => getDbProviderFromEnv(process.env, 'postgres');

    const decodeScheduledSocial = (key: string, value: Uint8Array): CloudScheduledSocialPost =>
        scheduledPosts.schema.parse(JSON.parse(decryptString(keyPath(accountId, key), value)));
    const encodeScheduledSocial = (value: CloudScheduledSocialPost) => {
        const parsed = scheduledPosts.schema.parse(value);
        const key = scheduledSocialKey(parsed.id);
        assertUserKvKeyStorageAdmission(key, provider());
        return { key, value: encryptString(keyPath(accountId, key), JSON.stringify(parsed)) };
    };
    const readScheduledSocialInTx = (tx: Tx, id: string) => readScheduledSocialPostInTx(tx, accountId, id);
    const activeScheduledSocialRunInTx = (tx: Tx, id: string) => tx.automationRun.findFirst({
        where: { accountId, cloudJobKind: 'social_publish', cloudScheduledPostId: id,
            state: { in: ['queued', 'claimed', 'running'] } }, select: { id: true },
    });
    const samePostExceptOutcome = (a: CloudScheduledSocialPost, b: CloudScheduledSocialPost) => {
        const { outcome: _aOutcome, ...aRest } = a;
        const { outcome: _bOutcome, ...bRest } = b;
        return isDeepStrictEqual(aRest, bRest);
    };

    const putScheduledSocial = (value: CloudScheduledSocialPost, expectedRevision: number, authoring: boolean) =>
        inTx(async tx => {
            const parsed = scheduledPosts.schema.parse(value);
            if (!parsed.cloudCredential) return { ok: false, error: 'scheduled_occurrence_mismatch' } as const;
            const current = await readScheduledSocialInTx(tx, parsed.id);
            if (!current || current.revision !== expectedRevision) return { ok: false, error: 'plugin_collection_conflict' } as const;
            if (parsed.siteId !== current.value.siteId || (parsed.teamId ?? null) !== (current.value.teamId ?? null)
                || parsed.account.service.pluginId !== current.value.account.service.pluginId
                || parsed.account.service.localId !== current.value.account.service.localId
                || parsed.account.accountId !== current.value.account.accountId) {
                return { ok: false, error: 'scheduled_occurrence_mismatch' } as const;
            }
            if (authoring) {
                if (await activeScheduledSocialRunInTx(tx, parsed.id)) return { ok: false, error: 'scheduled_post_active' } as const;
                const next = parsed.outcome;
                const prior = current.value.outcome;
                const sameContent = samePostExceptOutcome(parsed, current.value);
                const nextStatus = next && typeof next === 'object' && !Array.isArray(next) ? next.status : null;
                const disabledAutomation = nextStatus === 'cancelled' && parsed.automationId
                    ? await tx.automation.findFirst({ where: { id: parsed.automationId, accountId,
                        enabled: false }, select: { id: true } }) : null;
                const reconciliation = sameContent && (canReconcileScheduledPostOutcome(prior)
                    || prior === null && current.value.automationId === null)
                    && (nextStatus === 'published' || nextStatus === 'failed' || nextStatus === 'outcome_unknown');
                const valid = prior === null
                    ? next === null || sameContent && nextStatus === 'cancelled' && next !== null
                        && typeof next === 'object' && !Array.isArray(next) && Object.keys(next).length === 1
                        && !!disabledAutomation || reconciliation
                    : canEditFailedScheduledPost(prior) && next === null || reconciliation;
                if (!valid) return { ok: false, error: 'scheduled_post_outcome_forbidden' } as const;
            }
            const encoded = encodeScheduledSocial(parsed);
            const updated = await tx.userKVStore.updateMany({ where: { accountId, key: encoded.key,
                version: expectedRevision }, data: { value: encoded.value, version: { increment: 1 } } });
            return updated.count ? { ok: true, revision: expectedRevision + 1 } as const
                : { ok: false, error: 'plugin_collection_conflict' } as const;
        });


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

    function beginMove(siteId: string, revision: number, requested: GrowthPlacementDestination) {
        const to = growthPlacementDestinationSchema.parse(requested);
        return move(siteId, revision, from => {
            if (from.kind === 'moving' || from.kind === to.kind) return conflict;
            return { kind: 'moving', from, to, imported: false };
        });
    }

    function finishMove(siteId: string, revision: number) {
        return move(siteId, revision, current => {
            if (current.kind !== 'moving') return conflict;
            if (!current.imported) return { ok: false, error: 'import_required' };
            return current.to;
        });
    }

    function completeHistoryTransfer(siteId: string, revision: number, transfer: HistoryTransfer): Promise<WriteResult> {
        return inTx(async tx => {
            const key = placementKey(siteId);
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'moving'
                || current.placement.to.kind !== transfer.kind) return conflict;
            if (current.placement.imported) return { ok: true };
            if (transfer.kind === 'cloud') {
                const inserts = transfer.rows.map(row => encodeRow(siteId, row));
                await tx.userKVStore.deleteMany({ where: { accountId, key: { startsWith: historyPrefix(siteId) } } });
                await tx.userKVStore.createMany({ data: inserts });
            }
            await tx.userKVStore.update({
                where: { accountId_key: { accountId, key } },
                data: { value: placementBytes({ ...current.placement, imported: true }) },
            });
            return { ok: true };
        });
    }

    const readPlacement = (siteId: string) => inReadSnapshot(tx => readGrowthPlacementInTx(tx, accountId, siteId));

    return {
        async createScheduledSocialPost(value) {
            try {
                return await inTx(async tx => {
                    const parsed = scheduledPosts.schema.parse(value);
                    if (!parsed.siteId || !parsed.cloudCredential) return { ok: false, error: 'scheduled_occurrence_mismatch' } as const;
                    if (parsed.outcome !== null) return { ok: false, error: 'scheduled_post_outcome_forbidden' } as const;
                    if ((await lockGrowthPlacementInTx(tx, accountId, parsed.siteId))?.placement.kind !== 'cloud') {
                        return { ok: false, error: 'placement_conflict' } as const;
                    }
                    if (parsed.teamId && !await resolveGrantableTeamForActorInTx(tx, {
                        actorAccountId: accountId, teamId: parsed.teamId })) return { ok: false, error: 'team_forbidden' } as const;
                    const encoded = encodeScheduledSocial(parsed);
                    await tx.userKVStore.create({ data: { accountId, key: encoded.key, value: encoded.value, version: 1 },
                        select: { id: true } });
                    return { ok: true, revision: 1 } as const;
                });
            } catch (error) {
                if (isPrismaErrorCode(error, 'P2002')) return { ok: false, error: 'plugin_collection_conflict' } as const;
                throw error;
            }
        },
        readScheduledSocialPost: (id, scope) => inReadSnapshot(async tx => {
            const row = await readScheduledSocialInTx(tx, id);
            return row && (!scope || row.value.siteId === scope.siteId && (row.value.teamId ?? null) === scope.teamId)
                ? row : null;
        }),
        listScheduledSocialPosts: page => inReadSnapshot(async tx => {
            const rows = await tx.userKVStore.findMany({ where: { accountId, key: { startsWith: scheduledSocialPrefix,
                ...(page.afterId === undefined ? {} : { gt: scheduledSocialKey(page.afterId) }) } },
                orderBy: { key: 'asc' }, take: page.take, select: { key: true, value: true, version: true } });
            const mapped = rows.map(row => {
                if (!row.value) throw new Error('Cloud scheduled Social row is missing content');
                return { value: decodeScheduledSocial(row.key, new Uint8Array(row.value)), revision: row.version };
            });
            return { rows: mapped, ...(mapped.length === page.take ? { nextAfterId: mapped.at(-1)!.value.id } : {}) };
        }),
        putScheduledSocialPost: (value, expectedRevision) => putScheduledSocial(value, expectedRevision, false),
        putAuthoringScheduledSocialPost: (value, expectedRevision) => putScheduledSocial(value, expectedRevision, true),
        deleteScheduledSocialPost: (id, expectedRevision) => inTx(async tx => {
            if (await activeScheduledSocialRunInTx(tx, id)) return { ok: false, error: 'scheduled_post_active' } as const;
            const deleted = await tx.userKVStore.deleteMany({ where: { accountId, key: scheduledSocialKey(id),
                version: expectedRevision } });
            return deleted.count ? { ok: true } : { ok: false, error: 'plugin_collection_conflict' };
        }),
        async createPlacement(siteId, requested) {
            const placement = growthPlacementDestinationSchema.parse(requested);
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
        readPlacement,
        beginMove,
        importSite: (siteId, revision, rows) => completeHistoryTransfer(siteId, revision, { kind: 'cloud', rows }),
        finishMove,
        async moveSitePlacement({ siteId, revision, destination, transfer, transferHistory }) {
            if (transfer && (transfer.revision !== revision + 1 || transfer.kind !== destination.kind)) return conflict;
            const current = await readPlacement(siteId);
            if (!current) return conflict;
            if (current.revision === revision + 2 && sameDestination(current.placement, destination)) {
                return { ok: true, ...current };
            }
            const moving = current.revision === revision && !transfer
                ? await beginMove(siteId, revision, destination)
                : { ok: true as const, ...current };
            if (!moving.ok) return moving;
            if (moving.revision !== revision + 1 || moving.placement.kind !== 'moving'
                || !sameDestination(moving.placement.to, destination)) return conflict;
            if (!moving.placement.imported) {
                const { from, to } = moving.placement;
                const history = transfer ?? await transferHistory?.({ siteId, revision: moving.revision, from, to });
                if (!history) return moving;
                const imported = await completeHistoryTransfer(siteId, moving.revision, history);
                if (!imported.ok) return imported;
            }
            return finishMove(siteId, moving.revision);
        },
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
        readSiteRow: (siteId, kind, id) => inReadSnapshot(async tx => {
            const key = `${historyPrefix(siteId)}${kind}/${encodeId(id)}`;
            const record = await tx.userKVStore.findUnique({
                where: { accountId_key: { accountId, key } }, select: { value: true },
            });
            return record?.value
                ? storedRowSchema.parse(JSON.parse(decryptString(keyPath(accountId, key), new Uint8Array(record.value)))).row
                : null;
        }),
        writeGscSnapshot: (siteId, revision, property, rows) => inTx(async tx => {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'cloud') return conflict;
            const encoded = rows.map(row => encodeRow(siteId, row));
            const propertyPrefix = JSON.stringify([property]).slice(0, -1) + ',';
            await tx.userKVStore.deleteMany({ where: { accountId,
                key: { startsWith: `${historyPrefix(siteId)}gscDimension/${encodeId(propertyPrefix)}` } } });
            for (const data of encoded.filter((_, index) => rows[index]?.kind !== 'gscDimension')) {
                await tx.userKVStore.upsert({ where: { accountId_key: { accountId, key: data.key } },
                    create: data, update: { value: data.value, version: { increment: 1 } }, select: { id: true } });
            }
            const dimensions = encoded.filter((_, index) => rows[index]?.kind === 'gscDimension');
            // Four columns per row; 100 rows stay below SQLite's 999-parameter floor.
            for (let offset = 0; offset < dimensions.length; offset += 100) {
                await tx.userKVStore.createMany({ data: dimensions.slice(offset, offset + 100) });
            }
            const hint = { pluginDomain: 'dataKv' as const, pluginId: SEO_PLUGIN_ID, full: true as const };
            await markAccountChanged(tx, { accountId, kind: 'pluginDomain',
                entityId: buildPluginDomainAccountChangeEntityId(hint), hint });
            return { ok: true };
        }),
        listSiteRows: (siteId, kind, page) => list(`${historyPrefix(siteId)}${kind}/`, page),
    };
}

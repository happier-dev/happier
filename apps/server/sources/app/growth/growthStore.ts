import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import type { BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { StoredCloudMediaHandoffsSchema, type StoredCloudMediaHandoff } from '@/app/automations/automationCloudMediaHandoffs';
import { readCloudSocialRunTarget, readCloudSocialScheduledPostIds } from '@/app/automations/automationCloudSocialTarget';
import {
    canEditFailedScheduledPost, canReconcileScheduledPostOutcome, describeBrokerSocialPart, scheduledPosts,
    selectedScheduledDraft, selectedScheduledOutcome, SOCIAL_BROKER_PUBLISH_ACTION_ID, SOCIAL_PLUGIN_ID, withScheduledOutcome,
} from '@happier-dev/plugins-social/scheduled-posts';

import { ACCOUNT_SCOPED_KV_RESERVED_PREFIX } from '@/app/kv/accountScopedKv';
import { acquireUserKvRowLockInTx } from '@/app/kv/kvMutate';
import { assertUserKvKeyStorageAdmission, MYSQL_USER_KV_KEY_MAX_CHARACTERS } from '@/app/kv/userKvKeyStorage';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { decryptString, encryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type ResolvedTransactionResult, type Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { isPrismaErrorCode, prismaRuntime } from '@/storage/prisma';
import { admitHostedGrowthSocialScheduleInTx } from '@/app/plans/accountPlanEntitlement';
import { resolveGrantableTeamForActorInTx } from '@/app/teams/queries';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { requireHostedGrowthPlacementPlanInTx } from '@/app/plans/accountPlanEntitlement';
import { readMachineAvailabilityStateInTx } from '@/app/machines/machineStateGuards';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import {
    growthPlacementDestinationSchema,
    growthPlacementHasCloudHistory,
    growthPlacementRefusalSchema,
    growthPlacementResultSchema,
    growthPlacementSchema,
    growthPlacementTransferSchema,
    growthRowSchema,
    type GrowthBingObservation,
    type GrowthPlacement,
    type GrowthPlacementDestination,
    type GrowthRow,
    type GrowthSiteEraseResult,
    type GrowthSiteRowsSelection,
} from '@happier-dev/protocol/growth/growthPlacementV1';
import { readEmptyDeployPageStarts, readReplacedTransferredGscRows } from '@happier-dev/plugins-seo/hosted';
import { SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import {
    growthGscDayRowPrefix, growthGscDimensionRowId, growthGscDimensionRowPrefix, growthGscLegacyDimensionRowPrefix, growthGscRowV1Schema, growthGscSyncStateRowId,
    growthGscWindowV1Schema, previousGrowthGscWindow, type GrowthGscRowV1, type GrowthGscWindow,
} from '@happier-dev/protocol/growth/gscRowsV1';

export { growthPlacementDestinationSchema, growthPlacementRecordSchema, growthPlacementResultSchema,
    growthPlacementTransferSchema, growthRowSchema } from '@happier-dev/protocol/growth/growthPlacementV1';
const placementSchema = growthPlacementSchema;
const storedPlacementSchema = z.object({ v: z.literal(1), placement: placementSchema });
const rowSchema = growthRowSchema;
const storedRowSchema = z.object({ v: z.literal(1), row: rowSchema });
export type { GrowthPlacementDestination, GrowthPlacement, GrowthRow, GrowthSnapshotRef } from '@happier-dev/protocol/growth/growthPlacementV1';
export type CloudScheduledSocialPost = ReturnType<typeof scheduledPosts.schema.parse>;
export type CloudScheduledSocialPostRow = Readonly<{ value: CloudScheduledSocialPost; revision: number }>;
type ScheduledPostRefusal = Extract<Awaited<ReturnType<typeof admitHostedGrowthSocialScheduleInTx>>, { ok: false }> | Readonly<{ ok: false; error: 'placement_conflict' | 'plugin_collection_conflict' | 'scheduled_occurrence_mismatch' | 'team_forbidden' | 'scheduled_post_active' | 'scheduled_post_outcome_forbidden' }>;
type PlacementRecord = Readonly<{ revision: number; placement: GrowthPlacement }>;
type PlacementRefusal = Readonly<z.infer<typeof growthPlacementRefusalSchema>>;
type PlacementResult = Readonly<z.infer<typeof growthPlacementResultSchema>>;
export const growthPlacementMachineNotFoundSchema = z.object({ ok: z.literal(false), error: z.literal('machine_not_found') });
const machineNotFound = { ok: false, error: 'machine_not_found' } as const satisfies z.infer<typeof growthPlacementMachineNotFoundSchema>;
type PlacementAdmissionRefusal = PlacementRefusal | typeof machineNotFound;
type PlacementAdmissionResult = PlacementResult | typeof machineNotFound;
type WriteResult = Readonly<{ ok: true }> | PlacementRefusal;
type Page = Readonly<{ take: number; afterId?: string; idPrefix?: string }>;
type GscDayValue = Extract<GrowthGscRowV1, { kind: 'gscDay' }>['value'];
type GscDimensionValue = Extract<GrowthGscRowV1, { kind: 'gscDimension' }>['value'];
export type GscSnapshot = Readonly<{
    property: string;
    window: GrowthGscWindow;
    latestFinalDate: string | null;
    syncedAt: number;
    daily: readonly Omit<GscDayValue, 'property' | 'syncedAt'>[];
    dimensions: readonly (Omit<GscDimensionValue, 'property' | 'dimension' | 'syncedAt' | keyof GrowthGscWindow>
        & { dimension: 'query' | 'page' })[];
    queryPages?: readonly Omit<GscDimensionValue, 'property' | 'dimension' | 'syncedAt' | keyof GrowthGscWindow>[];
    eligibleDeployPageStarts?: readonly string[];
    deployPages?: readonly Readonly<{
        window: GrowthGscWindow;
        pages: readonly Omit<GscDimensionValue, 'dimension' | 'property' | 'syncedAt' | keyof GrowthGscWindow>[];
    }>[];
}>;
type MoveSitePlacementInput = Readonly<{
    siteId: string;
    revision: number;
    destination: GrowthPlacementDestination;
    /** A transfer coordinated outside Home acknowledges the already-started move revision. */
    transfer?: z.infer<typeof growthPlacementTransferSchema>;
    termsAcceptance?: HostedTermsAcceptance;
}>;

export interface GrowthStore {
    createScheduledSocialPost(value: CloudScheduledSocialPost): Promise<Readonly<{ ok: true; revision: number }> | ScheduledPostRefusal>;
    readScheduledSocialPost(id: string, scope?: Readonly<{ siteId: string; teamId: string | null }>): Promise<CloudScheduledSocialPostRow | null>;
    listScheduledSocialPosts(page: Page): Promise<Readonly<{ rows: CloudScheduledSocialPostRow[]; nextAfterId?: string }>>;
    readScheduledSocialPosts(ids: readonly string[], scope: Readonly<{ siteId: string; teamId: string | null }>): Promise<ReadonlyMap<string, CloudScheduledSocialPostRow>>;
    readScheduledSocialPostRevision(id: string): Promise<number | null>;
    listScheduledSocialPostMetadata(page: Page): Promise<Readonly<{ count: number; nextAfterId?: string }>>;
    putScheduledSocialPost(value: CloudScheduledSocialPost, expectedRevision: number): Promise<Readonly<{ ok: true; revision: number }> | ScheduledPostRefusal>;
    putAuthoringScheduledSocialPost(value: CloudScheduledSocialPost, expectedRevision: number): Promise<Readonly<{ ok: true; revision: number }> | ScheduledPostRefusal>;
    deleteScheduledSocialPost(id: string, expectedRevision: number): Promise<Readonly<{ ok: true }> | ScheduledPostRefusal>;
    createPlacement(siteId: string, placement: GrowthPlacementDestination): Promise<PlacementAdmissionResult>;
    readPlacement(siteId: string): Promise<PlacementRecord | null>;
    eraseSite(siteId: string): Promise<GrowthSiteEraseResult>;
    beginMove(siteId: string, revision: number, destination: GrowthPlacementDestination): Promise<PlacementAdmissionResult>;
    importCloudPage(siteId: string, revision: number, rows: readonly GrowthRow[]): Promise<WriteResult>;
    finishCloudImport(siteId: string, revision: number): Promise<WriteResult>;
    finishMove(siteId: string, revision: number): Promise<PlacementResult>;
    moveSitePlacement(input: MoveSitePlacementInput): Promise<PlacementAdmissionResult>;
    writeSiteRows(siteId: string, revision: number, rows: readonly GrowthRow[]): Promise<WriteResult>;
    writeBingObservation(siteId: string, revision: number, observation: GrowthBingObservation): Promise<WriteResult>;
    writeCrawlRowsInTx(tx: Tx, siteId: string, revision: number, crawlId: string, rows: readonly GrowthRow[]): Promise<WriteResult>;
    compareAndSetSeoReceiptInTx(tx: Tx, siteId: string, revision: number,
        expected: GrowthRow | null, next: Extract<GrowthRow, { kind: 'seoHistory' }>): Promise<boolean>;
    readSiteRow(siteId: string, kind: GrowthRow['kind'], id: string): Promise<GrowthRow | null>;
    writeGscSnapshotInTx(tx: Tx, siteId: string, revision: number, snapshot: GscSnapshot): Promise<WriteResult>;
    listSiteRows(siteId: string, kind: GrowthRow['kind'], page: GrowthSiteRowsSelection): Promise<GrowthRow[]>;
    listPlacedSiteRows(siteId: string, kind: GrowthRow['kind'], page: GrowthSiteRowsSelection): Promise<GrowthRow[] | null>;
    countPlacedSiteRows(siteId: string, kind: GrowthRow['kind'], idPrefix: string): Promise<number | null>;
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
const namespace = `${ACCOUNT_SCOPED_KV_RESERVED_PREFIX}growth/v1/`;
// LIKE prefixes contain only literal characters, including when a site ID contains '%' or '_'.
const encodeId = (id: string) => Buffer.from(id, 'utf8').toString('hex');
const placementKey = (siteId: string) => `${namespace}placement/${encodeId(siteId)}`;
const historyPrefix = (siteId: string) => `${namespace}history/${encodeId(siteId)}/`;
const historyKindPrefix = (siteId: string, kind: GrowthRow['kind']) => `${historyPrefix(siteId)}${kind}/`;

// Leave room for one marker and the SHA-256 hex digest. The leading hex
// still orders different groups by ID and keeps ordinary history prefixes indexed.
const historyKeyStemLength = MYSQL_USER_KV_KEY_MAX_CHARACTERS - 1 - (256 / 4);
const historyKeyMarker = 'g'; // sorts after hex digits on each supported database
const historyKeyGroup = (key: string, prefix: string) => {
    const stemLength = Math.max(prefix.length, historyKeyStemLength);
    return key.length > stemLength ? key.slice(0, stemLength) + historyKeyMarker : undefined;
};

function historyKey(prefix: string, id: string) {
    const key = prefix + encodeId(id);
    const group = historyKeyGroup(key, prefix);
    return group ? group + createHash('sha256').update(id).digest('hex') : key;
}

function orderHistoryRows(rows: GrowthRow[]): GrowthRow[] {
    return rows.map(row => ({ row, id: encodeId(row.id) }))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        .map(({ row }) => row);
}
const hostedDeployReviewKey = (siteId: string) => `${namespace}deploy-review/${encodeId(siteId)}`;
const scheduledSocialPrefix = `${namespace}scheduled-social/`;
const scheduledSocialKey = (id: string) => `${scheduledSocialPrefix}${encodeId(id)}`;

function scheduledSocialPage(accountId: string, page: Page) {
    return { where: { accountId, key: { startsWith: scheduledSocialPrefix,
        ...(page.afterId === undefined ? {} : { gt: scheduledSocialKey(page.afterId) }) } },
        orderBy: { key: 'asc' }, take: page.take } as const;
}

function scheduledSocialCursor(rows: readonly { key: string }[], take: number): { nextAfterId?: string } {
    const last = rows.at(-1);
    return last && rows.length === take
        ? { nextAfterId: Buffer.from(last.key.slice(scheduledSocialPrefix.length), 'hex').toString('utf8') } : {};
}
const conflict = { ok: false, error: 'placement_conflict' } as const;
const keyPath = (accountId: string, storageKey: string) => ['storage', 'growth', accountId, storageKey];
const sameDestination = (placement: GrowthPlacement, destination: GrowthPlacementDestination) =>
    placement.kind === 'cloud' ? destination.kind === 'cloud'
        : placement.kind === 'machine' && destination.kind === 'machine' && placement.machineId === destination.machineId;

const hostedDeployReviewSchema = z.object({ artifactId: z.string(), createdAt: z.number() });

/** Keep the last hosted review across schedules and History placements. */
export async function resolveHostedDeployReviewInTx(tx: Tx, accountId: string, siteId: string,
    written?: z.infer<typeof hostedDeployReviewSchema>,
): Promise<z.infer<typeof hostedDeployReviewSchema> | null> {
    const key = hostedDeployReviewKey(siteId);
    const where = { accountId_key: { accountId, key } };
    if (written) {
        assertUserKvKeyStorageAdmission(key, getDbProviderFromEnv(process.env, 'postgres'));
        const value = Buffer.from(encryptString(keyPath(accountId, key), JSON.stringify(written)));
        await tx.userKVStore.upsert({ where, create: { accountId, key, value }, update: { value } });
        return written;
    }
    const row = await tx.userKVStore.findUnique({ where, select: { value: true } });
    return row?.value ? hostedDeployReviewSchema.parse(JSON.parse(decryptString(
        keyPath(accountId, key), new Uint8Array(row.value),
    ))) : null;
}

/** Read the sealed scheduled post inside the Automation claim transaction for receipt recovery. */
export async function readScheduledSocialPostInTx(tx: Tx, accountId: string, id: string): Promise<CloudScheduledSocialPostRow | null> {
    const key = scheduledSocialKey(id);
    const row = await tx.userKVStore.findUnique({ where: { accountId_key: { accountId, key } },
        select: { version: true, value: true } });
    return row?.value ? { value: scheduledPosts.schema.parse(JSON.parse(decryptString(keyPath(accountId, key),
        new Uint8Array(row.value)))), revision: row.version } : null;
}

async function signalGrowthHistoryChanged(tx: Tx, accountId: string, pluginId: string) {
    // The Account feed compacts changes by plugin and domain. A full hint
    // invalidates all of that plugin's placed history reads after catch-up.
    const hint = { pluginDomain: 'dataKv' as const, pluginId, full: true as const };
    await markAccountChanged(tx, { accountId, kind: 'pluginDomain',
        entityId: buildPluginDomainAccountChangeEntityId(hint), hint });
}

export function signalSocialHistoryChanged(tx: Tx, accountId: string) {
    return signalGrowthHistoryChanged(tx, accountId, SOCIAL_PLUGIN_ID);
}

function isSocialPublicationInProgress(outcome: CloudScheduledSocialPost['outcome'] | undefined): boolean {
    return !!outcome && typeof outcome === 'object' && 'status' in outcome && 'code' in outcome
        && outcome.status === 'outcome_unknown' && outcome.code === 'publish_in_progress';
}

function didSocialPublicationSettle(
    outcome: CloudScheduledSocialPost['outcome'] | undefined, previous: CloudScheduledSocialPost['outcome'] | undefined,
): boolean {
    return outcome != null && !isSocialPublicationInProgress(outcome) && !isDeepStrictEqual(outcome, previous);
}

export async function hasActiveScheduledSocialRunInTx(
    tx: Tx, accountId: string, ids: readonly string[], automationId: string | null, causeKind?: 'manual',
): Promise<boolean> {
    const target = { cloudScheduledPostId: { in: [...ids] } };
    const active = await tx.automationRun.findMany({
        where: { accountId, cloudJobKind: 'social_publish',
            ...(automationId ? { OR: [target, { automationId }] } : target),
            ...(causeKind ? { causeKind } : {}), state: { in: ['queued', 'claimed', 'running'] } },
        select: { causeKind: true, cloudScheduledPostId: true, cloudGrowthTarget: true, admittedPresetPlacement: true },
    });
    return active.some(run => readCloudSocialRunTarget(run)?.postIds.some(id => ids.includes(id)));
}

/** Check the one-shot for an active manual Run and project any activated draft before admitting another. */
export async function projectActivatedScheduledSocialDraftInTx(
    tx: Tx, accountId: string, automationId: string, id: string, reviewedRevision?: number,
    selection?: Readonly<{ removed: boolean; hasMediaHandoffs: boolean; press: BrokerPressV1 | undefined;
        siteId: string | null; teamId: string | null }>,
): Promise<'currentness_conflict' | 'target_unavailable' | { mediaHandoffs: StoredCloudMediaHandoff[] } | undefined> {
    const row = await readScheduledSocialPostInTx(tx, accountId, id);
    if (!row || row.value.automationId !== automationId) {
        return reviewedRevision === undefined && !selection?.removed ? undefined : 'target_unavailable';
    }
    // A previously admitted manual Run can still read this post at claim time.
    if (await hasActiveScheduledSocialRunInTx(tx, accountId, [id], automationId, 'manual')) return 'currentness_conflict';
    if (!row.value.approvedDrafts && reviewedRevision === undefined && !selection?.removed) return;
    const schedule = await tx.automationTrigger.findFirst({
        where: { automationId, kind: 'schedule', scheduleKind: 'once', deletedAt: null },
        select: { revision: true },
    });
    const draft = schedule && selectedScheduledDraft(row.value, schedule.revision);
    if (reviewedRevision !== undefined && (draft ? schedule.revision : row.value.activeDraftRevision) !== reviewedRevision) {
        return 'currentness_conflict';
    }

    if (selection?.removed) {
        const { press, siteId, teamId } = selection;
        const { brokerPublication: pin, outcome } = row.value;
        // A settled sibling keeps its last approved copy after it leaves the due target list.
        if (row.value.siteId !== siteId || (row.value.teamId ?? null) !== teamId
            || !press?.schedulePermission || !pin || press.brokerId !== pin.brokerId
            || press.schedulePermission.permissionId !== pin.permission.permissionId
            || press.schedulePermission.permissionDigest !== pin.permission.permissionDigest
            || press.entries[0]?.entryDigest !== pin.entryDigest
            || !outcome || typeof outcome !== 'object' || !('status' in outcome) || outcome.status !== 'partial'
            || !('brokerOperationId' in outcome) || typeof outcome.brokerOperationId !== 'string') return 'target_unavailable';

        if (!row.value.parts.some(part => part.media?.length)) return { mediaHandoffs: [] };
        // The schedule's current handoffs belong to its waiting targets. Recover
        // this copy's original handoffs from the Run whose partial receipt it holds.
        const previousRuns = await tx.automationRun.findMany({
            where: { accountId, automationId, cloudSiteId: siteId, cloudTeamId: teamId, cloudJobKind: 'social_publish',
                causeKind: 'manual', finishedAt: { not: null } },
            select: { causeKind: true, cloudScheduledPostId: true, cloudGrowthTarget: true,
                admittedPresetPlacement: true, cloudMediaHandoffs: true },
        });
        const previous = previousRuns.find(run => {
            const target = readCloudSocialRunTarget(run);
            return target?.press?.request.operationId === outcome.brokerOperationId && target?.postIds.includes(id);
        });
        const handoffs = StoredCloudMediaHandoffsSchema.safeParse(previous?.cloudMediaHandoffs);
        return handoffs.success
            ? { mediaHandoffs: handoffs.data.filter(({ handoff }) => handoff.binding.scheduledPostId === id) }
            : 'target_unavailable';
    }
    const { outcome, scheduledAt, parts } = row.value;
    if (selection && !selection.hasMediaHandoffs && !row.value.brokerPublication
        && reviewedRevision !== undefined && (!draft || draft.scheduledAt === scheduledAt)
        && row.value.siteId === selection.siteId && (row.value.teamId ?? null) === selection.teamId
        && outcome && typeof outcome === 'object' && 'status' in outcome && outcome.status === 'partial') {
        const attachments = parts.flatMap(part => part.media ?? []);
        if (attachments.length > 0) {
            // Moving the waiting targets replaces the schedule's media. The
            // selected partial post still uses its own original admitted slot.
            const previousRuns = await tx.automationRun.findMany({
                where: { accountId, automationId, cloudSiteId: selection.siteId, cloudTeamId: selection.teamId,
                    cloudJobKind: 'social_publish', errorCode: 'social_partial', finishedAt: { not: null },
                    OR: [{ causeKind: 'manual', cloudScheduledPostId: id },
                        { causeKind: 'trigger', causeScheduledFor: new Date(scheduledAt) }] },
                select: { cloudMediaHandoffs: true },
                orderBy: { finishedAt: 'desc' },
            });
            for (const previous of previousRuns) {
                const parsed = StoredCloudMediaHandoffsSchema.safeParse(previous.cloudMediaHandoffs);
                if (!parsed.success) continue;
                const handoffs = parsed.data.filter(({ handoff: { binding } }) => binding.scheduledPostId === id
                    && binding.scheduledAt === scheduledAt && binding.requesterAccountId === accountId
                    && binding.teamId === selection.teamId && binding.provider === row.value.account.service.localId);
                if (attachments.every(attachment => handoffs.some(({ handoff: { binding } }) =>
                    binding.artifactId === attachment.artifactId && binding.revision === attachment.artifactRevision?.bodyVersion))) {
                    return { mediaHandoffs: handoffs };
                }
            }
            return 'target_unavailable';
        }
    }
    if (!schedule || !draft || !row.value.approvedDrafts
        || (row.value.activeDraftRevision !== undefined && schedule.revision <= row.value.activeDraftRevision)) return;
    if (outcome && typeof outcome === 'object' && 'status' in outcome && outcome.status === 'cancelled') return;
    const next = withScheduledOutcome(row.value, selectedScheduledOutcome(row.value, schedule.revision), schedule.revision);
    const key = scheduledSocialKey(id);
    const updated = await tx.userKVStore.updateMany({
        where: { accountId, key, version: row.revision },
        data: { value: encryptString(keyPath(accountId, key), JSON.stringify(next)), version: { increment: 1 } },
    });
    if (updated.count !== 1) return 'target_unavailable';
    await signalSocialHistoryChanged(tx, accountId);
}

/** Restore the retained publication outcome while settling the admitted Cloud Run. */
export async function repairScheduledSocialPostReceiptInTx(tx: Tx, accountId: string, input: Readonly<{
    id: string; automationId: string; siteId: string; teamId: string | null;
    triggerRevision: number | null; outcome: unknown; press?: BrokerPressV1;
}>): Promise<boolean> {
    const current = await readScheduledSocialPostInTx(tx, accountId, input.id);
    if (!current || current.value.automationId !== input.automationId || current.value.siteId !== input.siteId
        || (current.value.teamId ?? null) !== input.teamId) return false;
    const row = current.value;
    const revision = input.triggerRevision ?? row.activeDraftRevision;
    const selected = revision === undefined ? undefined : row.approvedDrafts?.find(draft => draft.triggerRevision === revision);
    if (input.triggerRevision !== null && row.approvedDrafts && !selected) return false;
    // Older manual workers recorded their claim on the current projection only.
    const prior = input.triggerRevision === null ? row.outcome : selected ? selected.outcome : row.outcome;
    if (isDeepStrictEqual(prior, input.outcome)) return true;
    const draft = selected ?? row;
    if (!isSocialPublicationInProgress(prior) && !(prior == null && draft.brokerPublication)) {
        const { press, outcome } = input;
        if (press?.actionId !== SOCIAL_BROKER_PUBLISH_ACTION_ID || !draft.brokerPublication
            || !prior || typeof prior !== 'object' || !('status' in prior) || prior.status !== 'partial'
            || !('brokerOperationId' in prior) || typeof prior.brokerOperationId !== 'string'
            || !outcome || typeof outcome !== 'object' || !('status' in outcome)
            || (outcome.status !== 'published' && outcome.status !== 'partial' && outcome.status !== 'outcome_unknown')
            || !('brokerOperationId' in outcome) || outcome.brokerOperationId !== press.operationId
            || outcome.brokerOperationId === prior.brokerOperationId) return false;
        // The admitted press binds the exact partial operation and reviewed
        // copy that the Broker continued before Home retained this receipt.
        const digest = computeActionInputApprovalDigestV1(press.actionId, {
            continuationOperationId: prior.brokerOperationId,
            targets: [{ entryDigest: draft.brokerPublication.entryDigest,
                destination: row.account, parts: draft.parts.map(describeBrokerSocialPart) }],
        });
        if (digest !== press.inputDigest) return false;
    }
    const next = scheduledPosts.schema.parse(withScheduledOutcome(row, input.outcome, selected ? revision : undefined));
    const key = scheduledSocialKey(input.id);
    const updated = await tx.userKVStore.updateMany({ where: { accountId, key, version: current.revision },
        data: { value: encryptString(keyPath(accountId, key), JSON.stringify(next)), version: { increment: 1 } } });
    if (updated.count !== 1) return false;
    await signalSocialHistoryChanged(tx, accountId);
    return true;
}

async function readGrowthPlacementInTx(tx: Tx, accountId: string, siteId: string): Promise<PlacementRecord | null> {
    const row = await tx.userKVStore.findUnique({
        where: { accountId_key: { accountId, key: placementKey(siteId) } },
        select: { version: true, value: true },
    });
    if (!row?.value) return null;
    const { placement } = storedPlacementSchema.parse(JSON.parse(UTF8_DECODER.decode(row.value)));
    return { placement, revision: row.version };
}

async function lockGrowthPlacementInTx(tx: Tx, accountId: string, siteId: string) {
    if (!await acquireUserKvRowLockInTx(tx, { accountId, key: placementKey(siteId) })) return null;
    return readGrowthPlacementInTx(tx, accountId, siteId);
}

const placementBytes = (placement: GrowthPlacement) =>
    UTF8_ENCODER.encode(JSON.stringify({ v: 1, placement }));

async function transitionPlacement(tx: Tx, accountId: string, siteId: string,
    current: { revision: number; placement: GrowthPlacement }, placement: GrowthPlacement,
    afterTransition?: (tx: Tx, previous: GrowthPlacement) => Promise<void>,
): Promise<PlacementResult> {
    const updated = await tx.userKVStore.updateMany({
        where: { accountId, key: placementKey(siteId), version: current.revision },
        data: { value: placementBytes(placement), version: { increment: 1 } },
    });
    if (!updated.count) return conflict;
    await afterTransition?.(tx, current.placement);
    await signalGrowthHistoryChanged(tx, accountId, SEO_PLUGIN_ID);
    return { ok: true, placement, revision: current.revision + 1 };
}

function restoreMovingSourceInTx(tx: Tx, accountId: string, siteId: string,
    current: { revision: number; placement: Extract<GrowthPlacement, { kind: 'moving' }> },
) {
    const source = current.placement.from;
    return transitionPlacement(tx, accountId, siteId, current, source, source.kind === 'machine' ? async () => {
        await tx.userKVStore.deleteMany({ where: { accountId, key: { startsWith: historyPrefix(siteId) } } });
    } : undefined);
}

/** Freeze the placement decision in the same transaction that admits a due occurrence. */
export async function readGrowthPlacementForAdmissionInTx(tx: Tx, accountId: string, siteId: string) {
    const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
    if (!current || current.placement.kind !== 'moving' || current.placement.from.kind !== 'cloud') return current;
    const restored = await restoreMovingSourceInTx(tx, accountId, siteId, { revision: current.revision, placement: current.placement });
    return restored.ok ? { revision: restored.revision, placement: restored.placement } : null;
}

/**
 * Reserved UserKV keys reuse Account FK, indexed keys and transactional storage on all providers.
 * Placement contains non-content JSON. Consented Cloud history uses a separate at-rest key path;
 * rows are outside the Account E2EE content namespace and absent from generic KV routes.
 * Site rows carry Keyword List attachments. Account Collections own the lists themselves.
 */
export function createHostedGrowthStore(accountId: string): GrowthStore {
    const provider = () => getDbProviderFromEnv(process.env, 'postgres');

    const decodeScheduledSocial = (key: string, value: Uint8Array<ArrayBuffer>): CloudScheduledSocialPost =>
        scheduledPosts.schema.parse(JSON.parse(decryptString(keyPath(accountId, key), value)));
    const encodeScheduledSocial = (value: CloudScheduledSocialPost) => {
        const parsed = scheduledPosts.schema.parse(value);
        const key = scheduledSocialKey(parsed.id);
        assertUserKvKeyStorageAdmission(key, provider());
        return { key, value: encryptString(keyPath(accountId, key), JSON.stringify(parsed)) };
    };
    const readScheduledSocialInTx = (tx: Tx, id: string) => readScheduledSocialPostInTx(tx, accountId, id);
    const siteScheduledSocialRowsInTx = async (tx: Tx, siteId: string) => {
        const rows = await tx.userKVStore.findMany({ where: { accountId, key: { startsWith: scheduledSocialPrefix } },
            select: { key: true, value: true } });
        return rows.flatMap(({ key, value }) => {
            if (!value) throw new Error('Cloud scheduled Social row is missing content');
            const post = decodeScheduledSocial(key, new Uint8Array(value));
            return post.siteId === siteId ? [{ key, post }] : [];
        });
    };
    const samePostExceptOutcome = (a: CloudScheduledSocialPost, b: CloudScheduledSocialPost) => {
        // The result is saved on the post and on the draft it belongs to.
        const content = ({ outcome: _outcome, approvedDrafts, ...rest }: CloudScheduledSocialPost) => ({ ...rest,
            approvedDrafts: approvedDrafts?.map(({ outcome: _draftOutcome, ...draft }) => draft) });
        return isDeepStrictEqual(content(a), content(b));
    };

    // A proposed draft is private until its trigger revision becomes current.
    const visibleAuthoring = ({ approvedDrafts: _drafts, outcome: _outcome, ...post }: CloudScheduledSocialPost) => post;

    const putScheduledSocial = (value: CloudScheduledSocialPost, expectedRevision: number, authoring: boolean) =>
        inTx(async tx => {
            const parsed = scheduledPosts.schema.parse(value);
            if (!parsed.cloudCredential && !parsed.brokerPublication) return { ok: false, error: 'scheduled_occurrence_mismatch' } as const;
            const current = await readScheduledSocialInTx(tx, parsed.id);
            if (!current || current.revision !== expectedRevision) return { ok: false, error: 'plugin_collection_conflict' } as const;
            if (parsed.siteId !== current.value.siteId || (parsed.teamId ?? null) !== (current.value.teamId ?? null)
                || parsed.account.service.pluginId !== current.value.account.service.pluginId
                || parsed.account.service.localId !== current.value.account.service.localId
                || parsed.account.accountId !== current.value.account.accountId) {
                return { ok: false, error: 'scheduled_occurrence_mismatch' } as const;
            }
            if (authoring) {
                if (isDeepStrictEqual(parsed, current.value)) return { ok: true, revision: current.revision } as const;
                const next = parsed.outcome;
                const prior = current.value.outcome;
                const sameContent = samePostExceptOutcome(parsed, current.value);
                const nextStatus = next && typeof next === 'object' && 'status' in next ? next.status : null;
                const cancellation = prior === null && sameContent && nextStatus === 'cancelled'
                    && next !== null && typeof next === 'object' && !Array.isArray(next) && Object.keys(next).length === 1;
                const automation = cancellation && parsed.automationId
                    ? await tx.automation.findFirst({ where: { id: parsed.automationId, accountId,
                        cloudJobKind: 'social_publish', cloudSiteId: parsed.siteId, cloudTeamId: parsed.teamId ?? null },
                        select: { cloudScheduledPostId: true, cloudGrowthTarget: true } }) : null;
                const postIds = automation ? readCloudSocialScheduledPostIds(automation) : null;
                const boundCancellation = postIds?.includes(parsed.id) === true;
                const reconciliation = sameContent && (canReconcileScheduledPostOutcome(prior)
                    || prior === null && current.value.automationId === null)
                    && (nextStatus === 'published' || nextStatus === 'failed' || nextStatus === 'outcome_unknown');
                const valid = prior === null
                    ? next === null || boundCancellation || reconciliation
                    : canEditFailedScheduledPost(prior) && next === null || reconciliation;
                if (await hasActiveScheduledSocialRunInTx(tx, accountId, [parsed.id], current.value.automationId)) {
                    return { ok: false, error: 'scheduled_post_active' } as const;
                }
                if (!valid) return { ok: false, error: 'scheduled_post_outcome_forbidden' } as const;
                if (prior !== null && next === null && (!parsed.siteId
                    || (await readGrowthPlacementForAdmissionInTx(tx, accountId, parsed.siteId))?.placement.kind !== 'cloud')) {
                    return { ok: false, error: 'placement_conflict' } as const;
                }
            }
            const encoded = encodeScheduledSocial(parsed);
            const updated = await tx.userKVStore.updateMany({ where: { accountId, key: encoded.key,
                version: expectedRevision }, data: { value: encoded.value, version: { increment: 1 } } });
            if (!updated.count) return { ok: false, error: 'plugin_collection_conflict' } as const;
            const historyChanged = authoring && !isDeepStrictEqual(visibleAuthoring(parsed), visibleAuthoring(current.value));
            if (historyChanged || didSocialPublicationSettle(parsed.outcome, current.value.outcome)
                || (!authoring && parsed.approvedDrafts?.some(draft => didSocialPublicationSettle(draft.outcome,
                    current.value.approvedDrafts?.find(prior => prior.triggerRevision === draft.triggerRevision)?.outcome)))) {
                await signalSocialHistoryChanged(tx, accountId);
            }
            return { ok: true, revision: expectedRevision + 1 } as const;
        });

    function prepareRow(siteId: string, input: GrowthRow) {
        const row = rowSchema.parse(input);
        const key = historyKey(historyKindPrefix(siteId, row.kind), row.id);
        assertUserKvKeyStorageAdmission(key, provider());
        return { key, row };
    }

    function encryptRow({ key, row }: ReturnType<typeof prepareRow>) {
        const value = encryptString(keyPath(accountId, key), JSON.stringify({ v: 1, row }));
        return { accountId, key, version: 1, value };
    }

    function encodeRow(siteId: string, input: GrowthRow) {
        return encryptRow(prepareRow(siteId, input));
    }

    type EncodedGrowthRow = ReturnType<typeof encodeRow>;

    // Keep SQL bind-bounded chunks sequential inside the placement transaction.
    async function runBatches<T>(batches: readonly (readonly T[])[], query: (batch: readonly T[]) => Promise<unknown>) {
        for (const batch of batches) await query(batch);
    }

    async function insertRows(tx: Tx, rows: readonly EncodedGrowthRow[]): Promise<void> {
        await runBatches(portableQueryChunks({ values: rows, bindingsPerValue: 6 }),
            data => tx.userKVStore.createMany({ data: [...data] }));
    }

    async function upsertRows(tx: Tx, rows: readonly EncodedGrowthRow[]): Promise<void> {
        const byKey = new Map<string, EncodedGrowthRow>();
        for (const row of rows) {
            byKey.set(row.key, { ...row, version: (byKey.get(row.key)?.version ?? 0) + 1 });
        }
        const { sql, identifier, mysql } = storageSql();
        const table = identifier('UserKVStore');
        const account = identifier('accountId');
        const key = identifier('key');
        const value = identifier('value');
        const version = identifier('version');
        const updatedAt = identifier('updatedAt');
        const onConflict = mysql
            ? sql.sql`ON DUPLICATE KEY UPDATE ${value} = VALUES(${value}),
                ${version} = ${version} + VALUES(${version}), ${updatedAt} = VALUES(${updatedAt})`
            : sql.sql`ON CONFLICT (${account}, ${key}) DO UPDATE SET ${value} = excluded.${value},
                ${version} = ${table}.${version} + excluded.${version}, ${updatedAt} = excluded.${updatedAt}`;
        const now = new Date();
        await runBatches(portableQueryChunks({ values: [...byKey.values()], bindingsPerValue: 7 }), batch => {
            const values = batch.map(row => sql.sql`(${randomUUID()}, ${row.accountId}, ${row.key}, ${row.value}, ${row.version}, ${now}, ${now})`);
            return tx.$executeRaw(sql.sql`INSERT INTO ${table}
                (${identifier('id')}, ${account}, ${key}, ${value}, ${version}, ${identifier('createdAt')}, ${updatedAt})
                VALUES ${sql.join(values)} ${onConflict}`);
        });
    }

    async function move<Refusal extends PlacementAdmissionRefusal>(
        siteId: string, revision: number,
        next: (placement: GrowthPlacement, tx: Tx) => GrowthPlacement | Refusal | Promise<GrowthPlacement | Refusal>,
        afterTransition?: (tx: Tx, previous: GrowthPlacement) => Promise<void>,
    ): Promise<ResolvedTransactionResult<PlacementResult | Refusal>> {
        return inTx(async tx => {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision) return conflict;
            const placement = await next(current.placement, tx);
            if ('error' in placement) return placement;
            return transitionPlacement(tx, accountId, siteId, current, placement, afterTransition);
        });
    }

    const decodeHistoryRow = ({ key, value }: { key: string; value: Uint8Array | null }) => {
        if (!value) throw new Error('Growth history row is missing content');
        return storedRowSchema.parse(JSON.parse(decryptString(keyPath(accountId, key), new Uint8Array(value)))).row;
    };

    const findHistoryRange = (tx: Tx, startsWith: string, gt?: string, take?: number) =>
        tx.userKVStore.findMany({ where: { accountId, key: { startsWith, gt } },
            orderBy: { key: 'asc' }, take, select: { key: true, value: true } });

    async function listInTx(tx: Tx, prefix: string, page: GrowthSiteRowsSelection): Promise<GrowthRow[]> {
        if ('ids' in page) {
            const keys = [...new Set(page.ids.map(id => historyKey(prefix, id)))].sort();
            const selected: GrowthRow[] = [];
            await runBatches(portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 1 }), async batch => {
                const rows = await tx.userKVStore.findMany({ where: { accountId, key: { in: [...batch] } },
                    orderBy: { key: 'asc' }, select: { key: true, value: true } });
                selected.push(...rows.map(decodeHistoryRow));
            });
            return keys.some(key => historyKeyGroup(key, prefix)) ? orderHistoryRows(selected) : selected;
        }
        const matchKey = prefix + encodeId(page.idPrefix ?? '');
        let afterKey = page.afterId === undefined ? undefined : prefix + encodeId(page.afterId);

        // A digest changes order only within its shared stem. Read the full
        // group when a cursor, prefix or page boundary falls inside it.
        const matchGroup = historyKeyGroup(matchKey, prefix);
        const afterGroup = afterKey === undefined ? undefined : historyKeyGroup(afterKey, prefix);
        if (matchGroup) {
            return orderHistoryRows((await findHistoryRange(tx, matchGroup)).map(decodeHistoryRow).filter(row => {
                const key = prefix + encodeId(row.id);
                return key.startsWith(matchKey) && (afterKey === undefined || key > afterKey);
            })).slice(0, page.take);
        }
        let leading: GrowthRow[] = [];
        if (afterGroup?.startsWith(matchKey)) {
            const cursor = afterKey!;
            leading = orderHistoryRows((await findHistoryRange(tx, afterGroup)).map(decodeHistoryRow)
                .filter(row => prefix + encodeId(row.id) > cursor)).slice(0, page.take);
        }
        if (afterGroup) afterKey = afterGroup + historyKeyMarker;
        const remaining = page.take - leading.length;
        if (!remaining) return leading;

        const rows = await findHistoryRange(tx, matchKey, afterKey, remaining);
        const last = rows.at(-1);
        const lastGroup = last && historyKeyGroup(last.key, prefix);
        const complete = lastGroup && rows.length === remaining
            ? rows.concat(await findHistoryRange(tx, lastGroup, last.key))
            : rows;
        const decoded = complete.map(decodeHistoryRow);
        return leading.concat(rows.some(row => historyKeyGroup(row.key, prefix))
            ? orderHistoryRows(decoded).slice(0, remaining) : decoded);
    }

    function beginMove(siteId: string, revision: number, requested: GrowthPlacementDestination,
        termsAcceptance?: HostedTermsAcceptance) {
        const to = growthPlacementDestinationSchema.parse(requested);
        return move(siteId, revision, async (from, tx) => {
            if (from.kind === 'moving' || from.kind === to.kind) return conflict;
            if (to.kind === 'machine') {
                const availability = await readMachineAvailabilityStateInTx({ tx, accountId, machineId: to.machineId });
                if (availability !== 'available') return machineNotFound;
                if ((await siteScheduledSocialRowsInTx(tx, siteId)).some(({ post }) => post.outcome === null)) {
                    return { ok: false, error: 'scheduled_posts_pending' } as const;
                }
                const active = await tx.automationRun.findFirst({ where: {
                    accountId, cloudSiteId: siteId, state: { in: ['queued', 'claimed', 'running'] },
                }, select: { id: true } });
                if (active) return { ok: false, error: 'growth_site_busy' } as const;
            }
            return { kind: 'moving', from, to, imported: false };
        }, to.kind === 'cloud' ? async tx => {
            await requireHostedGrowthPlacementPlanInTx(tx, accountId, process.env);
            await acceptHostedTermsOptInInTx(tx, { accountId, context: 'always_on', acceptance: termsAcceptance, env: process.env });
            await tx.userKVStore.deleteMany({ where: { accountId, key: { startsWith: historyPrefix(siteId) } } });
        } : undefined);
    }

    async function withdrawCloudHistory(tx: Tx, siteId: string, previous: GrowthPlacement) {
        if (previous.kind === 'moving' && previous.from.kind === 'cloud' && previous.to.kind === 'machine') {
            const cloudCrawls = { accountId, cloudSiteId: siteId, cloudJobKind: 'seo_crawl' as const };
            const withdrawTarget = { cloudGrowthTarget: prismaRuntime.DbNull };
            await tx.automation.updateMany({ where: cloudCrawls, data: withdrawTarget });
            await tx.automationRun.updateMany({ where: cloudCrawls, data: withdrawTarget });
            await tx.userKVStore.deleteMany({ where: { accountId, key: { startsWith: historyPrefix(siteId) } } });
        }
    }

    function finishMove(siteId: string, revision: number) {
        return move<PlacementRefusal>(siteId, revision, current => {
            if (current.kind !== 'moving') return conflict;
            if (!current.imported) return { ok: false, error: 'import_required' };
            return current.to;
        }, (tx, previous) => withdrawCloudHistory(tx, siteId, previous));
    }

    function markMoveImported(siteId: string, revision: number, targetKind: GrowthPlacementDestination['kind']): Promise<WriteResult> {
        return inTx(async tx => {
            const key = placementKey(siteId);
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'moving'
                || current.placement.to.kind !== targetKind) return conflict;
            if (current.placement.imported) return { ok: true };
            await tx.userKVStore.update({
                where: { accountId_key: { accountId, key } },
                data: { value: placementBytes({ ...current.placement, imported: true }) },
            });
            return { ok: true };
        });
    }

    const readPlacement = (siteId: string) => readGrowthPlacementInTx(db, accountId, siteId);

    const readSiteRowIn = async (client: Pick<Tx, 'userKVStore'>, siteId: string, kind: GrowthRow['kind'], id: string) => {
        const key = historyKey(historyKindPrefix(siteId, kind), id);
        const record = await client.userKVStore.findUnique({
            where: { accountId_key: { accountId, key } }, select: { value: true },
        });
        return record?.value
            ? storedRowSchema.parse(JSON.parse(decryptString(keyPath(accountId, key), new Uint8Array(record.value)))).row
            : null;
    };

    const writeCrawlRowsInTx = async (tx: Tx, siteId: string, revision: number, crawlId: string,
        rows: readonly GrowthRow[]): Promise<WriteResult> => {
        const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
        if (!current || current.revision !== revision || current.placement.kind !== 'cloud') return conflict;
        const prefix = historyPrefix(siteId);
        const crawlMemberPrefix = encodeId(`${JSON.stringify([crawlId]).slice(0, -1)},`);
        await tx.userKVStore.deleteMany({ where: { accountId, OR: [
            { key: `${prefix}crawl/${encodeId(crawlId)}` },
            { key: { startsWith: `${prefix}crawlPage/${crawlMemberPrefix}` } },
            { key: { startsWith: `${prefix}crawlLink/${crawlMemberPrefix}` } },
        ] } });
        const encoded = rows.map(row => encodeRow(siteId, row));
        await insertRows(tx, encoded);
        await signalGrowthHistoryChanged(tx, accountId, SEO_PLUGIN_ID);
        return { ok: true };
    };

    async function writeSiteRows(siteId: string, revision: number, rows: readonly GrowthRow[],
        replacement?: { idPrefix: string; replaces(row: Extract<GrowthRow, { kind: 'seoHistory' }>['value']['row']): boolean }): Promise<WriteResult> {
        return inTx(async tx => {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'cloud') return conflict;
            const incoming = new Map(rows.map(row => {
                const prepared = prepareRow(siteId, row);
                return [prepared.key, prepared] as const;
            }));
            const retainedKeys = new Set(incoming.keys());
            await runBatches(portableQueryChunks({ values: [...retainedKeys], bindingsPerValue: 1, fixedBindings: 1 }), async keys => {
                const stored = await tx.userKVStore.findMany({ where: { accountId, key: { in: [...keys] } },
                    select: { key: true, value: true } });
                for (const record of stored) {
                    if (isDeepStrictEqual(decodeHistoryRow(record), incoming.get(record.key)?.row)) incoming.delete(record.key);
                }
            });
            let removed = 0;
            if (replacement) {
                const stored = await tx.userKVStore.findMany({ where: { accountId,
                    key: { startsWith: historyKindPrefix(siteId, 'seoHistory') + encodeId(replacement.idPrefix) },
                }, select: { key: true, value: true } });
                const obsolete = stored.filter(record => {
                    // Prepared rows that matched a stored value were already removed from incoming.
                    if (retainedKeys.has(record.key)) return false;
                    const row = decodeHistoryRow(record);
                    return row.kind === 'seoHistory' && replacement.replaces(row.value.row);
                }).map(record => record.key);
                removed = obsolete.length;
                await runBatches(portableQueryChunks({ values: obsolete, bindingsPerValue: 1, fixedBindings: 1 }),
                    keys => tx.userKVStore.deleteMany({ where: { accountId, key: { in: [...keys] } } }));
            }
            if (incoming.size) {
                await upsertRows(tx, [...incoming.values()].map(encryptRow));
            }
            if (incoming.size || removed) await signalGrowthHistoryChanged(tx, accountId, SEO_PLUGIN_ID);
            return { ok: true };
        });
    }

    return {
        async createScheduledSocialPost(value) {
            try {
                return await inTx(async tx => {
                    const parsed = scheduledPosts.schema.parse(value);
                    if (!parsed.siteId || (!parsed.cloudCredential && !parsed.brokerPublication)) return { ok: false, error: 'scheduled_occurrence_mismatch' } as const;
                    if (parsed.outcome !== null) return { ok: false, error: 'scheduled_post_outcome_forbidden' } as const;
                    if ((await readGrowthPlacementForAdmissionInTx(tx, accountId, parsed.siteId))?.placement.kind !== 'cloud') {
                        return { ok: false, error: 'placement_conflict' } as const;
                    }
                    if (parsed.teamId && !await resolveGrantableTeamForActorInTx(tx, {
                        actorAccountId: accountId, teamId: parsed.teamId })) return { ok: false, error: 'team_forbidden' } as const;
                    const admission = await admitHostedGrowthSocialScheduleInTx(tx, accountId, process.env, new Date(), parsed.teamId);
                    if (!admission.ok) return admission;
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
        readScheduledSocialPost: async (id, scope) => {
            const row = await readScheduledSocialInTx(db, id);
            return row && (!scope || row.value.siteId === scope.siteId && (row.value.teamId ?? null) === scope.teamId)
                ? row : null;
        },
        async readScheduledSocialPosts(ids, scope) {
            const rows = await db.userKVStore.findMany({ where: { accountId, key: { in: ids.map(scheduledSocialKey) } },
                select: { key: true, value: true, version: true } });
            const matching = new Map<string, CloudScheduledSocialPostRow>();
            for (const row of rows) {
                if (!row.value) continue;
                const value = decodeScheduledSocial(row.key, new Uint8Array(row.value));
                if (value.siteId === scope.siteId && (value.teamId ?? null) === scope.teamId) {
                    matching.set(value.id, { value, revision: row.version });
                }
            }
            return matching;
        },
        listScheduledSocialPosts: async page => {
            const rows = await db.userKVStore.findMany({ ...scheduledSocialPage(accountId, page),
                select: { key: true, value: true, version: true } });
            const mapped = rows.map(row => {
                if (!row.value) throw new Error('Cloud scheduled Social row is missing content');
                return { value: decodeScheduledSocial(row.key, new Uint8Array(row.value)), revision: row.version };
            });
            return { rows: mapped, ...scheduledSocialCursor(rows, page.take) };
        },
        readScheduledSocialPostRevision: async id => {
            const row = await db.userKVStore.findUnique({ where: { accountId_key: { accountId, key: scheduledSocialKey(id) } },
                select: { version: true } });
            return row?.version ?? null;
        },
        listScheduledSocialPostMetadata: async page => {
            const rows = await db.userKVStore.findMany({ ...scheduledSocialPage(accountId, page), select: { key: true } });
            return { count: rows.length, ...scheduledSocialCursor(rows, page.take) };
        },
        putScheduledSocialPost: (value, expectedRevision) => putScheduledSocial(value, expectedRevision, false),
        putAuthoringScheduledSocialPost: (value, expectedRevision) => putScheduledSocial(value, expectedRevision, true),
        deleteScheduledSocialPost: (id, expectedRevision) => inTx(async tx => {
            const current = await readScheduledSocialInTx(tx, id);
            if (current && await hasActiveScheduledSocialRunInTx(tx, accountId, [id], current.value.automationId)) {
                return { ok: false, error: 'scheduled_post_active' } as const;
            }
            const deleted = await tx.userKVStore.deleteMany({ where: { accountId, key: scheduledSocialKey(id),
                version: expectedRevision } });
            return deleted.count ? { ok: true } : { ok: false, error: 'plugin_collection_conflict' };
        }),
        async createPlacement(siteId, requested) {
            const placement = growthPlacementDestinationSchema.parse(requested);
            const key = placementKey(siteId);
            assertUserKvKeyStorageAdmission(key, provider());
            try {
                return await inTx(async tx => {
                    if (placement.kind === 'machine') {
                        const availability = await readMachineAvailabilityStateInTx({ tx, accountId, machineId: placement.machineId });
                        if (availability !== 'available') return machineNotFound;
                    }
                    await tx.userKVStore.create({
                        data: { accountId, key, version: 1, value: placementBytes(placement) }, select: { id: true },
                    });
                    return { ok: true, revision: 1, placement } as const;
                });
            } catch (error) {
                if (isPrismaErrorCode(error, 'P2002')) return conflict;
                throw error;
            }
        },
        readPlacement,
        eraseSite: siteId => inTx(async tx => {
            // Placement admission and each Cloud writer share this lock.
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current) return { ok: true };
            if (current.placement.kind === 'moving') return conflict;
            const active = await tx.automationRun.findFirst({ where: { accountId, cloudSiteId: siteId,
                state: { in: ['queued', 'claimed', 'running'] } }, select: { id: true } });
            if (active) return { ok: false, error: 'growth_site_busy' };

            // Scheduled posts predate site-scoped keys and seal the site ID with their payload.
            const matchingKeys = (await siteScheduledSocialRowsInTx(tx, siteId)).map(({ key }) => key);
            await runBatches(portableQueryChunks({ values: matchingKeys, bindingsPerValue: 1, fixedBindings: 1 }),
                keys => tx.userKVStore.deleteMany({ where: { accountId, key: { in: [...keys] } } }));
            await tx.userKVStore.deleteMany({ where: { accountId,
                OR: [{ key: placementKey(siteId) }, { key: hostedDeployReviewKey(siteId) }, { key: { startsWith: historyPrefix(siteId) } }],
            } });
            return { ok: true };
        }),
        beginMove,
        importCloudPage: (siteId, revision, rows) => inTx(async tx => {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'moving'
                || current.placement.to.kind !== 'cloud' || current.placement.imported) return conflict;
            const encoded = rows.map(row => encodeRow(siteId, row));
            await runBatches(portableQueryChunks({ values: encoded, bindingsPerValue: 6, fixedBindings: 1 }), async page => {
                await tx.userKVStore.deleteMany({ where: { accountId, key: { in: page.map(row => row.key) } } });
                await tx.userKVStore.createMany({ data: [...page] });
            });
            return { ok: true };
        }),
        finishCloudImport: (siteId, revision) => markMoveImported(siteId, revision, 'cloud'),
        finishMove,
        async moveSitePlacement({ siteId, revision, destination, transfer, termsAcceptance }) {
            if (transfer) {
                if (transfer.revision !== revision + 1 || transfer.kind !== destination.kind) return conflict;
                return inTx(async tx => {
                    const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
                    if (!current) return conflict;
                    if (current.revision === revision + 2 && sameDestination(current.placement, destination)) return { ok: true, ...current };
                    if (current.revision !== transfer.revision || current.placement.kind !== 'moving'
                        || !sameDestination(current.placement.to, destination)) return conflict;
                    if (!current.placement.imported && transfer.kind !== 'machine') return conflict;
                    return transitionPlacement(tx, accountId, siteId, current, current.placement.to,
                        (transaction, previous) => withdrawCloudHistory(transaction, siteId, previous));
                });
            }
            const current = await readPlacement(siteId);
            if (!current) return conflict;
            if (current.revision === revision && current.placement.kind === 'moving'
                && sameDestination(current.placement.from, destination)) {
                return inTx(async tx => {
                    const pending = await lockGrowthPlacementInTx(tx, accountId, siteId);
                    if (!pending || pending.revision !== revision || pending.placement.kind !== 'moving'
                        || !sameDestination(pending.placement.from, destination)) return conflict;
                    return restoreMovingSourceInTx(tx, accountId, siteId, { revision, placement: pending.placement });
                });
            }
            if (current.revision === revision + 2 && sameDestination(current.placement, destination)) {
                return { ok: true, ...current };
            }
            const moving = current.revision === revision
                ? await beginMove(siteId, revision, destination, termsAcceptance)
                : { ok: true as const, ...current };
            if (!moving.ok) return moving;
            if (moving.revision !== revision + 1 || moving.placement.kind !== 'moving'
                || !sameDestination(moving.placement.to, destination)) return conflict;
            if (!moving.placement.imported) return moving;
            return finishMove(siteId, moving.revision);
        },
        writeSiteRows,
        async writeBingObservation(siteId, revision, observation) {
            const { projectHostedBingObservation } = await import('@happier-dev/plugins-seo/hosted');
            const batch = projectHostedBingObservation(siteId, observation, Date.now());
            return writeSiteRows(siteId, revision, batch.rows, batch);
        },
        writeCrawlRowsInTx,
        async compareAndSetSeoReceiptInTx(tx, siteId, revision, expected, next) {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'cloud') return false;
            if (!isDeepStrictEqual(await readSiteRowIn(tx, siteId, next.kind, next.id), expected)) return false;
            await upsertRows(tx, [encodeRow(siteId, next)]);
            await signalGrowthHistoryChanged(tx, accountId, SEO_PLUGIN_ID);
            return true;
        },
        readSiteRow: (siteId, kind, id) => readSiteRowIn(db, siteId, kind, id),
        writeGscSnapshotInTx: async (tx, siteId, revision, {
            property, window, latestFinalDate, syncedAt, daily, dimensions, queryPages, eligibleDeployPageStarts, deployPages = [],
        }) => {
            const current = await lockGrowthPlacementInTx(tx, accountId, siteId);
            if (!current || current.revision !== revision || current.placement.kind !== 'cloud') return conflict;
            const stateRowId = growthGscSyncStateRowId(property);
            const stateRow = { kind: 'site' as const, id: stateRowId, value: { property, latestFinalDate, syncedAt, ...window } };
            const stateKey = prepareRow(siteId, stateRow).key;
            const observationPrefixes = {
                query: growthGscDimensionRowPrefix(property, 'query', window),
                page: growthGscDimensionRowPrefix(property, 'page', window),
            };
            const prepareDimension = (prefix: string, value: GscDimensionValue) => prepareRow(siteId, {
                kind: 'gscDimension', id: growthGscDimensionRowId(prefix, value.key), value,
            });
            const prepared = daily.map(value => prepareRow(siteId, {
                kind: 'gscDay', id: growthGscDayRowPrefix(property) + value.date, value: { ...value, property, syncedAt },
            }));
            const existing = new Map<string, GrowthRow>();
            await runBatches(portableQueryChunks({ values: [stateKey, ...prepared.map(({ key }) => key)], bindingsPerValue: 1, fixedBindings: 1 }), async keys => {
                const found = await tx.userKVStore.findMany({ where: { accountId, key: { in: [...keys] } },
                    select: { key: true, value: true } });
                for (const stored of found) existing.set(stored.key, decodeHistoryRow(stored));
            });
            const previousState = existing.get(stateKey)?.value;
            const previousWindow = growthGscWindowV1Schema.safeParse(previousState);
            const previousQueryPageWindow = growthGscWindowV1Schema.safeParse(previousState && typeof previousState === 'object'
                && 'queryPageWindow' in previousState ? previousState.queryPageWindow : undefined);
            const queryPageWindow = queryPages === undefined
                ? (previousQueryPageWindow.success ? previousQueryPageWindow.data : undefined) : window;
            const eligibleStarts = eligibleDeployPageStarts && new Set(eligibleDeployPageStarts);
            const emptyStarts = new Set(readEmptyDeployPageStarts(previousState).filter(start => !eligibleStarts || eligibleStarts.has(start)));
            for (const { window, pages } of deployPages) {
                if (pages.length) emptyStarts.delete(window.windowStart);
                else emptyStarts.add(window.windowStart);
            }
            const state = prepareRow(siteId, { ...stateRow, value: { ...stateRow.value,
                ...(queryPageWindow ? { queryPageWindow } : {}),
                ...(emptyStarts.size ? { emptyDeployPageStarts: [...emptyStarts].sort() } : {}),
            } });
            prepared.push(state);
            const dimensionKey = (prefix: string) => `${historyPrefix(siteId)}gscDimension/${encodeId(prefix)}`;
            const deployWindows = deployPages.map(observation => ({
                ...observation, prefix: growthGscDimensionRowPrefix(property, 'page', observation.window),
            }));
            const prefixes = new Set([observationPrefixes.query, observationPrefixes.page,
                ...deployWindows.map(observation => observation.prefix),
                previousWindow.success
                    ? growthGscDimensionRowPrefix(property, 'page', previousWindow.data)
                    : growthGscLegacyDimensionRowPrefix(property),
            ]);
            if (queryPages !== undefined) prefixes.add(growthGscDimensionRowPrefix(property, 'query_page'));
            const previousDimensions = await tx.userKVStore.findMany({ where: { accountId,
                OR: [...prefixes].map(prefix => ({ key: { startsWith: dimensionKey(prefix) } })),
            }, select: { key: true, value: true } });
            const retainedFrom = previousGrowthGscWindow(window).windowStart;
            const transferred = await readReplacedTransferredGscRows({
                listSiteRows: (id, kind, page) => listInTx(tx, historyKindPrefix(id, kind), page),
            }, siteId, property, window, queryPages !== undefined, deployWindows.map(observation => observation.window));
            const transferPrefix = historyKindPrefix(siteId, 'seoHistory');
            const removedDimensions = new Set(transferred.map(row => historyKey(transferPrefix, row.id)));
            for (const stored of previousDimensions) {
                const { key } = stored;
                const row = decodeHistoryRow(stored);
                existing.set(key, row);
                removedDimensions.add(key);
                if (previousWindow.success || !key.startsWith(dimensionKey(growthGscLegacyDimensionRowPrefix(property)))) continue;
                // The old property snapshot stores one observation under undated keys.
                const legacy = growthGscRowV1Schema.safeParse(row);
                if (!legacy.success || legacy.data.kind !== 'gscDimension' || legacy.data.value.dimension !== 'query') continue;
                const observation = legacy.data.value;
                if (observation.windowStart >= retainedFrom && observation.windowEnd < window.windowEnd) {
                    const priorPrefix = growthGscDimensionRowPrefix(property, 'query', observation);
                    prepared.push(prepareDimension(priorPrefix, observation));
                }
            }
            prepared.push(...dimensions.map(value => prepareDimension(
                observationPrefixes[value.dimension], { ...value, property, syncedAt, ...window },
            )));
            if (queryPages !== undefined) {
                const prefix = growthGscDimensionRowPrefix(property, 'query_page', window);
                for (const value of queryPages) prepared.push(prepareDimension(prefix,
                    { ...value, dimension: 'query_page', property, syncedAt, ...window }));
            }
            for (const { prefix, window: period, pages } of deployWindows) {
                for (const value of pages) prepared.push(prepareDimension(prefix,
                    { ...value, dimension: 'page', property, syncedAt, ...period }));
            }
            const withoutSyncTime = (row: GrowthRow) => {
                const value = row.value;
                if (!value || typeof value !== 'object' || Array.isArray(value) || !('syncedAt' in value)) return row;
                const { syncedAt: _syncedAt, ...stableValue } = value;
                return { ...row, value: stableValue };
            };
            const changed = prepared.filter(({ key, row }) => {
                removedDimensions.delete(key);
                const stored = existing.get(key);
                return !stored || !isDeepStrictEqual(withoutSyncTime(stored), withoutSyncTime(row));
            });
            if (!changed.length && !removedDimensions.size) return { ok: true };
            if (!changed.includes(state)) changed.push(state);
            await runBatches(portableQueryChunks({ values: [...removedDimensions], bindingsPerValue: 1, fixedBindings: 1 }),
                keys => tx.userKVStore.deleteMany({ where: { accountId, key: { in: [...keys] } } }));
            // Only observations that can serve the current window or its immediate predecessor remain.
            if (previousWindow.success && previousWindow.data.windowStart < window.windowStart) {
                await tx.userKVStore.deleteMany({ where: { accountId, OR: (['query', 'page'] as const).map(dimension => {
                    const prefix = growthGscDimensionRowPrefix(property, dimension);
                    return { key: { startsWith: dimensionKey(prefix), lt: dimensionKey(prefix + JSON.stringify(retainedFrom)) } };
                }) } });
            }
            await upsertRows(tx, changed.map(encryptRow));
            await signalGrowthHistoryChanged(tx, accountId, SEO_PLUGIN_ID);
            return { ok: true };
        },
        listSiteRows: (siteId, kind, page) => inReadSnapshot(tx => listInTx(tx, historyKindPrefix(siteId, kind), page)),
        listPlacedSiteRows: (siteId, kind, page) => inReadSnapshot(async tx => {
            const placement = await readGrowthPlacementInTx(tx, accountId, siteId);
            if (!growthPlacementHasCloudHistory(placement)) return null;
            return listInTx(tx, historyKindPrefix(siteId, kind), page);
        }),
        countPlacedSiteRows: (siteId, kind, idPrefix) => inReadSnapshot(async tx => {
            const placement = await readGrowthPlacementInTx(tx, accountId, siteId);
            if (!growthPlacementHasCloudHistory(placement)) return null;
            const prefix = historyKindPrefix(siteId, kind);
            const matchKey = prefix + encodeId(idPrefix);
            const group = historyKeyGroup(matchKey, prefix);
            if (group) {
                return (await findHistoryRange(tx, group)).filter(record => decodeHistoryRow(record).id.startsWith(idPrefix)).length;
            }
            return tx.userKVStore.count({ where: { accountId, key: { startsWith: matchKey } } });
        }),
    };
}

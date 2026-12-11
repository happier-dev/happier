import type { TransactionClient } from '@/storage/prisma';
import type { ProviderAccountUsagePageProjectionDemandV1Schema, ProviderAccountUsagePageProjectionWriteV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import type { z } from 'zod/mini';
import { type StoredProviderAccountUsagePageProjectionV1Schema,
    type ProviderAccountUsagePageProjectionCoverageV1Schema, type ProviderAccountUsagePageProjectionPrefixReadV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { ProviderAccountUsagePayloadInvariantError } from './types';
import { readProviderAccountUsageRecordWithCurrentGuard, parseStoredProviderAccountUsagePageProjection, publishProviderAccountUsagePageProjectionIfCurrent, type CapturedProviderAccountUsageRecord } from './recordStorage';
import { isAccountScopedBlobCiphertextForKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { log } from '@/utils/logging/log';
import { readProviderAccountUsageHistoryCoverage, sameProviderAccountUsageHistoryCoverage as sameCoverage } from './historyCoverage';

type ProjectionStorage = Pick<TransactionClient, 'providerAccountUsageRecord' | 'providerAccountUsageHistory' | '$queryRaw'>;
type ProjectionWrite = z.infer<typeof ProviderAccountUsagePageProjectionWriteV1Schema>;
type StoredProjection = z.infer<typeof StoredProviderAccountUsagePageProjectionV1Schema>;

export async function readProviderAccountUsagePageProjection(
    params: Readonly<{ accountId: string; recordId: string; projection?: z.infer<typeof ProviderAccountUsagePageProjectionDemandV1Schema>;
        heldProjection?: z.infer<typeof ProviderAccountUsagePageProjectionCoverageV1Schema> }>,
    storage: ProjectionStorage,
    admitted?: Readonly<{ projection?: StoredProjection }>,
): Promise<{ projection: StoredProjection | null; complete: boolean; prefix?: z.infer<typeof ProviderAccountUsagePageProjectionPrefixReadV1Schema> }> {
    const missing = (reason: 'absent' | 'range' | 'prefix') => {
        // The HTTP null is deliberately unchanged. Record only the admission
        // branch: protected content and Account credentials never enter logs.
        log({ module: 'provider-account-usage', event: 'page_projection_read',
            recordId: params.recordId, range: params.projection?.range, reason });
        return { projection: null, complete: false };
    };
    const projection = admitted ? admitted.projection : await readStoredPageProjection(params, storage);
    if (!projection) return missing('absent');
    if (projection.recordId !== params.recordId) throw new ProviderAccountUsagePayloadInvariantError('Invalid B page projection');
    // A document read validates its own stored range. A demand read additionally
    // checks coverage for the caller's range; both use this same prefix owner.
    const demand = params.projection ?? projection.demand;
    if (projection.demand.range.startAtMs > demand.range.startAtMs) return missing('range');
    // A changed prefix needs a full backfill. Appending only a tail would lose
    // a late/backdated accepted observation or retain a removed witness.
    if (!await hasAcceptedPrefix(params, projection, storage)) return missing('prefix');
    const frontier = projection.frontier;
    // The accepted prefix already proves the count through its frontier. Only
    // an observation after that frontier can make the requested range incomplete.
    // Bound the timestamp at the frontier as well as the tie-break predicate so
    // the existing record/time index can seek directly to the remaining tail.
    const tail = await storage.providerAccountUsageHistory.findFirst({ where: {
        accountId: params.accountId, recordId: params.recordId,
        observedAt: { gte: new Date(Math.max(projection.demand.range.startAtMs, frontier?.observedAtMs ?? projection.demand.range.startAtMs)),
            lt: new Date(Math.max(projection.demand.range.endAtMs, demand.range.endAtMs)) },
        ...(frontier ? { OR: [
            { observedAt: { gt: new Date(frontier.observedAtMs) } },
            { observedAt: new Date(frontier.observedAtMs), id: { gt: frontier.id } },
        ] } : {}),
    }, orderBy: [{ observedAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    const complete = tail === null;
    const held = params.heldProjection;
    // Revalidate the caller's actual prefix, not merely the current writer's
    // frontier. Backdated/removed witnesses require the ordinary full read.
    const prefix = held && held.contentMode === projection.content.t
        && held.demand.range.startAtMs === projection.demand.range.startAtMs
        && held.observationCount <= projection.observationCount
        && (held.demand.range.endAtMs === projection.demand.range.endAtMs
            && sameCoverage(held, projection)
            || await hasAcceptedPrefix(params, held, storage))
        ? { held, complete: complete && held.observationCount === projection.observationCount,
            published: { demand: projection.demand, frontier: projection.frontier,
                observationCount: projection.observationCount, contentMode: projection.content.t } }
        : undefined;
    return { projection, complete, ...(prefix ? { prefix } : {}) };
}

async function readStoredPageProjection(params: Readonly<{ accountId: string; recordId: string }>, storage: ProjectionStorage) {
    const row = await storage.providerAccountUsageRecord.findUnique({
        where: { accountId_recordId: { accountId: params.accountId, recordId: params.recordId } }, select: { metadata: true, pageProjection: true },
    });
    return row ? parseStoredProviderAccountUsagePageProjection(row) : undefined;
}

async function hasAcceptedPrefix(params: Readonly<{ accountId: string; recordId: string }>,
    value: Pick<ProjectionWrite, 'demand' | 'frontier' | 'observationCount'>, storage: ProjectionStorage) {
    const coverage = await readProviderAccountUsageHistoryCoverage({ ...params,
        range: value.demand.range, through: value.frontier ?? undefined }, storage);
    return sameCoverage(value, coverage);
}

/** Called only after qualified source/Account-mode admission, in that transaction. */
export async function writeProviderAccountUsagePageProjection(
    params: Readonly<{ accountId: string; value: ProjectionWrite }>,
    storage: ProjectionStorage,
    admitted?: CapturedProviderAccountUsageRecord,
): Promise<StoredProjection | null> {
    const { value } = params;
    // Capture the parent before its history. Any later accepted observation or
    // metadata writer changes this same full-content guard before we publish.
    const captured = admitted ?? await readProviderAccountUsageRecordWithCurrentGuard({ accountId: params.accountId, recordId: value.recordId }, storage);
    if (!captured) return null;
    const coverage = await readProviderAccountUsageHistoryCoverage({ accountId: params.accountId,
        recordId: value.recordId, range: value.demand.range }, storage);
    if (!sameCoverage(value, coverage)) return null;
    const publish = async (value: StoredProjection) => {
        const updated = await publishProviderAccountUsagePageProjectionIfCurrent({ accountId: params.accountId, recordId: value.recordId, value }, captured, storage);
        return updated ? value : null;
    };
    const reuse = (retained: StoredProjection) => captured.hasLegacyPageProjection ? publish(retained) : retained;
    const retained = captured.record.metadata?.pageProjection;
    if (retained && retained.encoding === value.encoding && retained.content.t === value.content.t
        && (retained.content.t === 'plain' || isAccountScopedBlobCiphertextForKind({
            kind: 'provider_account_usage_page_projection', ciphertext: retained.content.c }))) {
        if (retained.recordId !== value.recordId) throw new ProviderAccountUsagePayloadInvariantError('Invalid B page projection');
        // Accepted history determines the document. Ciphertext changes when
        // another client seals the same facts; it is not a material revision.
        const publishedRange = retained.demand.range;
        const requestedRange = value.demand.range;
        if (publishedRange.startAtMs === requestedRange.startAtMs && publishedRange.endAtMs <= requestedRange.endAtMs) {
            if (sameCoverage(retained, coverage) && (publishedRange.endAtMs === requestedRange.endAtMs
                || !retained.frontier || retained.frontier.observedAtMs < publishedRange.endAtMs)) return reuse(retained);
        } else {
            const existing = await readProviderAccountUsagePageProjection({ accountId: params.accountId,
                recordId: value.recordId, projection: value.demand }, storage, { projection: retained });
            if (existing.complete && existing.projection) return reuse(existing.projection);
        }
    }
    return publish(value);
}

import type { ExternalSessionOperationSocketResponseErrorCodeV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { ExternalSessionOperationSocketBatchItemV1Schema, makeExternalSessionHistoricalImportBatchIdV1 } from '@happier-dev/protocol/sessions/external/operationActionsV1';
import type { ExternalSessionOperationSocketBatchItemV1, ExternalSessionRequiredItemDiagnosticV1, ExternalSessionRequiredItemFailuresV1 } from '@happier-dev/protocol/sessions';

import type {
    ExternalSessionOperationOwnedWorkspaceMediaPath,
    ExternalSessionOperationPrivateStagingStore,
} from './operationPrivateStaging';

export const EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP =
    EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1;

type HistoricalImportBatchWriteResult =
    | Readonly<{
        ok: true;
        batchId: string;
        acceptedThroughServerSeq: number;
    }>
    | Readonly<{
        ok: false;
        error: ExternalSessionOperationSocketResponseErrorCodeV1;
    }>;

export type ExternalSessionHistoricalImportReplay = Readonly<{
    /**
     * The only execution entry point. Constructing this owner or discovering durable staging
     * never resumes work; the operation owner must call this from explicit operation Resume.
     */
    resume(operationId: string): Promise<
        | Readonly<{
            status: 'completed';
            acceptedThroughServerSeq: number | null;
        }>
        | Readonly<{
            status: 'awaiting_user_resume';
            reason:
                | 'staging_missing'
                | 'capture_incomplete'
                | 'staging_incomplete'
                | 'historical_import_failed'
                | 'required_items_failed';
            acceptedThroughServerSeq: number | null;
            requiredItemFailures?: ExternalSessionRequiredItemFailuresV1;
            publicationErrorCode?: ExternalSessionOperationSocketResponseErrorCodeV1;
        }>
        | Readonly<{
            status: 'discard_required';
            acceptedThroughServerSeq: number | null;
        }>
    >;
}>;

type HistoricalImportBatch = Readonly<{
    batchId: string;
    items: readonly ExternalSessionOperationSocketBatchItemV1[];
}>;

function isWellFormedUnicode(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
        const codeUnit = value.charCodeAt(index);
        if (codeUnit >= 0xD800 && codeUnit <= 0xDBFF) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xDC00 && next <= 0xDFFF)) return false;
            index += 1;
            continue;
        }
        if (codeUnit >= 0xDC00 && codeUnit <= 0xDFFF) return false;
    }
    return true;
}

function containsOnlyWellFormedUnicode(value: unknown): boolean {
    if (typeof value === 'string') return isWellFormedUnicode(value);
    if (Array.isArray(value)) return value.every(containsOnlyWellFormedUnicode);
    if (value === null || typeof value !== 'object') return true;
    return Object.entries(value).every(
        ([key, entry]) => isWellFormedUnicode(key) && containsOnlyWellFormedUnicode(entry),
    );
}

type PreparedHistoricalImportItemResult =
    | Readonly<{
        ok: true;
        item: ExternalSessionOperationSocketBatchItemV1;
        cleanup?: () => Promise<void>;
        workspaceMedia?: readonly ExternalSessionOperationOwnedWorkspaceMediaPath[];
    }>
    | Readonly<{
        ok: false;
        category: 'record' | 'media' | 'conversion';
    }>;

export type ExternalSessionHistoricalImportPreparationPhase = Readonly<{
    prepareStagedItem(
        value: unknown,
    ): Promise<PreparedHistoricalImportItemResult>;
    revalidateBeforeBatchEffect?(): Promise<void>;
}>;

async function readBatchItems(
    values: readonly unknown[],
    prepareStagedItem?: (
        value: unknown,
    ) => Promise<PreparedHistoricalImportItemResult>,
): Promise<Readonly<{
    items: readonly Readonly<{
        item: ExternalSessionOperationSocketBatchItemV1;
        sourceItemIndex: number;
        cleanup?: () => Promise<void>;
        workspaceMedia?: readonly ExternalSessionOperationOwnedWorkspaceMediaPath[];
    }>[];
    recordFailureIndexes: readonly number[];
    mediaFailureIndexes: readonly number[];
    conversionFailureIndexes: readonly number[];
}>> {
    const items: Array<Readonly<{
        item: ExternalSessionOperationSocketBatchItemV1;
        sourceItemIndex: number;
        cleanup?: () => Promise<void>;
        workspaceMedia?: readonly ExternalSessionOperationOwnedWorkspaceMediaPath[];
    }>> = [];
    const recordFailureIndexes: number[] = [];
    const mediaFailureIndexes: number[] = [];
    const conversionFailureIndexes: number[] = [];
    for (const [sourceItemIndex, value] of values.entries()) {
        const prepared = prepareStagedItem
            ? await prepareStagedItem(value)
            : { ok: true as const, item: value as ExternalSessionOperationSocketBatchItemV1 };
        if (!prepared.ok) {
            if (prepared.category === 'media') mediaFailureIndexes.push(sourceItemIndex);
            else if (prepared.category === 'conversion') conversionFailureIndexes.push(sourceItemIndex);
            else recordFailureIndexes.push(sourceItemIndex);
            continue;
        }
        const parsed = ExternalSessionOperationSocketBatchItemV1Schema.safeParse(prepared.item);
        if (!parsed.success || !containsOnlyWellFormedUnicode(parsed.data)) {
            await prepared.cleanup?.();
            recordFailureIndexes.push(sourceItemIndex);
            continue;
        }
        items.push(Object.freeze({
            item: parsed.data,
            sourceItemIndex,
            ...(prepared.cleanup ? { cleanup: prepared.cleanup } : {}),
            ...(prepared.workspaceMedia ? { workspaceMedia: prepared.workspaceMedia } : {}),
        }));
    }
    return Object.freeze({
        items: Object.freeze(items),
        recordFailureIndexes: Object.freeze(recordFailureIndexes),
        mediaFailureIndexes: Object.freeze(mediaFailureIndexes),
        conversionFailureIndexes: Object.freeze(conversionFailureIndexes),
    });
}

function preparedReplayMatchesCurrentItem(
    prepared: ExternalSessionOperationSocketBatchItemV1,
    current: ExternalSessionOperationSocketBatchItemV1,
): boolean {
    return prepared.localId === current.localId
        && prepared.sidechainId === current.sidechainId
        && prepared.messageRole === current.messageRole
        && prepared.sourceCreatedAtMs === current.sourceCreatedAtMs
        && prepared.sourceUpdatedAtMs === current.sourceUpdatedAtMs
        && prepared.content.t === 'encrypted'
        && current.content.t === 'encrypted';
}

async function restorePreparedReplayItems(input: Readonly<{
    preparedItems: readonly unknown[];
    current: Awaited<ReturnType<typeof readBatchItems>>;
}>): Promise<Awaited<ReturnType<typeof readBatchItems>>> {
    const prepared = await readBatchItems(input.preparedItems);
    if (
        prepared.recordFailureIndexes.length > 0
        || prepared.mediaFailureIndexes.length > 0
        || prepared.conversionFailureIndexes.length > 0
        || prepared.items.length !== input.current.items.length
        || prepared.items.some((entry, index) => !preparedReplayMatchesCurrentItem(
            entry.item,
            input.current.items[index]!.item,
        ))
    ) {
        throw new Error('external_session_historical_import_prepared_replay_conflict');
    }
    return Object.freeze({
        ...input.current,
        items: Object.freeze(input.current.items.map((entry, index) => {
            const { toolOutputPart: _currentPart, legacyInlineContentDigest, ...current } = entry.item;
            const stored = prepared.items[index]!.item;
            return Object.freeze({
                ...entry,
                item: Object.freeze({
                    ...current,
                    content: stored.content,
                    usageTimingV1: stored.usageTimingV1,
                    ...(stored.toolOutputPart ? { toolOutputPart: stored.toolOutputPart } : {}),
                    ...(stored.toolOutputPart && legacyInlineContentDigest ? { legacyInlineContentDigest } : {}),
                }),
            });
        })),
    });
}

function shouldPersistPreparedReplay(
    items: readonly Readonly<{ item: ExternalSessionOperationSocketBatchItemV1 }>[],
): boolean {
    return items.length > 0 && items.every((entry) => entry.item.content.t === 'encrypted');
}

function packBatchItems(input: Readonly<{
    items: readonly Readonly<{
        item: ExternalSessionOperationSocketBatchItemV1;
        sourceItemIndex: number;
    }>[];
    maxBatchItems: number;
    isBatchWithinSerializedByteLimit(batch: HistoricalImportBatch): boolean;
}>): Readonly<{
    batches: readonly HistoricalImportBatch[];
    individuallyOversizeItemIndexes: readonly number[];
}> {
    if (input.items.length === 0) {
        return Object.freeze({
            batches: Object.freeze([]),
            individuallyOversizeItemIndexes: Object.freeze([]),
        });
    }

    const wholeGroupItems = input.items.map((entry) => entry.item);
    const wholeGroup = Object.freeze({
        batchId: makeExternalSessionHistoricalImportBatchIdV1(
            wholeGroupItems.map((item) => item.localId),
        ),
        items: wholeGroupItems,
    });
    if (
        wholeGroup.items.length <= input.maxBatchItems
        && input.isBatchWithinSerializedByteLimit(wholeGroup)
    ) {
        return Object.freeze({
            batches: Object.freeze([wholeGroup]),
            individuallyOversizeItemIndexes: Object.freeze([]),
        });
    }

    const batches: HistoricalImportBatch[] = [];
    const individuallyOversizeItemIndexes: number[] = [];
    const makeBatch = (slice: readonly ExternalSessionOperationSocketBatchItemV1[]): HistoricalImportBatch => Object.freeze({
        batchId: makeExternalSessionHistoricalImportBatchIdV1(
            slice.map((candidateItem) => candidateItem.localId),
        ),
        items: Object.freeze(slice),
    });

    if (input.maxBatchItems < 1) {
        for (const entry of input.items) {
            individuallyOversizeItemIndexes.push(entry.sourceItemIndex);
        }
        return Object.freeze({
            batches: Object.freeze([]),
            individuallyOversizeItemIndexes: Object.freeze(individuallyOversizeItemIndexes),
        });
    }

    let cursor = 0;
    while (cursor < input.items.length) {
        const remaining = input.items.length - cursor;
        const maxCount = Math.min(remaining, input.maxBatchItems);
        const sliceItems = (count: number) => input.items.slice(cursor, cursor + count).map((entry) => entry.item);

        // If we are past the start and the entire remaining tail fits in one batch,
        // accept it in a single probe instead of galloping from 1.
        if (cursor > 0) {
            const remainderBatch = makeBatch(sliceItems(maxCount));
            if (input.isBatchWithinSerializedByteLimit(remainderBatch)) {
                batches.push(remainderBatch);
                cursor += maxCount;
                continue;
            }
        }

        const firstBatch = makeBatch([input.items[cursor]!.item]);
        if (!input.isBatchWithinSerializedByteLimit(firstBatch)) {
            individuallyOversizeItemIndexes.push(input.items[cursor]!.sourceItemIndex);
            cursor += 1;
            continue;
        }

        let bestCount = 1;
        let bestBatch = firstBatch;
        let high = 2;
        while (high <= maxCount) {
            const candidate = makeBatch(sliceItems(high));
            if (input.isBatchWithinSerializedByteLimit(candidate)) {
                bestCount = high;
                bestBatch = candidate;
                if (high === maxCount) break;
                high = Math.min(maxCount, high * 2);
            } else {
                break;
            }
        }

        let low = bestCount + 1;
        let upper = Math.min(high - 1, maxCount);
        while (low <= upper) {
            const mid = Math.floor((low + upper) / 2);
            const candidate = makeBatch(sliceItems(mid));
            if (input.isBatchWithinSerializedByteLimit(candidate)) {
                bestCount = mid;
                bestBatch = candidate;
                low = mid + 1;
            } else {
                upper = mid - 1;
            }
        }

        batches.push(bestBatch);
        cursor += bestCount;
    }

    return Object.freeze({
        batches: Object.freeze(batches),
        individuallyOversizeItemIndexes: Object.freeze(individuallyOversizeItemIndexes),
    });
}

export function createExternalSessionHistoricalImportReplay(input: Readonly<{
    staging: ExternalSessionOperationPrivateStagingStore;
    sourceGeneration: string;
    maxBatchItems: number;
    createPreparationPhase?: (
        mode: 'validate' | 'publish',
        operationId: string,
    ) => Promise<ExternalSessionHistoricalImportPreparationPhase>;
    isBatchWithinSerializedByteLimit(batch: HistoricalImportBatch): boolean;
    writeHistoricalBatch(params: Readonly<{
        operationId: string;
        batchId: string;
        items: readonly ExternalSessionOperationSocketBatchItemV1[];
    }>): Promise<HistoricalImportBatchWriteResult>;
    onReplayGroupAcknowledged?(checkpoint: Readonly<{
        groupId: string;
        acknowledgedItemCount: number;
        acceptedThroughServerSeq: number;
    }>): Promise<void>;
}>): ExternalSessionHistoricalImportReplay {
    return Object.freeze({
        async resume(operationId) {
            let replay = await input.staging.readReplayState(operationId);
            if (replay.status === 'missing') {
                return Object.freeze({
                    status: 'awaiting_user_resume' as const,
                    reason: 'staging_missing' as const,
                    acceptedThroughServerSeq: null,
                });
            }
            if (replay.status === 'discard_required') {
                return Object.freeze({
                    status: 'discard_required' as const,
                    acceptedThroughServerSeq: replay.acceptedThroughServerSeq,
                });
            }

            await input.staging.resumeOperation({ operationId });
            replay = await input.staging.readReplayState(operationId);
            if (replay.status === 'missing') {
                return Object.freeze({
                    status: 'awaiting_user_resume' as const,
                    reason: 'staging_missing' as const,
                    acceptedThroughServerSeq: null,
                });
            }
            if (replay.status === 'discard_required') {
                return Object.freeze({
                    status: 'discard_required' as const,
                    acceptedThroughServerSeq: replay.acceptedThroughServerSeq,
                });
            }
            if (replay.status === 'capture_incomplete') {
                return Object.freeze({
                    status: 'awaiting_user_resume' as const,
                    reason: 'capture_incomplete' as const,
                    acceptedThroughServerSeq: replay.acceptedThroughServerSeq,
                });
            }
            if (replay.status === 'incomplete') {
                return Object.freeze({
                    status: 'awaiting_user_resume' as const,
                    reason: 'staging_incomplete' as const,
                    acceptedThroughServerSeq: replay.acceptedThroughServerSeq,
                });
            }

            let acceptedThroughServerSeq = replay.acceptedThroughServerSeq;
            let acknowledgedItemCount = replay.acknowledgedItemCount;
            if (
                acknowledgedItemCount > 0
                && acceptedThroughServerSeq !== null
            ) {
                await input.onReplayGroupAcknowledged?.({
                    groupId: 'historical-import-checkpoint',
                    acknowledgedItemCount,
                    acceptedThroughServerSeq,
                });
            }
            let recordFailures = 0;
            let mediaFailures = 0;
            let conversionFailures = 0;
            const diagnostics: ExternalSessionRequiredItemDiagnosticV1[] = [];
            let validationPhase: ExternalSessionHistoricalImportPreparationPhase | undefined;
            for await (const group of input.staging.streamReplayGroups(operationId)) {
                validationPhase ??= input.createPreparationPhase
                    ? await input.createPreparationPhase('validate', operationId)
                    : undefined;
                const parsed = await readBatchItems(
                    group.items,
                    validationPhase?.prepareStagedItem,
                );
                recordFailures += parsed.recordFailureIndexes.length;
                mediaFailures += parsed.mediaFailureIndexes.length;
                conversionFailures += parsed.conversionFailureIndexes.length;
                for (const sourceItemIndex of parsed.recordFailureIndexes) {
                    if (diagnostics.length >= EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP) break;
                    diagnostics.push({
                        category: 'record',
                        sourceGeneration: input.sourceGeneration,
                        sourcePageIndex: group.captureIndex,
                        sourceItemIndex,
                    });
                }
                for (const sourceItemIndex of parsed.mediaFailureIndexes) {
                    if (diagnostics.length >= EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP) break;
                    diagnostics.push({
                        category: 'media',
                        sourceGeneration: input.sourceGeneration,
                        sourcePageIndex: group.captureIndex,
                        sourceItemIndex,
                    });
                }
                for (const sourceItemIndex of parsed.conversionFailureIndexes) {
                    if (diagnostics.length >= EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP) break;
                    diagnostics.push({
                        category: 'conversion',
                        sourceGeneration: input.sourceGeneration,
                        sourcePageIndex: group.captureIndex,
                        sourceItemIndex,
                    });
                }
                const packed = packBatchItems({
                    items: parsed.items,
                    maxBatchItems: input.maxBatchItems,
                    isBatchWithinSerializedByteLimit:
                        input.isBatchWithinSerializedByteLimit,
                });
                conversionFailures += packed.individuallyOversizeItemIndexes.length;
                for (const sourceItemIndex of packed.individuallyOversizeItemIndexes) {
                    if (diagnostics.length >= EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP) break;
                    diagnostics.push({
                        category: 'conversion',
                        sourceGeneration: input.sourceGeneration,
                        sourcePageIndex: group.captureIndex,
                        sourceItemIndex,
                    });
                }
            }
            const totalRequiredFailures = recordFailures + mediaFailures + conversionFailures;
            if (totalRequiredFailures > 0) {
                return Object.freeze({
                    status: 'awaiting_user_resume' as const,
                    reason: 'required_items_failed' as const,
                    acceptedThroughServerSeq,
                    requiredItemFailures: Object.freeze({
                        total: totalRequiredFailures,
                        record: recordFailures,
                        media: mediaFailures,
                        conversion: conversionFailures,
                        diagnosticsTruncated:
                            totalRequiredFailures > EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP,
                        diagnostics: Object.freeze(diagnostics),
                    }),
                });
            }

            let publishPhase: ExternalSessionHistoricalImportPreparationPhase | undefined;
            for await (const group of input.staging.streamReplayGroups(operationId)) {
                publishPhase ??= input.createPreparationPhase
                    ? await input.createPreparationPhase('publish', operationId)
                    : undefined;
                let parsed = await readBatchItems(
                    group.items,
                    publishPhase?.prepareStagedItem,
                );
                if (
                    parsed.recordFailureIndexes.length > 0
                    || parsed.mediaFailureIndexes.length > 0
                    || parsed.conversionFailureIndexes.length > 0
                ) {
                    await Promise.all(parsed.items.map((entry) => entry.cleanup?.()));
                    return Object.freeze({
                        status: 'awaiting_user_resume' as const,
                        reason: 'required_items_failed' as const,
                        acceptedThroughServerSeq,
                        requiredItemFailures: Object.freeze({
                            total:
                                parsed.recordFailureIndexes.length
                                + parsed.mediaFailureIndexes.length
                                + parsed.conversionFailureIndexes.length,
                            record: parsed.recordFailureIndexes.length,
                            media: parsed.mediaFailureIndexes.length,
                            conversion: parsed.conversionFailureIndexes.length,
                            diagnosticsTruncated: false,
                            diagnostics: Object.freeze([]),
                        }),
                    });
                }
                if (group.preparedItems !== undefined) {
                    parsed = await restorePreparedReplayItems({
                        preparedItems: group.preparedItems,
                        current: parsed,
                    });
                }
                const packed = packBatchItems({
                    items: parsed.items,
                    maxBatchItems: input.maxBatchItems,
                    isBatchWithinSerializedByteLimit:
                        input.isBatchWithinSerializedByteLimit,
                });
                if (packed.individuallyOversizeItemIndexes.length > 0) {
                    await Promise.all(parsed.items.map((entry) => entry.cleanup?.()));
                    const diagnostics = packed.individuallyOversizeItemIndexes
                        .slice(0, EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP)
                        .map((sourceItemIndex) => Object.freeze({
                            category: 'conversion' as const,
                            sourceGeneration: input.sourceGeneration,
                            sourcePageIndex: group.captureIndex,
                            sourceItemIndex,
                        }));
                    return Object.freeze({
                        status: 'awaiting_user_resume' as const,
                        reason: 'required_items_failed' as const,
                        acceptedThroughServerSeq,
                        requiredItemFailures: Object.freeze({
                            total: packed.individuallyOversizeItemIndexes.length,
                            record: 0,
                            media: 0,
                            conversion: packed.individuallyOversizeItemIndexes.length,
                            diagnosticsTruncated:
                                packed.individuallyOversizeItemIndexes.length
                                > EXTERNAL_SESSION_HISTORICAL_IMPORT_DIAGNOSTIC_CAP,
                            diagnostics: Object.freeze(diagnostics),
                        }),
                    });
                }
                let preparedReplayStored = group.preparedItems !== undefined;
                let preparedReplayPersistedThisAttempt = false;
                const shouldPersistGroupPreparedReplay = !preparedReplayStored
                    && shouldPersistPreparedReplay(parsed.items);
                const cleanupBeforeSocketEffectFailure = async (batchIndex: number) => {
                    const unpublishedItems = new Set(
                        packed.batches
                            .slice(batchIndex)
                            .flatMap((unpublishedBatch) => unpublishedBatch.items),
                    );
                    if (preparedReplayPersistedThisAttempt && batchIndex === 0) {
                        try {
                            await input.staging.clearPreparedReplayGroup({
                                operationId,
                                captureIndex: group.captureIndex,
                                groupId: group.groupId,
                            });
                            preparedReplayStored = false;
                            preparedReplayPersistedThisAttempt = false;
                        } finally {
                            await Promise.all(parsed.items
                                .filter((entry) => unpublishedItems.has(entry.item))
                                .map(async (entry) => await entry.cleanup?.()));
                        }
                        return;
                    }
                    await Promise.all(parsed.items
                        .filter((entry) => unpublishedItems.has(entry.item))
                        .map(async (entry) => await entry.cleanup?.()));
                };
                if (packed.batches.length === 0) {
                    await Promise.all(parsed.items.map((entry) => entry.cleanup?.()));
                    await input.staging.acknowledgeReplayGroup({
                        operationId,
                        captureIndex: group.captureIndex,
                        groupId: group.groupId,
                        acceptedThroughServerSeq: acceptedThroughServerSeq ?? 0,
                    });
                    acceptedThroughServerSeq ??= 0;
                    continue;
                }
                for (const [batchIndex, batch] of packed.batches.entries()) {
                    if (shouldPersistGroupPreparedReplay && batchIndex === 0) {
                        const persisted = await input.staging.persistPreparedReplayGroup({
                            operationId,
                            captureIndex: group.captureIndex,
                            groupId: group.groupId,
                            items: parsed.items.map(({ item: { legacyInlineContentDigest: _comparisonOperand, ...prepared } }) => prepared),
                        });
                        if (persisted.status === 'refused') {
                            await Promise.all(parsed.items.map((entry) => entry.cleanup?.()));
                            return Object.freeze({
                                status: 'awaiting_user_resume' as const,
                                reason: 'historical_import_failed' as const,
                                acceptedThroughServerSeq,
                            });
                        }
                        preparedReplayStored = true;
                        preparedReplayPersistedThisAttempt = true;
                    }
                    const batchItems = new Set(batch.items);
                    const batchWorkspaceMedia = parsed.items
                        .filter((entry) => batchItems.has(entry.item))
                        .flatMap((entry) => entry.workspaceMedia ?? []);
                    try {
                        await publishPhase?.revalidateBeforeBatchEffect?.();
                    } catch (error) {
                        await cleanupBeforeSocketEffectFailure(batchIndex);
                        throw error;
                    }
                    if (batchWorkspaceMedia.length > 0) {
                        try {
                            await input.staging.transferDiscardedWorkspaceMediaOwnership({
                                operationId,
                                media: batchWorkspaceMedia,
                            });
                        } catch (error) {
                            await cleanupBeforeSocketEffectFailure(batchIndex);
                            throw error;
                        }
                    }
                    let acknowledged: HistoricalImportBatchWriteResult;
                    try {
                        acknowledged = await input.writeHistoricalBatch({
                            operationId,
                            batchId: batch.batchId,
                            items: batch.items,
                        });
                    } catch (error) {
                        const laterItems = new Set(
                            packed.batches
                                .slice(batchIndex + 1)
                                .flatMap((laterBatch) => laterBatch.items),
                        );
                        await Promise.all(parsed.items
                            .filter((entry) => laterItems.has(entry.item))
                            .map(async (entry) => await entry.cleanup?.()));
                        throw error;
                    }
                    if (!acknowledged.ok) {
                        if (preparedReplayStored && batchIndex === 0) {
                            await input.staging.clearPreparedReplayGroup({
                                operationId,
                                captureIndex: group.captureIndex,
                                groupId: group.groupId,
                            });
                        }
                        const refusedAndUnsentItems = new Set(
                            packed.batches
                                .slice(batchIndex)
                                .flatMap((unacceptedBatch) => unacceptedBatch.items),
                        );
                        await Promise.all(parsed.items
                            .filter((entry) => refusedAndUnsentItems.has(entry.item))
                            .map(async (entry) => await entry.cleanup?.()));
                        return Object.freeze({
                            status: 'awaiting_user_resume' as const,
                            reason: 'historical_import_failed' as const,
                            publicationErrorCode: acknowledged.error,
                            acceptedThroughServerSeq,
                        });
                    }
                    if (acknowledged.batchId !== batch.batchId) {
                        const unsentItems = new Set(
                            packed.batches
                                .slice(batchIndex + 1)
                                .flatMap((unsentBatch) => unsentBatch.items),
                        );
                        await Promise.all(parsed.items
                            .filter((entry) => unsentItems.has(entry.item))
                            .map(async (entry) => await entry.cleanup?.()));
                        return Object.freeze({
                            status: 'awaiting_user_resume' as const,
                            reason: 'historical_import_failed' as const,
                            acceptedThroughServerSeq,
                        });
                    }
                    acceptedThroughServerSeq = acknowledged.acceptedThroughServerSeq;
                }
                await input.staging.acknowledgeReplayGroup({
                    operationId,
                    captureIndex: group.captureIndex,
                    groupId: group.groupId,
                    acceptedThroughServerSeq: acceptedThroughServerSeq ?? 0,
                });
                if (preparedReplayStored) {
                    await input.staging.clearPreparedReplayGroup({
                        operationId,
                        captureIndex: group.captureIndex,
                        groupId: group.groupId,
                    });
                }
                acknowledgedItemCount += packed.batches.reduce(
                    (total, batch) => total + batch.items.length,
                    0,
                );
                await input.onReplayGroupAcknowledged?.({
                    groupId: group.groupId,
                    acknowledgedItemCount,
                    acceptedThroughServerSeq: acceptedThroughServerSeq ?? 0,
                });
            }

            // Retain the acknowledged checkpoint until the outer operation owner durably commits
            // its terminal record/authority transition and explicitly cleans up staging.
            return Object.freeze({
                status: 'completed' as const,
                acceptedThroughServerSeq,
            });
        },
    });
}

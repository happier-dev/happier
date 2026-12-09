import {
    acquireAccountSessionOwnerMetadataFenceInTx,
    AccountSessionOwnerMetadataFenceAccountNotFoundError,
} from '@/app/encryption/accountSessionOwnerMetadataFence';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type AccountChangeRetentionCandidate = Readonly<{
    accountId: string;
    kind: string;
    entityId: string;
    cursor: number;
}>;

async function loadAccountChangeRetentionCandidates(params: {
    cutoff: Date;
    limit: number;
    dryRunOffset?: number;
}): Promise<AccountChangeRetentionCandidate[]> {
    return await db.accountChange.findMany({
        where: {
            changedAt: { lt: params.cutoff },
            cursor: { gt: 0 },
        },
        orderBy: [
            { changedAt: 'asc' },
            { accountId: 'asc' },
            { cursor: 'asc' },
        ],
        take: Math.max(1, params.limit),
        ...(params.dryRunOffset && params.dryRunOffset > 0 ? { skip: params.dryRunOffset } : null),
        select: {
            accountId: true,
            kind: true,
            entityId: true,
            cursor: true,
        },
    });
}

async function deleteAgedAccountChangesAndAdvanceFloor(params: {
    accountId: string;
    candidates: readonly AccountChangeRetentionCandidate[];
    cutoff: Date;
}): Promise<number> {
    return await inTx(async (tx) => {
        // AccountChange writers allocate their cursor through Account. Take the
        // same Account-first fence before deleting a retained row so the
        // deletion and its recovery floor are one visible state transition.
        try {
            await acquireAccountSessionOwnerMetadataFenceInTx(
                tx,
                params.accountId,
                "exclusive",
            );
        } catch (error) {
            // A concurrent Account deletion cascades this candidate. That was
            // already a no-op under the conditional delete below, so preserve
            // retention's non-fatal behavior for that concurrent outcome.
            if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) {
                return 0;
            }
            throw error;
        }

        const uniqueCandidates: AccountChangeRetentionCandidate[] = [];
        const seen = new Set<string>();
        for (const candidate of params.candidates) {
            if (candidate.accountId !== params.accountId) continue;
            const key = `${candidate.kind.length}:${candidate.kind}:${candidate.entityId.length}:${candidate.entityId}:${candidate.cursor}`;
            if (seen.has(key)) continue;
            seen.add(key);
            uniqueCandidates.push(candidate);
        }

        let deleted = 0;
        let maxDeletedCursor = 0;
        // Exclusive Account fence is already held above, so matching surviving rows
        // and deleting them in chunked set operations is atomic with floor advancement.
        for (const chunk of portableQueryChunks({ values: uniqueCandidates, bindingsPerValue: 3, fixedBindings: 4 })) {
            const matched = await tx.accountChange.findMany({
                where: {
                    accountId: params.accountId,
                    changedAt: { lt: params.cutoff },
                    OR: chunk.map((candidate) => ({
                        kind: candidate.kind,
                        entityId: candidate.entityId,
                        cursor: candidate.cursor,
                    })),
                },
                select: {
                    kind: true,
                    entityId: true,
                    cursor: true,
                },
            });
            if (matched.length === 0) continue;

            await tx.accountChange.deleteMany({
                where: {
                    accountId: params.accountId,
                    changedAt: { lt: params.cutoff },
                    OR: matched.map((row) => ({
                        kind: row.kind,
                        entityId: row.entityId,
                        cursor: row.cursor,
                    })),
                },
            });

            deleted += matched.length;
            for (const row of matched) {
                if (row.cursor > maxDeletedCursor) maxDeletedCursor = row.cursor;
            }
        }

        if (maxDeletedCursor > 0) {
            await tx.account.updateMany({
                where: {
                    id: params.accountId,
                    changesFloor: { lt: maxDeletedCursor },
                },
                data: {
                    changesFloor: maxDeletedCursor,
                },
            });
        }
        return deleted;
    });
}

export async function pruneAgedAccountChangesOnce(params: {
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    dryRunOffset?: number;
}): Promise<{ deleted: number; candidatesExamined: number; hasMore: boolean }> {
    const limit = Math.max(1, params.batchSize);
    const candidates = await loadAccountChangeRetentionCandidates({
        cutoff: params.cutoff,
        limit,
        dryRunOffset: params.dryRun ? params.dryRunOffset : undefined,
    });

    if (params.dryRun) {
        return {
            deleted: candidates.length,
            candidatesExamined: candidates.length,
            hasMore: candidates.length === limit,
        };
    }

    const candidatesByAccount = new Map<string, AccountChangeRetentionCandidate[]>();
    for (const candidate of candidates) {
        if (!Number.isFinite(candidate.cursor) || candidate.cursor <= 0) continue;
        const retainedForAccount = candidatesByAccount.get(candidate.accountId) ?? [];
        retainedForAccount.push(candidate);
        candidatesByAccount.set(candidate.accountId, retainedForAccount);
    }

    let deleted = 0;
    for (const [accountId, accountCandidates] of candidatesByAccount) {
        deleted += await deleteAgedAccountChangesAndAdvanceFloor({
            accountId,
            candidates: accountCandidates,
            cutoff: params.cutoff,
        });
    }

    return {
        deleted,
        candidatesExamined: candidates.length,
        hasMore: candidates.length === limit,
    };
}

export async function runAccountChangeRetentionRule(params: {
    cutoff: Date;
    batchSize: number;
    dryRun: boolean;
    dryRunOffset?: number;
    maxDeletesPerRulePerRun: number;
}): Promise<{ deleted: number; candidatesExamined: number; hasMore: boolean }> {
    const limit = Math.max(1, Math.min(params.batchSize, params.maxDeletesPerRulePerRun));
    return await pruneAgedAccountChangesOnce({
        cutoff: params.cutoff,
        batchSize: limit,
        dryRun: params.dryRun,
        dryRunOffset: params.dryRunOffset,
    });
}

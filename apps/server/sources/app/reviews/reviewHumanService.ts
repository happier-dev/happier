import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import {
    projectReviewNeedsYouV1,
    projectReviewRequestStateV1,
    ReviewVerdictContentV1Schema,
    type ReviewHumanStateV1,
    type ReviewNeedsYouV1,
    type ReviewRequestedReviewerV1,
    type ReviewVerdictV1,
} from '@happier-dev/protocol/reviews/reviewHumanV1';
import { StoredJsonContentEnvelopeSchema, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import type { ReviewAccessCapability } from './reviewAccess';
import { readAdmittedReviewCountsInTx } from './reviewListService';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import type { ReviewReviewersSetInputV1, ReviewVerdictSubmitInputV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAudienceInTx, resolveArtifactAudiencesInTx } from '@/app/artifacts/artifactAccessService';
import { admitReviewRequestedReviewersInTx, parseStoredReviewReviewerPrincipal, reviewRequestedReviewerAdmissionOrder, reviewReviewerPrincipalKey } from './reviewReviewerAdmission';
import { publishReviewChangeInTx } from './comments/store';
import { isPrismaUniqueConstraintError, prismaRuntime } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

type HumanRows = Readonly<{
    requests: readonly ReviewRequestedReviewerV1[];
    verdicts: readonly ReviewVerdictV1[];
    needsYou: ReviewNeedsYouV1;
}>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** Fail-closed fast path for canonical stored content envelopes; non-canonical inputs delegate to Zod. */
function parseStoredContentEnvelope(value: unknown): StoredJsonContentEnvelope {
    if (isPlainObject(value)) {
        const t = value.t;
        if (t === 'plain' && 'v' in value && Object.keys(value).length === 2) {
            return { t: 'plain', v: value.v };
        }
        if (t === 'encrypted' && typeof value.c === 'string' && value.c.length > 0 && Object.keys(value).length === 2) {
            return { t: 'encrypted', c: value.c };
        }
    }
    return StoredJsonContentEnvelopeSchema.parse(value);
}

function groupByReview<T extends { reviewId: string }>(rows: readonly T[]): ReadonlyMap<string, readonly T[]> {
    const result = new Map<string, T[]>();
    for (const row of rows) {
        const group = result.get(row.reviewId);
        if (group) group.push(row); else result.set(row.reviewId, [row]);
    }
    return result;
}

type AdmittedReviewAttentionFact = Readonly<{ currentRoundOrdinal: number; pendingDecisionCount: number; continuationRequested?: boolean }>;
type HumanReadInput = Readonly<{
    actorAccountId: string;
    reviews: readonly ReviewAccessCapability[];
    /** Metadata and counts already read in this admitted list snapshot. */
    facts?: ReadonlyMap<string, AdmittedReviewAttentionFact>;
    currentRequests?: ReadonlyMap<string, boolean>;
}>;

/** Request `r` still waits. A verdict settles only the requests whose admitted Accounts include its author. */
function requestIsOpenSql() {
    const { sql, identifier: name } = storageSql();
    const review = name('reviewId');
    const round = name('roundOrdinal');
    const account = name('accountId');
    return sql.sql`NOT EXISTS (
        SELECT 1 FROM ${name('ReviewRequestedReviewerAccount')} eligible
        JOIN ${name('ReviewVerdict')} v ON v.${review} = r.${review}
           AND v.${round} = r.${round} AND v.${account} = eligible.${account}
        WHERE eligible.${name('requestId')} = r.id
    )`;
}

/** Metadata alias m has an open continuation until this recipient answers the current round. */
export function openReviewContinuationSql(actorAccountId: string) {
    const { sql, identifier: name } = storageSql();
    const account = name('accountId');
    const recipient = name('handoverRecipientAccountId');
    return sql.sql`m.${recipient} = ${actorAccountId} AND NOT EXISTS (
        SELECT 1 FROM ${name('ReviewVerdict')} v WHERE v.${name('reviewId')} = m.${name('artifactId')}
            AND v.${name('roundOrdinal')} = m.${name('currentRoundOrdinal')} AND v.${account} = m.${recipient}
    )`;
}

/** A structural selection predicate, composed with Artifact access and the list keyset. */
export function openRequestedReviewIdsSql(actorAccountId: string) {
    const { sql, identifier: name } = storageSql();
    const review = name('reviewId');
    return sql.sql`SELECT r.${review} FROM ${name('ReviewRequestedReviewerAccount')} caller
        JOIN ${name('ReviewRequestedReviewer')} r ON r.id = caller.${name('requestId')}
        JOIN ${name('ReviewMetadata')} m ON m.${name('artifactId')} = r.${review} AND m.${name('currentRoundOrdinal')} = r.${name('roundOrdinal')}
        WHERE caller.${name('accountId')} = ${actorAccountId} AND ${requestIsOpenSql()}`;
}

/** Only for Review rounds already admitted to the caller's page. Missing rows mean there is no human veto. */
export async function readAdmittedReviewRoundVetoesInTx(tx: Tx,
    rounds: readonly Readonly<{ reviewId: string; roundOrdinal: number }>[]) {
    const { sql: runtime, identifier: name } = storageSql();
    const sql = runtime.sql;
    const review = name('reviewId');
    const round = name('roundOrdinal');
    const requiredOpen = new Map<string, Set<number>>();
    const changesRequested = new Map<string, Set<number>>();
    function add(index: Map<string, Set<number>>, reviewId: string, roundOrdinal: number) {
        let entries = index.get(reviewId);
        if (!entries) index.set(reviewId, entries = new Set());
        entries.add(roundOrdinal);
    }
    const pairs = (chunk: typeof rounds) => runtime.join(chunk.map(({ reviewId, roundOrdinal }) =>
        sql`(r.${review} = ${reviewId} AND r.${round} = ${roundOrdinal})`), ' OR ');
    for (const chunk of portableQueryChunks({ values: rounds, bindingsPerValue: 2, fixedBindings: 1 })) {
        const open = await tx.$queryRaw<{ reviewId: string; roundOrdinal: number | bigint }[]>(sql`
            SELECT DISTINCT r.${review}, r.${round} FROM ${name('ReviewRequestedReviewer')} r
            WHERE r.${name('required')} AND (${pairs(chunk)}) AND ${requestIsOpenSql()}`);
        for (const row of open) add(requiredOpen, row.reviewId, Number(row.roundOrdinal));
        const vetoes = await tx.$queryRaw<{ reviewId: string; roundOrdinal: number | bigint }[]>(sql`
            SELECT DISTINCT r.${review}, r.${round} FROM ${name('ReviewVerdict')} r
            WHERE r.${name('verdict')} = ${'request_changes'} AND (${pairs(chunk)})`);
        for (const row of vetoes) add(changesRequested, row.reviewId, Number(row.roundOrdinal));
    }
    return { requiredOpen, changesRequested };
}

type CurrentRequestState = Readonly<{ eligible: boolean; open: boolean; requiredOpen: boolean }>;
const NO_CURRENT_REQUEST: CurrentRequestState = { eligible: false, open: false, requiredOpen: false };

/** Project only the admitted rows whose request state is still unknown: what the reader owes, and whether anyone required does. */
async function readCurrentReviewRequestStateInTx(tx: Tx, actorAccountId: string,
    reviewIds: readonly string[]): Promise<ReadonlyMap<string, CurrentRequestState>> {
    const { sql: runtime, identifier: name } = storageSql();
    const sql = runtime.sql;
    const review = name('reviewId');
    const caller = sql`caller.${name('accountId')} IS NOT NULL`;
    const flag = (condition: ReturnType<typeof sql>, alias: string) => sql`MAX(CASE WHEN ${condition} THEN 1 ELSE 0 END) AS ${name(alias)}`;
    const result = new Map<string, CurrentRequestState>();
    for (const chunk of portableQueryChunks({ values: reviewIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.$queryRaw<{ reviewId: string; isEligible: number | bigint; isOpen: number | bigint; isRequiredOpen: number | bigint }[]>(sql`
            SELECT r.${review} AS ${review}, ${flag(caller, 'isEligible')},
                ${flag(sql`${caller} AND ${requestIsOpenSql()}`, 'isOpen')},
                ${flag(sql`r.${name('required')} AND ${requestIsOpenSql()}`, 'isRequiredOpen')}
            FROM ${name('ReviewRequestedReviewer')} r
            JOIN ${name('ReviewMetadata')} m ON m.${name('artifactId')} = r.${review} AND m.${name('currentRoundOrdinal')} = r.${name('roundOrdinal')}
            LEFT JOIN ${name('ReviewRequestedReviewerAccount')} caller
                ON caller.${name('requestId')} = r.id AND caller.${name('accountId')} = ${actorAccountId}
            WHERE r.${review} IN (${runtime.join(chunk)})
            GROUP BY r.${review}`);
        for (const row of rows) result.set(row.reviewId, { eligible: Number(row.isEligible) === 1, open: Number(row.isOpen) === 1,
            requiredOpen: Number(row.isRequiredOpen) === 1 });
    }
    return result;
}

type AdmittedHumanRound = Readonly<{ ordinal: number; historical: boolean }>;

async function readHumanRowsInTx(tx: Tx, input: HumanReadInput, round?: AdmittedHumanRound): Promise<ReadonlyMap<string, HumanRows>> {
    const result = new Map<string, HumanRows>();
    if (input.reviews.length === 0) return result;
    const counts = input.facts === undefined ? await readAdmittedReviewCountsInTx(tx, input.reviews.map(row => row.reviewId)) : undefined;
    const allKnownRounds = input.reviews.every(access =>
        round !== undefined || input.facts?.has(access.reviewId) || access.currentRoundOrdinal !== undefined,
    );
    for (const accesses of portableQueryChunks({ values: input.reviews, bindingsPerValue: allKnownRounds ? 2 : 1 })) {
        const reviewIds = accesses.map(access => access.reviewId);
        const knownRoundOf = (access: ReviewAccessCapability): number | undefined =>
            round?.ordinal ?? input.facts?.get(access.reviewId)?.currentRoundOrdinal ?? access.currentRoundOrdinal;
        const missingMetadataIds = accesses
            .filter(access => knownRoundOf(access) === undefined)
            .map(access => access.reviewId);
        const currentRounds = missingMetadataIds.length === 0
            ? accesses.map(access => ({ reviewId: access.reviewId, roundOrdinal: knownRoundOf(access)! }))
            : undefined;
        const knownMetadataRows = accesses.flatMap(access => {
            const round = knownRoundOf(access);
            return round === undefined ? [] : [{ artifactId: access.reviewId, currentRoundOrdinal: round, handoverRecipientAccountId: access.handoverRecipientAccountId }];
        });
        const fetchedMetadataRows = missingMetadataIds.length > 0
            ? await tx.reviewMetadata.findMany({ where: { artifactId: { in: missingMetadataIds } }, select: { artifactId: true, currentRoundOrdinal: true, handoverRecipientAccountId: true } })
            : [];
        const requestRows = await tx.reviewRequestedReviewer.findMany({
            where: currentRounds === undefined
                ? { reviewId: { in: reviewIds } }
                : currentRounds.length === 1 ? currentRounds[0] : { OR: currentRounds },
            orderBy: [{ roundOrdinal: 'asc' }, ...reviewRequestedReviewerAdmissionOrder],
            select: { reviewId: true, id: true, roundOrdinal: true, principal: true, required: true,
                eligibleAccounts: { select: { accountId: true } } },
        });
        const verdictRows = await tx.reviewVerdict.findMany({
            where: { reviewId: { in: reviewIds }, ...(round ? { roundOrdinal: round.ordinal } : {}) },
            orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
            select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
        });
        const metadataById = new Map([...knownMetadataRows, ...fetchedMetadataRows].map(row => [row.artifactId, row]));
        const requestsById = groupByReview(requestRows);
        const verdictsById = groupByReview(verdictRows);
        const audiences = requestsById.size === 0
            ? new Map<string, readonly string[]>()
            : await resolveArtifactAudiencesInTx(tx, [...requestsById.keys()]);
        for (const access of accesses) {
            const metadata = metadataById.get(access.reviewId);
            if (!metadata) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
            const pendingDecisionCount = input.facts?.get(access.reviewId)?.pendingDecisionCount ?? counts?.get(access.reviewId)?.needsDecision ?? 0;
            result.set(access.reviewId, await projectHumanRows(tx, { actorAccountId: input.actorAccountId, access,
                roundOrdinal: metadata.currentRoundOrdinal,
                historical: round?.historical === true,
                pendingDecisionCount,
                continuationRequested: metadata.handoverRecipientAccountId === input.actorAccountId,
                audience: new Set(audiences.get(access.reviewId) ?? []),
                requestRows: requestsById.get(access.reviewId) ?? [], verdictRows: verdictsById.get(access.reviewId) ?? [] }));
        }
    }
    return result;
}

async function projectHumanRows(tx: Tx, input: Readonly<{
    actorAccountId: string; access: ReviewAccessCapability; roundOrdinal: number; historical?: boolean; pendingDecisionCount: number; continuationRequested?: boolean;
    audience: ReadonlySet<string>;
    requestRows: readonly Readonly<{ id: string; roundOrdinal: number; principal: unknown; required: boolean;
        eligibleAccounts: readonly Readonly<{ accountId: string }>[] }>[];
    verdictRows: readonly Readonly<{ accountId: string; roundOrdinal: number; verdict: string; content: unknown; revision: number; submittedAt: Date }>[];
}>): Promise<HumanRows> {
    const { requestRows, verdictRows } = input;
    const currentRequests = requestRows.filter(row => row.roundOrdinal === input.roundOrdinal);
    const principals = currentRequests.map(row => {
        const { principal, requiredByPolicy } = parseStoredReviewReviewerPrincipal(row.principal);
        const emptyRequiredGroup = row.required && row.eligibleAccounts.length === 0 && principal.kind === 'group'
            ? principal : undefined;
        return { row, principal, requiredByPolicy, emptyRequiredGroup };
    });
    const groupIds = [...new Set(principals.flatMap(item => item.emptyRequiredGroup ? [item.emptyRequiredGroup.groupId] : []))];
    const archivedTeamsByGroup = new Map<string, string>();
    // Eligibility belongs to the admitted round. Only look up the cause of an already-empty requirement.
    for (const ids of portableQueryChunks({ values: groupIds, bindingsPerValue: 1 })) {
        const groups = await tx.teamGroup.findMany({
            where: { id: { in: [...ids] }, archivedAt: { not: null } },
            select: { id: true, teamId: true },
        });
        for (const group of groups) archivedTeamsByGroup.set(group.id, group.teamId);
    }
    const verdicts = verdictRows.map(row => ({ accountId: row.accountId, roundOrdinal: row.roundOrdinal,
        verdict: row.verdict as ReviewVerdictV1['verdict'], content: row.content === null ? undefined : parseStoredContentEnvelope(row.content),
        submittedAt: row.submittedAt.getTime(), revision: row.revision }));
    const requestState = projectReviewRequestStateV1({
        roundOrdinal: input.roundOrdinal, actorAccountId: input.actorAccountId, verdicts,
        requests: currentRequests.map(request => ({ id: request.id, roundOrdinal: request.roundOrdinal, required: request.required,
            eligibleAccountIds: request.eligibleAccounts.map(account => account.accountId) })),
    });
    const requiredOpenIds = new Set(requestState.requiredOpenRequests.map(request => request.id));
    const requests = principals.map(({ row, principal, requiredByPolicy, emptyRequiredGroup }): ReviewRequestedReviewerV1 => ({
        id: row.id, roundOrdinal: row.roundOrdinal, principal, required: row.required,
        ...(requiredByPolicy ? { requiredByPolicy: true } : {}),
        needsAccess: (requiredByPolicy === true && row.eligibleAccounts.length === 0)
            || row.eligibleAccounts.some(account => !input.audience.has(account.accountId)),
        ...(requiredOpenIds.has(row.id) ? { awaitingRequiredResponse: true } : {}),
        ...(emptyRequiredGroup && archivedTeamsByGroup.get(emptyRequiredGroup.groupId) === emptyRequiredGroup.teamId
            ? { blockedReason: 'required_group_archived' } : {}),
    }));
    const needsYou = projectReviewNeedsYouV1({ reviewId: input.access.reviewId,
        roundOrdinal: input.roundOrdinal, canRead: true,
        canDecide: !input.historical && hasResourceAccessLevelV1(input.access.level, 'edit'),
        pendingDecisionCount: input.pendingDecisionCount,
        continuationRequested: input.continuationRequested === true && !input.historical
            && !verdicts.some(verdict => verdict.accountId === input.actorAccountId && verdict.roundOrdinal === input.roundOrdinal),
        requestState: input.historical ? NO_CURRENT_REQUEST : requestState });
    return { requests, verdicts, needsYou };
}

/** Canonical admitted human-state reader. Access must already be resolved at request admission. */
export async function readAdmittedReviewHumanStateInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    access: ReviewAccessCapability;
    /** Already read by the composed detail owner in this admitted snapshot. */
    facts?: AdmittedReviewAttentionFact;
    round?: AdmittedHumanRound;
}>): Promise<ReviewHumanStateV1> {
    const rows = (await readHumanRowsInTx(tx, { actorAccountId: input.actorAccountId, reviews: [input.access],
        facts: input.facts === undefined ? undefined : new Map([[input.access.reviewId, input.facts]]) }, input.round)).get(input.access.reviewId)!;
    return { reviewId: input.access.reviewId,
        roundOrdinal: rows.needsYou.roundOrdinal, requests: [...rows.requests], verdicts: [...rows.verdicts],
        needsYou: rows.needsYou };
}

/** Batch projection used by list and Inbox consumers; it performs no per-review access lookup. */
export async function readAdmittedReviewNeedsYouInTx(tx: Tx, input: HumanReadInput): Promise<ReadonlyMap<string, ReviewNeedsYouV1>> {
    const result = new Map<string, ReviewNeedsYouV1>();
    if (input.reviews.length === 0) return result;
    const counts = input.facts === undefined ? await readAdmittedReviewCountsInTx(tx, input.reviews.map(row => row.reviewId)) : undefined;
    const requestStates = await readCurrentReviewRequestStateInTx(tx, input.actorAccountId,
        input.reviews.filter(access => !input.currentRequests?.has(access.reviewId)).map(access => access.reviewId));
    for (const accesses of portableQueryChunks({ values: input.reviews, bindingsPerValue: 1 })) {
        const metadataRows = input.facts === undefined
            ? await tx.reviewMetadata.findMany({ where: { artifactId: { in: accesses.map(access => access.reviewId) } },
                select: { artifactId: true, currentRoundOrdinal: true, handoverRecipientAccountId: true } })
            : accesses.map(access => ({ artifactId: access.reviewId, currentRoundOrdinal: input.facts!.get(access.reviewId)!.currentRoundOrdinal,
                handoverRecipientAccountId: null as string | null }));
        const handedOverIds = metadataRows.filter(row => row.handoverRecipientAccountId === input.actorAccountId).map(row => row.artifactId);
        const { sql, identifier: name } = storageSql();
        const openContinuations = handedOverIds.length ? new Set((await tx.$queryRaw<{ artifactId: string }[]>(sql.sql`
            SELECT m.${name('artifactId')} FROM ${name('ReviewMetadata')} m
            WHERE m.${name('artifactId')} IN (${sql.join(handedOverIds)}) AND ${openReviewContinuationSql(input.actorAccountId)}
        `)).map(row => row.artifactId)) : undefined;
        const metadataById = new Map(metadataRows.map(row => [row.artifactId, row]));
        for (const access of accesses) {
            const metadata = metadataById.get(access.reviewId);
            if (!metadata) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
            const pendingDecisionCount = input.facts?.get(access.reviewId)?.pendingDecisionCount ?? counts?.get(access.reviewId)?.needsDecision ?? 0;
            const continuationRequested = input.facts?.get(access.reviewId)?.continuationRequested === true
                || openContinuations?.has(access.reviewId) === true;
            const known = input.currentRequests?.get(access.reviewId);
            result.set(access.reviewId, projectReviewNeedsYouV1({ reviewId: access.reviewId,
                roundOrdinal: metadata.currentRoundOrdinal, canRead: true, canDecide: hasResourceAccessLevelV1(access.level, 'edit'), pendingDecisionCount,
                continuationRequested,
                requestState: known === undefined ? requestStates.get(access.reviewId) ?? NO_CURRENT_REQUEST
                    : { eligible: true, open: known, requiredOpen: false },
            }));
        }
    }
    return result;
}

export async function setAdmittedReviewersInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    access: ReviewAccessCapability;
    request: ReviewReviewersSetInputV1;
}>): Promise<ReviewHumanStateV1> {
    if (!hasResourceAccessLevelV1(input.access.level, 'edit')) throw Object.assign(new Error('review_access_forbidden'), { code: 'review_access_forbidden' });
    // One list, or one new round, is written at a time: the round and the list to replace are read behind that lock.
    await acquireArtifactPublicationLocksInTx(tx, input.access.reviewId);
    const current = await tx.reviewMetadata.findUnique({ where: { artifactId: input.access.reviewId }, select: { currentRoundOrdinal: true } });
    const previous = await tx.reviewRequestedReviewer.findMany({
        where: { reviewId: input.access.reviewId, roundOrdinal: input.request.roundOrdinal },
        orderBy: reviewRequestedReviewerAdmissionOrder,
        select: { id: true, reviewId: true, roundOrdinal: true, principalKey: true, principal: true, required: true,
            eligibleAccounts: { select: { accountId: true } } },
    });
    const verdictRows = await tx.reviewVerdict.findMany({
        where: { reviewId: input.access.reviewId },
        orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
        select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
    });
    const counts = await readAdmittedReviewCountsInTx(tx, [input.access.reviewId]);
    if (!current || current.currentRoundOrdinal !== input.request.roundOrdinal) throw Object.assign(new Error('review_round_not_admitted'), { code: 'review_round_not_admitted' });
    const requested = new Map(input.request.reviewers.map(reviewer => [reviewReviewerPrincipalKey(reviewer.principal), reviewer]));
    if (requested.size !== input.request.reviewers.length) throw Object.assign(new Error('review_request_duplicate'), { code: 'review_request_duplicate' });
    for (const row of previous) {
        const { principal, requiredByPolicy } = parseStoredReviewReviewerPrincipal(row.principal);
        if (requiredByPolicy) requested.set(row.principalKey, { principal, required: true });
    }
    const previousByKey = new Map(previous.map(row => [row.principalKey, row]));
    const removed = previous.filter(row => !requested.has(row.principalKey));
    const added = input.request.reviewers.filter(reviewer => !previousByKey.has(reviewReviewerPrincipalKey(reviewer.principal)));
    const changed = previous.filter(row => requested.has(row.principalKey) && requested.get(row.principalKey)!.required !== row.required);
    for (const chunk of portableQueryChunks({ values: removed, bindingsPerValue: 1 })) {
        await tx.reviewRequestedReviewer.deleteMany({ where: { id: { in: chunk.map(row => row.id) } } });
    }
    for (const required of [true, false]) {
        const ids = changed.filter(row => requested.get(row.principalKey)!.required === required).map(row => row.id);
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.reviewRequestedReviewer.updateMany({ where: { id: { in: [...chunk] } }, data: { required } });
        }
    }
    const inserted = added.length ? await admitReviewRequestedReviewersInTx(tx, { reviewId: input.access.reviewId,
        roundOrdinal: input.request.roundOrdinal, reviewers: added }) : [];
    const publishedAudience = removed.length || added.length || changed.length
        ? await publishReviewChangeInTx(tx, { reviewId: input.access.reviewId })
        : undefined;
    const removedIds = new Set(removed.map(row => row.id));
    const nextRequestRows = [
        ...previous.filter(row => !removedIds.has(row.id)).map(row => ({
            id: row.id,
            roundOrdinal: row.roundOrdinal,
            principal: row.principal,
            required: requested.get(row.principalKey)!.required,
            eligibleAccounts: row.eligibleAccounts,
        })),
        ...inserted,
    ];
    const audience = nextRequestRows.length === 0
        ? []
        : publishedAudience ?? await resolveArtifactAudienceInTx(tx, input.access.reviewId);
    const rows = await projectHumanRows(tx, {
        actorAccountId: input.actorAccountId,
        access: input.access,
        roundOrdinal: current.currentRoundOrdinal,
        pendingDecisionCount: counts.get(input.access.reviewId)?.needsDecision ?? 0,
        continuationRequested: input.access.handoverRecipientAccountId === input.actorAccountId,
        audience: new Set(audience),
        requestRows: nextRequestRows,
        verdictRows,
    });
    return {
        reviewId: input.access.reviewId,
        roundOrdinal: rows.needsYou.roundOrdinal,
        requests: [...rows.requests],
        verdicts: [...rows.verdicts],
        needsYou: rows.needsYou,
    };
}

export async function submitAdmittedReviewVerdictInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    access: ReviewAccessCapability;
    request: ReviewVerdictSubmitInputV1;
}>): Promise<ReviewHumanStateV1> {
    if (input.access.reviewId !== input.request.reviewId) throw Object.assign(new Error('review_not_found'), { code: 'review_not_found' });
    const metadata = input.access.currentRoundOrdinal !== undefined
        ? { currentRoundOrdinal: input.access.currentRoundOrdinal }
        : await tx.reviewMetadata.findUnique({ where: { artifactId: input.request.reviewId }, select: { currentRoundOrdinal: true } });
    if (!metadata || metadata.currentRoundOrdinal !== input.request.roundOrdinal) throw Object.assign(new Error('review_round_not_admitted'), { code: 'review_round_not_admitted' });
    const requestRows = await tx.reviewRequestedReviewer.findMany({
        where: { reviewId: input.request.reviewId, roundOrdinal: input.request.roundOrdinal },
        orderBy: reviewRequestedReviewerAdmissionOrder,
        select: { reviewId: true, id: true, roundOrdinal: true, principal: true, required: true,
            eligibleAccounts: { select: { accountId: true } } },
    });
    const isRequested = requestRows.some(row => row.eligibleAccounts.some(account => account.accountId === input.actorAccountId));
    // Edit already lets a person ask themselves; their verdict does it for them, as an optional reviewer.
    if (!isRequested && !hasResourceAccessLevelV1(input.access.level, 'edit')) throw Object.assign(new Error('review_reviewer_not_requested'), { code: 'review_reviewer_not_requested' });
    const verdictRows = await tx.reviewVerdict.findMany({
        where: { reviewId: input.request.reviewId },
        orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
        select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true },
    });
    const counts = await readAdmittedReviewCountsInTx(tx, [input.request.reviewId]);
    const previous = verdictRows.find(row => row.roundOrdinal === input.request.roundOrdinal && row.accountId === input.actorAccountId);
    const revision = previous?.revision ?? 0;
    const { content, expectedRevision, verdict } = input.request;
    // An exact retry is tied to the revision that produced this saved verdict.
    const exactReplay = previous !== undefined && expectedRevision === revision - 1
        && previous.verdict === verdict && sameStrictJsonValue(previous.content, content ?? null);
    if (expectedRevision !== undefined && expectedRevision !== revision && !exactReplay) throw Object.assign(new Error('review_verdict_revision_mismatch'), { code: 'review_verdict_revision_mismatch' });
    if (content && (content.t === 'encrypted' ? 'e2ee' : 'plain') !== input.access.encryptionMode) throw Object.assign(new Error('review_verdict_encryption_mode_mismatch'), { code: 'review_verdict_encryption_mode_mismatch' });
    if (content?.t === 'plain') {
        const opened = ReviewVerdictContentV1Schema.safeParse(content.v);
        if (!opened.success || opened.data.reviewId !== input.request.reviewId || opened.data.roundOrdinal !== input.request.roundOrdinal
            || opened.data.accountId !== input.actorAccountId || opened.data.revision !== (exactReplay ? revision : revision + 1)) {
            throw Object.assign(new Error('review_verdict_content_mismatch'), { code: 'review_verdict_content_mismatch' });
        }
    }
    const added = isRequested || exactReplay ? [] : await admitReviewRequestedReviewersInTx(tx, { reviewId: input.request.reviewId,
        roundOrdinal: input.request.roundOrdinal, reviewers: [{ principal: { kind: 'account', accountId: input.actorAccountId }, required: false }] });
    let nextVerdictRows = verdictRows;
    // An identical prose-free retry preserves the existing prose and its revision binding.
    // A different verdict without prose replaces it; old ciphertext cannot bind to the new revision.
    const verdictChanged = !exactReplay && (previous?.verdict !== verdict || content !== undefined);
    if (verdictChanged) {
        const key = { reviewId: input.request.reviewId, roundOrdinal: input.request.roundOrdinal, accountId: input.actorAccountId };
        const next = { verdict, revision: revision + 1 };
        // Another write since the read above: the replay reads it, and the revision check there answers.
        const changed = () => new TransactionReplayRequiredError('review-verdict-changed');
        let saved = previous;
        if (saved) {
            // updateMany: on MySQL a guarded update() still resolves when another write got there first.
            const { count } = await tx.reviewVerdict.updateMany({ where: { ...key, revision }, data: { ...next, content: content ?? prismaRuntime.DbNull } });
            if (count === 0) throw changed();
            saved = { ...saved, ...next, content: content ?? null };
        } else {
            saved = await tx.reviewVerdict.create({ data: { ...key, ...next, content: content ?? undefined },
                select: { reviewId: true, accountId: true, roundOrdinal: true, verdict: true, content: true, revision: true, submittedAt: true } })
                .catch(error => { throw isPrismaUniqueConstraintError(error) ? changed() : error; });
        }
        const replaced = verdictRows.filter(row => row !== previous);
        replaced.push(saved);
        replaced.sort((left, right) => left.roundOrdinal - right.roundOrdinal || left.accountId.localeCompare(right.accountId));
        nextVerdictRows = replaced;
    }
    const audience = verdictChanged || added.length > 0
        ? await publishReviewChangeInTx(tx, { reviewId: input.request.reviewId })
        : await resolveArtifactAudienceInTx(tx, input.request.reviewId);
    const rows = await projectHumanRows(tx, {
        actorAccountId: input.actorAccountId,
        access: input.access,
        roundOrdinal: metadata.currentRoundOrdinal,
        pendingDecisionCount: counts.get(input.access.reviewId)?.needsDecision ?? 0,
        audience: new Set(audience),
        requestRows: [...requestRows, ...added],
        verdictRows: nextVerdictRows,
    });
    return {
        reviewId: input.access.reviewId,
        roundOrdinal: rows.needsYou.roundOrdinal,
        requests: [...rows.requests],
        verdicts: [...rows.verdicts],
        needsYou: rows.needsYou,
    };
}

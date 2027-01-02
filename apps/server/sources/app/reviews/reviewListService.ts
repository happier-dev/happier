import type { Prisma } from '@prisma/client';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readArtifactHeadersForCallerInTx, readBodiesForAdmittedArtifactHeadersInTx, receivedArtifactOwnerSqlPredicate, resolveArtifactAccessBatchInTx } from '@/app/artifacts/artifactAccessService';
import { projectArtifactHttpRead } from '@/app/artifacts/artifactHttpRead';
import { artifactFolderAccessSqlPredicate } from '@/app/artifacts/artifactSharedFolderStorage';
import { sqliteDateTimeMilliseconds, sqlTextSetSubquery, storageSql } from '@/storage/storageSql';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import { resourceGrantReceivedIdsSql } from '@/app/teams/resourceGrantAccess';
import { resolveTeamArtifactScopeInTx } from '@/app/artifacts/artifactTeamResourceQuery';
import { createArtifactResourceSpaceMembershipWhere } from '@/app/session/organization/organizationQueries';
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { artifactAccessSqlPredicate, artifactTeamOwnerMembershipSqlPredicate, readAccessibleArtifactIdsInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import { artifactOrdinarySqlPredicate } from '@/app/artifacts/artifactClassification';
import { ReviewCommentOperationError } from './comments/errors';
import { FIRST_REVIEW_WORKFLOW_RUN, type ReviewAccessCapability, type ReviewDetailAdmission } from './reviewAccess';
import { openRequestedReviewIdsSql, openReviewContinuationSql, readAdmittedReviewNeedsYouInTx, readAdmittedReviewRoundVetoesInTx } from './reviewHumanService';
import { REVIEW_TRIAGE_NEEDS_DECISION_STATUSES_V1, REVIEW_COMMENT_TERMINAL_DECISION_STATES_V1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { ReviewFindingSeveritySchema, type ReviewFindingSeverity } from '@happier-dev/protocol/reviews/reviewFindingClassification';
import { reviewRoundEvidenceKeyV1, type ReviewRoundEvidenceAddressV1, type ReviewRoundEvidenceFactsV1, type ReviewListRequestV1, type ReviewListResponseV1, type ReviewHistoryRequestV1,
    type ReviewHistoryResponseV1, type ReviewWorkflowHistoryRequestV1, type ReviewWorkflowHistoryResponseV1,
    type ReviewSeenBeforeRequestV1, type ReviewSeenBeforeResponseV1, type ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { projectReviewHandoverFactV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { TaskResourceAddressV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { resolveTaskAnchorsInTx } from '@/app/todos/taskGrantStorageAdapter';

type CountRow = { reviewId: string; findingSeverity: string | null; total: number | bigint; needsDecision: number | bigint };
const VALID_FINDING_SEVERITIES: ReadonlySet<string> = new Set(ReviewFindingSeveritySchema.options);
type ReviewCounts = ReviewListItemV1['counts'];
const sql = prismaRuntime.sql;
function dialect() {
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    const identifier = (name: string) => prismaRuntime.raw(mysql ? `\`${name}\`` : `"${name}"`);
    const col = (alias: string, name: string) => sql`${prismaRuntime.raw(alias)}.${identifier(name)}`;
    return { identifier, col, mysql };
}
function unsettled(alias: string) {
    return sql`${dialect().col(alias, 'state')} NOT IN (${prismaRuntime.join([...REVIEW_COMMENT_TERMINAL_DECISION_STATES_V1])})`;
}
function needsDecision(alias: string) {
    const status = dialect().col(alias, 'review_triage_status');
    return sql`(${status} IS NULL OR ${status} IN (${prismaRuntime.join([...REVIEW_TRIAGE_NEEDS_DECISION_STATUSES_V1])}))`;
}
/** SQL projection of reviewTriageNeedsDecisionV1 and wasFixedReviewFindingFoundAgainV1, before paging or grouping. */
function actionable(roundOrdinal: ReturnType<typeof sql>, roundStartedAt: ReturnType<typeof sql>) {
    const { dialect: provider } = storageSql();
    const startedAt = provider === 'postgres' ? sql`EXTRACT(EPOCH FROM ${roundStartedAt}) * 1000`
        : provider === 'mysql' ? sql`TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', ${roundStartedAt}) DIV 1000`
        : sql`(CASE WHEN typeof(${roundStartedAt}) = 'text' THEN ${sqliteDateTimeMilliseconds(roundStartedAt)} ELSE ${roundStartedAt} END)`;
    // Both account modes persist these transition fields outside the content envelope, in history order.
    const transition = provider === 'postgres' ? {
        rows: sql`jsonb_array_elements(CAST(c.transitions_json AS jsonb)) WITH ORDINALITY AS t(value, entry_order)`,
        position: sql`t.entry_order`, from: sql`t.value->>'fromState'`, to: sql`t.value->>'toState'`,
        at: sql`CAST(t.value->>'transitionedAt' AS bigint)`,
    } : provider === 'mysql' ? {
        rows: sql`JSON_TABLE(c.transitions_json, '$[*]' COLUMNS (entry_order FOR ORDINALITY,
            from_state VARCHAR(32) PATH '$.fromState', to_state VARCHAR(32) PATH '$.toState',
            at_ms BIGINT PATH '$.transitionedAt')) AS t`,
        position: sql`t.entry_order`, from: sql`t.from_state`, to: sql`t.to_state`, at: sql`t.at_ms`,
    } : {
        rows: sql`json_each(c.transitions_json) AS t`, position: sql`t.key`,
        from: sql`json_extract(t.value, '$.fromState')`, to: sql`json_extract(t.value, '$.toState')`,
        at: sql`json_extract(t.value, '$.transitionedAt')`,
    };
    return sql`((${unsettled('c')} AND ${needsDecision('c')}) OR CASE
        WHEN c.state <> 'dismissed' AND COALESCE(c.review_triage_status, '') <> 'reject'
            AND EXISTS (SELECT 1 FROM review_comment_appearances p WHERE p.comment_id = c.id AND p.round_ordinal < ${roundOrdinal})
            AND EXISTS (SELECT 1 FROM review_comment_appearances p WHERE p.comment_id = c.id AND p.round_ordinal = ${roundOrdinal})
        THEN COALESCE((SELECT CASE WHEN ${transition.to} = 'resolved' AND ${transition.at} <= ${startedAt} THEN 1 ELSE 0 END
            FROM ${transition.rows}
            WHERE COALESCE(${transition.from}, '') <> ${transition.to}
                AND (c.state = 'resolved' OR ${transition.at} <= ${startedAt})
            ORDER BY ${transition.position} DESC LIMIT 1), 0)
        ELSE 0 END = 1)`;
}
function roots(alias: string) {
    const { col } = dialect();
    return sql`${col(alias, 'parent_comment_id')} IS NULL AND ${col(alias, 'finding_identity')} IS NOT NULL AND ${col(alias, 'tombstone_json')} IS NULL`;
}
function authorized(actorAccountId: string) {
    const { col, mysql } = dialect();
    return sql`${col('a', 'deletedAt')} IS NULL AND ${prismaRuntime.raw(artifactOrdinarySqlPredicate(mysql))}
        AND ${artifactAccessSqlPredicate(actorAccountId)}`;
}
const millis = (value: Date | string | number | bigint) => value instanceof Date ? value.getTime()
    : typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : new Date(value).getTime();
function filters(input: ReviewListRequestV1) { const { cursor: _cursor, limit: _limit, ...rest } = input; return rest; }

type ReviewCandidateRow = {
    id: string;
    ownerAccountId: string | null;
    createdAt: Date | string | number | bigint;
    updatedAt: Date | string | number | bigint;
    projectSourceId: string | null;
    workflowId: string | null;
    subjectKind: string;
    sourceKind: string;
    state: string;
    currentRoundOrdinal: number | bigint;
    startedAt: Date | string | number | bigint;
    finishedAt: Date | string | number | bigint | null;
    sourceSessionId: string | null;
    sourceSessionSeq: number | bigint | null;
    openContinuationAccountId: string | null;
    handoverRecipientAccountId: string | null;
    handover: unknown;
    owningTask: unknown;
};

type ReviewReader = Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication }>;
type AdmittedReviewTaskLink = Pick<ReviewListItemV1, 'owningTask' | 'owningTaskRefusal'>;

/** Project the Task owner's read decision for an already admitted Review. */
export async function readAdmittedReviewTaskLinksInTx(
    tx: Tx, input: ReviewReader, reviews: readonly { reviewId: string; owningTask: unknown }[],
): Promise<ReadonlyMap<string, AdmittedReviewTaskLink>> {
    const linked = reviews.flatMap(({ reviewId, owningTask }) => {
        const task = TaskResourceAddressV1Schema.safeParse(owningTask);
        if (!task.success) return [];
        const ref = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.data.taskId, task.data.ownerAccountId) };
        return [{ reviewId, ref }];
    });
    if (linked.length === 0) return new Map();
    const admitted = await resolveTaskAnchorsInTx(tx, {
        actorAccountId: input.actorAccountId, authentication: input.authentication ?? backgroundDeliveryAuthentication(),
        refs: linked.map(({ ref }) => ref), includeKey: true,
    });
    return new Map<string, AdmittedReviewTaskLink>(linked.map(({ reviewId, ref }) => {
        const read = admitted.get(ref);
        if (!read?.ok) return [reviewId, { owningTaskRefusal: read?.error ?? 'task_not_found' }];
        const key = read.value.key;
        if (key?.kind === 'task' && !key.encryptedDataKey) return [reviewId, { owningTaskRefusal: 'task_content_unavailable' }];
        return [reviewId, { owningTask: read.value.address }];
    }));
}

/** Admit and filter each grant arm before the keyset page. */
async function readReviewCandidatesInTx(tx: Tx, input: ReviewListRequestV1 & { actorAccountId: string }, before?: Readonly<{ id: string; updatedAt: Date }>): Promise<ReviewCandidateRow[]> {
    const { sql: runtime, identifier: name, dialect: provider, mysql } = storageSql();
    const { col } = dialect();
    const { actorAccountId, limit, updated, needsDecision, workflowRunId, originRunId, reviewIds, spaceId, spaceMembershipMode, sharedWithTeamId, scope } = input;
    const usesSmart = spaceId === undefined || spaceMembershipMode === 'filter_or_manual';
    let workflowRunReviewIds: string[] | undefined;
    if (workflowRunId !== undefined && usesSmart) {
        // Seek ReviewWorkflowRun_runId_idx and ReviewWorkflowRun_composedWorkflowRunId_idx
        // directly instead of embedding a correlated OR EXISTS inside every grant arm.
        const directLinks = await tx.reviewWorkflowRun.findMany({
            where: { runId: workflowRunId },
            select: { reviewId: true },
        });
        const composedLinks = await tx.reviewWorkflowRun.findMany({
            where: { composedWorkflowRunId: workflowRunId },
            select: { reviewId: true },
        });
        workflowRunReviewIds = [...new Set([
            ...directLinks.map(link => link.reviewId),
            ...composedLinks.map(link => link.reviewId),
        ])];
    }
    const team = sharedWithTeamId === undefined
        ? null
        : await resolveTeamArtifactScopeInTx(tx, { actorAccountId, sharedWithTeamId, teamResourceKind: 'reviews' });
    if (team && !team.ok) throw Object.assign(new Error(team.error), { code: team.error });
    const effectiveWorkflowReviewIds = workflowRunReviewIds === undefined
        ? undefined
        : reviewIds === undefined
            ? workflowRunReviewIds
            : (() => {
                const allowed = new Set(reviewIds);
                return workflowRunReviewIds.filter(id => allowed.has(id));
            })();
    if (spaceId === undefined && effectiveWorkflowReviewIds !== undefined && effectiveWorkflowReviewIds.length === 0) {
        return [];
    }
    const artifactId = col('a', 'id');
    const accountId = col('a', 'accountId');
    const updatedAt = col('a', 'updatedAt');
    const artifact = name('Artifact');
    const metadata = { projectSourceId: input.projectSourceId, subjectKind: input.subjectKind, sourceKind: input.sourceKind,
        state: input.state, workflowId: input.workflowId, originRunId };
    const smart = Object.entries(metadata).flatMap(([key, value]) => value === undefined ? [] : [sql`${col('m', key)} = ${value}`]);
    const { sourceSessionId, sourceSessionIds } = input;
    let selectedSessions = sourceSessionIds;
    if (sourceSessionId !== undefined) {
        selectedSessions = sourceSessionIds === undefined || sourceSessionIds.includes(sourceSessionId) ? [sourceSessionId] : [];
    }
    if (selectedSessions !== undefined) {
        smart.push(sql`${col('m', 'sourceSessionId')} IN (${sqlTextSetSubquery(provider, selectedSessions, 'utf8mb4_unicode_ci')})`);
    }
    if (updated?.op === 'between') smart.push(sql`${updatedAt} BETWEEN ${new Date(updated.fromMs)} AND ${new Date(updated.toMs)}`);
    else if (updated?.op === 'before') smart.push(sql`${updatedAt} < ${new Date(updated.atMs)}`);
    else if (updated?.op === 'after') smart.push(sql`${updatedAt} > ${new Date(updated.atMs)}`);
    const finding = needsDecision !== undefined || scope === 'needsYou'
        ? sql`EXISTS (SELECT 1 FROM review_comments c WHERE c.review_id = ${artifactId} AND ${roots('c')} AND ${actionable(col('m', 'currentRoundOrdinal'), col('m', 'startedAt'))})`
        : undefined;
    if (needsDecision !== undefined && finding) {
        smart.push(needsDecision ? finding : sql`NOT ${finding}`);
    }
    let manual: ReturnType<typeof sql> | undefined;
    if (spaceId !== undefined) {
        const { some } = createArtifactResourceSpaceMembershipWhere({ accountId: actorAccountId, spaceId }).resourceSpaceMemberships;
        manual = sql`EXISTS (SELECT 1 FROM ${name('ResourceSpaceMembership')} s WHERE ${col('s', 'resourceId')} = ${artifactId}
            AND ${col('s', 'accountId')} = ${some.accountId} AND ${col('s', 'spaceId')} = ${some.spaceId}
            AND ${col('s', 'resourceKind')} = ${some.resourceKind})`;
    }
    type SelectionBranch = Readonly<{ selection: readonly ReturnType<typeof sql>[]; applyReviewIds: boolean; hasIdFilter: boolean }>;
    const branches: SelectionBranch[] = [];
    if (effectiveWorkflowReviewIds !== undefined) {
        const wfChunks = portableQueryChunks({
            values: effectiveWorkflowReviewIds,
            bindingsPerValue: team === null ? 2 : 1,
            fixedBindings: scope === 'needsYou' ? 410 : 220,
        });
        for (const chunk of wfChunks) {
            branches.push({
                selection: [...smart, sql`${artifactId} IN (${runtime.join([...chunk])})`],
                applyReviewIds: false,
                hasIdFilter: true,
            });
        }
        if (manual !== undefined) {
            branches.push({ selection: [manual], applyReviewIds: true, hasIdFilter: false });
        }
    } else {
        const selection = manual === undefined
            ? smart
            : spaceMembershipMode === 'filter_or_manual'
                ? smart.length ? [sql`((${runtime.join(smart, ' AND ')}) OR ${manual})`] : []
                : [manual];
        branches.push({ selection, applyReviewIds: true, hasIdFilter: false });
    }
    const owned = sql`${accountId} = ${actorAccountId}`;
    const open = scope === undefined ? undefined : sql`${artifactId} IN (${openRequestedReviewIdsSql(actorAccountId)})`;
    const continuation = openReviewContinuationSql(actorAccountId);
    const ownedAttention = scope === 'needsYou' ? sql`(${open} OR ${finding} OR ${continuation})` : undefined;
    const sharedAttention = scope === 'needsYou' ? (() => {
        // Any live Edit/Admin grant can contribute, independently of the selected Team bucket.
        // Admission below still qualifies Team credentials and decides the row's actual attention;
        // a Team's own Reviews ask who manages it, so rows a member can't decide don't fill the page.
        const editable = resourceGrantReceivedIdsSql({ actorAccountId, resourceTablePrefix: 'Artifact',
            resourceIdColumn: 'artifactId', minimumAccess: 'edit' });
        const folderEdit = artifactFolderAccessSqlPredicate(actorAccountId, undefined, 'edit');
        const accountOwnerInTeamScope = team === null ? prismaRuntime.empty : sql`${owned} OR`;
        return sql`(${open} OR ${continuation} OR ((${accountOwnerInTeamScope} ${artifactTeamOwnerMembershipSqlPredicate(actorAccountId, true)} OR ${artifactId} IN (${editable}) OR ${folderEdit}) AND ${finding}))`;
    })() : undefined;
    const myWork = scope === 'myWork' ? sql`(${open} OR ${continuation})` : undefined;
    const take = limit + 1;
    const runBranch = async (branch: SelectionBranch): Promise<ReviewCandidateRow[]> => {
        const common = [sql`${col('a', 'deletedAt')} IS NULL`, runtime.raw(artifactOrdinarySqlPredicate(mysql)), ...branch.selection];
        if (branch.applyReviewIds && reviewIds !== undefined) {
            common.push(sql`${artifactId} IN (${sqlTextSetSubquery(provider, reviewIds, 'utf8mb4_unicode_ci')})`);
        }
        if (before) common.push(sql`(${updatedAt} < ${before.updatedAt} OR (${updatedAt} = ${before.updatedAt} AND ${artifactId} < ${before.id}))`);
        const page = (where: readonly ReturnType<typeof sql>[]) => sql`
            SELECT ${artifactId} AS id, ${accountId} AS ${name('ownerAccountId')},
                ${col('a', 'createdAt')} AS ${name('createdAt')}, ${updatedAt} AS ${name('updatedAt')},
                ${col('m', 'projectSourceId')} AS ${name('projectSourceId')}, ${col('m', 'workflowId')} AS ${name('workflowId')},
                ${col('m', 'subjectKind')} AS ${name('subjectKind')}, ${col('m', 'sourceKind')} AS ${name('sourceKind')},
                ${col('m', 'state')} AS ${name('state')}, ${col('m', 'currentRoundOrdinal')} AS ${name('currentRoundOrdinal')},
                ${col('m', 'startedAt')} AS ${name('startedAt')}, ${col('m', 'finishedAt')} AS ${name('finishedAt')},
                ${col('m', 'sourceSessionId')} AS ${name('sourceSessionId')}, ${col('m', 'sourceSessionSeq')} AS ${name('sourceSessionSeq')},
                ${col('m', 'handoverRecipientAccountId')} AS ${name('handoverRecipientAccountId')}, ${col('m', 'handover')} AS ${name('handover')},
                ${col('m', 'owningTask')} AS ${name('owningTask')},
                CASE WHEN ${continuation} THEN ${col('m', 'handoverRecipientAccountId')} END AS ${name('openContinuationAccountId')}
            FROM ${artifact} a JOIN ${name('ReviewMetadata')} m ON ${col('m', 'artifactId')} = ${artifactId}
            WHERE ${runtime.join([...common, ...where], ' AND ')}
            ORDER BY ${updatedAt} DESC, ${artifactId} DESC LIMIT ${take}`;
        let candidateQuery;
        if (team === null) {
            const received = resourceGrantReceivedIdsSql({ actorAccountId, resourceTablePrefix: 'Artifact', resourceIdColumn: 'artifactId' });
            // A linked Run or indexed origin already bounds the candidate rows. Check folder and Team access
            // on those rows so SQLite doesn't scan the entire Artifact table for sparse folder memberships.
            const folderAccess = artifactFolderAccessSqlPredicate(actorAccountId);
            const teamOwnerAccess = artifactTeamOwnerMembershipSqlPredicate(actorAccountId);
            const receivedAccess = branch.hasIdFilter || (originRunId !== undefined && manual === undefined)
                ? sql`(${artifactId} IN (${received}) OR ${folderAccess} OR ${teamOwnerAccess})`
                : sql`${artifactId} IN (${received}
                    UNION ALL SELECT ${artifactId} FROM ${artifact} a WHERE ${folderAccess}
                    UNION ALL SELECT ${artifactId} FROM ${artifact} a WHERE ${col('a', 'ownerTeamId')} IS NOT NULL AND ${teamOwnerAccess})`;
            const receivedPage = page([receivedArtifactOwnerSqlPredicate(actorAccountId), receivedAccess, ...(sharedAttention ? [sharedAttention] : []), ...(myWork ? [myWork] : [])]);
            candidateQuery = sql`SELECT * FROM (
                SELECT * FROM (${page(ownedAttention ? [owned, ownedAttention] : [owned])}) owned_reviews
                UNION ALL SELECT * FROM (${receivedPage}) received_reviews
            ) admitted ORDER BY ${name('updatedAt')} DESC, id DESC LIMIT ${take}`;
        } else {
            const granted = sql`${artifactId} IN (SELECT c.${name('artifactId')} FROM (${team.candidates}) c)`;
            candidateQuery = page([granted, ...(team.bucket ? [team.bucket] : []), ...(sharedAttention ? [sharedAttention] : []), ...(myWork ? [sql`(${owned} OR ${myWork})`] : [])]);
        }
        return await tx.$queryRaw<ReviewCandidateRow[]>(candidateQuery);
    };
    if (branches.length === 1) {
        return await runBranch(branches[0]!);
    }
    const merged = new Map<string, ReviewCandidateRow>();
    for (const branch of branches) {
        for (const row of await runBranch(branch)) {
            if (!merged.has(row.id)) merged.set(row.id, row);
        }
    }
    return [...merged.values()]
        .sort((left, right) => millis(right.updatedAt) - millis(left.updatedAt) || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))
        .slice(0, take);
}

export async function listReviewsInTx(tx: Tx, input: ReviewListRequestV1 & ReviewReader & {
    canReadEvidence?: (reviewId: string) => boolean;
}): Promise<ReviewListResponseV1> {
    const { actorAccountId, authentication, canReadEvidence, ...parsed } = input;
    let before: Readonly<{ id: string; updatedAt: Date }> | undefined;
    if (parsed.cursor) {
        let decoded: unknown;
        try { decoded = JSON.parse(Buffer.from(parsed.cursor, 'base64url').toString('utf8')); }
        catch { throw new ReviewCommentOperationError('review_comment_invalid_filter', 'Invalid Review continuation'); }
        if (!decoded || typeof decoded !== 'object' || !('filters' in decoded) || !('id' in decoded) || typeof decoded.id !== 'string'
            || !('updatedAt' in decoded) || typeof decoded.updatedAt !== 'number' || JSON.stringify(decoded.filters) !== JSON.stringify(filters(parsed))) {
            throw new ReviewCommentOperationError('review_comment_invalid_filter', 'Review continuation does not match the selection');
        }
        const at = new Date(decoded.updatedAt);
        if (Number.isNaN(at.getTime())) throw new ReviewCommentOperationError('review_comment_invalid_filter', 'Invalid Review continuation timestamp');
        before = { id: decoded.id, updatedAt: at };
    }
    const rows = (await readReviewCandidatesInTx(tx, input, before)).map(row => ({
        reviewId: row.id,
        ownerAccountId: row.ownerAccountId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        projectSourceId: row.projectSourceId,
        workflowId: row.workflowId,
        subjectKind: row.subjectKind,
        sourceKind: row.sourceKind,
        state: row.state,
        currentRoundOrdinal: Number(row.currentRoundOrdinal),
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        sourceSessionId: row.sourceSessionId,
        sourceSessionSeq: row.sourceSessionSeq === null ? null : Number(row.sourceSessionSeq),
        openContinuationAccountId: row.openContinuationAccountId,
        handoverRecipientAccountId: row.handoverRecipientAccountId,
        handover: row.handover,
        owningTask: row.owningTask,
    }));
    const page = rows.slice(0, parsed.limit);
    if (page.length === 0) return { items: [], cursor: null };
    const sharedIds = page.filter(row => row.ownerAccountId !== actorAccountId).map(row => row.reviewId);
    // A received My work row could only enter this page through an open request.
    const currentRequests = parsed.scope === 'myWork' ? new Map<string, boolean>(sharedIds.map(id => [id, true])) : undefined;
    const reviewIdsOnPage = page.map(row => row.reviewId);
    const byId = await readAdmittedReviewCountsInTx(tx, reviewIdsOnPage);
    const firstWorkflowRuns = new Map<string, string>();
    const laterRoundWorkflowRuns = new Map<string, string>();
    for (const pageChunk of portableQueryChunks({ values: page, bindingsPerValue: row =>
        row.currentRoundOrdinal > FIRST_REVIEW_WORKFLOW_RUN.roundOrdinal ? 3 : 1, fixedBindings: 1 })) {
        for (const link of await tx.reviewWorkflowRun.findMany({
            where: { OR: [{ ...FIRST_REVIEW_WORKFLOW_RUN, reviewId: { in: pageChunk.map(row => row.reviewId) } },
                ...pageChunk.flatMap(({ reviewId, currentRoundOrdinal: roundOrdinal }) =>
                    roundOrdinal > FIRST_REVIEW_WORKFLOW_RUN.roundOrdinal ? [{ reviewId, roundOrdinal }] : [])] },
            select: { reviewId: true, roundOrdinal: true, runId: true },
        })) {
            (link.roundOrdinal === FIRST_REVIEW_WORKFLOW_RUN.roundOrdinal ? firstWorkflowRuns : laterRoundWorkflowRuns).set(link.reviewId, link.runId);
        }
    }
    const sharedCapabilities = sharedIds.length === 0
        ? new Map<string, Awaited<ReturnType<typeof resolveArtifactAccessBatchInTx>> extends ReadonlyMap<string, infer T> ? T : never>()
        : await resolveArtifactAccessBatchInTx(tx, { actorAccountId, authentication, artifactIds: sharedIds });
    const needsYou = await readAdmittedReviewNeedsYouInTx(tx, { actorAccountId,
        currentRequests,
        reviews: page.flatMap<ReviewAccessCapability>(row => {
            if (row.ownerAccountId === actorAccountId) {
                return [{ reviewId: row.reviewId, ownerAccountId: row.ownerAccountId, level: 'owner' as const, encryptionMode: null }];
            }
            const access = sharedCapabilities.get(row.reviewId);
            return access ? [{ ...access, reviewId: row.reviewId }] : [];
        }),
        facts: new Map(page.map(row => [row.reviewId, { currentRoundOrdinal: row.currentRoundOrdinal,
            pendingDecisionCount: byId.get(row.reviewId)?.needsDecision ?? 0,
            continuationRequested: row.openContinuationAccountId !== null }])),
    });
    const taskLinks = await readAdmittedReviewTaskLinksInTx(tx, input, page);
    const last = page.at(-1);
    const items: ReviewListResponseV1['items'] = page.flatMap(row => {
        const rowNeedsYou = needsYou.get(row.reviewId);
        const handoverFact = projectReviewHandoverFactV1({ handoverRecipientAccountId: row.handoverRecipientAccountId,
            handover: row.handover, readerAccountId: actorAccountId });
        if (!rowNeedsYou || (parsed.scope === 'needsYou' && !rowNeedsYou.needsYou)) return [];
        const currentRoundWorkflowRunId = laterRoundWorkflowRuns.get(row.reviewId);
        return [{
            projectSourceId: row.projectSourceId,
            workflowId: row.workflowId,
            workflowRunId: firstWorkflowRuns.get(row.reviewId) ?? null,
            ...(currentRoundWorkflowRunId === undefined ? {} : { currentRoundWorkflowRunId }),
            ...taskLinks.get(row.reviewId),
            sourceSessionId: row.sourceSessionId,
            sourceSessionSeq: row.sourceSessionSeq,
            subjectKind: row.subjectKind as ReviewListItemV1['subjectKind'],
            sourceKind: row.sourceKind as ReviewListItemV1['sourceKind'],
            state: row.state as ReviewListItemV1['state'],
            currentRoundOrdinal: row.currentRoundOrdinal,
            reviewId: row.reviewId,
            startedAt: millis(row.startedAt),
            finishedAt: row.finishedAt === null ? null : millis(row.finishedAt),
            createdAt: millis(row.createdAt),
            updatedAt: millis(row.updatedAt),
            counts: byId.get(row.reviewId) ?? { total: 0, needsDecision: 0 },
            needsYou: rowNeedsYou,
            ...(handoverFact === undefined ? {} : { handover: handoverFact }),
        }];
    });
    if (parsed.includeRoundEvidence && items.length) {
        const visible = new Set(items.flatMap(({ reviewId }) => canReadEvidence?.(reviewId) === false ? [] : [reviewId]));
        const demanded = parsed.includeRoundEvidence === true
            ? items.map(({ reviewId, currentRoundOrdinal: roundOrdinal }) => ({ reviewId, roundOrdinal }))
            : parsed.includeRoundEvidence;
        const addresses = new Map<string, Set<number>>();
        for (const { reviewId, roundOrdinal } of demanded) {
            if (!visible.has(reviewId)) continue;
            let ordinals = addresses.get(reviewId);
            if (!ordinals) addresses.set(reviewId, ordinals = new Set());
            ordinals.add(roundOrdinal);
        }
        const headers = await readArtifactHeadersForCallerInTx(tx, { actorAccountId, artifactIds: [...addresses.keys()], authentication });
        const admittedHeaders = new Map(headers.flatMap(({ artifactId, read }) => read.ok ? [[artifactId, read.artifact] as const] : []));
        const artifacts = new Map((await readBodiesForAdmittedArtifactHeadersInTx(tx, admittedHeaders)).map(artifact => [artifact.id, artifact]));
        const admittedRounds = [...addresses].flatMap(([reviewId, ordinals]) => artifacts.has(reviewId)
            ? [...ordinals].map(roundOrdinal => ({ reviewId, roundOrdinal })) : []);
        const facts = await readAdmittedReviewRoundFactsInTx(tx, admittedRounds);
        for (const item of items) {
            const ordinals = addresses.get(item.reviewId);
            const artifact = artifacts.get(item.reviewId);
            if (!ordinals || !artifact) continue;
            item.roundEvidence = {
                rounds: [...ordinals].map(roundOrdinal => facts.get(reviewRoundEvidenceKeyV1({ reviewId: item.reviewId, roundOrdinal }))!),
                contentArtifact: projectArtifactHttpRead(artifact),
            };
        }
    }
    return { items,
        cursor: rows.length > parsed.limit && last ? Buffer.from(JSON.stringify({ filters: filters(parsed), id: last.reviewId, updatedAt: millis(last.updatedAt) })).toString('base64url') : null };
}

/** Project detail from this read snapshot's admitted Review and counts. */
export function projectAdmittedReviewDetail(
    { reviewId, detail }: ReviewDetailAdmission, counts: ReviewCounts, readerAccountId?: string, taskLink?: AdmittedReviewTaskLink,
): ReviewListItemV1 {
    const { artifactId: _artifactId, ...metadata } = detail.metadata;
    const handover = projectReviewHandoverFactV1({ handoverRecipientAccountId: metadata.handoverRecipientAccountId,
        handover: metadata.handover, readerAccountId: readerAccountId ?? '' });
    return {
        projectSourceId: metadata.projectSourceId,
        workflowId: metadata.workflowId,
        workflowRunId: metadata.workflowRuns[0]?.runId ?? null,
        ...taskLink,
        sourceSessionId: metadata.sourceSessionId,
        sourceSessionSeq: metadata.sourceSessionSeq,
        subjectKind: metadata.subjectKind as ReviewListItemV1['subjectKind'],
        sourceKind: metadata.sourceKind as ReviewListItemV1['sourceKind'],
        state: metadata.state as ReviewListItemV1['state'],
        currentRoundOrdinal: metadata.currentRoundOrdinal,
        reviewId,
        createdAt: millis(detail.createdAt),
        updatedAt: millis(detail.updatedAt),
        startedAt: millis(metadata.startedAt),
        finishedAt: metadata.finishedAt === null ? null : millis(metadata.finishedAt),
        counts,
        ...(handover === undefined ? {} : { handover }),
    };
}

/** Project detail from this read snapshot's admitted Review. */
export async function readAdmittedReviewDetailInTx(tx: Tx, admission: ReviewDetailAdmission): Promise<ReviewListItemV1> {
    const counts = (await readAdmittedReviewCountsInTx(tx, [admission.reviewId])).get(admission.reviewId) ?? { total: 0, needsDecision: 0 };
    return projectAdmittedReviewDetail(admission, counts);
}

/** Only call with ids selected through Artifact admission in this read snapshot. */
export async function readAdmittedReviewCountsInTx(tx: Tx, reviewIds: readonly string[]): Promise<ReadonlyMap<string, ReviewCounts>> {
    if (reviewIds.length === 0) return new Map();
    const { col, identifier } = dialect();
    const rows: CountRow[] = [];
    for (const chunk of portableQueryChunks({ values: [...new Set(reviewIds)], bindingsPerValue: 1, fixedBindings: REVIEW_TRIAGE_NEEDS_DECISION_STATUSES_V1.length + REVIEW_COMMENT_TERMINAL_DECISION_STATES_V1.length })) {
        rows.push(...await tx.$queryRaw<CountRow[]>(sql`SELECT ${col('c', 'review_id')} AS ${identifier('reviewId')},
            ${col('c', 'finding_severity')} AS ${identifier('findingSeverity')}, COUNT(*) AS ${identifier('total')},
            SUM(CASE WHEN ${actionable(col('m', 'currentRoundOrdinal'), col('m', 'startedAt'))} THEN 1 ELSE 0 END) AS ${identifier('needsDecision')}
            FROM review_comments c LEFT JOIN ${identifier('ReviewMetadata')} m ON ${col('m', 'artifactId')} = ${col('c', 'review_id')}
            WHERE ${col('c', 'review_id')} IN (${prismaRuntime.join(chunk)}) AND ${roots('c')}
            GROUP BY ${col('c', 'review_id')}, ${col('c', 'finding_severity')}`));
    }
    const counts = new Map<string, {
        total: number;
        needsDecision: number;
        blockingCount: number;
        findingsBySeverity: Partial<Record<ReviewFindingSeverity, number>>;
    }>();
    for (const id of reviewIds) {
        counts.set(id, { total: 0, needsDecision: 0, blockingCount: 0, findingsBySeverity: {} });
    }
    for (const row of rows) {
        const review = counts.get(row.reviewId)!;
        const total = Number(row.total);
        const needsDecision = Number(row.needsDecision);
        review.total += total;
        review.needsDecision += needsDecision;
        if (typeof row.findingSeverity === 'string' && VALID_FINDING_SEVERITIES.has(row.findingSeverity)) {
            const severity = row.findingSeverity as ReviewFindingSeverity;
            review.findingsBySeverity[severity] = total;
            if (severity === 'blocker') review.blockingCount = needsDecision;
        }
    }
    return counts;
}

/** Read the evidence facts only for rounds selected through Artifact admission in this snapshot. */
export async function readAdmittedReviewRoundFactsInTx(tx: Tx, rounds: readonly ReviewRoundEvidenceAddressV1[]) {
    const facts = new Map<string, ReviewRoundEvidenceFactsV1>();
    if (rounds.length === 0) return facts;
    const vetoes = await readAdmittedReviewRoundVetoesInTx(tx, rounds);
    const findings = await readAdmittedReviewRoundFindingsInTx(tx, rounds);
    for (const address of rounds) {
        const { reviewId, roundOrdinal } = address;
        const key = reviewRoundEvidenceKeyV1(address);
        const findingFacts = findings.get(key);
        facts.set(key, {
            roundOrdinal,
            requiredRepliesSettled: !vetoes.requiredOpen.get(reviewId)?.has(roundOrdinal),
            changesRequested: vetoes.changesRequested.get(reviewId)?.has(roundOrdinal) ?? false,
            ...findingFacts,
            hasOpenFinding: findingFacts === undefined ? false : findingFacts.hasOpenFinding,
        });
    }
    return facts;
}

/** A finding keeps its Review-local decision even if a later round does not report it again. */
async function readAdmittedReviewRoundFindingsInTx(tx: Tx, rounds: readonly ReviewRoundEvidenceAddressV1[]) {
    const findings = new Map<string, Pick<ReviewRoundEvidenceFactsV1, 'hasFinding' | 'hasOpenFinding'>>();
    const { col, identifier, mysql } = dialect();
    const conditions = [
        needsDecision('c'),
        sql`${col('c', 'review_triage_status')} = ${'accept'}`,
        sql`${col('c', 'finding_severity')} = ${'blocker'}`,
    ];
    // A finding was reported in each round of its appearances and in the round stored on its root, where there is one.
    const unattributed = sql`c.round_ordinal IS NULL AND a.round_ordinal IS NULL`;
    // A live veto outranks a resolution without edition evidence. Both carry forward from the first report.
    // Presence is exact: an observed finding outranks an unattributed root, which leaves absence unknown.
    for (const chunk of portableQueryChunks({ values: rounds, bindingsPerValue: 2, compoundSelectsPerValue: 1,
        fixedBindings: REVIEW_TRIAGE_NEEDS_DECISION_STATUSES_V1.length + REVIEW_COMMENT_TERMINAL_DECISION_STATES_V1.length + 4 })) {
        const integer = prismaRuntime.raw(mysql ? 'SIGNED' : 'INTEGER');
        const addresses = chunk.map(({ reviewId, roundOrdinal }) =>
            sql`SELECT ${reviewId} AS review_id, CAST(${roundOrdinal} AS ${integer}) AS round_ordinal`);
        const rows = await tx.$queryRaw<{ reviewId: string; roundOrdinal: number | bigint;
            severity: number | bigint; presence: number | bigint }[]>(sql`
            SELECT r.review_id AS ${identifier('reviewId')}, r.round_ordinal AS ${identifier('roundOrdinal')},
                MAX(CASE WHEN (a.round_ordinal <= r.round_ordinal OR c.round_ordinal <= r.round_ordinal OR (${unattributed}))
                        AND (${unsettled('c')} OR c.state = ${'resolved'})
                        AND (${prismaRuntime.join(conditions, ' OR ')})
                    THEN CASE WHEN c.state = ${'resolved'} THEN 1 ELSE 2 END
                    ELSE 0 END) AS ${identifier('severity')},
                MAX(CASE WHEN a.round_ordinal = r.round_ordinal OR c.round_ordinal = r.round_ordinal THEN 2
                    WHEN c.id IS NOT NULL AND ${unattributed} THEN 1
                    ELSE 0 END) AS ${identifier('presence')}
            FROM (${prismaRuntime.join(addresses, ' UNION ALL ')}) r
            LEFT JOIN review_comments c ON c.review_id = r.review_id AND ${roots('c')}
            LEFT JOIN review_comment_appearances a ON a.review_id = r.review_id AND a.comment_id = c.id
            GROUP BY r.review_id, r.round_ordinal`);
        for (const row of rows) {
            const severity = Number(row.severity);
            const presence = Number(row.presence);
            findings.set(reviewRoundEvidenceKeyV1({ ...row, roundOrdinal: Number(row.roundOrdinal) }), {
                hasOpenFinding: severity === 2 ? true : severity === 1 ? null : false,
                ...(presence === 1 ? {} : { hasFinding: presence === 2 }),
            });
        }
    }
    return findings;
}

/** Exact identities across the selected workflow's authorized earlier Reviews; decisions remain Review-local. */
export function readReviewHistoryInTx(tx: Tx, input: ReviewWorkflowHistoryRequestV1 & ReviewReader): Promise<ReviewWorkflowHistoryResponseV1>;
export function readReviewHistoryInTx(tx: Tx, input: ReviewSeenBeforeRequestV1 & ReviewReader): Promise<ReviewSeenBeforeResponseV1>;
export function readReviewHistoryInTx(tx: Tx, input: ReviewHistoryRequestV1 & ReviewReader): Promise<ReviewHistoryResponseV1>;
export async function readReviewHistoryInTx(tx: Tx, input: ReviewHistoryRequestV1 & ReviewReader): Promise<ReviewHistoryResponseV1> {
    if ('findingIdentity' in input) return readReviewSeenBeforeInTx(tx, input);
    const { col, identifier } = dialect();
    type Row = { previousReviewId: string | null; findingIdentity: string | null; priorReviewCount: number | bigint;
        firstObservedAt: Date | string | number | bigint; inCurrentReview: number | bigint; inPreviousReview: number | bigint; openReviewCount: number | bigint;
        priorRunCount: number | bigint | null; appearanceReviewId: string | null; roundOrdinal: number | null;
        runId: string | null; reviewerId: string | null; machineId: string | null; sessionId: string | null;
        openReviewId: string | null; openCommentId: string | null; openCreatedAt: Date | string | number | bigint | null };
    const inWorkflow = sql`FROM ${identifier('Artifact')} a JOIN ${identifier('ReviewMetadata')} m ON ${col('m', 'artifactId')} = ${col('a', 'id')}
        WHERE ${authorized(input.actorAccountId)} AND ${col('m', 'workflowId')} = ${input.workflowId}`;
    // The history counts in the database, so what a Team keeps behind its sign-in leaves it first.
    const shared = input.authentication ? (await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT ${col('a', 'id')} AS id ${inWorkflow}
        AND (${col('a', 'accountId')} IS NULL OR ${col('a', 'accountId')} <> ${input.actorAccountId})`)).map(row => row.id) : [];
    const opened = await readAccessibleArtifactIdsInTx(tx, { actorAccountId: input.actorAccountId,
        authentication: input.authentication, artifactIds: shared });
    const withheld = shared.filter(id => !opened.has(id));
    const rows = await tx.$queryRaw<Row[]>(sql`WITH authorized_reviews AS (
        SELECT ${col('a', 'id')} AS id, ${col('a', 'createdAt')} AS observed, ${col('m', 'currentRoundOrdinal')} AS round_ordinal,
            ${col('m', 'startedAt')} AS round_started_at ${inWorkflow}
        ${withheld.length === 0 ? prismaRuntime.empty : sql`AND ${col('a', 'id')} NOT IN (${sqlTextSetSubquery(storageSql().dialect, withheld, 'utf8mb4_unicode_ci')})`}
    ), current_review AS (SELECT * FROM authorized_reviews WHERE id = ${input.reviewId}),
    earlier_reviews AS (SELECT r.* FROM authorized_reviews r JOIN current_review n ON r.observed < n.observed OR (r.observed = n.observed AND r.id < n.id)),
    previous_review AS (SELECT id FROM earlier_reviews ORDER BY observed DESC, id DESC LIMIT 1),
    relevant AS (SELECT * FROM earlier_reviews UNION ALL SELECT * FROM current_review),
    grouped AS (SELECT ${col('c', 'finding_identity')} AS ${identifier('findingIdentity')},
        COUNT(DISTINCT CASE WHEN r.id <> ${input.reviewId} THEN r.id END) AS ${identifier('priorReviewCount')}, MIN(r.observed) AS ${identifier('firstObservedAt')},
        MAX(CASE WHEN r.id = ${input.reviewId} THEN 1 ELSE 0 END) AS ${identifier('inCurrentReview')},
        MAX(CASE WHEN r.id = (SELECT id FROM previous_review) THEN 1 ELSE 0 END) AS ${identifier('inPreviousReview')},
        COUNT(DISTINCT CASE WHEN r.id <> ${input.reviewId} AND ${actionable(sql`r.round_ordinal`, sql`r.round_started_at`)} THEN r.id END) AS ${identifier('openReviewCount')}
        FROM relevant r JOIN review_comments c ON ${col('c', 'review_id')} = r.id WHERE ${roots('c')} GROUP BY ${col('c', 'finding_identity')}),
    appearance_facts AS (SELECT ${col('c', 'finding_identity')} AS ${identifier('findingIdentity')},
        ${col('p', 'review_id')}, ${col('p', 'round_ordinal')}, ${col('p', 'run_id')}, ${col('p', 'reviewer_id')}, ${col('p', 'machine_id')}, ${col('p', 'session_id')}
        FROM relevant r JOIN review_comments c ON ${col('c', 'review_id')} = r.id
        JOIN review_comment_appearances p ON ${col('p', 'comment_id')} = ${col('c', 'id')} WHERE ${roots('c')}),
    run_counts AS (SELECT ${identifier('findingIdentity')}, COUNT(*) AS ${identifier('priorRunCount')} FROM (
        SELECT DISTINCT ${identifier('findingIdentity')}, review_id, round_ordinal, run_id, machine_id, session_id FROM appearance_facts
        WHERE review_id <> ${input.reviewId}) qualified_runs GROUP BY ${identifier('findingIdentity')}),
    earlier_open AS (SELECT ${col('c', 'finding_identity')} AS ${identifier('findingIdentity')}, r.id AS review_id, ${col('c', 'id')} AS comment_id, r.observed,
        ROW_NUMBER() OVER (PARTITION BY ${col('c', 'finding_identity')} ORDER BY r.observed DESC, r.id DESC, ${col('c', 'id')}) AS recency
        FROM earlier_reviews r JOIN review_comments c ON ${col('c', 'review_id')} = r.id WHERE ${roots('c')} AND ${actionable(sql`r.round_ordinal`, sql`r.round_started_at`)})
    SELECT (SELECT id FROM previous_review) AS ${identifier('previousReviewId')}, g.*, rc.${identifier('priorRunCount')},
        p.review_id AS ${identifier('appearanceReviewId')}, p.round_ordinal AS ${identifier('roundOrdinal')},
        p.run_id AS ${identifier('runId')}, p.reviewer_id AS ${identifier('reviewerId')}, p.machine_id AS ${identifier('machineId')}, p.session_id AS ${identifier('sessionId')},
        o.review_id AS ${identifier('openReviewId')}, o.comment_id AS ${identifier('openCommentId')},
        o.observed AS ${identifier('openCreatedAt')}
    FROM current_review LEFT JOIN grouped g ON 1=1
    LEFT JOIN run_counts rc ON rc.${identifier('findingIdentity')} = g.${identifier('findingIdentity')}
    LEFT JOIN earlier_open o ON o.${identifier('findingIdentity')} = g.${identifier('findingIdentity')} AND o.recency = 1
    LEFT JOIN appearance_facts p ON p.${identifier('findingIdentity')} = g.${identifier('findingIdentity')}
        AND (p.review_id = ${input.reviewId} OR p.review_id = (SELECT id FROM previous_review))
    ORDER BY g.${identifier('findingIdentity')}, p.review_id, p.round_ordinal, p.run_id, p.reviewer_id`);
    const previousReviewId = rows[0]?.previousReviewId ?? null;
    const grouped = new Map<string, ReviewWorkflowHistoryResponseV1['items'][number]>();
    for (const row of rows) {
        if (row.findingIdentity === null) continue;
        let item = grouped.get(row.findingIdentity);
        if (!item) {
            item = { findingIdentity: row.findingIdentity, priorReviewCount: Number(row.priorReviewCount),
                priorRunCount: Number(row.priorRunCount ?? 0), firstObservedAt: millis(row.firstObservedAt),
                inCurrentReview: Number(row.inCurrentReview) > 0, inPreviousReview: Number(row.inPreviousReview) > 0,
                newSincePrevious: previousReviewId === null ? null : Number(row.inCurrentReview) > 0 && Number(row.inPreviousReview) === 0,
                openReviewCount: Number(row.openReviewCount),
                ...(row.openReviewId === null || row.openCommentId === null || row.openCreatedAt === null ? {}
                    : { latestOpen: { reviewId: row.openReviewId, commentId: row.openCommentId, createdAt: millis(row.openCreatedAt) } }),
                currentAppearances: [], previousAppearances: [] };
            grouped.set(row.findingIdentity, item);
        }
        if (row.appearanceReviewId !== null) {
            const target = row.appearanceReviewId === input.reviewId ? item.currentAppearances : item.previousAppearances;
            target.push({ roundOrdinal: row.roundOrdinal!, runId: row.runId!, reviewerId: row.reviewerId!,
                ...(row.machineId === null ? {} : { machineId: row.machineId }), ...(row.sessionId === null ? {} : { sessionId: row.sessionId }) });
        }
    }
    return { previousReviewId, items: [...grouped.values()] };
}

/** Exact earlier links only: Artifact admission owns visibility and each Review owns its decisions. */
export async function readReviewSeenBeforeInTx(tx: Tx, input: ReviewSeenBeforeRequestV1 & ReviewReader): Promise<ReviewSeenBeforeResponseV1> {
    const root: Prisma.ReviewCommentWhereInput = { findingIdentity: input.findingIdentity, parentCommentId: null, tombstoneJson: null };
    const selected = await tx.artifact.findFirst({
        where: { ...artifactVisibleWhere, id: input.reviewId, reviewMetadata: { isNot: null } },
        select: { id: true, createdAt: true, reviewMetadata: { select: { projectSourceId: true } },
            reviewComments: { where: root, take: 1, select: { workspaceJson: true, projectId: true } } },
    });
    if (!selected) return { matches: [] };
    const projectSourceId = selected.reviewMetadata!.projectSourceId;
    const context = selected.reviewComments[0];
    if (projectSourceId === null && !context?.workspaceJson && !context?.projectId) return { matches: [] };

    const { col, identifier } = dialect();
    const matchingContext = projectSourceId !== null ? sql`${col('m', 'projectSourceId')} = ${projectSourceId}`
        : context?.workspaceJson ? sql`${col('c', 'workspace_json')} = ${context.workspaceJson}`
            : sql`${col('c', 'project_id')} = ${context!.projectId}`;
    // Start from the exact finding index and admit its earlier Review matches once,
    // including the Artifact owner's kind policy for inherited folder grants.
    const rows = await tx.$queryRaw<Array<{ reviewId: string; commentId: string; createdAt: Date | string }>>(sql`
        SELECT ${col('a', 'id')} AS ${identifier('reviewId')}, ${col('c', 'id')} AS ${identifier('commentId')},
            ${col('a', 'createdAt')} AS ${identifier('createdAt')}
        FROM review_comments c
        JOIN ${identifier('Artifact')} a ON ${col('a', 'id')} = ${col('c', 'review_id')}
        JOIN ${identifier('ReviewMetadata')} m ON ${col('m', 'artifactId')} = ${col('a', 'id')}
        WHERE ${col('c', 'finding_identity')} = ${input.findingIdentity} AND ${roots('c')}
            AND ${matchingContext} AND ${authorized(input.actorAccountId)}
            AND (${col('a', 'createdAt')} < ${selected.createdAt}
                OR (${col('a', 'createdAt')} = ${selected.createdAt} AND ${col('a', 'id')} < ${selected.id}))`);
    // One admission for the selected Review and its earlier matches: a Team's sign-in may withhold any of them.
    const admitted = await readAccessibleArtifactIdsInTx(tx, { actorAccountId: input.actorAccountId,
        authentication: input.authentication, artifactIds: [input.reviewId, ...rows.map(row => row.reviewId)] });
    if (!admitted.has(input.reviewId)) return { matches: [] };
    return { matches: rows.filter(row => admitted.has(row.reviewId)).map(row => ({ ...row, createdAt: millis(row.createdAt) }))
        .sort((left, right) => right.createdAt - left.createdAt || right.reviewId.localeCompare(left.reviewId)) };
}

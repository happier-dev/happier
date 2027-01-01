import type { AccountChange, Prisma } from '@prisma/client';
import { afterTx, getTransactionContext, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { buildAccountChangeWakeUpdate, buildAccountSettingsChangedUpdate } from "@/app/events/eventPayloadBuilders";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { ChangeKindSchema, HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, readTeamChangeHintV1, readTeamChangeTargetsV1, readDeploymentSavedCheckChangeTargetsV1,
    homeGovernanceFacetAffectsSessionVisibilityV1, readHomeGovernanceChangeHintV1, readAccountSettingsVersionChangeV1, readArtifactKindsV1, readArtifactKindsChangeHintV1, readWorkflowRunChangeHintV1, sessionChangeAffectsTeamSharedResourcesV1, type ChangeKind } from '@happier-dev/protocol/changes';
import { PluginDomainAvailabilityChangeHintSchema, PluginDomainChangeHintSchema, buildPluginDomainAccountChangeEntityId, type PluginDomainChangeHint, type PluginDomainDataCollectionChangeHint } from '@happier-dev/protocol/changes/pluginDomain';
import { mergeReviewCommentChangesHintV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { DISCUSSION_CHANGE_HINT_V1, readDiscussionChangeHintV1, type DiscussionChangeHintV1 } from '@happier-dev/protocol/discussions';
import { readManagedMachineInventoryChangeV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { isSessionSystemRecordUnchangedHintV1, readSessionSystemRecordChangesV1, type SessionSystemRecordInvalidationV1 } from '@happier-dev/protocol/sessions/board/changeHint';
import { coalesceAccountSelfSettingsHint, coalesceAccountSelfSettingsHintSql } from './accountSelfChangeHint';
import { keepMachineKeyStep, keepMachineKeyStepSql } from './machineKeyStepChangeHint';
import { readSessionFollowReceiverChangeV1 } from '@happier-dev/protocol/sessions/follow/changes';
import { coalesceSessionProjectionChangeHint, coalesceSessionProjectionChangeHintInTx, retainSessionSourceChangeHint, sessionChangeHint,
    mergeSessionCoalescedHint, sessionCoalescedHintSql, sessionPointCoalescedHintSql } from './sessionProjectionChangeHint';
import { acquireAccountSessionOwnerMetadataFencesInTx, acquireAccountSessionOwnerMetadataPublicationFencesInTx, type AccountAdmissionIntent } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { logger } from '@/utils/logging/log';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { summarizeAccountChangeRowsForLog } from './accountChangeDiagnostic';
import { coalesceAccountKvChangeHintInTx, compactAccountKvChangeHint } from './accountKvChangeHint';
import { isSessionOrganizationRowChangeEntity, sessionOrganizationRowHintCaseSql, stampSessionOrganizationRowHint } from './sessionOrganizationChangeHint';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { AccountChangeRowFacts } from './readAccountChangesPage';

/** An allocation intent, resolved only by the transaction's publication phase. */
export interface AccountChangePublication {
    readonly accountId: string;
    resolveCursor(): number;
}

interface AccountChangeWake {
    cursor: number;
    /** First cursor this transaction allocated for the Account: where a pushed page may start. */
    fromCursor: number;
    /** Null after a coalesced fact needs the ordinary Account-wide wake. */
    currentViewSessionId: string | null;
    /** Machine whose socket already holds every change this wake covers, by ACK or update-machine. */
    coveredMachineId: string | null;
    settingsVersion?: number;
    changeKinds: Set<ChangeKind>;
    entityIds: Set<string>;
    artifactKinds?: Set<string> | null;
    connectedAccountSignIns?: QualifiedConnectedAccountRef[];
    discussionSettingsChangedIds?: Set<string>;
    sessionSystemRecords?: Map<string, SessionSystemRecordInvalidationV1> | null;
    /**
     * The rows this transaction committed for the Account, as stored, keyed by kind and entity
     * (a later write of the same entity replaces its row, as the coalesced table does). The wake
     * fan-out pushes them; it never re-reads them.
     */
    rows?: Map<string, AccountChangeRowFacts>;
}

type PlainBatchChangeKind = "account" | "automation" | "pluginDomain";

interface PlainBatchChangeRequest {
    accountId: string;
    kind: PlainBatchChangeKind;
    entityId: string;
    hint: unknown;
    collectionHint?: PluginDomainDataCollectionChangeHint;
    wakeEntityIds: Set<string>;
    resolvers: Array<(cursor: number) => void>;
}

interface AccountPublicationPhase {
    phase: 'domain' | 'validating' | 'publishing' | 'projecting' | 'complete';
    accountIds: Set<string>;
    operations: Array<(tx: Tx) => Promise<void>>;
    validations: Array<(tx: Tx) => Promise<void>>;
    projections: Array<(tx: Tx) => Promise<void>>;
    wakes?: Map<string, AccountChangeWake>;
    plainBatch?: Map<string, PlainBatchChangeRequest>;
}

const accountPublicationSymbol = Symbol('account-publication');
type PublicationContext = { [accountPublicationSymbol]?: AccountPublicationPhase };

function publicationPhase(tx: Tx): AccountPublicationPhase {
    const owner = getTransactionContext(tx) as PublicationContext;
    return owner[accountPublicationSymbol] ??= {
        phase: 'domain', accountIds: new Set(), operations: [], validations: [], projections: [],
    };
}

function recordPublicationAudience(state: AccountPublicationPhase, accountIds: readonly string[]): void {
    if (state.phase !== 'domain') throw new Error('Account publication audience must be declared during domain work');
    for (const accountId of accountIds) state.accountIds.add(accountId);
}

/** Recheck current audiences after ordered publication locking, without resource locks. */
export function beforeAccountChangePublication(
    tx: Tx, accountIds: readonly string[], validate: (tx: Tx) => Promise<void>,
): void {
    const state = publicationPhase(tx);
    recordPublicationAudience(state, accountIds);
    state.validations.push(validate);
}

/** Validate against the complete union, including audiences added by this transaction. */
export function assertAccountChangePublicationAudienceInTx(tx: Tx, accountIds: readonly string[]): void {
    const state = publicationPhase(tx);
    if (state.phase !== 'validating') throw new Error('Account audience verification requires terminal publication locking');
    if (accountIds.some(accountId => !state.accountIds.has(accountId))) {
        throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }
}

/** Read final committed-intent facts; callbacks may only read and schedule afterTx work. */
export function afterAccountChangePublication(tx: Tx, project: (tx: Tx) => Promise<void>): void {
    const state = publicationPhase(tx);
    if (state.phase !== 'domain') throw new Error('Account publication projections must be declared during domain work');
    state.projections.push(project);
}

/**
 * Add an Account-owned publication operation to the same terminal phase.
 * Existing resource rows must already be locked; no Session/resource locks may
 * be acquired by the operation. This also owns the Feed's Account counter tail.
 * Sole exception: already-exclusively-admitted physical Account erasure queues
 * its final Account.delete and existing FK cascades after its publications.
 */
export function enqueueAccountChangePublication(
    tx: Tx, accountIds: readonly string[], publish: (tx: Tx) => Promise<void>,
): void {
    const state = publicationPhase(tx);
    recordPublicationAudience(state, accountIds);
    state.operations.push(publish);
}

function pendingCursor(accountId: string) {
    let cursor: number | undefined;
    const publication: AccountChangePublication = {
        accountId,
        resolveCursor() {
            if (cursor === undefined) throw new Error('Account cursor is unavailable before terminal publication');
            return cursor;
        },
    };
    return { publication, resolve: (value: number) => { cursor = value; } };
}

function assertDeclaredPublication(state: AccountPublicationPhase, accountIds: readonly string[]): void {
    if (accountIds.some(accountId => !state.accountIds.has(accountId))) {
        throw new Error('Terminal publication cannot extend its locked Account audience');
    }
}

/** Called exactly once by inTx, after domain work and before commit. */
export async function flushAccountChangesInTx(tx: Tx): Promise<void> {
    const state = (getTransactionContext(tx) as PublicationContext)[accountPublicationSymbol];
    if (!state) return;
    if (state.phase !== 'domain') throw new Error('Account publication phase already started');
    state.phase = 'validating';
    if (state.operations.length > 0) {
        await acquireAccountSessionOwnerMetadataPublicationFencesInTx(tx, [...state.accountIds]);
    }
    for (const validate of state.validations) await validate(tx);
    state.phase = 'publishing';
    for (const publish of state.operations) await publish(tx);
    state.phase = 'projecting';
    for (const project of state.projections) await project(tx);
    state.phase = 'complete';
}

/**
 * Take the terminal publication locks on the audience declared so far, before
 * domain work. For a writer that must exclude NO KEY UPDATE holders before its
 * authority reads but after its resource lock: holding them while waiting for
 * that resource would cycle with writers that take them under it at terminal
 * publication. Terminal publication still locks the complete final audience.
 */
export async function acquireDeclaredAccountChangePublicationLocksInTx(tx: Tx): Promise<void> {
    const state = publicationPhase(tx);
    if (state.phase !== 'domain') throw new Error('Account publication locks must be taken early during domain work');
    await acquireAccountSessionOwnerMetadataPublicationFencesInTx(tx, [...state.accountIds]);
}

async function coalesceDiscussionChangeHintInTx(
    tx: Tx, accountId: string, entityId: string, hint: unknown,
): Promise<DiscussionChangeHintV1> {
    const current = await tx.accountChange.findUnique({
        where: { accountId_kind_entityId: { accountId, kind: 'discussion', entityId } },
        select: { hint: true, cursor: true },
    });
    const next = readDiscussionChangeHintV1(hint) ?? DISCUSSION_CHANGE_HINT_V1;
    if (!current) return next;
    const existing = readDiscussionChangeHintV1(current.hint);
    const settingsChangedAt = next.settingsChangedAt ?? (existing?.settingsChangedAt === true
        ? current.cursor : existing?.settingsChangedAt);
    const previousMessages = existing?.messageChanges;
    const latestSeq = next.messageChanges?.latestSeq;
    let messageChanges: DiscussionChangeHintV1['messageChanges'];
    if (previousMessages || next.messageChanges) {
        const previous = new Map(previousMessages?.previous.map(row => [row.seq, row.cursor]));
        if (previousMessages?.latestSeq !== undefined && previousMessages.append !== true) {
            previous.set(previousMessages.latestSeq, current.cursor);
        }
        if (latestSeq !== undefined) previous.delete(latestSeq);
        messageChanges = {
            ...(latestSeq === undefined ? {} : { latestSeq }),
            ...(next.messageChanges?.append === true ? { append: true } : {}),
            previousResourceCursor: previousMessages?.latestSeq === undefined || previousMessages.append === true
                ? current.cursor : previousMessages.previousResourceCursor,
            previous: Array.from(previous, ([seq, cursor]) => ({ seq, cursor })),
        };
    }
    return {
        v: 1,
        discussions: true,
        changes: {
            ...(existing?.changes.readState || next.changes.readState ? { readState: true } : {}),
            // Unknown retained hints cannot prove that only a cursor changed.
            ...(!existing || existing.changes.resource || next.changes.resource ? { resource: true } : {}),
        },
        ...(settingsChangedAt === undefined ? {} : { settingsChangedAt }),
        ...(messageChanges ? { messageChanges } : {}),
    };
}

function scheduleAccountChangeWake(
    tx: Tx, accountId: string, cursor: number, kind: ChangeKind, entityIds: readonly string[], hint?: unknown,
    currentViewSessionId?: string,
    artifactKinds?: readonly string[] | null,
    coveredMachineId?: string,
    connectedAccountSignIn?: QualifiedConnectedAccountRef,
): void {
    const state = publicationPhase(tx);
    const wakes: NonNullable<AccountPublicationPhase['wakes']> = state.wakes ??= new Map();
    const pending = wakes.get(accountId);
    const wake: AccountChangeWake = pending ?? {
        cursor, fromCursor: cursor, currentViewSessionId: currentViewSessionId ?? null, coveredMachineId: coveredMachineId ?? null,
        changeKinds: new Set(), entityIds: new Set(),
    };
    wake.cursor = Math.max(wake.cursor, cursor);
    wake.fromCursor = Math.min(wake.fromCursor, cursor);
    if (wake.currentViewSessionId !== currentViewSessionId) wake.currentViewSessionId = null;
    if (wake.coveredMachineId !== (coveredMachineId ?? null)) wake.coveredMachineId = null;
    const settingsVersion = entityIds.length === 1
        ? readAccountSettingsVersionChangeV1({ kind, entityId: entityIds[0]!, hint }) : null;
    if (settingsVersion !== null) {
        wake.settingsVersion = Math.max(wake.settingsVersion ?? 0, settingsVersion);
    } else {
        wake.changeKinds.add(kind);
        for (const entityId of entityIds) wake.entityIds.add(entityId);
        if (kind === 'artifact' && wake.artifactKinds !== null) {
            if (artifactKinds == null) wake.artifactKinds = null;
            else for (const artifactKind of artifactKinds) (wake.artifactKinds ??= new Set()).add(artifactKind);
        }
        if (kind === 'discussion' && readDiscussionChangeHintV1(hint)?.settingsChangedAt === true) {
            const settingsIds = wake.discussionSettingsChangedIds ??= new Set();
            for (const entityId of entityIds) settingsIds.add(entityId);
        }
        collectSessionSystemRecordWakeTargets(wake, kind, entityIds, hint);
    }
    if (connectedAccountSignIn) (wake.connectedAccountSignIns ??= []).push(connectedAccountSignIn);
    if (pending) return;
    // Keep one post-commit slot per Account; typed settings facts never widen
    // unrelated Machine/Session changes that committed in the same transaction.
    wakes.set(accountId, wake);
    afterTx(tx, () => {
        if (wake.settingsVersion !== undefined) eventRouter.emitUpdate({
            userId: accountId,
            payload: buildAccountSettingsChangedUpdate(wake.settingsVersion, wake.cursor, randomKeyNaked(12)),
            recipientFilter: { type: 'account-stored-content-v3' },
        });
        if (wake.changeKinds.size === 0) return;
        const rows = wake.rows ? [...wake.rows.values()] : undefined;
        // Secondary Homes can consume the same append fact directly when the
        // transaction's wake covers exactly one committed Discussion row.
        const onlyChange = wake.fromCursor === wake.cursor && rows?.length === 1 ? rows[0] : undefined;
        const messageChange = onlyChange?.kind === 'discussion' ? readDiscussionChangeHintV1(onlyChange.hint)?.messageChanges : undefined;
        const discussionAppend = onlyChange && messageChange?.append === true && messageChange.latestSeq !== undefined
            ? { discussionId: onlyChange.entityId, seq: messageChange.latestSeq } : undefined;
        const teamCountsUnaffected = rows?.length && rows.every(row => row.kind === 'session'
            && !sessionChangeAffectsTeamSharedResourcesV1(row, wake.fromCursor - 1));
        const managedMachineChanges = rows && (wake.changeKinds.has('account') || wake.changeKinds.has(MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1))
            ? projectManagedMachineChangesForWake(rows) : undefined;
        const teamIds = rows && wake.entityIds.has(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)
            ? readTeamChangeTargetsV1(rows, cursor => cursor < wake.fromCursor) : undefined;
        const deploymentSavedCheckEnvironmentIds = rows && wake.changeKinds.has('automation')
            ? readDeploymentSavedCheckChangeTargetsV1(rows) : undefined;
        if (logger.isLevelEnabled('debug')) logger.debug({
            module: 'changes',
            fromCursor: wake.fromCursor,
            throughCursor: wake.cursor,
            changeKinds: [...wake.changeKinds],
            rows: summarizeAccountChangeRowsForLog(wake.rows?.values()),
        }, 'Published Account change wake');
        eventRouter.emitUpdate({
            userId: accountId,
            accountChangeFromCursor: wake.fromCursor,
            ...(rows ? { accountChangeRows: rows } : {}),
            payload: buildAccountChangeWakeUpdate(wake.cursor, randomKeyNaked(12), {
                changeKinds: [...wake.changeKinds], entityIds: [...wake.entityIds],
                teamIds,
                deploymentSavedCheckEnvironmentIds,
                ...(teamCountsUnaffected ? { teamSharedResourcesAffect: false as const } : {}),
                ...(managedMachineChanges !== undefined ? { managedMachineChanges } : {}),
                ...(wake.artifactKinds ? { artifactKinds: [...wake.artifactKinds] } : {}),
                ...(wake.discussionSettingsChangedIds ? { discussionSettingsChangedIds: [...wake.discussionSettingsChangedIds] } : {}),
                ...(wake.connectedAccountSignIns ? { connectedAccountSignIns: wake.connectedAccountSignIns } : {}),
                ...(discussionAppend ? { discussionAppend } : {}),
                ...(wake.sessionSystemRecords ? { sessionSystemRecords: [...wake.sessionSystemRecords.values()] } : {}),
            }),
            recipientFilter: { type: 'account-stored-content-v3',
                ...(wake.currentViewSessionId ? { exceptSessionCurrentView: wake.currentViewSessionId } : {}),
                ...(wake.coveredMachineId ? { exceptMachineSocket: wake.coveredMachineId } : {}) },
        });
    });
}

function projectManagedMachineChangesForWake(rows: readonly AccountChangeRowFacts[]): true | string[] {
    const ids: string[] = [];
    for (const row of rows) {
        const change = readManagedMachineInventoryChangeV1(row);
        if (change === true) return true;
        if (typeof change === 'string') ids.push(change);
    }
    return ids;
}

/** Records the rows a publisher's statement returned on the Account's scheduled wake. */
function recordAccountChangeRows(tx: Tx, accountId: string, rows: readonly AccountChangeRowFacts[]): void {
    const wake = publicationPhase(tx).wakes?.get(accountId);
    if (!wake) throw new Error('Account change rows require their scheduled wake');
    const recorded = wake.rows ??= new Map();
    for (const row of rows) recorded.set(JSON.stringify([row.kind, row.entityId]), row);
}

function artifactPublicationKinds(hint: unknown, storedKind: unknown): readonly string[] | null {
    // A kind-changing writer supplies both the displaced and committed type;
    // an explicit unknown must not be narrowed by the final row's type.
    return hint !== null && typeof hint === 'object' && !Array.isArray(hint) && 'artifactKinds' in hint
        ? readArtifactKindsChangeHintV1(hint) : readArtifactKindsV1([storedKind]);
}

function artifactIncomingHintSql(hint: string, storedKind: string): string {
    return `(CASE WHEN jsonb_typeof(${hint}) = 'object' THEN ${hint} ELSE '{}'::jsonb END - 'artifactKinds')
        || CASE
            WHEN jsonb_typeof(${hint}) = 'object' AND ${hint} ? 'artifactKinds'
            THEN CASE WHEN jsonb_typeof(${hint}->'artifactKinds') = 'array'
                THEN jsonb_build_object('artifactKinds', ${hint}->'artifactKinds') ELSE '{}'::jsonb END
            WHEN ${storedKind} IS NOT NULL
            THEN jsonb_build_object('artifactKinds', jsonb_build_array(${storedKind}))
            ELSE '{}'::jsonb
        END`;
}

function artifactMergedHintSql(previous: string, next: string): string {
    // Comment facts survive ordinary body writes and keep the latest revision.
    // Incoming facts win an equal revision because appearance counts can advance.
    const comments = (hint: string) => `CASE
        WHEN ${hint}->'reviewComments'->'v' = '1'::jsonb
            AND jsonb_typeof(${hint}->'reviewComments'->'changes') = 'array'
        THEN ${hint}->'reviewComments'->'changes' END`;
    return `((CASE WHEN
            jsonb_array_length(CASE WHEN jsonb_typeof(${previous}->'artifactKinds') = 'array'
                THEN ${previous}->'artifactKinds' ELSE '[]'::jsonb END) > 0
            AND jsonb_array_length(CASE WHEN jsonb_typeof(${next}->'artifactKinds') = 'array'
                THEN ${next}->'artifactKinds' ELSE '[]'::jsonb END) > 0
        THEN jsonb_set(${next}, '{artifactKinds}', (
            SELECT jsonb_agg(DISTINCT value) FROM jsonb_array_elements(
                (${previous}->'artifactKinds') || (${next}->'artifactKinds')
            )
        ))
        ELSE ${next} - 'artifactKinds' END) ||
        COALESCE((SELECT jsonb_build_object('reviewComments', jsonb_build_object('v', 1, 'changes',
            COALESCE(jsonb_agg(change ORDER BY change->>'commentId'), '[]'::jsonb)))
            FROM (SELECT DISTINCT ON (change->>'commentId') change
                FROM jsonb_array_elements(COALESCE(${comments(previous)}, '[]'::jsonb) ||
                    COALESCE(${comments(next)}, '[]'::jsonb)) WITH ORDINALITY AS facts(change, position)
                ORDER BY change->>'commentId', change->'serverRevision' DESC, position DESC) latest
            HAVING ${comments(previous)} IS NOT NULL OR ${comments(next)} IS NOT NULL), '{}'::jsonb))`;
}

async function coalesceArtifactChangeHintInTx(
    tx: Tx, accountId: string, entityId: string, hint: unknown, kinds: readonly string[] | null,
): Promise<Record<string, unknown>> {
    const previous = await tx.accountChange.findUnique({
        where: { accountId_kind_entityId: { accountId, kind: 'artifact', entityId } },
        select: { hint: true },
    });
    return mergeArtifactChangeHint(previous, hint, kinds);
}

function mergeArtifactChangeHint(previous: { hint: unknown } | null | undefined, hint: unknown,
    kinds: readonly string[] | null): Record<string, unknown> {
    const retainedKinds = previous ? readArtifactKindsChangeHintV1(previous.hint) : [];
    const base = hint !== null && typeof hint === 'object' && !Array.isArray(hint)
        ? Object.fromEntries(Object.entries(hint).filter(([key]) => key !== 'artifactKinds')) : {};
    const reviewComments = mergeReviewCommentChangesHintV1(previous?.hint, hint);
    if (reviewComments) base.reviewComments = reviewComments;
    // A coalesced row covers every unconsumed change. An older unknown cannot
    // be made precise by a later known write, including after delete/recreate.
    return kinds && retainedKinds
        ? { ...base, artifactKinds: [...new Set([...retainedKinds, ...kinds])] } : base;
}

function collectSessionSystemRecordWakeTargets(
    wake: { sessionSystemRecords?: Map<string, SessionSystemRecordInvalidationV1> | null },
    kind: ChangeKind, entityIds: readonly string[], hint: unknown,
): void {
    // Unknown Account facts retain the existing coarse recovery for the entire
    // committed wake. A later known transcript cannot narrow that audience.
    if (wake.sessionSystemRecords === null) return;
    for (const entityId of entityIds) {
        const records = readSessionSystemRecordChangesV1({ kind, entityId, hint });
        const followReceiver = readSessionFollowReceiverChangeV1({ kind, entityId });
        if (records) {
            const targets = wake.sessionSystemRecords ??= new Map();
            for (const [index, record] of records.entries()) targets.set(JSON.stringify([kind, entityId, index]), record);
        } else if (followReceiver !== null) {
            // This known domain key carries the same receiver as its Session
            // projection, not an unknown Account-wide records invalidation.
            (wake.sessionSystemRecords ??= new Map()).set(JSON.stringify(['session', followReceiver]), { sessionId: followReceiver });
        } else if (kind === 'account' && entityId === 'public-profile') {
            // Disclosure changes do not invalidate private Session records.
            wake.sessionSystemRecords ??= new Map();
        } else if (kind === 'account') {
            wake.sessionSystemRecords = null;
            return;
        } else if (kind === 'session' || kind === 'share') {
            const targets = wake.sessionSystemRecords ??= new Map();
            if (kind !== 'session' || !isSessionSystemRecordUnchangedHintV1(hint)) {
                targets.set(JSON.stringify([kind, entityId]), { sessionId: entityId });
            }
        }
    }
}

export type AccountChangeCursor = Readonly<{ accountId: string; cursor: number }>;

function scheduleAccountProjectionWakes(
    tx: Tx, kind: ChangeKind, requests: readonly { accountId: string; entityId: string }[],
    cursors: readonly AccountChangeCursor[], hint?: unknown, coveredMachineId?: string,
    storedArtifactKinds?: ReadonlyMap<string, unknown>,
): void {
    const entityIdsByAccountId = new Map<string, string[]>();
    for (const { accountId, entityId } of requests) {
        const entityIds = entityIdsByAccountId.get(accountId) ?? [];
        entityIds.push(entityId);
        entityIdsByAccountId.set(accountId, entityIds);
    }
    // Both providers return Account/cursor-sorted allocations. The last cursor
    // per Account is its maximum; retain the same Account callback order.
    let firstCursor: number | undefined;
    for (const [index, row] of cursors.entries()) {
        firstCursor ??= row.cursor;
        if (cursors[index + 1]?.accountId === row.accountId) continue;
        const entityIds = entityIdsByAccountId.get(row.accountId)!;
        const kinds = storedArtifactKinds ? entityIds.map(id => artifactPublicationKinds(hint, storedArtifactKinds.get(id))) : [];
        scheduleAccountChangeWake(tx, row.accountId, row.cursor, kind, entityIds, hint,
            undefined, kinds.includes(null) ? null : kinds.flatMap(value => value ?? []), coveredMachineId);
        const wake = publicationPhase(tx).wakes!.get(row.accountId)!;
        wake.fromCursor = Math.min(wake.fromCursor, firstCursor);
        firstCursor = undefined;
    }
}

/** Admit the complete audience, retaining MySQL's exclusive entry and PostgreSQL stability. */
export async function acquireAccountChangePublicationLocksInTx(
    tx: Tx,
    recipientAccountIds: readonly string[],
    options?: Readonly<{ includeSingleAccount?: boolean; intent?: AccountAdmissionIntent;
        sqliteWriterAlreadyHeld?: true; serializingAccountIds?: ReadonlySet<string>; replayWhenBusy?: true }>,
): Promise<void> {
    const accountIds = [...new Set(recipientAccountIds)].sort();
    if (accountIds.length === 0) return;
    const state = publicationPhase(tx);
    if (state.phase === 'publishing') {
        assertDeclaredPublication(state, accountIds);
        return;
    }
    recordPublicationAudience(state, accountIds);
    if (options?.sqliteWriterAlreadyHeld && getDbProviderFromEnv(process.env, 'postgres') === 'sqlite') return;
    await acquireAccountSessionOwnerMetadataFencesInTx(
        tx, accountIds, options?.intent ?? 'content', undefined, options?.serializingAccountIds, options?.replayWhenBusy,
    );
}

/**
 * Marks one shared Account projection changed for an explicit recipient set.
 *
 * Team and Home-governance mutations resolve their audiences transactionally.
 * Publishing those audiences one Account at a time makes the transaction grow
 * by two database round trips per viewer. This set-oriented owner performs
 * one PostgreSQL statement, or a fixed number of portable database
 * operations: increment every recipient cursor, read the resulting cursors,
 * then replace the one coalesced projection row for each Account. The Account
 * update is still the writer fence and all rows plus their content-free wakes
 * retain the surrounding transaction's commit boundary.
 *
 * Multi-recipient Session writes carry the same hints and wake facts as the point writer.
 */
export async function markAccountsChanged(
    tx: Tx,
    params: Readonly<{
        accountIds: readonly string[];
        entityId: string;
        kind?: ChangeKind;
        hint?: unknown;
        hintForAccount?: (accountId: string) => unknown;
        wakeEntityId?: string;
        wakeEntityIdForAccount?: (accountId: string) => string | undefined;
        /** This recipient's current-view publication replaces its duplicate viewer wake. */
        currentViewForAccount?: (accountId: string) => boolean;
        /** The Machine socket holds this content write through its ACK or update-machine. */
        machineSocketReceivesUpdate?: boolean;
        /** The writer updated this Session row in this transaction: its change rows link it without an existence read. */
        sessionRowWrittenInTx?: true;
    }>,
): Promise<AccountChangePublication[]> {
    const accountIds = [...new Set(params.accountIds
        .map((accountId) => (typeof accountId === "string" ? accountId.trim() : ""))
        .filter(Boolean))].sort();
    const entityId = typeof params.entityId === "string" ? params.entityId.trim() : "";
    const kind = params.kind ?? "account";
    if (!entityId) throw new Error("markAccountsChanged: entityId is required");
    if (accountIds.length === 0) return [];

    if (kind === 'session' && accountIds.length > 1 && (params.hint !== undefined || params.hintForAccount
        || params.wakeEntityId || params.wakeEntityIdForAccount || params.currentViewForAccount
        || params.sessionRowWrittenInTx)) {
        const sessionChanges = new Map(accountIds.map(accountId => [accountId, captureAccountChange({
            accountId, kind, entityId,
            hint: params.hintForAccount ? params.hintForAccount(accountId) : params.hint,
            wakeEntityId: params.wakeEntityIdForAccount ? params.wakeEntityIdForAccount(accountId) : params.wakeEntityId,
            currentViewSessionId: params.currentViewForAccount?.(accountId) ? entityId : undefined,
        })]));
        return markAccountProjectionChanges(tx, kind, new Map([[entityId, accountIds]]), undefined, undefined,
            { changes: sessionChanges, rowWrittenInTx: params.sessionRowWrittenInTx });
    }

    if (kind === 'artifact' && accountIds.length > 1 && !params.hintForAccount && !params.wakeEntityId
        && !params.wakeEntityIdForAccount && !params.currentViewForAccount) {
        return markAccountProjectionChanges(tx, kind, new Map([[entityId, accountIds]]), params.hint);
    }

    if ((kind === 'session' && params.sessionRowWrittenInTx)
        || params.hint !== undefined || params.hintForAccount || params.wakeEntityId || params.wakeEntityIdForAccount
        || params.currentViewForAccount
        || (kind !== "account" && kind !== "savedSecretResource" && kind !== "session" && kind !== "machine")) {
        // Project all caller-owned hints before locking any Account. Cursor
        // allocation and merge-sensitive hints remain solely point-writer-owned.
        const hints = new Map(accountIds.map(accountId => [accountId,
            params.hintForAccount ? params.hintForAccount(accountId) : params.hint]));
        const wakeEntityIds = new Map(accountIds.map(accountId => [accountId,
            params.wakeEntityIdForAccount ? params.wakeEntityIdForAccount(accountId) : params.wakeEntityId]));
        const cursors: AccountChangePublication[] = [];
        for (const accountId of accountIds) {
            const wakeEntityId = wakeEntityIds.get(accountId);
            cursors.push(await markAccountChanged(tx, { accountId, kind, entityId, hint: hints.get(accountId),
                ...(params.sessionRowWrittenInTx && kind === "session" ? { sessionRowWrittenInTx: true as const } : {}),
                ...(wakeEntityId ? { wakeEntityId } : {}),
                ...(params.currentViewForAccount?.(accountId) ? { currentViewSessionId: entityId } : {}) }));
        }
        return cursors;
    }

    return markAccountProjectionChanges(tx, kind, new Map([[entityId, accountIds]]), undefined,
        kind === "machine" && params.machineSocketReceivesUpdate === true ? entityId : undefined);
}

/** Hint-free Session fanout allocates one distinct cursor per Account/entity pair. */
export async function markSessionAccountsChanged(
    tx: Tx,
    recipientsBySession: ReadonlyMap<string, readonly string[]>,
): Promise<AccountChangePublication[]> {
    return markAccountProjectionChanges(tx, "session", recipientsBySession);
}

export interface MarkAccountChangeBatchEntry {
    readonly accountIds: readonly string[];
    readonly entityId: string;
    readonly hint?: unknown;
    readonly wakeEntityId?: string;
    readonly wakeEntityIdForAccount?: (accountId: string) => string | undefined;
}

type MarkCollectionChangeBatchEntry = Readonly<{
    kind: 'pluginDomain';
    accountIds: readonly string[];
    hint: PluginDomainDataCollectionChangeHint;
}>;

async function allocateSqliteAccountChangeCursors(
    tx: Tx,
    accountIds: readonly string[],
    counts: ReadonlyMap<string, number>,
    changedAt: Date,
    operation: "markAccountChangesBatch" | "markAccountsChanged",
    touchUpdatedAtByAccountId?: ReadonlySet<string>,
): Promise<Map<string, number>> {
    const nextCursorByAccountId = new Map<string, number>();
    // Two CASE binds and one WHERE bind per Account, plus a possible per-Account updatedAt predicate.
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: touchUpdatedAtByAccountId ? 4 : 3, fixedBindings: 1 })) {
        const touchIds = touchUpdatedAtByAccountId ? ids.filter(id => touchUpdatedAtByAccountId.has(id)) : ids;
        const updatedAtSql = touchIds.length === 0
            ? ""
            : touchIds.length === ids.length
                ? `, "updatedAt" = ?`
                : `, "updatedAt" = CASE WHEN "id" IN (${touchIds.map(() => "?").join(", ")}) THEN ? ELSE "updatedAt" END`;
        const updatedAtBindings = touchIds.length === 0
            ? []
            : touchIds.length === ids.length
                ? [changedAt]
                : [...touchIds, changedAt];
        const cursorRows = ids.length === 1
            ? await tx.$queryRawUnsafe<Array<{ id: string; seq: number | bigint }>>(
                `UPDATE "Account" SET "seq" = "seq" + ?${updatedAtSql} WHERE "id" = ? RETURNING "id", "seq"`,
                counts.get(ids[0]!)!, ...updatedAtBindings, ids[0]!,
            )
            : await tx.$queryRawUnsafe<Array<{ id: string; seq: number | bigint }>>(
                `UPDATE "Account" SET "seq" = "seq" + CASE "id"
                    ${ids.map(() => "WHEN ? THEN ?").join(" ")} END${updatedAtSql}
                    WHERE "id" IN (${ids.map(() => "?").join(", ")})
                    RETURNING "id", "seq"`,
                ...ids.flatMap(accountId => [accountId, counts.get(accountId)!]), ...updatedAtBindings, ...ids,
            );
        if (cursorRows.length !== ids.length) {
            throw new Error(`${operation}: every Account recipient must exist`);
        }
        for (const row of cursorRows) {
            const seq = Number(row.seq);
            if (!Number.isFinite(seq)) {
                throw new Error(`${operation}: failed to read every Account cursor`);
            }
            nextCursorByAccountId.set(row.id, seq - counts.get(row.id)!);
        }
    }
    return nextCursorByAccountId;
}

const collectionChangeHintOnConflictSql = `
    WHEN EXCLUDED."hint"->>'pluginDomain' = 'dataCollection'
        AND jsonb_typeof(EXCLUDED."hint"->'indexChanges') = 'object'
    THEN jsonb_set(EXCLUDED."hint", '{indexChanges,previousCursor}', to_jsonb("AccountChange"."cursor"))
    WHEN EXCLUDED."kind" = 'pluginDomain'
        AND EXCLUDED."hint"->>'pluginDomain' = 'dataCollection'
        AND EXCLUDED."hint" ? 'rowIds'
    THEN EXCLUDED."hint" || jsonb_build_object('previousCollectionCursor', "AccountChange"."cursor")`;

function stampCollectionChangeHint(hint: PluginDomainDataCollectionChangeHint, previousCursor?: number) {
    if (!('rowIds' in hint)) return hint;
    if (hint.indexChanges) return { ...hint, indexChanges: { ...hint.indexChanges, previousCursor: previousCursor ?? 0 } };
    return previousCursor === undefined ? hint : { ...hint, previousCollectionCursor: previousCursor };
}

async function publishPlainChangesBatch(
    transaction: Tx,
    deduped: Map<string, PlainBatchChangeRequest>,
): Promise<void> {
    if (deduped.size === 0) return;
    const requests = [...deduped.values()].sort((a, b) =>
        a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1
            : a.kind < b.kind ? -1 : a.kind > b.kind ? 1
                : a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0);
    const counts = new Map<string, number>();
    for (const req of requests) counts.set(req.accountId, (counts.get(req.accountId) ?? 0) + 1);
    const accountIds = [...counts.keys()].sort();
    const changedAt = new Date();
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (dialect === "postgres") {
        const payload = requests.map(({ accountId, kind, entityId, hint }) => ({
            accountId, kind, entityId, hint: hint === undefined ? null : hint,
        }));
        const rows = await transaction.$queryRawUnsafe<Array<{ accountId: string; kind: PlainBatchChangeKind; cursor: number | bigint; entityId: string; hint: unknown }>>(
            `WITH requested AS (
                SELECT * FROM jsonb_to_recordset($1::jsonb) AS r("accountId" text, "kind" text, "entityId" text, "hint" jsonb)
            ), totals AS (
                SELECT "accountId", count(*)::int AS total, bool_or("kind" = 'account') AS "touchUpdatedAt"
                FROM requested GROUP BY "accountId"
            ), next AS (
                UPDATE "Account" SET "seq" = "seq" + totals.total,
                    "updatedAt" = CASE WHEN totals."touchUpdatedAt" THEN $2 ELSE "updatedAt" END
                FROM totals WHERE "Account"."id" = totals."accountId"
                RETURNING "Account"."id", "Account"."seq"
            ), published AS (
                INSERT INTO "AccountChange" (
                    "accountId", "kind", "entityId", "cursor", "changedAt", "hint", "sessionId", "machineId", "artifactId"
                )
                SELECT next."id", requested."kind", requested."entityId",
                    next."seq" - totals.total + row_number() OVER (PARTITION BY next."id" ORDER BY requested."kind", requested."entityId"),
                    $2, requested."hint", NULL, NULL, NULL
                FROM requested JOIN next ON next."id" = requested."accountId"
                    JOIN totals ON totals."accountId" = next."id"
                ON CONFLICT ("accountId", "kind", "entityId") DO UPDATE SET
                    "cursor" = EXCLUDED."cursor",
                    "changedAt" = EXCLUDED."changedAt",
                    "hint" = CASE ${collectionChangeHintOnConflictSql} ELSE EXCLUDED."hint" END,
                    "sessionId" = NULL,
                    "machineId" = NULL,
                    "artifactId" = NULL,
                    "accountPetPackageId" = NULL
                RETURNING "accountId", "kind", "cursor", "entityId", "hint"
            ) SELECT * FROM published`,
            JSON.stringify(payload), changedAt,
        );
        if (rows.length !== requests.length) {
            throw new Error("markAccountChangesBatch: every Account recipient must exist");
        }
        const orderedRows = [...rows].sort((a, b) => Number(a.cursor) - Number(b.cursor));
        for (const row of orderedRows) {
            const cursor = Number(row.cursor);
            if (!Number.isFinite(cursor)) throw new Error("markAccountChangesBatch: failed to read every Account cursor");
            const req = deduped.get(`${row.accountId}\0${row.kind}\0${row.entityId}`);
            if (req) {
                for (const resolve of req.resolvers) resolve(cursor);
            }
            const wakeIds = req && req.wakeEntityIds.size > 0 ? [row.entityId, ...req.wakeEntityIds] : [row.entityId];
            scheduleAccountChangeWake(transaction, row.accountId, cursor, row.kind, wakeIds, row.hint ?? undefined);
            recordAccountChangeRows(transaction, row.accountId, [{ cursor, kind: row.kind,
                entityId: row.entityId, changedAt, hint: row.hint ?? null }]);
        }
        return;
    }
    let nextCursorByAccountId: Map<string, number>;
    if (dialect === "sqlite" && typeof transaction.$queryRawUnsafe === "function") {
        const touchUpdatedAtByAccountId = new Set<string>();
        for (const req of requests) {
            if (req.kind === "account" || req.collectionHint) touchUpdatedAtByAccountId.add(req.accountId);
        }
        nextCursorByAccountId = await allocateSqliteAccountChangeCursors(
            transaction, accountIds, counts, changedAt, "markAccountChangesBatch", touchUpdatedAtByAccountId,
        );
    } else {
        nextCursorByAccountId = new Map();
        for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 3, fixedBindings: 1 })) {
            const updated = await transaction.$executeRawUnsafe(
                `UPDATE \`Account\` SET \`seq\` = \`seq\` + CASE \`id\`
                    ${ids.map(() => "WHEN ? THEN ?").join(" ")} END, \`updatedAt\` = ?
                    WHERE \`id\` IN (${ids.map(() => "?").join(", ")})`,
                ...ids.flatMap(accountId => [accountId, counts.get(accountId)!]), changedAt, ...ids,
            );
            if (updated !== ids.length) {
                throw new Error("markAccountChangesBatch: every Account recipient must exist");
            }
            const cursorRows = await transaction.account.findMany({
                where: { id: { in: [...ids] } }, select: { id: true, seq: true },
            });
            if (cursorRows.length !== ids.length) {
                throw new Error("markAccountChangesBatch: failed to read every Account cursor");
            }
            for (const row of cursorRows) nextCursorByAccountId.set(row.id, row.seq - counts.get(row.id)!);
        }
    }
    const identities = requests.map(({ accountId, kind, entityId }) => ({ accountId, kind, entityId }));
    const preciseCollections = identities.filter((_, index) => {
        const hint = requests[index]!.collectionHint;
        return hint && 'rowIds' in hint;
    });
    const previousCollectionCursors = new Map<string, number>();
    for (const chunk of portableQueryChunks({ values: preciseCollections, bindingsPerValue: 3 })) {
        const previous = await transaction.accountChange.findMany({
            where: { OR: [...chunk] }, select: { accountId: true, entityId: true, cursor: true },
        });
        for (const row of previous) previousCollectionCursors.set(`${row.accountId}\0${row.entityId}`, row.cursor);
    }
    for (const chunk of portableQueryChunks({ values: identities, bindingsPerValue: 3, fixedBindings: 1 })) {
        await transaction.accountChange.deleteMany({ where: { OR: [...chunk] } });
    }
    const changes = requests.map(req => {
        const cursor = nextCursorByAccountId.get(req.accountId)! + 1;
        nextCursorByAccountId.set(req.accountId, cursor);
        return {
            accountId: req.accountId,
            kind: req.kind,
            entityId: req.entityId,
            cursor,
            changedAt,
            hint: req.collectionHint
                ? stampCollectionChangeHint(req.collectionHint, previousCollectionCursors.get(`${req.accountId}\0${req.entityId}`))
                : req.hint as Prisma.InputJsonValue | undefined,
        };
    });
    for (const data of portableQueryChunks({ values: changes, bindingsPerValue: 6 })) {
        await transaction.accountChange.createMany({ data: [...data] });
    }
    for (let i = 0; i < changes.length; i++) {
        const change = changes[i]!;
        const req = requests[i]!;
        for (const resolve of req.resolvers) resolve(change.cursor);
        const wakeIds = req.wakeEntityIds.size > 0 ? [change.entityId, ...req.wakeEntityIds] : [change.entityId];
        scheduleAccountChangeWake(transaction, change.accountId, change.cursor, change.kind, wakeIds, change.hint);
        recordAccountChangeRows(transaction, change.accountId, [{ cursor: change.cursor, kind: change.kind,
            entityId: change.entityId, changedAt, hint: change.hint ?? null }]);
    }
}

function mergePlainBatchRequests(
    target: Map<string, PlainBatchChangeRequest>,
    incoming: readonly PlainBatchChangeRequest[],
): void {
    for (const req of incoming) {
        const key = `${req.accountId}\0${req.kind}\0${req.entityId}`;
        const existing = target.get(key);
        if (existing) {
            existing.hint = req.hint;
            existing.collectionHint = req.collectionHint;
            for (const wake of req.wakeEntityIds) existing.wakeEntityIds.add(wake);
            for (const resolve of req.resolvers) existing.resolvers.push(resolve);
        } else {
            target.set(key, {
                accountId: req.accountId,
                kind: req.kind,
                entityId: req.entityId,
                hint: req.hint,
                collectionHint: req.collectionHint,
                wakeEntityIds: new Set(req.wakeEntityIds),
                resolvers: [...req.resolvers],
            });
        }
    }
}

async function enqueuePlainBatchChanges(
    tx: Tx,
    incoming: readonly PlainBatchChangeRequest[],
): Promise<void> {
    if (incoming.length === 0) return;
    const accountIds = [...new Set(incoming.map(req => req.accountId))].sort();
    const state = publicationPhase(tx);
    if (state.phase === 'publishing') {
        assertDeclaredPublication(state, accountIds);
        const immediate = new Map<string, PlainBatchChangeRequest>();
        mergePlainBatchRequests(immediate, incoming);
        await publishPlainChangesBatch(tx, immediate);
        return;
    }
    recordPublicationAudience(state, accountIds);
    if (incoming.some(req => req.collectionHint)) {
        // Each Collection publication advances the predecessor for the next one.
        const ordered = new Map<string, PlainBatchChangeRequest>();
        mergePlainBatchRequests(ordered, incoming);
        state.operations.push(transaction => publishPlainChangesBatch(transaction, ordered));
        return;
    }
    if (!state.plainBatch) {
        const batch = new Map<string, PlainBatchChangeRequest>();
        state.plainBatch = batch;
        state.operations.push(async (transaction) => {
            if (state.plainBatch === batch) state.plainBatch = undefined;
            await publishPlainChangesBatch(transaction, batch);
        });
    }
    mergePlainBatchRequests(state.plainBatch, incoming);
}

/**
 * Batch-publish Account changes and Collection hints in one PostgreSQL CTE or
 * batched SQLite/MySQL statements.
 */
export async function markAccountChangesBatch(
    tx: Tx,
    entries: readonly (MarkAccountChangeBatchEntry | MarkCollectionChangeBatchEntry)[],
): Promise<AccountChangePublication[]> {
    const requests: PlainBatchChangeRequest[] = [];
    const publications: AccountChangePublication[] = [];
    for (const entry of entries) {
        const accountChange = 'entityId' in entry ? entry : undefined;
        const collectionHint = 'kind' in entry ? structuredClone(entry.hint) : undefined;
        const capturedHint = collectionHint ?? (entry.hint === undefined ? undefined : structuredClone(entry.hint));
        const entityId = collectionHint ? buildPluginDomainAccountChangeEntityId(collectionHint)
            : typeof accountChange?.entityId === "string" ? accountChange.entityId.trim() : "";
        if (!entityId) throw new Error("markAccountChangesBatch: entityId is required");
        for (const rawAccountId of entry.accountIds) {
            const accountId = typeof rawAccountId === "string" ? rawAccountId.trim() : "";
            if (!accountId) continue;
            const wake = accountChange?.wakeEntityIdForAccount ? accountChange.wakeEntityIdForAccount(accountId) : accountChange?.wakeEntityId;
            const pending = pendingCursor(accountId);
            publications.push(pending.publication);
            requests.push({
                accountId,
                kind: collectionHint ? "pluginDomain" : "account",
                entityId,
                hint: capturedHint,
                collectionHint,
                wakeEntityIds: wake ? new Set([wake]) : new Set(),
                resolvers: [pending.resolve],
            });
        }
    }
    await enqueuePlainBatchChanges(tx, requests);
    return publications;
}

type SessionProjectionPublication = Readonly<{
    changes: ReadonlyMap<string, MarkAccountChangedParams>;
    rowWrittenInTx?: true;
}>;

type ProjectionChangeKind = "account" | "savedSecretResource" | "session" | "share" | "machine" | "artifact" | "automation"
    | typeof MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1;

/** Set-oriented projection publication with optional shared or per-Account Session facts. */
export async function markAccountProjectionChanges(
    tx: Tx,
    kind: ProjectionChangeKind,
    recipientsByEntity: ReadonlyMap<string, readonly string[]>,
    hint?: unknown,
    coveredMachineId?: string,
    /** Captured only by the single-Session fanout above. */
    sessionPublication?: SessionProjectionPublication,
): Promise<AccountChangePublication[]> {
    const capturedHint = hint === undefined ? undefined : structuredClone(hint);
    const recipients = new Map([...recipientsByEntity].map(([entityId, accountIds]) =>
        [entityId, [...new Set(accountIds)].sort()] as const));
    if (kind === "automation" && !coveredMachineId && !sessionPublication) {
        const pairs = [...recipients.keys()].sort().flatMap(entityId =>
            recipients.get(entityId)!.map(accountId => ({ accountId, entityId })));
        if (pairs.length === 0) return [];
        pairs.sort((a, b) => a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1
            : a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0);
        const pending = pairs.map(({ accountId, entityId }) => ({ entityId, ...pendingCursor(accountId) }));
        await enqueuePlainBatchChanges(tx, pending.map(({ publication, entityId, resolve }) => ({
            accountId: publication.accountId,
            kind: "automation",
            entityId,
            hint: capturedHint,
            wakeEntityIds: new Set(),
            resolvers: [resolve],
        })));
        return pending.map(row => row.publication);
    }
    const accountIds = [...new Set([...recipients.values()].flat())].sort();
    const pending = [...recipients.values()].flat().sort().map(pendingCursor);
    if (pending.length === 0) return [];
    const state = publicationPhase(tx);
    const publish = async (transaction: Tx) => {
        const cursors = await publishAccountProjectionChanges(transaction, kind, recipients, capturedHint, coveredMachineId, sessionPublication);
        if (cursors.length !== pending.length) throw new Error('Account publication allocation count changed');
        cursors.forEach((row, index) => pending[index].resolve(row.cursor));
    };
    if (state.phase === 'publishing') {
        assertDeclaredPublication(state, accountIds);
        await publish(tx);
    } else {
        enqueueAccountChangePublication(tx, accountIds, publish);
    }
    return pending.map(row => row.publication);
}

async function publishAccountProjectionChanges(
    tx: Tx,
    kind: ProjectionChangeKind,
    recipientsByEntity: ReadonlyMap<string, readonly string[]>,
    hint?: unknown,
    coveredMachineId?: string,
    sessionPublication?: SessionProjectionPublication,
): Promise<AccountChangeCursor[]> {
    const requests = [...recipientsByEntity.keys()].sort().flatMap(entityId =>
        [...new Set(recipientsByEntity.get(entityId))].sort().map(accountId => ({ accountId, entityId })));
    if (requests.length === 0) return [];
    const governanceHint = kind === "account" && recipientsByEntity.size === 1
        && recipientsByEntity.has(HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1)
        ? readHomeGovernanceChangeHintV1(hint) : null;
    const teamHint = kind === "account" && recipientsByEntity.size === 1
        && recipientsByEntity.has(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) ? readTeamChangeHintV1(hint) : null;
    const governanceVisibility = governanceHint === null ? null
        : homeGovernanceFacetAffectsSessionVisibilityV1(governanceHint.facet);
    const counts = new Map<string, number>();
    for (const request of requests) counts.set(request.accountId, (counts.get(request.accountId) ?? 0) + 1);
    const accountIds = [...counts.keys()].sort();
    const changedAt = new Date();
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    const scheduleWakes = (cursors: readonly AccountChangeCursor[], storedArtifactKinds?: ReadonlyMap<string, unknown>) => {
        if (!sessionPublication) {
            scheduleAccountProjectionWakes(tx, kind, requests, cursors, hint, coveredMachineId, storedArtifactKinds);
            return;
        }
        for (const { accountId, cursor } of cursors) {
            const change = sessionPublication.changes.get(accountId)!;
            scheduleAccountChangeWake(tx, accountId, cursor, kind,
                change.wakeEntityId ? [change.entityId, change.wakeEntityId] : [change.entityId],
                change.hint, change.currentViewSessionId);
        }
    };
    if (dialect === "postgres") {
        // The terminal publication owner already holds the complete ordered
        // Account writer fence; allocation must not acquire it again.
        // Artifact, Session and Machine invalidation retain the PostgreSQL
        // point writer's seq-only mutation.
        const cursorSql = 'next."seq" - totals.total + row_number() OVER (PARTITION BY next."id" ORDER BY requested."entityId")';
        // Conflict resolution sees the locked target row. Look up only the original
        // incoming hint here, using one keyed aggregate of the requested records.
        const conflictIncoming = `NULLIF(requested_hints."hints" ->
            (jsonb_build_array(EXCLUDED."accountId", EXCLUDED."entityId")::text), 'null'::jsonb)`;
        const rows = await tx.$queryRawUnsafe<Array<{ accountId: string; cursor: number | bigint; entityId: string; hint: unknown; artifactKind?: string | null }>>(
            `WITH requested AS (
                SELECT * FROM jsonb_to_recordset($1::jsonb) AS r("accountId" text, "entityId" text, "hint" jsonb)
            )${sessionPublication ? `, requested_hints AS MATERIALIZED (
                SELECT jsonb_object_agg(jsonb_build_array("accountId", "entityId")::text, "hint") AS "hints"
                FROM requested
            )` : ''}, totals AS (
                SELECT "accountId", count(*)::int AS total FROM requested GROUP BY "accountId"
            ), next AS (
                UPDATE "Account" SET "seq" = "seq" + totals.total,
                    "updatedAt" = CASE WHEN $2 IN ('session', 'share', 'machine', 'artifact', 'automation') THEN "updatedAt" ELSE $3 END
                FROM totals WHERE "Account"."id" = totals."accountId"
                RETURNING "Account"."id", "Account"."seq"
            ), artifact_rows AS (
                SELECT "id", "kind" FROM "Artifact" WHERE $2 = 'artifact'
                    AND "id" IN (SELECT "entityId" FROM requested)
            ), published AS (
            INSERT INTO "AccountChange" (
                "accountId", "kind", "entityId", "cursor", "changedAt", "hint", "sessionId", "machineId", "artifactId"
            )
            SELECT next."id", $2, requested."entityId",
                ${cursorSql},
                $3, CASE WHEN $2 = 'session' THEN ${sessionPublication
                    ? sessionPointCoalescedHintSql('NULL::jsonb', 'requested."hint"', cursorSql)
                    : sessionCoalescedHintSql('NULL::jsonb', '$4::jsonb', cursorSql)}
                    WHEN $2 = 'artifact' THEN ${artifactIncomingHintSql('$4::jsonb', 'artifact_rows."kind"')}
                    WHEN $5::boolean THEN jsonb_set($4::jsonb, '{homeGovernance,sessionVisibilityChangedAtCursor}',
                        to_jsonb(next."seq" - totals.total + row_number() OVER (PARTITION BY next."id" ORDER BY requested."entityId")))
                    ELSE $4::jsonb END,
                CASE WHEN $2 IN ('session', 'share') AND EXISTS (
                    SELECT 1 FROM "Session" WHERE "id" = requested."entityId"
                ) THEN requested."entityId" ELSE NULL END,
                CASE WHEN $2 = 'machine' AND EXISTS (
                    SELECT 1 FROM "Machine" WHERE "id" = requested."entityId"
                ) THEN requested."entityId" ELSE NULL END,
                artifact_rows."id"
            FROM requested JOIN next ON next."id" = requested."accountId"
                JOIN totals ON totals."accountId" = next."id"
                LEFT JOIN artifact_rows ON artifact_rows."id" = requested."entityId"
            ON CONFLICT ("accountId", "kind", "entityId") DO UPDATE SET
                "cursor" = EXCLUDED."cursor",
                "changedAt" = EXCLUDED."changedAt",
                "hint" = CASE WHEN EXCLUDED."kind" = 'session' THEN
                    ${sessionPublication
                        ? `(SELECT ${sessionPointCoalescedHintSql(
                            '"AccountChange"."hint"', conflictIncoming, 'EXCLUDED."cursor"', '"AccountChange"."cursor"',
                        )} FROM requested_hints)`
                        : sessionCoalescedHintSql('"AccountChange"."hint"', 'EXCLUDED."hint"', 'EXCLUDED."cursor"', '"AccountChange"."cursor"')}
                    WHEN EXCLUDED."kind" = 'artifact' THEN
                        ${artifactMergedHintSql('"AccountChange"."hint"', 'EXCLUDED."hint"')}
                    WHEN EXCLUDED."kind" = 'machine' THEN
                        ${keepMachineKeyStepSql('"AccountChange"."hint"', 'EXCLUDED."hint"')}
                    WHEN NOT $5::boolean THEN
                        jsonb_set(EXCLUDED."hint", '{homeGovernance,sessionVisibilityChangedAtCursor}',
                            CASE WHEN "AccountChange"."hint" #> '{homeGovernance,v}' = EXCLUDED."hint" #> '{homeGovernance,v}'
                                AND jsonb_typeof("AccountChange"."hint" #> '{homeGovernance,sessionVisibilityChangedAtCursor}') IN ('number', 'null')
                                THEN "AccountChange"."hint" #> '{homeGovernance,sessionVisibilityChangedAtCursor}'
                                ELSE to_jsonb("AccountChange"."cursor") END)
                    WHEN $6::boolean THEN
                        jsonb_set(EXCLUDED."hint", '{previousCursor}', to_jsonb("AccountChange"."cursor"))
                    WHEN EXCLUDED."kind" = 'account' AND EXCLUDED."hint" ? 'workflowRun' THEN
                        jsonb_set(EXCLUDED."hint", '{workflowRun,previousCursor}', to_jsonb("AccountChange"."cursor"))
                    ELSE EXCLUDED."hint" END,
                "sessionId" = EXCLUDED."sessionId",
                "machineId" = EXCLUDED."machineId",
                "artifactId" = EXCLUDED."artifactId",
                "accountPetPackageId" = NULL
            RETURNING "accountId", "cursor", "entityId", "hint"
            ) SELECT published.*, artifact_rows."kind" AS "artifactKind" FROM published
            LEFT JOIN artifact_rows ON artifact_rows."id" = published."entityId"`,
            JSON.stringify(sessionPublication ? requests.map(request => {
                const incoming = sessionPublication.changes.get(request.accountId)!.hint;
                return { ...request, hint: incoming === undefined ? null : sessionChangeHint(incoming) };
            }) : requests), kind, changedAt, kind === 'session' ? JSON.stringify(sessionChangeHint(hint))
                : hint === undefined ? null : JSON.stringify(hint),
            governanceVisibility, teamHint !== null,
        );
        if (rows.length !== requests.length) {
            throw new Error("markAccountsChanged: every Account recipient must exist");
        }
        const cursors = rows.map(row => {
            const cursor = Number(row.cursor);
            if (!Number.isFinite(cursor)) {
                throw new Error("markAccountsChanged: failed to read every Account cursor");
            }
            return { accountId: row.accountId, cursor };
        }).sort((left, right) => left.accountId < right.accountId ? -1
            : left.accountId > right.accountId ? 1 : left.cursor - right.cursor);
        const storedArtifactKinds = kind === 'artifact' ? new Map(rows.map(row => [row.entityId, row.artifactKind])) : undefined;
        scheduleWakes(cursors, storedArtifactKinds);
        for (const row of rows) recordAccountChangeRows(tx, row.accountId, [{ cursor: Number(row.cursor), kind,
            entityId: row.entityId, changedAt, hint: row.hint ?? null }]);
        return cursors;
    }

    let nextCursorByAccountId: Map<string, number>;
    if (dialect === "sqlite" && typeof tx.$queryRawUnsafe === "function") {
        nextCursorByAccountId = await allocateSqliteAccountChangeCursors(tx, accountIds, counts, changedAt, "markAccountsChanged");
    } else {
        nextCursorByAccountId = new Map();
        // Two CASE bindings and one WHERE binding per Account. Each Account's
        // complete cursor range belongs to exactly one statement and transaction.
        for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 3, fixedBindings: 1 })) {
            const updated = await tx.$executeRawUnsafe(
                `UPDATE \`Account\` SET \`seq\` = \`seq\` + CASE \`id\`
                    ${ids.map(() => "WHEN ? THEN ?").join(" ")} END, \`updatedAt\` = ?
                    WHERE \`id\` IN (${ids.map(() => "?").join(", ")})`,
                ...ids.flatMap(accountId => [accountId, counts.get(accountId)!]), changedAt, ...ids,
            );
            if (updated !== ids.length) {
                throw new Error("markAccountsChanged: every Account recipient must exist");
            }
            const cursorRows = await tx.account.findMany({
                where: { id: { in: [...ids] } }, select: { id: true, seq: true },
            });
            if (cursorRows.length !== ids.length) {
                throw new Error("markAccountsChanged: failed to read every Account cursor");
            }
            for (const row of cursorRows) nextCursorByAccountId.set(row.id, row.seq - counts.get(row.id)!);
        }
    }

    // SQLite supports as few as 999 bound variables. Each identity uses three, and Prisma binds OFFSET.
    const identities = requests.map(({ accountId, entityId }) => ({ accountId, kind, entityId }));
    const identityChunks = portableQueryChunks({ values: identities, bindingsPerValue: 3, fixedBindings: 1 });
    const workflowRunHint = kind === "account" ? readWorkflowRunChangeHintV1(hint) : null;
    const upsertSqliteWorkflowRows = dialect === "sqlite" && workflowRunHint !== null;
    const retainedByIdentity = new Map<string, Pick<AccountChange, "hint" | "cursor">>();
    for (const identities of identityChunks) {
        if (kind === "artifact" || kind === "session" || kind === "machine"
            || workflowRunHint !== null || governanceVisibility === false || teamHint !== null) {
            const retained = await tx.accountChange.findMany({
                where: { OR: [...identities] },
                select: { accountId: true, entityId: true, hint: true, cursor: true },
            });
            for (const row of retained) retainedByIdentity.set(JSON.stringify([row.accountId, row.entityId]), row);
        }
        if (!upsertSqliteWorkflowRows) await tx.accountChange.deleteMany({ where: { OR: [...identities] } });
    }
    const retainedSessionIds = new Set<string>();
    const retainedMachineIds = new Set<string>();
    const storedArtifactKinds = kind === 'artifact' ? new Map<string, string | null>() : undefined;
    for (const ids of portableQueryChunks({ values: [...recipientsByEntity.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        if ((kind === "session" || kind === "share") && !sessionPublication?.rowWrittenInTx) {
            for (const row of await tx.session.findMany({ where: { id: { in: [...ids] } }, select: { id: true } })) {
                retainedSessionIds.add(row.id);
            }
        }
        if (kind === "machine") {
            for (const row of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: { id: true } })) {
                retainedMachineIds.add(row.id);
            }
        }
        if (storedArtifactKinds) {
            for (const row of await tx.artifact.findMany({ where: { id: { in: [...ids] } }, select: { id: true, kind: true } })) {
                storedArtifactKinds.set(row.id, row.kind);
            }
        }
    }
    const changes = requests.map(({ accountId, entityId }) => {
        const cursor = nextCursorByAccountId.get(accountId)! + 1;
        nextCursorByAccountId.set(accountId, cursor);
        const retained = retainedByIdentity.get(JSON.stringify([accountId, entityId]));
        // A non-visibility write inherits the last visibility cursor. An
        // untyped predecessor conservatively counts as a visibility write.
        const retainedGovernanceHint = governanceHint && readHomeGovernanceChangeHintV1(retained?.hint);
        const changeHint = governanceHint ? {
            homeGovernance: { ...governanceHint, sessionVisibilityChangedAtCursor: governanceVisibility ? cursor
                : retainedGovernanceHint ? retainedGovernanceHint.sessionVisibilityChangedAtCursor : retained?.cursor ?? null },
        } : teamHint ? { ...teamHint, previousCursor: retained?.cursor ?? null }
            : workflowRunHint === null ? hint : { workflowRun: { ...workflowRunHint, previousCursor: retained?.cursor ?? null } };
        return { accountId, kind, entityId, cursor, changedAt,
            hint: changeHint,
            ...(kind === "session" || kind === "share" ? { sessionId: sessionPublication?.rowWrittenInTx || retainedSessionIds.has(entityId) ? entityId : null } : {}),
            ...(kind === "machine" ? { machineId: retainedMachineIds.has(entityId) ? entityId : null } : {}),
            ...(storedArtifactKinds ? {
                artifactId: storedArtifactKinds.has(entityId) ? entityId : null,
                hint: mergeArtifactChangeHint(retained, hint, artifactPublicationKinds(hint, storedArtifactKinds.get(entityId))),
            } : {}),
            ...(kind === "session" || kind === "machine" ? {
                hint: kind === 'session'
                    ? sessionPublication
                        ? coalesceSessionProjectionChangeHint(retained, sessionPublication.changes.get(accountId)!.hint, cursor)
                        : mergeSessionCoalescedHint(retained,
                            hint === undefined ? { ...sessionChangeHint(retainSessionSourceChangeHint(retained?.hint)),
                                followReceiverAvailabilityChanged: false } : hint, cursor)
                    : hint === undefined ? retained?.hint ?? undefined
                    : keepMachineKeyStep(retained?.hint, hint),
            } : {}),
        };
    });
    // Workflow hints already carry the replaced cursor. Update the row in place with
    // the same fields as a fresh Account projection, including its empty entity links.
    for (const data of portableQueryChunks({ values: changes, bindingsPerValue: upsertSqliteWorkflowRows ? 6 : 7 })) {
        if (upsertSqliteWorkflowRows) {
            await tx.$executeRawUnsafe(
                `INSERT INTO "AccountChange" ("accountId", "kind", "entityId", "cursor", "changedAt", "hint",
                    "sessionId", "machineId", "artifactId", "accountPetPackageId")
                    VALUES ${data.map(() => "(?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)").join(", ")}
                    ON CONFLICT ("accountId", "kind", "entityId") DO UPDATE SET
                    "cursor" = excluded."cursor", "changedAt" = excluded."changedAt", "hint" = excluded."hint",
                    "sessionId" = NULL, "machineId" = NULL, "artifactId" = NULL, "accountPetPackageId" = NULL`,
                ...data.flatMap(change => [change.accountId, change.kind, change.entityId, change.cursor,
                    change.changedAt, JSON.stringify(change.hint)]),
            );
        } else {
            // Six base columns and at most one entity foreign key per row.
            await tx.accountChange.createMany({ data: [...data] });
        }
    }

    const cursors = changes.map(({ accountId, cursor }) => ({ accountId, cursor }))
        .sort((left, right) => left.accountId < right.accountId ? -1
            : left.accountId > right.accountId ? 1 : left.cursor - right.cursor);
    scheduleWakes(cursors, storedArtifactKinds);
    for (const change of changes) recordAccountChangeRows(tx, change.accountId, [{ cursor: change.cursor, kind,
        entityId: change.entityId, changedAt, hint: change.hint ?? null }]);
    return cursors;
}

export interface MarkAccountChangedParams {
    accountId: string;
    kind: ChangeKind;
    entityId: string;
    /** Additional committed routing on the same wake. The feed still stores one row. */
    wakeEntityId?: string;
    /** A sign-in committed by this Account write. Published on the live wake only. */
    connectedAccountSignIn?: QualifiedConnectedAccountRef;
    hint?: unknown;
    /** Retain Machine/other-Session wakes; the current-view publisher covers this Session's viewers. */
    currentViewSessionId?: string;
    /** A `session` change whose writer updated that Session row in this transaction (the link needs no existence read). */
    sessionRowWrittenInTx?: true;
}

type CapturedAccountChange = MarkAccountChangedParams & { pluginDomainHint?: PluginDomainChangeHint };

function captureAccountChange(params: MarkAccountChangedParams): CapturedAccountChange {
    // Validate before returning an intent, preserving refusal at the owning call.
    if (typeof params.accountId !== 'string' || !params.accountId) throw new Error('markAccountChanged: accountId is required');
    const parsedKind = ChangeKindSchema.safeParse(params.kind);
    if (!parsedKind.success) throw new Error('markAccountChanged: kind is required');
    const kind = parsedKind.data;
    if (typeof params.entityId !== 'string' || !params.entityId) throw new Error('markAccountChanged: entityId is required');
    let pluginDomainHint: PluginDomainChangeHint | undefined;
    if (kind === 'pluginDomain') {
        const parsedHint = PluginDomainChangeHintSchema.safeParse(params.hint);
        if (!parsedHint.success) throw new Error('markAccountChanged: pluginDomain hint is invalid');
        if (params.entityId !== buildPluginDomainAccountChangeEntityId(parsedHint.data)) {
            throw new Error('markAccountChanged: pluginDomain entityId does not match the hint identity');
        }
        pluginDomainHint = structuredClone(parsedHint.data);
    }
    return {
        accountId: params.accountId,
        kind,
        entityId: params.entityId,
        ...(params.connectedAccountSignIn ? { connectedAccountSignIn: params.connectedAccountSignIn } : {}),
        ...(params.wakeEntityId ? { wakeEntityId: params.wakeEntityId } : {}),
        ...(params.currentViewSessionId ? { currentViewSessionId: params.currentViewSessionId } : {}),
        ...(params.sessionRowWrittenInTx && kind === "session" ? { sessionRowWrittenInTx: true as const } : {}),
        ...(pluginDomainHint ? { pluginDomainHint } : params.hint === undefined ? {} : { hint: structuredClone(kind === 'kv' ? compactAccountKvChangeHint(params.hint) : params.hint) }),
    };
}

export async function markAccountChanged(tx: Tx, params: MarkAccountChangedParams): Promise<AccountChangePublication> {
    const captured = captureAccountChange(params);
    const pending = pendingCursor(captured.accountId);
    const state = publicationPhase(tx);
    const publish = async (transaction: Tx) => pending.resolve(await publishAccountChanged(transaction, captured));
    if (state.phase === 'publishing') {
        assertDeclaredPublication(state, [captured.accountId]);
        await publish(tx);
    } else {
        enqueueAccountChangePublication(tx, [captured.accountId], publish);
    }
    return pending.publication;
}

/** Refresh the Machine projection while retaining its current Account Change hint. */
export async function invalidateMachineProjectionInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineId: string;
}>): Promise<void> {
    const { accountId, machineId } = input;
    const publish = async (transaction: Tx) => {
        const retained = await transaction.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId, kind: 'machine', entityId: machineId } },
            select: { hint: true },
        });
        await markAccountChanged(transaction, { accountId, kind: 'machine', entityId: machineId, hint: retained?.hint ?? undefined });
    };
    const state = publicationPhase(tx);
    if (state.phase === 'publishing') {
        assertDeclaredPublication(state, [accountId]);
        await publish(tx);
    } else {
        enqueueAccountChangePublication(tx, [accountId], publish);
    }
}

/**
 * Batch-publish level-triggered `pluginDomain` availability invalidations for one Account
 * through the canonical plain-batch owner (1 PostgreSQL CTE or <= 3 SQLite statements).
 */
export async function markPluginAvailabilityChanges(
    tx: Tx,
    accountId: string,
    hints: readonly Extract<PluginDomainChangeHint, { pluginDomain: 'availability' }>[],
): Promise<AccountChangePublication[]> {
    if (hints.length === 0) return [];
    const trimmedAccountId = typeof accountId === 'string' ? accountId.trim() : '';
    if (!trimmedAccountId) throw new Error('markPluginAvailabilityChanges: accountId is required');
    const pending: Array<{
        entityId: string;
        hint: Extract<PluginDomainChangeHint, { pluginDomain: 'availability' }>;
        publication: AccountChangePublication;
        resolve: (cursor: number) => void;
    }> = [];
    for (const hint of hints) {
        const parsedHint = PluginDomainAvailabilityChangeHintSchema.safeParse(hint);
        if (!parsedHint.success) {
            throw new Error('markPluginAvailabilityChanges: pluginDomain availability hint is invalid');
        }
        const validatedHint = parsedHint.data;
        pending.push({
            entityId: buildPluginDomainAccountChangeEntityId(validatedHint),
            hint: validatedHint,
            ...pendingCursor(trimmedAccountId),
        });
    }
    await enqueuePlainBatchChanges(tx, pending.map(({ entityId, hint, publication, resolve }) => ({
        accountId: publication.accountId,
        kind: 'pluginDomain',
        entityId,
        hint,
        wakeEntityIds: new Set(),
        resolvers: [resolve],
    })));
    return pending.map(row => row.publication);
}

async function allocateAccountCursors(tx: Tx, accountId: string, count: number): Promise<number> {
    const next = await tx.account.update({
        where: { id: accountId },
        data: { seq: { increment: count } },
        select: { seq: true },
    });
    return next.seq;
}

/** Publish Feed after its writer allocated both counters in the terminal Account update. */
export async function publishAllocatedFeedChangeInTx(
    tx: Tx, { accountId, cursor, feedCursor }: { accountId: string; cursor: number; feedCursor: string },
): Promise<void> {
    await publishAccountChanged(tx, { accountId, kind: 'feed', entityId: 'self', hint: { cursor: feedCursor } }, cursor);
}

async function publishAccountChanged(
    tx: Tx,
    params: CapturedAccountChange,
    allocatedCursor?: number,
): Promise<number> {
    const { accountId, kind, entityId, pluginDomainHint } = params;
    const hint = pluginDomainHint ?? params.hint;

    const settingsVersion = readAccountSettingsVersionChangeV1({ kind, entityId, hint });
    const wakeEntityIds = params.wakeEntityId ? [entityId, params.wakeEntityId] : [entityId];
    const now = new Date();
    const sessionId = kind === "session" || kind === "share" ? entityId : null;
    const machineId = kind === "machine" ? entityId : null;
    const artifactId = kind === "artifact" ? entityId : null;
    const accountPetPackageId = kind === "pet" ? entityId : null;

    // Cursor strategy (locked in a.project.md):
    // - allocate a unique per-Account cursor within the publication transaction,
    // - write that cursor value into the coalesced AccountChange row.
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (allocatedCursor === undefined && dialect === "postgres" && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === "function") {
        // Terminal publication already holds PostgreSQL's Account writer fence.
        // The upsert retains Session display fields and stamps explicit projection proofs here.
        const persistedHint = kind === 'discussion'
            ? await coalesceDiscussionChangeHintInTx(tx, accountId, entityId, hint)
            : kind === 'session' && hint !== undefined ? sessionChangeHint(hint)
            : kind === 'kv' ? await coalesceAccountKvChangeHintInTx(tx, accountId, entityId, hint)
            : hint;
        const rows = await (tx as {
            $queryRawUnsafe: <TRow>(query: string, ...values: unknown[]) => Promise<TRow[]>;
        }).$queryRawUnsafe<{ cursor: number | bigint; hint?: unknown; artifactKind?: unknown }>(
            `WITH next AS (
                UPDATE "Account"
                SET "seq" = "seq" + 1
                WHERE "id" = $1
                RETURNING "seq"
            ), artifact_row AS (
                SELECT "id", "kind" FROM "Artifact" WHERE "id" = $8
            ), published AS (
            INSERT INTO "AccountChange" (
                "accountId",
                "kind",
                "entityId",
                "cursor",
                "changedAt",
                "hint",
                "sessionId",
                "machineId",
                "artifactId",
                "accountPetPackageId"
            )
            SELECT
                $1,
                $2,
                $3,
                next."seq",
                $4,
                CASE
                    WHEN $2 = 'session' THEN ${sessionPointCoalescedHintSql('NULL::jsonb', '$5::jsonb', 'next."seq"')}
                    WHEN $2 = 'artifact' THEN
                        ${artifactIncomingHintSql('$5::jsonb', '(SELECT "kind" FROM artifact_row)')}
                    ELSE $5::jsonb
                END,
                CASE WHEN EXISTS (SELECT 1 FROM "Session" WHERE "id" = $6) THEN $6 ELSE NULL END,
                CASE WHEN EXISTS (SELECT 1 FROM "Machine" WHERE "id" = $7) THEN $7 ELSE NULL END,
                (SELECT "id" FROM artifact_row),
                CASE WHEN EXISTS (SELECT 1 FROM "AccountPetPackage" WHERE "id" = $9) THEN $9 ELSE NULL END
            FROM next
            ON CONFLICT ("accountId", "kind", "entityId")
            DO UPDATE SET
                "cursor" = EXCLUDED."cursor",
                "changedAt" = EXCLUDED."changedAt",
                "hint" = CASE
                    ${settingsVersion === null ? '' : `WHEN TRUE THEN ${coalesceAccountSelfSettingsHintSql('postgres')}`}
                    WHEN EXCLUDED."kind" = 'session' THEN
                        ${sessionPointCoalescedHintSql(
                            '"AccountChange"."hint"',
                            '$5::jsonb',
                            'EXCLUDED."cursor"',
                            '"AccountChange"."cursor"',
                        )}
                    WHEN EXCLUDED."kind" = 'artifact' THEN
                        ${artifactMergedHintSql('"AccountChange"."hint"', 'EXCLUDED."hint"')}
                    WHEN EXCLUDED."kind" = 'machine' THEN
                        ${keepMachineKeyStepSql('"AccountChange"."hint"', 'EXCLUDED."hint"')}
                    ${collectionChangeHintOnConflictSql}
                    ${sessionOrganizationRowHintCaseSql('EXCLUDED', '"AccountChange"."cursor"')}
                    ELSE EXCLUDED."hint"
                END,
                "sessionId" = EXCLUDED."sessionId",
                "machineId" = EXCLUDED."machineId",
                "artifactId" = EXCLUDED."artifactId",
                "accountPetPackageId" = EXCLUDED."accountPetPackageId"
            RETURNING "cursor", "hint"
            )
            SELECT "cursor", "hint", (SELECT "kind" FROM artifact_row) AS "artifactKind" FROM published`,
            accountId,
            kind,
            entityId,
            now,
            persistedHint === undefined ? null : JSON.stringify(persistedHint),
            sessionId,
            machineId,
            artifactId,
            accountPetPackageId,
        );
        const cursorValue = rows[0]?.cursor;
        const cursor = typeof cursorValue === "bigint" ? Number(cursorValue) : cursorValue;
        if (!Number.isFinite(cursor)) {
            throw new Error("markAccountChanged: failed to allocate cursor");
        }
        scheduleAccountChangeWake(tx, accountId, cursor, kind, wakeEntityIds, hint, params.currentViewSessionId,
            kind === 'artifact' ? artifactPublicationKinds(hint, rows[0]?.artifactKind) : undefined, undefined, params.connectedAccountSignIn);
        recordAccountChangeRows(tx, accountId, [{ cursor, kind, entityId, changedAt: now, hint: rows[0]?.hint ?? null }]);
        return cursor;
    }

    // These nullable links detect orphaned changes; entityId/hint are the
    // durable removal invalidation. Match ON DELETE SET NULL when domain work
    // removed an entity after recording its publication intent.
    let artifactKinds: readonly string[] | null = null;
    const fk = await (async () => {
        if (sessionId) {
            if (params.sessionRowWrittenInTx) return { sessionId };
            const row = await tx.session.findUnique({ where: { id: sessionId }, select: { id: true } });
            return { sessionId: row?.id ?? null };
        }
        if (machineId) {
            const row = await tx.machine.findUnique({ where: { id: machineId }, select: { id: true } });
            return { machineId: row?.id ?? null };
        }
        if (artifactId) {
            const row = await tx.artifact.findUnique({ where: { id: artifactId }, select: { id: true, kind: true } });
            artifactKinds = artifactPublicationKinds(hint, row?.kind);
            return { artifactId: row?.id ?? null };
        }
        if (accountPetPackageId) {
            const row = await tx.accountPetPackage.findUnique({ where: { id: accountPetPackageId }, select: { id: true } });
            return { accountPetPackageId: row?.id ?? null };
        }
        return {};
    })();
    const cursor = allocatedCursor ?? await allocateAccountCursors(tx, accountId, 1);
    if (settingsVersion !== null && dialect === 'sqlite' && typeof tx.$queryRawUnsafe === 'function') {
        const [stored] = await tx.$queryRawUnsafe<{ hint: string }[]>(
            `INSERT INTO "AccountChange" ("accountId", "kind", "entityId", "cursor", "changedAt", "hint")
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT ("accountId", "kind", "entityId") DO UPDATE SET
                 "cursor" = EXCLUDED."cursor", "changedAt" = EXCLUDED."changedAt",
                 "hint" = ${coalesceAccountSelfSettingsHintSql('sqlite')}
             RETURNING CAST("hint" AS TEXT) AS "hint"`,
            accountId, kind, entityId, cursor, now, JSON.stringify({ settingsVersion }),
        );
        scheduleAccountChangeWake(tx, accountId, cursor, kind, wakeEntityIds, hint, params.currentViewSessionId);
        recordAccountChangeRows(tx, accountId, [{ cursor, kind, entityId, changedAt: now, hint: JSON.parse(stored!.hint) }]);
        return cursor;
    }

    // Cursor allocation uses the shared per-Account writer fence for the
    // Prisma providers. Use the actual predecessor covered by that fence.
    const collectionHint = pluginDomainHint?.pluginDomain === 'dataCollection' ? pluginDomainHint : undefined;
    const organizationRow = isSessionOrganizationRowChangeEntity(kind, entityId);
    const hintedMachine = kind === 'machine' && hint !== undefined;
    const current = (collectionHint && !('full' in collectionHint)) || organizationRow || hintedMachine || settingsVersion !== null
        ? await tx.accountChange.findUnique({
            where: {
                accountId_kind_entityId: {
                    accountId,
                    kind,
                    entityId,
                },
            },
            select: { cursor: true, hint: true },
        })
        : null;
    const preciseCollectionHint = collectionHint ? stampCollectionChangeHint(collectionHint, current?.cursor) : undefined;
    const persistedHint = kind === 'artifact'
        ? await coalesceArtifactChangeHintInTx(tx, accountId, entityId, hint, artifactKinds)
        : kind === 'discussion'
        ? await coalesceDiscussionChangeHintInTx(tx, accountId, entityId, hint)
        : kind === 'session' ? await coalesceSessionProjectionChangeHintInTx(tx, accountId, entityId, hint, cursor)
        : kind === 'kv' ? await coalesceAccountKvChangeHintInTx(tx, accountId, entityId, hint)
        : organizationRow ? stampSessionOrganizationRowHint(hint, current?.cursor)
        : hintedMachine ? keepMachineKeyStep(current?.hint, hint)
        : settingsVersion !== null ? coalesceAccountSelfSettingsHint(current, settingsVersion)
        : preciseCollectionHint ?? hint;

    const where = { accountId_kind_entityId: { accountId, kind, entityId } };
    const select = { hint: true } as const;
    const create = { accountId, kind, entityId, ...fk, cursor, changedAt: now, hint: persistedHint };
    const update = {
        ...fk,
        cursor,
        changedAt: now,
        // Unclassified writes clear scope inherited from an earlier coalesced row.
        hint: persistedHint === undefined && (kind === 'automation'
            || (kind === 'account' && (entityId === 'self' || entityId.startsWith('workflow-run:'))))
            ? getActivePrismaRuntime().DbNull : persistedHint,
    };
    // MySQL's Prisma upsert would read the row again after the fold already found it.
    const stored = dialect === 'mysql' && settingsVersion !== null
        ? current ? await tx.accountChange.update({ where, select, data: update })
            : await tx.accountChange.create({ select, data: create })
        : await tx.accountChange.upsert({ where, select, create, update });

    scheduleAccountChangeWake(tx, accountId, cursor, kind, wakeEntityIds, hint, params.currentViewSessionId, artifactKinds, undefined, params.connectedAccountSignIn);
    recordAccountChangeRows(tx, accountId, [{ cursor, kind, entityId, changedAt: now, hint: stored.hint ?? null }]);
    return cursor;
}

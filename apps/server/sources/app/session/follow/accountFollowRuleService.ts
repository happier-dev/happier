import type { Prisma } from '@prisma/client';
import { SESSION_AUTO_FOLLOW_TRIGGERS_V1, type SessionAutoFollowPreferencesV1, type SessionAutoFollowTriggerV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { isActiveHomeAccountStatus, type AccountStatusV1 } from '@happier-dev/protocol/home/governance';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SessionFollowRuleStoredRowV1Schema, SetSessionFollowRuleRequestV1Schema, buildSessionFollowRulePhysicalKeyV1,
    parseSessionFollowRulePhysicalKeyV1, SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1, assertSessionFollowRuleContentForModeV1,
    equalFollowRuleReceiverV1,
    type SessionFollowRuleStoredRowV1, type SessionFollowRuleV1, type SessionFollowRuleFailureV1, type SetSessionFollowRuleRequestV1,
    type ListSessionFollowRulesResponseV1,
} from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1, type SessionFollowFrontierV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import type { FollowReceiverRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { listReservedAccountScopedKvRowsInTx, readReservedAccountScopedKvRowInTx, mutateReservedAccountScopedKvRowInTx,
    mutateReservedAccountScopedKvRowsInTx,
    type ReservedAccountScopedKvRowDomain, type ReservedAccountScopedKvRowFailure } from '@/app/kv/reservedAccountScopedKvRow';
import { decodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { getDbProviderFromEnv, resolveDbSqlDialect } from '@/config/databaseProvider';
import { resolveEffectiveSessionAccess } from '@/app/session/access/sessionAccess';
import { mayInjectSessionContextForSourcesInTx } from '@/app/session/access/sessionContextInjection';
import { readSessionMessageSeqBeforeBySessionInTx } from '@/app/session/messages/readSessionMessageSeqBeforeInTx';
import { createSessionTranscriptPublicationLiveFactsWhere, resolveSessionTranscriptPublicationCeiling,
    SESSION_TRANSCRIPT_PUBLICATION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { SessionCollectiveAccessSnapshot, SessionRecipientRelationshipBranches } from '@/app/session/access/sessionAccessWhere';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { markSessionFollowsChangedInTx } from './changes';
import type { AccountChangePublication } from '@/app/changes/markAccountChanged';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { acquireAccountSessionOwnerMetadataFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { UserKvMutationConflictError } from '@/app/kv/kvMutate';

export async function markAccountFollowRulesChangedInTx(tx: Tx, input: Readonly<{ accountId: string }>): Promise<AccountChangePublication> {
    return markSessionFollowsChangedInTx(tx, input);
}

export const accountFollowRuleRowDomain: ReservedAccountScopedKvRowDomain<SessionFollowRuleStoredRowV1> = {
    label: 'Account private Follow rule',
    parseStoredEnvelope(value) { const parsed = SessionFollowRuleStoredRowV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
    // New rules capture inception at the mutation fence. Older rules already
    // persist their creation instant in KV; carry it from that admitted row.
    restoreStoredFacts(row, facts) { return row.inception ? row : { ...row, inception: { createdAt: facts.createdAt.getTime() } }; },
    parseCandidateEnvelope(value) { const parsed = SessionFollowRuleStoredRowV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
    assertEnvelopeForMode(row, mode) { assertSessionFollowRuleContentForModeV1(row.content, mode); },
};
type Scope = Readonly<{ accountId: string; authentication: SessionAccessAuthentication }>;
type ProjectionScope = Scope & Readonly<{
    collectiveAccessSnapshot?: SessionCollectiveAccessSnapshot;
}>;
type RuleResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: SessionFollowRuleFailureV1 }>;

function failure(result: ReservedAccountScopedKvRowFailure): { ok: false; error: SessionFollowRuleFailureV1 } {
    switch (result.status) {
        case 'account-not-found': return { ok: false, error: 'account_inactive' };
        case 'account-inconsistent': return { ok: false, error: 'account_inconsistent' };
        case 'account-mode-mismatch': return { ok: false, error: 'account_mode_mismatch' };
        case 'invalid-stored-content': return { ok: false, error: 'invalid_stored_content' };
    }
}
export async function readAccountFollowRuleInTx(tx: Tx, input: Readonly<{ accountId: string; ruleId: string }>) {
    const physicalKey = buildSessionFollowRulePhysicalKeyV1(input.ruleId);
    return readReservedAccountScopedKvRowInTx(tx, { accountId: input.accountId,
        physicalKey, domain: accountFollowRuleRowDomain });
}
export async function listAccountFollowRuleRowsInTx(tx: Tx, input: Readonly<{ accountId: string; diagnostics?: true }>) {
    return listReservedAccountScopedKvRowsInTx(tx, { ...input, physicalPrefix: SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1, domain: accountFollowRuleRowDomain });
}
async function admitAccount(tx: Tx, input: ProjectionScope): Promise<SessionFollowRuleFailureV1 | null> {
    if (input.authentication.sessionRuntimePrincipal
        || input.authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(input.authentication.apiTokenGrant)) return 'credential_scope_denied';
    let accountActive = input.collectiveAccessSnapshot?.accountActive;
    if (accountActive === undefined) {
        const account = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
        accountActive = account !== null && isActiveHomeAccountStatus(account.status);
    }
    return accountActive ? null : 'account_inactive';
}

type JoinedAccountFollowRuleRow = Readonly<{
    status: AccountStatusV1;
    changesFloor: number | bigint | null;
    encryptionMode: string;
    publicKey: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
    sessionAutoFollowAssigned: boolean | number | bigint;
    sessionAutoFollowDirect: boolean | number | bigint;
    sessionAutoFollowTeam: boolean | number | bigint;
    sessionAutoFollowGroup: boolean | number | bigint;
    kvKey: string | null;
    kvVersion: number | bigint | null;
    kvValue: Uint8Array | null;
    kvCreatedAt: Date | string | number | bigint | null;
}>;

const FOLLOW_RULE_PREFIX_UPPER_BOUND =
    SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1.slice(0, -1)
    + String.fromCharCode(SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1.charCodeAt(SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1.length - 1) + 1);

function toFollowRuleCreatedAtDate(value: Date | string | number | bigint): Date {
    if (value instanceof Date) return value;
    return new Date(typeof value === 'bigint' ? Number(value) : value);
}

/**
 * Single-query Account admission + encryption currentness + Follow rule KV census.
 * Replaces three sequential reads (Account.status, Account encryption fields, UserKVStore.findMany)
 * on the hot session read-batch and session listing paths across PostgreSQL, SQLite, and MySQL.
 */
async function tryReadJoinedAccountFollowRuleProjectionRowsInTx(
    tx: Tx,
    input: ProjectionScope,
): Promise<Readonly<{ handled: true; value: AccountFollowRuleProjectionRows }> | Readonly<{ handled: false }>> {
    if (typeof tx.$queryRaw !== 'function') return { handled: false };
    const prisma = getActivePrismaRuntime();
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const quote = dialect === 'mysql' ? '`' : '"';
    const identifier = (name: string) => prisma.raw(`${quote}${name}${quote}`);
    const prefixPredicate = dialect === 'sqlite'
        ? prisma.sql`kv.${identifier('key')} >= ${SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1} AND kv.${identifier('key')} < ${FOLLOW_RULE_PREFIX_UPPER_BOUND}`
        : prisma.sql`kv.${identifier('key')} LIKE ${`${SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1}%`}`;
    const rawRows = await tx.$queryRaw<JoinedAccountFollowRuleRow[]>(prisma.sql`
        SELECT
            CAST(a.${identifier('status')} AS ${prisma.raw(dialect === 'mysql' ? 'CHAR' : 'TEXT')}) AS ${identifier('status')},
            a.${identifier('changesFloor')},
            a.${identifier('encryptionMode')},
            a.${identifier('publicKey')},
            a.${identifier('contentPublicKey')},
            a.${identifier('contentPublicKeySig')},
            a.${identifier('sessionAutoFollowAssigned')},
            a.${identifier('sessionAutoFollowDirect')},
            a.${identifier('sessionAutoFollowTeam')},
            a.${identifier('sessionAutoFollowGroup')},
            kv.${identifier('key')} AS ${identifier('kvKey')},
            kv.${identifier('version')} AS ${identifier('kvVersion')},
            kv.${identifier('value')} AS ${identifier('kvValue')},
            kv.${identifier('createdAt')} AS ${identifier('kvCreatedAt')}
        FROM ${identifier('Account')} a
        LEFT JOIN ${identifier('UserKVStore')} kv
            ON kv.${identifier('accountId')} = a.${identifier('id')}
            AND ${prefixPredicate}
        WHERE a.${identifier('id')} = ${input.accountId}
        ORDER BY kv.${identifier('key')} ASC
    `);
    if (!Array.isArray(rawRows)) return { handled: false };
    const first = rawRows[0];
    if (!first) return { handled: true, value: null };
    const accountActive = input.collectiveAccessSnapshot?.accountActive ?? isActiveHomeAccountStatus(first.status);
    if (!accountActive) return { handled: true, value: null };
    const currentness = deriveAccountEncryptionCurrentnessFromRow(first);
    if (currentness.status !== 'ready') {
        return { handled: true, value: { status: 'account-inconsistent', reason: currentness.reason } };
    }
    const mode = currentness.currentness.encryptionMode;
    const rows: Array<{ physicalKey: string; revision: number; envelope: SessionFollowRuleStoredRowV1 | null }> = [];
    for (const row of rawRows) {
        if (row.kvKey === null || !row.kvKey.startsWith(SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1)) continue;
        let envelope: SessionFollowRuleStoredRowV1 | null = null;
        if (row.kvValue !== null) {
            let decoded: unknown;
            try {
                decoded = decodeAccountScopedKvJson(row.kvValue);
            } catch {
                return { handled: true, value: { status: 'invalid-stored-content' } };
            }
            const parsed = accountFollowRuleRowDomain.parseStoredEnvelope(decoded);
            if (parsed === null) {
                return { handled: true, value: { status: 'invalid-stored-content' } };
            }
            envelope = accountFollowRuleRowDomain.restoreStoredFacts
                ? accountFollowRuleRowDomain.restoreStoredFacts(parsed, {
                    createdAt: row.kvCreatedAt === null ? new Date(0) : toFollowRuleCreatedAtDate(row.kvCreatedAt),
                })
                : parsed;
            try {
                accountFollowRuleRowDomain.assertEnvelopeForMode(envelope, mode);
            } catch {
                return { handled: true, value: { status: 'account-mode-mismatch' } };
            }
        }
        rows.push({ physicalKey: row.kvKey, revision: Number(row.kvVersion ?? 0), envelope });
    }
    return {
        handled: true,
        value: {
            status: 'listed',
            mode,
            rows,
            nextCursor: null,
            complete: true,
            diagnostics: [],
            changesFloor: Number(first.changesFloor ?? 0),
            defaultPreferences: {
                assigned: Boolean(first.sessionAutoFollowAssigned),
                direct: Boolean(first.sessionAutoFollowDirect),
                team: Boolean(first.sessionAutoFollowTeam),
                group: Boolean(first.sessionAutoFollowGroup),
            },
        },
    };
}

/** Content-free private membership for the existing batched Session projection, not another rule census. */
export async function readAccountFollowRuleReceiverCountsInTx(tx: Tx, input: ProjectionScope): Promise<ReadonlyMap<string, number> | null> {
    return projectAccountFollowRuleReceiverCounts(await readAccountFollowRuleProjectionRowsInTx(tx, input));
}

type AccountFollowRuleListedRows = Extract<Awaited<ReturnType<typeof listAccountFollowRuleRowsInTx>>, { status: 'listed' }> & Readonly<{
    changesFloor?: number;
    defaultPreferences?: SessionAutoFollowPreferencesV1;
}>;
export type AccountFollowRuleProjectionRows = Exclude<Awaited<ReturnType<typeof listAccountFollowRuleRowsInTx>>, { status: 'listed' }>
    | AccountFollowRuleListedRows
    | null;

/** One private census for a containing read that needs both receiver counts and inception facts. */
export async function readAccountFollowRuleProjectionRowsInTx(tx: Tx, input: ProjectionScope): Promise<AccountFollowRuleProjectionRows> {
    if (input.authentication.sessionRuntimePrincipal
        || input.authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(input.authentication.apiTokenGrant)) {
        return null;
    }
    if (input.collectiveAccessSnapshot?.accountActive === false) return null;
    const joined = await tryReadJoinedAccountFollowRuleProjectionRowsInTx(tx, input);
    if (joined.handled) return joined.value;
    if (await admitAccount(tx, input)) return null;
    return listAccountFollowRuleRowsInTx(tx, input);
}

export function projectAccountFollowRuleReceiverCounts(listed: AccountFollowRuleProjectionRows): ReadonlyMap<string, number> | null {
    if (listed?.status !== 'listed') return null;
    const counts = new Map<string, number>();
    for (const row of listed.rows) {
        // An unaddressable row cannot establish rule membership. Keep the
        // admitted rules usable rather than withdrawing the entire census.
        if (parseSessionFollowRulePhysicalKeyV1(row.physicalKey) === null) continue;
        if (row.envelope?.receiver.kind === 'session') {
            const id = row.envelope.receiver.sessionId;
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
    }
    // The caller only projects entries onto currently admitted, own-Account Session rows.
    return counts;
}
/** Use the same Account-then-Session write order as physical Session deletion. */
async function lockOwnedRuleReceiverInTx(tx: Tx, accountId: string, sessionId: string): Promise<{ archivedAt: Date | null } | null> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'sqlite') {
        // The enclosing write transaction already holds SQLite's writer lock.
        return tx.session.findUnique({ where: { id: sessionId, accountId }, select: { archivedAt: true } });
    }
    const accounts = await acquireAccountSessionOwnerMetadataFencesInTx(tx, [accountId], 'content');
    if (accounts.length === 0) return null;
    const rows = await tx.$queryRawUnsafe<Array<{ archivedAt: Date | null }>>(
        dialect === 'postgres'
            ? 'SELECT "archivedAt" FROM "Session" WHERE "id" = $1 AND "accountId" = $2 FOR NO KEY UPDATE'
            : 'SELECT `archivedAt` FROM `Session` WHERE `id` = ? AND `accountId` = ? FOR UPDATE',
        sessionId, accountId,
    );
    return rows[0] ?? null;
}

async function admitReceiver(tx: Tx, input: Scope, receiver: FollowReceiverRefV1): Promise<SessionFollowRuleFailureV1 | null> {
    if (receiver.kind === 'account') return null;
    const session = await lockOwnedRuleReceiverInTx(tx, input.accountId, receiver.sessionId);
    if (!session) return 'session_not_found';
    const access = await resolveEffectiveSessionAccess(tx, { ...input, sessionId: receiver.sessionId });
    if (access?.capabilities.readTranscript !== true) return 'session_not_found';
    return session.archivedAt !== null ? 'session_archived' : null;
}
function projectRule(ruleId: string, row: SessionFollowRuleStoredRowV1): SessionFollowRuleV1 {
    return { ruleId, version: row.version, receiver: row.receiver, content: row.content,
        ...(row.inception ? { inception: row.inception } : {}),
        ...(row.sources ? { sources: row.sources } : {}) };
}

type RuleSourceInception = SessionFollowRuleV1['inception'];

/** Both receiver kinds discover Session changes from the same retained Account frontier. */
async function readRuleSourceChangeWindowInTx(
    tx: Tx,
    accountId: string,
    rules: readonly { inception?: RuleSourceInception }[],
    knownChangesFloor?: number,
) {
    const changesFloor = knownChangesFloor
        ?? (await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { changesFloor: true } })).changesFloor;
    const inceptions = rules.flatMap(rule => rule.inception ? [rule.inception] : []);
    const cursors = inceptions.flatMap(inception => inception.accountChangeCursor === undefined ? [] : [inception.accountChangeCursor]);
    const dates = inceptions.filter(inception => inception.accountChangeCursor === undefined).map(inception => inception.createdAt);
    const earliestCursor = cursors.reduce((first, cursor) => Math.min(first, cursor), Infinity);
    const earliestDate = dates.reduce((first, date) => Math.min(first, date), Infinity);
    return {
        // A legacy timestamp cannot certify completeness after any pruning.
        covered: inceptions.length === rules.length && earliestCursor >= changesFloor
            && (dates.length === 0 || changesFloor === 0),
        where: { accountId, kind: 'session', OR: [
            ...(cursors.length ? [{ cursor: { gt: earliestCursor } }] : []),
            ...(dates.length ? [{ changedAt: { gte: new Date(earliestDate) } }] : []),
        ] } satisfies Prisma.AccountChangeWhereInput,
    };
}

/** The enabled Follow defaults of an admitted census; an unreadable census establishes none. */
export function readAccountDefaultFollowPreferences(listed: AccountFollowRuleProjectionRows | undefined): SessionAutoFollowPreferencesV1 | undefined {
    return listed?.status === 'listed' ? listed.defaultPreferences : undefined;
}

/**
 * The relationships whose Follow default is on. The containing query supplies
 * transcript publication and access, and decides what a Follow choice made by hand means.
 * One condition per relationship, so a page can start from each one's grants.
 */
export function createAccountDefaultFollowWheres(input: Readonly<{
    accountId: string;
    preferences: SessionAutoFollowPreferencesV1 | undefined;
    recipientRelationships?: SessionRecipientRelationshipBranches;
    triggers?: readonly SessionAutoFollowTriggerV1[];
}>): readonly Prisma.SessionWhereInput[] {
    const defaults: Prisma.SessionWhereInput[] = [];
    for (const trigger of input.triggers ?? SESSION_AUTO_FOLLOW_TRIGGERS_V1) {
        if (!input.preferences?.[trigger]) continue;
        if (trigger === 'assigned') {
            defaults.push({ responsibleAccountId: input.accountId });
            continue;
        }
        const relationship = input.recipientRelationships?.[trigger];
        // An owner's own rows never project a recipient relationship, even if a grant also matches.
        if (relationship) defaults.push({ AND: [{ accountId: { not: input.accountId } }, relationship] });
    }
    return defaults;
}

/** A coarse candidate filter. The containing list independently admits effective transcript access. */
export async function resolveAccountFollowCandidateWhereInTx(
    tx: Tx,
    accountId: string,
    listed: AccountFollowRuleProjectionRows,
    recipientRelationships?: SessionRecipientRelationshipBranches,
): Promise<Prisma.SessionWhereInput | undefined> {
    if (listed?.status !== 'listed') return undefined;
    const defaults = createAccountDefaultFollowWheres({ accountId, preferences: listed.defaultPreferences, recipientRelationships });
    const rules = listed.rows.flatMap(row => {
        if (row.envelope?.receiver.kind !== 'account' || parseSessionFollowRulePhysicalKeyV1(row.physicalKey) === null) return [];
        const { content } = row.envelope;
        // E2EE rule selectors and enabled state remain private to the client.
        return content.t === 'plain' && !content.v.enabled ? [] : [row.envelope];
    });
    if (!rules.length) return defaults.length ? { OR: [...defaults] } : { id: { in: [] } };
    const window = await readRuleSourceChangeWindowInTx(tx, accountId, rules, listed.changesFloor);
    if (!window.covered) return undefined;
    return { OR: [
        ...defaults,
        { accountChanges: { some: window.where } },
        { AND: [createSessionTranscriptPublicationLiveFactsWhere(), { OR: [
            // Older active runtimes can expose transcript-only pending requests.
            { active: true },
            { pendingBlockedCount: { gt: 0 } },
            { pendingPermissionRequestCount: { gt: 0 } },
            { pendingUserActionRequestCount: { gt: 0 } },
            { pendingSharedActionConfirmationCount: { gt: 0 } },
            // Opaque Agent state can contain a retained request on an inactive
            // Session. Only its owning Account can read this document.
            { accountId, OR: [{ agentState: { not: null } }, { agentStateBytes: { not: null } }] },
        ] }] },
    ] };
}

/**
 * Demand-driven first ranges come from the Account's existing coalesced change
 * frontier, never a Session census or a rule membership writer. Original rows
 * supply the creation cutoff; accepted progress remains the only cursor writer.
 */
async function readRuleSourceRangesInTx(
    tx: Tx,
    input: Scope & Readonly<{ destinationSessionId: string; sourceSessionId?: string }>,
    rules: readonly SessionFollowRuleV1[],
    knownChangesFloor?: number,
)
    : Promise<NonNullable<ListSessionFollowRulesResponseV1['sourceRanges']>> {
    const relevant = rules.filter(rule => rule.receiver.kind === 'session' && rule.receiver.sessionId === input.destinationSessionId);
    if (!relevant.length) return { status: 'available', sources: [] };
    const destination = await tx.session.findUnique({ where: { id: input.destinationSessionId }, select: { accountId: true, archivedAt: true } });
    if (destination?.accountId !== input.accountId || destination.archivedAt !== null) return { status: 'unavailable', sources: [] };
    const window = await readRuleSourceChangeWindowInTx(tx, input.accountId, relevant, knownChangesFloor);
    let available = window.covered;
    const candidates = new Map<string, Set<SessionFollowRuleV1>>();
    const add = (sourceSessionId: string, rule: SessionFollowRuleV1) => {
        if (sourceSessionId === input.destinationSessionId || input.sourceSessionId !== undefined && sourceSessionId !== input.sourceSessionId) return;
        let routes = candidates.get(sourceSessionId);
        if (!routes) {
            routes = new Set<SessionFollowRuleV1>();
            candidates.set(sourceSessionId, routes);
        }
        routes.add(rule);
    };
    const progressByRule = new Map<SessionFollowRuleV1, Map<string, SessionFollowFrontierV1>>();
    for (const rule of relevant) {
        if (!rule.sources?.length) continue;
        const bySource = new Map<string, SessionFollowFrontierV1>();
        for (const source of rule.sources) {
            add(source.sourceSessionId, rule);
            if (!bySource.has(source.sourceSessionId)) {
                bySource.set(source.sourceSessionId, source.delivered);
            }
        }
        progressByRule.set(rule, bySource);
    }
    if (window.where.OR.length) {
        const changes = await tx.accountChange.findMany({ where: { ...window.where,
            ...(input.sourceSessionId ? { entityId: input.sourceSessionId } : {}),
        }, select: { entityId: true, cursor: true, changedAt: true } });
        const changesWithMs = changes.map(change => ({
            entityId: change.entityId,
            cursor: change.cursor,
            changedAtMs: change.changedAt.getTime(),
        }));
        for (const rule of relevant) {
            const inception = rule.inception;
            if (!inception) continue;
            for (const change of changesWithMs) if (inception.accountChangeCursor === undefined
                ? change.changedAtMs >= inception.createdAt : change.cursor > inception.accountChangeCursor) add(change.entityId, rule);
        }
    }
    const throughSeqBySource = new Map<string, number>();
    const publicationCeilings = new Map<string, number>();
    for (const ids of portableQueryChunks({ values: [...candidates.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.session.findMany({ where: { id: { in: [...ids] }, archivedAt: null },
            select: { id: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT } });
        for (const source of rows) {
            const ceiling = resolveSessionTranscriptPublicationCeiling(source);
            throughSeqBySource.set(source.id, ceiling === null ? source.seq : Math.min(source.seq, ceiling));
            if (ceiling !== null) publicationCeilings.set(source.id, ceiling);
        }
    }
    const admitted = await mayInjectSessionContextForSourcesInTx(tx, { configuringAccountId: input.accountId,
        authentication: input.authentication, sourceSessionIds: [...throughSeqBySource.keys()], destinationSessionId: input.destinationSessionId });
    const ranges = new Map<string, { throughSeq: number; baselines: (SessionFollowFrontierV1 | number)[] }>();
    // MAX(seq) WHERE createdAt < before is monotonically non-decreasing in before,
    // and baseline folding takes Math.min across rules per sourceSessionId.
    // Querying only the earliest unprogressed rule createdAt per source collapses
    // R distinct rule timestamps into one batched groupBy query.
    const earliestInceptionBySource = new Map<string, number>();
    for (const [sourceSessionId, routes] of candidates) {
        const throughSeq = throughSeqBySource.get(sourceSessionId);
        if (throughSeq === undefined || !admitted.get(sourceSessionId)?.ok) {
            available = false;
            continue;
        }
        const baselines: (SessionFollowFrontierV1 | number)[] = [];
        for (const rule of routes) {
            const progress = progressByRule.get(rule)?.get(sourceSessionId);
            if (progress) {
                baselines.push(progress);
            } else if (rule.inception) {
                const { createdAt } = rule.inception;
                const previous = earliestInceptionBySource.get(sourceSessionId);
                if (previous === undefined || createdAt < previous) {
                    earliestInceptionBySource.set(sourceSessionId, createdAt);
                }
                baselines.push(createdAt);
            } else {
                available = false;
            }
        }
        ranges.set(sourceSessionId, { throughSeq, baselines });
    }
    const cutoffsBySource = earliestInceptionBySource.size > 0
        ? await readSessionMessageSeqBeforeBySessionInTx(
            tx,
            [...earliestInceptionBySource.entries()].map(([sessionId, createdAt]) => ({ sessionId, before: new Date(createdAt) })),
            publicationCeilings,
        )
        : new Map<string, number>();
    const sources: NonNullable<ListSessionFollowRulesResponseV1['sourceRanges']>['sources'] = [];
    for (const [sourceSessionId, { throughSeq, baselines }] of ranges) {
        let delivered: SessionFollowFrontierV1 | null = null;
        for (const facts of baselines) {
            const baseline = typeof facts === 'number'
                ? { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, transcriptSeq: cutoffsBySource.get(sourceSessionId) ?? 0 }
                : facts;
            delivered = delivered ? { transcriptSeq: Math.min(delivered.transcriptSeq, baseline.transcriptSeq),
                agentStateVersion: Math.min(delivered.agentStateVersion, baseline.agentStateVersion),
                readyEventSeq: delivered.readyEventSeq, turn: delivered.turn } : baseline;
        }
        if (delivered) {
            if (publicationCeilings.has(sourceSessionId)) {
                delivered = { ...delivered, transcriptSeq: Math.min(delivered.transcriptSeq, throughSeq) };
            }
            sources.push({ sourceSessionId, delivered, throughSeq });
        }
    }
    return { status: available ? 'available' : 'unavailable', sources };
}
/** Full own-Account census, including Session receivers; unreadable content never becomes an empty rule set. */
export async function listAccountFollowRules(input: Scope & Readonly<{ destinationSessionId?: string; sourceSessionId?: string }>): Promise<RuleResult<ListSessionFollowRulesResponseV1>> {
    return captureReadSnapshot(async tx => {
        if (input.authentication.sessionRuntimePrincipal
            || input.authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(input.authentication.apiTokenGrant)) {
            return { ok: false as const, error: 'credential_scope_denied' as const };
        }
        const joined = await tryReadJoinedAccountFollowRuleProjectionRowsInTx(tx, input);
        let rows: AccountFollowRuleProjectionRows;
        if (joined.handled) {
            if (joined.value === null) return { ok: false as const, error: 'account_inactive' as const };
            rows = joined.value;
        } else {
            const denied = await admitAccount(tx, input);
            if (denied) return { ok: false as const, error: denied };
            rows = await listAccountFollowRuleRowsInTx(tx, input);
        }
        if (rows === null) return { ok: false as const, error: 'account_inactive' as const };
        if (rows.status !== 'listed') return failure(rows);
        const rules: SessionFollowRuleV1[] = [];
        for (const row of rows.rows) {
            const ruleId = parseSessionFollowRulePhysicalKeyV1(row.physicalKey);
            if (ruleId === null) return { ok: false as const, error: 'invalid_stored_content' as const };
            if (row.envelope === null) continue;
            rules.push(projectRule(ruleId, row.envelope));
        }
        const sourceRanges = input.destinationSessionId ? await readRuleSourceRangesInTx(tx, { ...input,
            destinationSessionId: input.destinationSessionId }, rules, rows.changesFloor) : undefined;
        return { ok: true as const, value: { rules, encryptionMode: rows.mode, ...(sourceRanges ? { sourceRanges } : {}) } };
    });
}
/** Reads only the caller's row; another Account's same rule id is absent. */
export async function getAccountFollowRule(input: Scope & Readonly<{ ruleId: string }>): Promise<RuleResult<{ rule: SessionFollowRuleV1 | null }>> {
    return inReadSnapshot(async tx => {
        const denied = await admitAccount(tx, input);
        if (denied) return { ok: false, error: denied };
        const row = await readAccountFollowRuleInTx(tx, input);
        if (row.status === 'absent' || row.status === 'deleted') return { ok: true, value: { rule: null } };
        if (row.status !== 'present') return failure(row);
        return { ok: true, value: { rule: projectRule(input.ruleId, row.envelope) } };
    });
}
/** Rule authoring preserves progress. Undo restores only the acknowledged deletion's exact CAS version. */
export async function setAccountFollowRule(input: Scope & Readonly<{ ruleId: string; mutation: SetSessionFollowRuleRequestV1 }>): Promise<RuleResult<{ rule: SessionFollowRuleV1 }>> {
    const parsed = SetSessionFollowRuleRequestV1Schema.safeParse(input.mutation);
    if (!parsed.success) return { ok: false, error: 'invalid_parameters' };
    const mutation = parsed.data;
    return inTx(async (tx): Promise<RuleResult<{ rule: SessionFollowRuleV1 }>> => {
        const denied = await admitAccount(tx, input) ?? await admitReceiver(tx, input, mutation.receiver);
        if (denied) return { ok: false, error: denied };
        const current = await readAccountFollowRuleInTx(tx, input);
        if (current.status !== 'present' && current.status !== 'absent' && current.status !== 'deleted') return failure(current);
        const expectedVersion = current.status === 'absent' ? -1
            : current.status === 'deleted' ? current.revision : current.envelope.version;
        if (mutation.expectedVersion !== expectedVersion) {
            return { ok: false, error: 'version_conflict' };
        }
        if (current.status === 'present' && !equalFollowRuleReceiverV1(current.envelope.receiver, mutation.receiver)) {
            return { ok: false, error: 'invalid_parameters' };
        }
        let inception = current.status === 'present' ? current.envelope.inception : undefined;
        if (current.status !== 'present') {
            // Capture after entering the mutation's incumbent Account fence,
            // so waiting for that fence cannot turn old work into new history.
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "content");
            if (fence.status === 'account_not_found') return { ok: false, error: 'account_inactive' };
            if (fence.status === 'account_inconsistent') return { ok: false, error: 'account_inconsistent' };
            inception = { createdAt: Date.now(), accountChangeCursor: fence.account.version };
        }
        const envelope = { ...(current.status === 'present' ? current.envelope : {}), version: mutation.expectedVersion + 1,
            ...(inception ? { inception } : {}),
            receiver: mutation.receiver, content: mutation.content };
        const result = await mutateReservedAccountScopedKvRowInTx(tx, { accountId: input.accountId,
            physicalKey: buildSessionFollowRulePhysicalKeyV1(input.ruleId), expectedRevision: current.status === 'absent' ? 'absent' : current.revision,
            envelope, domain: accountFollowRuleRowDomain,
            markChanged: ({ tx: changeTx }) => markAccountFollowRulesChangedInTx(changeTx, input) });
        if (result.status === 'conflict') return { ok: false, error: 'version_conflict' };
        return result.status === 'updated' ? { ok: true, value: { rule: projectRule(input.ruleId, envelope) } } : failure(result);
    }).catch((error: unknown) => {
        if (error instanceof UserKvMutationConflictError) return { ok: false as const, error: 'version_conflict' as const };
        throw error;
    });
}
function tombstoneAccountFollowRuleRowsInTx(
    tx: Tx,
    accountId: string,
    rows: readonly Readonly<{ physicalKey: string; revision: number }>[],
) {
    let publication: Promise<AccountChangePublication> | undefined;
    return mutateReservedAccountScopedKvRowsInTx(tx, {
        accountId,
        mutations: rows.map(row => ({ physicalKey: row.physicalKey, expectedRevision: row.revision, envelope: null,
            domain: accountFollowRuleRowDomain })),
        markChanged: ({ tx: changeTx }) => publication ??= markAccountFollowRulesChangedInTx(changeTx, { accountId }),
    });
}

/** Retire a batch of receivers under the deletion caller's existing write fences. */
export async function tombstoneFollowRulesForDeletedSessionsInTx(
    tx: Tx,
    accountId: string,
    sessionIds: readonly string[],
): Promise<void> {
    const receivers = new Set(sessionIds);
    const listed = await listAccountFollowRuleRowsInTx(tx, { accountId, diagnostics: true });
    // Mode-inconsistent content remains unreadable. Erasure will still remove the Account's KV.
    if (listed.status !== 'listed') return;
    const rows = listed.rows.filter(({ physicalKey, envelope }) => envelope?.receiver.kind === 'session'
        && receivers.has(envelope.receiver.sessionId) && parseSessionFollowRulePhysicalKeyV1(physicalKey) !== null);
    if (rows.length === 0) return;
    const result = await tombstoneAccountFollowRuleRowsInTx(tx, accountId, rows);
    if (result.status === 'conflict') throw new UserKvMutationConflictError(accountId, result.physicalKey);
    if (result.status !== 'updated') throw new Error(`Follow rule receiver deletion failed: ${result.status}`);
}

/** Versioned deletion is Account-private and leaves a content-free tombstone. */
export async function removeAccountFollowRule(input: Scope & Readonly<{ ruleId: string; receiver: FollowReceiverRefV1; expectedVersion: number }>): Promise<RuleResult<{ changed: boolean; version: number }>> {
    return inTx(async (tx): Promise<RuleResult<{ changed: boolean; version: number }>> => {
        const denied = await admitAccount(tx, input);
        if (denied) return { ok: false, error: denied };
        // Share the write boundary with lifecycle deletion. A missing receiver
        // still permits manual removal of a rule retained by an older build.
        if (input.receiver.kind === 'session') await lockOwnedRuleReceiverInTx(tx, input.accountId, input.receiver.sessionId);
        const row = await readAccountFollowRuleInTx(tx, input);
        if (row.status === 'absent' || row.status === 'deleted') return { ok: false, error: 'version_conflict' };
        if (row.status !== 'present') return failure(row);
        if (row.envelope.version !== input.expectedVersion) return { ok: false, error: 'version_conflict' };
        if (!equalFollowRuleReceiverV1(row.envelope.receiver, input.receiver)) return { ok: false, error: 'invalid_parameters' };
        const result = await tombstoneAccountFollowRuleRowsInTx(tx, input.accountId, [
            { physicalKey: buildSessionFollowRulePhysicalKeyV1(input.ruleId), revision: row.revision },
        ]);
        if (result.status === 'conflict') return { ok: false, error: 'version_conflict' };
        if (result.status !== 'updated') return failure(result);
        const [updated] = result.rows;
        if (!updated) throw new Error('Follow rule tombstone did not return a revision');
        return { ok: true, value: { changed: true, version: updated.revision } };
    }).catch((error: unknown) => {
        if (error instanceof UserKvMutationConflictError) return { ok: false as const, error: 'version_conflict' as const };
        throw error;
    });
}

import { isSessionCollaborationEnabled } from '@/app/session/access/sessionAccess';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from '@/app/session/access/sessionRecipients';
import {
  getTransactionContext,
  inReadSnapshot,
  type Tx,
} from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { getSessionLifecycleAutomationPublicationAudienceInTx } from '@/app/workflows/workflowPublicationAudience';
import { hasSessionFollowSessionSource } from '@/app/session/follow/sessionFollowSourceIdentity';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import {
  acquireAccountAndSessionFencesInTx,
  hasManagedAccountAdmissionInTx,
  markPostgresTransactionAttributionAppliedInTx,
  postgresAccountLockMode,
  readPendingPostgresTransactionAttributionNameInTx,
  recordPostgresAccountAdmissionHeldInTx,
  type AccountAdmissionIntent,
} from '@/app/encryption/accountSessionOwnerMetadataFence';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readSessionProviderBrokerCustodianAccountIdsInTx } from '@/app/providers/brokerConsumerChanges';
import { readNativeCredentialPolicyPublicationAccountIdsInTx } from '@/app/teams/credentials/nativePolicyChanges';

export type SessionAccountCursorLockOptions = Readonly<{
  includeLifecyclePublications?: boolean;
  /** Cursor recipients that only need the weaker fence unless the resource census also includes them. */
  publicationOnlyAccountIds?: readonly string[];
  intent?: AccountAdmissionIntent;
  /** Prospective recipients/authority scopes supplied by the mutation owner.
   * Pure census only: the write's one census repeats this read on replay. */
  readAdditionalAccountIdsInTx?: (tx: Tx) => Promise<readonly string[]>;
  /** The caller adds no audience of its own, so this attempt's held admission of the
   * exact scope is enough; a grant committing later reaches the next write. A caller
   * writing only a Session projection can also reuse that Session's held projection
   * scope. A missing scope still runs the full census and fence. */
  reuseHeldAudience?: boolean | 'projection';
}>;

interface HeldSessionAudience {
  sessionIds: readonly string[];
  additionalAccountIds: readonly string[];
  intent: AccountAdmissionIntent;
  includeLifecyclePublications: boolean;
  readAdditionalAccountIdsInTx: SessionAccountCursorLockOptions['readAdditionalAccountIdsInTx'];
  projectionSessionIds: ReadonlySet<string>;
  accountIds: ReadonlySet<string>;
  /**
   * Present when this admission censused outgoing `SessionFollowEdge` rows for
   * `sessionIds`; tracks which requested sessions had >= 1 outgoing edge.
   */
  outgoingSourceFollowSessionIds?: ReadonlySet<string>;
}

const heldSessionAudiences = Symbol('held-session-audiences');
type SessionAudienceContext = {
  [heldSessionAudiences]?: HeldSessionAudience[];
};

const admissionStrength: Readonly<Record<AccountAdmissionIntent, number>> = {
  content: 0,
  serializing: 1,
  exclusive: 2,
};

const EMPTY_IDS: readonly string[] = Object.freeze([]);

export function resolveSessionAccountAdmissionIntent(
  options: SessionAccountCursorLockOptions | undefined,
  audience: Readonly<{ hasLifecycleAdmissionCandidates?: boolean }>,
): AccountAdmissionIntent {
  // Run admission requires exclusive Account locks. Consume the lifecycle
  // census before domain work so nested admission never needs an upgrade.
  return audience.hasLifecycleAdmissionCandidates ? 'exclusive' : options?.intent ?? 'content';
}

function normalizeSortedUniqueIds(ids: readonly string[]): readonly string[] {
  if (ids.length === 0) return EMPTY_IDS;
  if (ids.length === 1) return [ids[0]!];
  return [...new Set(ids)].sort();
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/** One census serves pre-attempt discovery and transactional currentness checks. */
export async function readSessionAccountCursorAudienceInTx(
  tx: Tx,
  sessionIds: readonly string[],
  additionalAccountIds: readonly string[],
  options?: SessionAccountCursorLockOptions,
): Promise<{ projectionSessionIds: string[]; accountIds: string[]; hasLifecycleAdmissionCandidates?: boolean }> {
  const ids = normalizeSortedUniqueIds(sessionIds);
  if (
    resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres' &&
    !options?.includeLifecyclePublications &&
    ids.length <= POSTGRES_CURSOR_AUDIENCE_SINGLE_STATEMENT_MAX_SESSIONS &&
    typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === 'function'
  ) {
    const fastAudience =
      ids.length === 0
        ? {
            projectionSessionIds: [] as readonly string[],
            accountIds: [...new Set(additionalAccountIds)].sort() as readonly string[],
          }
        : await readPostgresCursorAudienceOnTx(tx, ids, additionalAccountIds);
    if (fastAudience !== null) {
      const additionalAudience =
        (await options?.readAdditionalAccountIdsInTx?.(tx)) ?? [];
      if (additionalAudience.length === 0) {
        return {
          projectionSessionIds: [...fastAudience.projectionSessionIds],
          accountIds: [...fastAudience.accountIds],
        };
      }
      return {
        projectionSessionIds: [...fastAudience.projectionSessionIds],
        accountIds: [
          ...new Set([...fastAudience.accountIds, ...additionalAudience]),
        ].sort(),
      };
    }
  }
  const lifecycle = options?.includeLifecyclePublications
    ? await getSessionLifecycleAutomationPublicationAudienceInTx(tx, ids)
    : { sessionIds: [], accountIds: [], hasAdmissionCandidates: false };
  const sourceSessionIds = [
    ...new Set([...ids, ...lifecycle.sessionIds]),
  ].sort();
  // Every outgoing relation publishes a destination cursor. Archive/rejoin
  // also invalidates incoming Manager children, so fence both endpoints there.
  const relationEdges: {
    sourceSessionId: string | null;
    destinationSessionId: string;
  }[] = [];
  // Each id binds in three OR arms; the relation literal and Prisma offset bind too.
  for (const chunk of portableQueryChunks({
    values: sourceSessionIds,
    bindingsPerValue: 3,
    fixedBindings: 2,
  })) {
    const rows = await tx.sessionFollowEdge.findMany({
      where: {
        OR: [
          { sourceSessionId: { in: [...chunk] } },
          { sourceExecutionRunSessionId: { in: [...chunk] } },
          { relation: 'manager', destinationSessionId: { in: [...chunk] } },
        ],
      },
      select: { sourceSessionId: true, destinationSessionId: true },
    });
    relationEdges.push(...rows);
  }
  const projectionSessionIds = [
    ...new Set([
      ...sourceSessionIds,
      ...relationEdges.map((edge) => edge.destinationSessionId),
      ...relationEdges
        .filter(hasSessionFollowSessionSource)
        .map((edge) => edge.sourceSessionId),
    ]),
  ].sort();
  const recipients =
    await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
      sessionIds: projectionSessionIds,
      includeUnpublishedGrants: true,
      includeInactiveAccounts: true,
    });
  const additionalAudience =
    (await options?.readAdditionalAccountIdsInTx?.(tx)) ?? [];
  // Enclosing archive/erasure owners admit before the nested terminal writer.
  // Broker custody therefore belongs in this shared lifecycle census too.
  const brokerCustodians = options?.includeLifecyclePublications
    ? await readSessionProviderBrokerCustodianAccountIdsInTx(tx, ids)
    : [];
  const nativeControllers = options?.includeLifecyclePublications
    ? await readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { sessionIds: ids }) : [];
  const accountIds = [
    ...new Set(
      [...recipients.values()]
        .flat()
        .concat([...additionalAccountIds], lifecycle.accountIds, [
          ...additionalAudience, ...brokerCustodians, ...nativeControllers,
        ]),
    ),
  ].sort();
  return { projectionSessionIds, accountIds, hasLifecycleAdmissionCandidates: lifecycle.hasAdmissionCandidates };
}

type PostgresCursorAudienceGrant = Readonly<{
  principalKind: string;
  accountId: string | null;
}>;

type PostgresCursorAudienceRow = Readonly<{
  sessionId: string;
  ownerAccountId: string | null;
  grants: readonly PostgresCursorAudienceGrant[] | null;
}>;

const POSTGRES_CURSOR_AUDIENCE_SINGLE_STATEMENT_MAX_SESSIONS = 500;

/**
 * Single-statement PostgreSQL CTE audience discovery: collapses
 * SessionFollowEdge + Session + SessionShare into one SQL round-trip.
 * Returns null whenever any collective (team/group) grant is present so the
 * caller falls back to the full membership horizon census.
 */
async function readPostgresCursorAudienceOnTx(
  tx: Tx,
  seedSessionIds: readonly string[],
  additionalAccountIds: readonly string[],
): Promise<Readonly<{
  projectionSessionIds: readonly string[];
  accountIds: readonly string[];
}> | null> {
  if (typeof tx.$queryRawUnsafe !== 'function') return null;
  const collaborationEnabled = isSessionCollaborationEnabled();
  const rows = await tx.$queryRawUnsafe<PostgresCursorAudienceRow[]>(
    `WITH seed_ids AS (
       SELECT unnest($1::text[]) AS id
     ),
     edges AS (
       SELECT "sourceSessionId", "destinationSessionId"
       FROM "SessionFollowEdge"
       WHERE "sourceSessionId" = ANY($1::text[])
          OR "sourceExecutionRunSessionId" = ANY($1::text[])
          OR ("relation" = 'manager' AND "destinationSessionId" = ANY($1::text[]))
     ),
     proj_ids AS (
       SELECT id FROM seed_ids
       UNION
       SELECT "destinationSessionId" AS id FROM edges
       UNION
       SELECT "sourceSessionId" AS id FROM edges WHERE "sourceSessionId" IS NOT NULL
     )
     SELECT
       p.id AS "sessionId",
       s."accountId" AS "ownerAccountId",
       CASE WHEN s."id" IS NULL THEN '[]'::jsonb ELSE COALESCE(
         (SELECT jsonb_agg(jsonb_build_object(
           'principalKind', g."principalKind",
           'accountId', g."sharedWithUserId"
         ))
          FROM "SessionShare" g
          LEFT JOIN "Team" t ON t."id" = g."teamId"
          LEFT JOIN "TeamGroup" tg ON tg."id" = g."teamGroupId"
          LEFT JOIN "Team" tgt ON tgt."id" = tg."teamId"
          WHERE g."sessionId" = p.id
            AND (
              g."principalKind" = 'account'
              OR ($2::boolean AND g."principalKind" = 'team' AND t."archivedAt" IS NULL)
              OR ($2::boolean AND g."principalKind" = 'group' AND tg."archivedAt" IS NULL AND tgt."archivedAt" IS NULL)
            )
         ),
         '[]'::jsonb
       ) END AS "grants"
     FROM proj_ids p
     LEFT JOIN "Session" s ON s."id" = p.id`,
    seedSessionIds,
    collaborationEnabled,
  );
  if (!Array.isArray(rows) || (rows.length > 0 && typeof rows[0]?.sessionId !== 'string')) return null;
  const projectionSessionIds = new Set<string>(seedSessionIds);
  const accountIds = new Set<string>(additionalAccountIds);
  for (const row of rows) {
    projectionSessionIds.add(row.sessionId);
    if (typeof row.ownerAccountId === 'string' && row.ownerAccountId.length > 0) {
      accountIds.add(row.ownerAccountId);
    }
    const grants = Array.isArray(row.grants) ? row.grants : [];
    for (const grant of grants) {
      if (grant.principalKind === 'team' || grant.principalKind === 'group') {
        return null;
      }
      if (grant.principalKind === 'account' && typeof grant.accountId === 'string' && grant.accountId.length > 0) {
        accountIds.add(grant.accountId);
      }
    }
  }
  return {
    projectionSessionIds: [...projectionSessionIds].sort(),
    accountIds: [...accountIds].sort(),
  };
}

/**
 * Single-statement MVCC audience discovery for PostgreSQL pre-transaction lock
 * preparation: collapses SessionFollowEdge + Session + SessionShare into one
 * atomic pooled read without opening an interactive REPEATABLE READ transaction.
 */
async function readSingleStatementPostgresCursorAudience(
  seedSessionIds: readonly string[],
  additionalAccountIds: readonly string[],
): Promise<Readonly<{
  projectionSessionIds: readonly string[];
  accountIds: readonly string[];
}> | null> {
  return inReadSnapshot(
    (tx) => readPostgresCursorAudienceOnTx(tx, seedSessionIds, additionalAccountIds),
    { singleStatementRead: true },
  );
}

/** Discover outside the mutation snapshot; each attempt locks that one census. */
export async function prepareSessionAccountCursorLocks(
  sessionIds: readonly string[],
  additionalAccountIds: readonly string[] = [],
  options?: SessionAccountCursorLockOptions,
): Promise<(tx: Tx) => Promise<void>> {
  const dialect = resolveDbSqlDialect(
    getDbProviderFromEnv(process.env, 'postgres'),
  );
  if (dialect === 'sqlite')
    return async () => {};
  const ids = normalizeSortedUniqueIds(sessionIds);
  let fastAudience: Readonly<{
    projectionSessionIds: readonly string[];
    accountIds: readonly string[];
  }> | null = null;
  if (
    dialect === 'postgres' &&
    !options?.includeLifecyclePublications &&
    !options?.readAdditionalAccountIdsInTx &&
    ids.length <= POSTGRES_CURSOR_AUDIENCE_SINGLE_STATEMENT_MAX_SESSIONS
  ) {
    fastAudience =
      ids.length === 0
        ? {
            projectionSessionIds: [],
            accountIds: [...new Set(additionalAccountIds)].sort(),
          }
        : await readSingleStatementPostgresCursorAudience(
            ids,
            additionalAccountIds,
          );
  }
  const audience =
    fastAudience ??
    (await inReadSnapshot((tx) =>
      readSessionAccountCursorAudienceInTx(
        tx,
        sessionIds,
        additionalAccountIds,
        options,
      ),
    ));
  return async (tx) => {
    await fenceSessionAccountCursorAudienceInTx(
      tx,
      audience,
      sessionIds,
      additionalAccountIds,
      options,
    );
  };
}

/**
 * Whether `acquireSessionAccountCursorLocksInTx` leaves the attempt holding its Sessions'
 * row locks (PostgreSQL `FOR NO KEY UPDATE`, MySQL `FOR UPDATE`). SQLite has one database
 * writer rather than independently lockable rows, so it holds none.
 */
export function sessionAccountCursorLocksHoldSessionRows(): boolean {
  return getDbProviderFromEnv(process.env, 'postgres') !== 'sqlite';
}

/**
 * Admit the complete Account audience before locking the Session resources.
 * PostgreSQL ordinary admission is compatible with unrelated cursor writers;
 * exclusive admission is selected at entry by transition/lifecycle owners.
 * Account cursor locks are acquired only by terminal publication. MySQL retains
 * exclusive entry admission, and SQLite retains its single-writer lifecycle.
 */
type PostgresCombinedCursorAudienceAndFenceRow = Readonly<{
  hasCollective: boolean;
  hasOutgoingSourceFollowEdges: boolean;
  outgoingSourceFollowSessionIds: readonly string[];
  projectionSessionIds: readonly string[];
  accountIds: readonly string[];
  presentAccountIds: readonly string[];
  lockedSessionCount: number;
  directGrantCount?: number;
  targetSessionExists?: boolean;
  foldedMutationContext?: PostgresFoldedSessionMutationContextRow | string | null;
}>;

/**
 * Post-lock EPQ-refreshed Session + owner Account + optional Follow candidates
 * returned directly by the entry admission CTE when no collective or direct
 * grants exist and the actor owns the Session.
 */
export type PostgresFoldedSessionMutationContextRow = Readonly<{
  id: string;
  primaryTeamId: string | null;
  metadataLayoutVersion: number | string;
  accountId: string;
  seq: number | string;
  currentStorageState: string;
  acceptedThroughServerSeq: number | string | null;
  materializationPublicationId: string | null;
  materializedThroughSourceAt: bigint | number | string | null;
  publishedThroughServerSeq: number | string | null;
  tag: string;
  encryptionMode: string;
  agentStateVersion: number | string;
  latestTurnStatusObservedAt: bigint | number | string | null;
  meaningfulActivityAt: Date | string | null;
  projectKey: string | null;
  runtimeMachineTarget: unknown;
  launchProfileDigest: string | null;
  runtimeActivityScheduledWake: unknown;
  latestReadyEventSeq: number | string | null;
  latestTurnId: string | null;
  pendingCount: number | string;
  pendingBlockedCount: number | string;
  pendingPermissionRequestCount: number | string;
  pendingUserActionRequestCount: number | string;
  latestTurnStatus: string | null;
  lastRuntimeIssue: string | null;
  active: boolean;
  archivedAt: Date | string | null;
  accountStatus: string;
  ownerAccountId: string;
  ownerAccountName: string | null;
  ownerAccountFirstName: string | null;
  ownerAccountLastName: string | null;
  ownerAccountUsername: string | null;
  ownerAccountAvatar: unknown;
  followCandidates: readonly Readonly<{
    accountId: string;
    following: boolean;
    followPolicy: string | null;
    notifyOnce: string | null;
    hasPersistentFollow: boolean;
  }>[] | string | null;
}>;

/**
 * Reports whether this transaction already censused `sessionId` via
 * `acquireSessionAccountCursorLocksInTx` and observed any outgoing
 * `SessionFollowEdge` where `sourceSessionId = sessionId`.
 * Returns `undefined` when this transaction has not censused `sessionId`
 * (for example on SQLite or before entry admission).
 */
export function hasHeldSessionFollowSourceDestinationsInTx(
  tx: Tx,
  sessionId: string,
): boolean | undefined {
  const context = getTransactionContext(tx, { optional: true }) as SessionAudienceContext | undefined;
  const scopes = context?.[heldSessionAudiences];
  if (!scopes || scopes.length === 0) return undefined;
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const scope = scopes[i]!;
    if (scope.outgoingSourceFollowSessionIds !== undefined && scope.sessionIds.includes(sessionId)) {
      return scope.outgoingSourceFollowSessionIds.has(sessionId);
    }
  }
  return undefined;
}

type PostgresFoldedMutationContextOptions = Readonly<{
  actorUserId: string;
  includeFollowCandidates: boolean;
}>;

type PostgresCombinedFenceExecutionResult = Readonly<{
  accountIds: readonly string[];
  targetSessionExists?: boolean;
  foldedMutationContext?: PostgresFoldedSessionMutationContextRow | null;
}>;

/**
 * Single-statement PostgreSQL entry admission CTE: collapses
 * SessionFollowEdge + Session + SessionShare audience discovery,
 * local `application_name` attribution, and ordered Account + Session row locks
 * into one wire round-trip. When `mutationContext` is requested for a single
 * Session with 0 grants owned by `actorUserId`, also returns the post-lock
 * EPQ-refreshed Session/Account/Follow context in the same round-trip.
 * Acquires 0 locks and returns `null` when any collective (team/group) grant
 * is present so the caller falls back to the full membership horizon census.
 */
const postgresCombinedFenceSqlCache = new Map<string, string>();

/**
 * Builds and caches the static PostgreSQL entry-admission CTE SQL.
 * When `hasApplicationName` is false (the hot path without custom attribution),
 * omits the `tx_attr` materialized CTE and its InitPlan guards completely, and
 * splits `SessionFollowEdge` OR arms into index-servable `UNION ALL` branches.
 */
export function getPostgresSessionCursorAudienceAndFencesSql(
  mode: string,
  foldSingleSessionContext: boolean,
  hasApplicationName: boolean,
): string {
  const cacheKey = `${mode}:${foldSingleSessionContext ? 1 : 0}:${hasApplicationName ? 1 : 0}`;
  const cached = postgresCombinedFenceSqlCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const appParam = foldSingleSessionContext ? '$6' : '$4';
  const txAttrCte = hasApplicationName
    ? `tx_attr AS MATERIALIZED (
         SELECT set_config('application_name', ${appParam}::text, true) AS app_name
       ),
       `
    : '';
  const txAttrGuard = hasApplicationName
    ? `
           AND (SELECT app_name FROM tx_attr) IS NOT NULL`
    : '';

  const sharedPrefix = `WITH ${txAttrCte}seed_ids AS (
         SELECT unnest($1::text[]) AS id
       ),
       edges AS MATERIALIZED (
         SELECT "sourceSessionId", "destinationSessionId"
         FROM "SessionFollowEdge"
         WHERE "sourceSessionId" = ANY($1::text[])
         UNION ALL
         SELECT "sourceSessionId", "destinationSessionId"
         FROM "SessionFollowEdge"
         WHERE "sourceExecutionRunSessionId" = ANY($1::text[])
         UNION ALL
         SELECT "sourceSessionId", "destinationSessionId"
         FROM "SessionFollowEdge"
         WHERE "relation" = 'manager' AND "destinationSessionId" = ANY($1::text[])
       ),
       proj_ids AS MATERIALIZED (
         SELECT id FROM seed_ids
         UNION
         SELECT "destinationSessionId" AS id FROM edges
         UNION
         SELECT "sourceSessionId" AS id FROM edges WHERE "sourceSessionId" IS NOT NULL
       ),
       session_owners AS MATERIALIZED (
         SELECT p.id AS session_id, s."accountId" AS owner_account_id
         FROM proj_ids p
         INNER JOIN "Session" s ON s."id" = p.id
       ),
       active_grants AS MATERIALIZED (
         SELECT g."principalKind" AS principal_kind, g."sharedWithUserId" AS grant_account_id
         FROM session_owners so
         INNER JOIN "SessionShare" g ON g."sessionId" = so.session_id
         LEFT JOIN "Team" t ON g."principalKind" = 'team' AND t."id" = g."teamId"
         LEFT JOIN "TeamGroup" tg ON g."principalKind" = 'group' AND tg."id" = g."teamGroupId"
         LEFT JOIN "Team" tgt ON g."principalKind" = 'group' AND tgt."id" = tg."teamId"
         WHERE g."principalKind" = 'account'
            OR ($3::boolean AND g."principalKind" = 'team' AND t."id" IS NOT NULL AND t."archivedAt" IS NULL)
            OR ($3::boolean AND g."principalKind" = 'group' AND tg."id" IS NOT NULL AND tg."archivedAt" IS NULL AND tgt."id" IS NOT NULL AND tgt."archivedAt" IS NULL)
       ),
       has_collective AS MATERIALIZED (
         SELECT EXISTS (
           SELECT 1 FROM active_grants WHERE principal_kind IN ('team', 'group')
         ) AS flag
       ),`;

  const sql = foldSingleSessionContext
    ? `${sharedPrefix}
       direct_grant_count AS MATERIALIZED (
         SELECT COUNT(*)::int AS cnt FROM active_grants WHERE principal_kind = 'account'
       ),
       target_accounts AS MATERIALIZED (
         SELECT DISTINCT id
         FROM (
           SELECT unnest($2::text[]) AS id
           UNION ALL
           SELECT owner_account_id AS id FROM session_owners WHERE owner_account_id IS NOT NULL AND owner_account_id <> ''
           UNION ALL
           SELECT grant_account_id AS id FROM active_grants WHERE principal_kind = 'account' AND grant_account_id IS NOT NULL AND grant_account_id <> ''
         ) raw_accounts
         WHERE NOT (SELECT flag FROM has_collective)
       ),
       locked_accounts AS MATERIALIZED (
         SELECT
           "id",
           CAST("status" AS TEXT) AS "status",
           "name",
           "firstName",
           "lastName",
           "username",
           "avatar"
         FROM "Account"
         WHERE "id" = ANY(ARRAY(SELECT id FROM target_accounts))${txAttrGuard}
         ORDER BY "id"
         FOR ${mode}
       ),
       locked_sessions AS MATERIALIZED (
         SELECT
           "id",
           "primaryTeamId",
           "metadataLayoutVersion",
           "accountId",
           "seq",
           "currentStorageState",
           "acceptedThroughServerSeq",
           "materializationPublicationId",
           "materializedThroughSourceAt",
           "publishedThroughServerSeq",
           "tag",
           "encryptionMode",
           "agentStateVersion",
           "latestTurnStatusObservedAt",
           "meaningfulActivityAt",
           "projectKey",
           "runtimeMachineTarget",
           "launchProfileDigest",
           "runtimeActivityScheduledWake",
           "latestReadyEventSeq",
           "latestTurnId",
           "pendingCount",
           "pendingBlockedCount",
           "pendingPermissionRequestCount",
           "pendingUserActionRequestCount",
           "latestTurnStatus",
           "lastRuntimeIssue",
           "active",
           "archivedAt"
         FROM "Session"
         WHERE "id" = ANY(ARRAY(SELECT id FROM proj_ids))
           AND NOT (SELECT flag FROM has_collective)
           AND (SELECT COUNT(*) FROM locked_accounts) >= 0${txAttrGuard}
         ORDER BY "id"
         FOR NO KEY UPDATE
       ),
       target_ctx AS (
         SELECT
           jsonb_build_object(
             'id', ls."id",
             'primaryTeamId', ls."primaryTeamId",
             'metadataLayoutVersion', ls."metadataLayoutVersion",
             'accountId', ls."accountId",
             'seq', ls."seq",
             'currentStorageState', ls."currentStorageState",
             'acceptedThroughServerSeq', ls."acceptedThroughServerSeq",
             'materializationPublicationId', ls."materializationPublicationId",
             'materializedThroughSourceAt', ls."materializedThroughSourceAt"::text,
             'publishedThroughServerSeq', ls."publishedThroughServerSeq",
             'tag', ls."tag",
             'encryptionMode', ls."encryptionMode",
             'agentStateVersion', ls."agentStateVersion",
             'latestTurnStatusObservedAt', ls."latestTurnStatusObservedAt"::text,
             'meaningfulActivityAt', to_char(ls."meaningfulActivityAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'projectKey', ls."projectKey",
             'runtimeMachineTarget', ls."runtimeMachineTarget",
             'launchProfileDigest', ls."launchProfileDigest",
             'runtimeActivityScheduledWake', ls."runtimeActivityScheduledWake",
             'latestReadyEventSeq', ls."latestReadyEventSeq",
             'latestTurnId', ls."latestTurnId",
             'pendingCount', ls."pendingCount",
             'pendingBlockedCount', ls."pendingBlockedCount",
             'pendingPermissionRequestCount', ls."pendingPermissionRequestCount",
             'pendingUserActionRequestCount', ls."pendingUserActionRequestCount",
             'latestTurnStatus', ls."latestTurnStatus",
             'lastRuntimeIssue', ls."lastRuntimeIssue",
             'active', ls."active",
             'archivedAt', to_char(ls."archivedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'accountStatus', la."status",
             'ownerAccountId', la."id",
             'ownerAccountName', la."name",
             'ownerAccountFirstName', la."firstName",
             'ownerAccountLastName', la."lastName",
             'ownerAccountUsername', la."username",
             'ownerAccountAvatar', la."avatar",
             'followCandidates', CASE WHEN $5::boolean THEN COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'accountId', f."accountId",
                 'following', f."following",
                 'followPolicy', f."followPolicy",
                 'notifyOnce', f."notifyOnce",
                 'hasPersistentFollow', f."hasPersistentFollow"
               ))
               FROM "AccountSessionFollow" f
               WHERE f."sessionId" = ls."id"
                 AND ((f."following" = true AND f."hasPersistentFollow" = true)
                   OR f."notifyOnce" IS NOT NULL
                   OR f."accountId" = ls."accountId")
             ), '[]'::jsonb) ELSE NULL END
           ) AS ctx
         FROM locked_sessions ls
         INNER JOIN locked_accounts la ON la."id" = ls."accountId"
         WHERE ls."id" = ($1::text[])[1]
           AND ls."accountId" = $4::text
           AND (SELECT cnt FROM direct_grant_count) = 0
       )
       SELECT
         (SELECT flag FROM has_collective) AS "hasCollective",
         EXISTS (SELECT 1 FROM edges WHERE "sourceSessionId" = ANY($1::text[])) AS "hasOutgoingSourceFollowEdges",
         COALESCE((SELECT array_agg(DISTINCT "sourceSessionId" ORDER BY "sourceSessionId") FROM edges WHERE "sourceSessionId" = ANY($1::text[])), ARRAY[]::text[]) AS "outgoingSourceFollowSessionIds",
         COALESCE((SELECT array_agg(id ORDER BY id) FROM proj_ids), ARRAY[]::text[]) AS "projectionSessionIds",
         COALESCE((SELECT array_agg(id ORDER BY id) FROM target_accounts), ARRAY[]::text[]) AS "accountIds",
         COALESCE((SELECT array_agg("id" ORDER BY "id") FROM locked_accounts), ARRAY[]::text[]) AS "presentAccountIds",
         (SELECT COUNT(*)::int FROM locked_sessions) AS "lockedSessionCount",
         (SELECT cnt FROM direct_grant_count) AS "directGrantCount",
         EXISTS (SELECT 1 FROM locked_sessions WHERE "id" = ($1::text[])[1]) AS "targetSessionExists",
         (SELECT ctx FROM target_ctx LIMIT 1) AS "foldedMutationContext"`
    : `${sharedPrefix}
       target_accounts AS MATERIALIZED (
         SELECT DISTINCT id
         FROM (
           SELECT unnest($2::text[]) AS id
           UNION ALL
           SELECT owner_account_id AS id FROM session_owners WHERE owner_account_id IS NOT NULL AND owner_account_id <> ''
           UNION ALL
           SELECT grant_account_id AS id FROM active_grants WHERE principal_kind = 'account' AND grant_account_id IS NOT NULL AND grant_account_id <> ''
         ) raw_accounts
         WHERE NOT (SELECT flag FROM has_collective)
       ),
       locked_accounts AS MATERIALIZED (
         SELECT "id"
         FROM "Account"
         WHERE "id" = ANY(ARRAY(SELECT id FROM target_accounts))${txAttrGuard}
         ORDER BY "id"
         FOR ${mode}
       ),
       locked_sessions AS MATERIALIZED (
         SELECT "id"
         FROM "Session"
         WHERE "id" = ANY(ARRAY(SELECT id FROM proj_ids))
           AND NOT (SELECT flag FROM has_collective)
           AND (SELECT COUNT(*) FROM locked_accounts) >= 0${txAttrGuard}
         ORDER BY "id"
         FOR NO KEY UPDATE
       )
       SELECT
         (SELECT flag FROM has_collective) AS "hasCollective",
         EXISTS (SELECT 1 FROM edges WHERE "sourceSessionId" = ANY($1::text[])) AS "hasOutgoingSourceFollowEdges",
         COALESCE((SELECT array_agg(DISTINCT "sourceSessionId" ORDER BY "sourceSessionId") FROM edges WHERE "sourceSessionId" = ANY($1::text[])), ARRAY[]::text[]) AS "outgoingSourceFollowSessionIds",
         COALESCE((SELECT array_agg(id ORDER BY id) FROM proj_ids), ARRAY[]::text[]) AS "projectionSessionIds",
         COALESCE((SELECT array_agg(id ORDER BY id) FROM target_accounts), ARRAY[]::text[]) AS "accountIds",
         COALESCE((SELECT array_agg("id" ORDER BY "id") FROM locked_accounts), ARRAY[]::text[]) AS "presentAccountIds",
         (SELECT COUNT(*)::int FROM locked_sessions) AS "lockedSessionCount"`;

  postgresCombinedFenceSqlCache.set(cacheKey, sql);
  return sql;
}

async function tryAcquirePostgresSessionCursorAudienceAndFencesInTx(
  tx: Tx,
  requestedSessionIds: readonly string[],
  requestedAccountIds: readonly string[],
  options?: SessionAccountCursorLockOptions,
  mutationContext?: PostgresFoldedMutationContextOptions,
): Promise<PostgresCombinedFenceExecutionResult | null> {
  if (
    resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) !== 'postgres' ||
    options?.includeLifecyclePublications === true ||
    options?.publicationOnlyAccountIds?.length ||
    options?.readAdditionalAccountIdsInTx !== undefined ||
    requestedSessionIds.length === 0 ||
    requestedSessionIds.length > POSTGRES_CURSOR_AUDIENCE_SINGLE_STATEMENT_MAX_SESSIONS ||
    typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== 'function'
  ) {
    return null;
  }
  const context = getTransactionContext(tx, { optional: true }) as
    | (ReturnType<typeof getTransactionContext> & SessionAudienceContext)
    | undefined;
  if (!context || context.readOnly || hasManagedAccountAdmissionInTx(tx)) {
    return null;
  }
  if ((context[heldSessionAudiences]?.length ?? 0) > 0) {
    return null;
  }

  const intent = options?.intent ?? 'content';
  const mode = postgresAccountLockMode(intent);
  const collaborationEnabled = isSessionCollaborationEnabled();
  const applicationName = readPendingPostgresTransactionAttributionNameInTx(tx);
  const hasAppName = applicationName !== null;
  const foldSingleSessionContext = mutationContext !== undefined && requestedSessionIds.length === 1;
  const sql = getPostgresSessionCursorAudienceAndFencesSql(mode, foldSingleSessionContext, hasAppName);
  const rows = foldSingleSessionContext
    ? hasAppName
      ? await tx.$queryRawUnsafe<PostgresCombinedCursorAudienceAndFenceRow[]>(
          sql,
          requestedSessionIds,
          requestedAccountIds,
          collaborationEnabled,
          mutationContext.actorUserId,
          mutationContext.includeFollowCandidates,
          applicationName,
        )
      : await tx.$queryRawUnsafe<PostgresCombinedCursorAudienceAndFenceRow[]>(
          sql,
          requestedSessionIds,
          requestedAccountIds,
          collaborationEnabled,
          mutationContext.actorUserId,
          mutationContext.includeFollowCandidates,
        )
    : hasAppName
      ? await tx.$queryRawUnsafe<PostgresCombinedCursorAudienceAndFenceRow[]>(
          sql,
          requestedSessionIds,
          requestedAccountIds,
          collaborationEnabled,
          applicationName,
        )
      : await tx.$queryRawUnsafe<PostgresCombinedCursorAudienceAndFenceRow[]>(
          sql,
          requestedSessionIds,
          requestedAccountIds,
          collaborationEnabled,
        );
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (
    !row ||
    typeof row.hasCollective !== 'boolean' ||
    !Array.isArray(row.projectionSessionIds) ||
    !Array.isArray(row.accountIds) ||
    !Array.isArray(row.presentAccountIds)
  ) {
    return null;
  }
  if (applicationName !== null) {
    markPostgresTransactionAttributionAppliedInTx(tx);
  }
  if (row.hasCollective) {
    return null;
  }

  const projectionSessionIds = [...row.projectionSessionIds];
  const accountIds = [...row.accountIds];
  const presentAccountIds = [...row.presentAccountIds];
  if (accountIds.length > 0) {
    recordPostgresAccountAdmissionHeldInTx(tx, {
      accountIds,
      presentAccountIds,
      intent,
    });
    // Register admitted Accounts with markAccountChanged's publication phase (0 SQLs).
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, {
      includeSingleAccount: true,
      intent,
    });
  }
  const outgoingSourceFollowSessionIds = Array.isArray(row.outgoingSourceFollowSessionIds)
    ? new Set(row.outgoingSourceFollowSessionIds)
    : undefined;
  (context[heldSessionAudiences] ??= []).push({
    sessionIds: requestedSessionIds,
    additionalAccountIds: requestedAccountIds,
    intent,
    includeLifecyclePublications: false,
    readAdditionalAccountIdsInTx: undefined,
    projectionSessionIds: new Set(projectionSessionIds),
    accountIds: new Set(accountIds),
    ...(outgoingSourceFollowSessionIds !== undefined ? { outgoingSourceFollowSessionIds } : {}),
  });
  let foldedMutationContext: PostgresFoldedSessionMutationContextRow | null = null;
  if (foldSingleSessionContext && row.foldedMutationContext != null) {
    const parsed = typeof row.foldedMutationContext === 'string'
      ? (JSON.parse(row.foldedMutationContext) as PostgresFoldedSessionMutationContextRow)
      : row.foldedMutationContext;
    if (parsed && typeof parsed.accountStatus === 'string') {
      foldedMutationContext = parsed;
    }
  }
  return {
    accountIds,
    ...(foldSingleSessionContext && typeof row.targetSessionExists === 'boolean'
      ? { targetSessionExists: row.targetSessionExists }
      : {}),
    ...(foldSingleSessionContext ? { foldedMutationContext } : {}),
  };
}

/**
 * Acquires the Session cursor locks and, on PostgreSQL when no prior audience
 * is held and no grants exist on the Session owned by `actorUserId`, returns
 * the post-lock EPQ-refreshed mutation context row in the same SQL round-trip.
 * Any other case (collective/direct grants, non-owner actor, re-entry, non-PG)
 * acquires locks identically and returns `null` so the caller reads context normally.
 */
export async function acquireSessionAccountCursorLocksWithMutationContextInTx(
  tx: Tx,
  params: Readonly<{
    sessionId: string;
    actorUserId: string;
    includeFollowCandidates?: boolean;
  }>,
): Promise<Readonly<{
  foldedRow: PostgresFoldedSessionMutationContextRow | null;
  sessionNotFound?: true;
}> | null> {
  if (!sessionAccountCursorLocksHoldSessionRows()) return null;
  const scopes = (
    getTransactionContext(tx, { optional: true }) as SessionAudienceContext | undefined
  )?.[heldSessionAudiences];
  if (scopes !== undefined) {
    for (let i = 0; i < scopes.length; i += 1) {
      const scope = scopes[i]!;
      if (
        scope.sessionIds.length === 1 &&
        scope.sessionIds[0] === params.sessionId &&
        admissionStrength[scope.intent] >= admissionStrength.content
      ) {
        return null;
      }
    }
  }
  const requestedSessionIds = [params.sessionId];
  const combined = await tryAcquirePostgresSessionCursorAudienceAndFencesInTx(
    tx,
    requestedSessionIds,
    EMPTY_IDS,
    { reuseHeldAudience: true },
    {
      actorUserId: params.actorUserId,
      includeFollowCandidates: params.includeFollowCandidates === true,
    },
  );
  if (combined !== null) {
    if (combined.targetSessionExists === false) {
      return { foldedRow: null, sessionNotFound: true };
    }
    if (combined.foldedMutationContext) {
      return { foldedRow: combined.foldedMutationContext };
    }
    // Locks were already acquired and recorded in `heldSessionAudiences`;
    // caller only needs to run `readSessionMutationContextInTx` (skipping lock re-entry).
    return { foldedRow: null };
  }
  await acquireSessionAccountCursorLocksInTx(tx, requestedSessionIds, [], { reuseHeldAudience: true });
  return { foldedRow: null };
}

export async function acquireSessionAccountCursorLocksInTx(
  tx: Tx,
  sessionIds: readonly string[],
  additionalAccountIds: readonly string[] = [],
  options?: SessionAccountCursorLockOptions,
): Promise<readonly string[]> {
  if (!sessionAccountCursorLocksHoldSessionRows()) return [];
  if (
    options?.reuseHeldAudience &&
    sessionIds.length === 1 &&
    additionalAccountIds.length === 0 &&
    !options.publicationOnlyAccountIds?.length &&
    options.includeLifecyclePublications !== true &&
    options.readAdditionalAccountIdsInTx === undefined
  ) {
    const singleSessionId = sessionIds[0]!;
    const minStrength = admissionStrength[options.intent ?? 'content'];
    const scopes = (
      getTransactionContext(tx, { optional: true }) as SessionAudienceContext | undefined
    )?.[heldSessionAudiences];
    if (scopes !== undefined) {
      for (let i = 0; i < scopes.length; i += 1) {
        const scope = scopes[i]!;
        const coversSession = options.reuseHeldAudience === 'projection'
          ? scope.projectionSessionIds.has(singleSessionId)
          : scope.sessionIds.length === 1 && scope.sessionIds[0] === singleSessionId;
        if (coversSession && admissionStrength[scope.intent] >= minStrength) {
          return [...scope.accountIds];
        }
      }
    }
  }
  const requestedSessionIds = normalizeSortedUniqueIds(sessionIds);
  const requestedAccountIds = normalizeSortedUniqueIds(additionalAccountIds);
  const requestedIntent = options?.intent ?? 'content';
  const matchHeldScopes = (context: SessionAudienceContext | undefined, intent = requestedIntent) =>
    options?.publicationOnlyAccountIds?.length ? undefined : context?.[heldSessionAudiences]?.filter(
      (scope) =>
        sameIds(scope.sessionIds, requestedSessionIds) &&
        requestedAccountIds.every((id) => scope.accountIds.has(id)) &&
        admissionStrength[scope.intent] >= admissionStrength[intent] &&
        (options?.includeLifecyclePublications !== true ||
          scope.includeLifecyclePublications) &&
        (options?.readAdditionalAccountIdsInTx === undefined ||
          scope.readAdditionalAccountIdsInTx ===
            options.readAdditionalAccountIdsInTx),
    );
  if (options?.reuseHeldAudience) {
    const reusable = matchHeldScopes(
      getTransactionContext(tx, { optional: true }) as SessionAudienceContext | undefined,
    )?.[0];
    if (reusable) return [...reusable.accountIds];
  }
  const combinedFast = await tryAcquirePostgresSessionCursorAudienceAndFencesInTx(
    tx,
    requestedSessionIds,
    requestedAccountIds,
    options,
  );
  if (combinedFast !== null) {
    return combinedFast.accountIds;
  }
  const audience = await readSessionAccountCursorAudienceInTx(
    tx,
    sessionIds,
    additionalAccountIds,
    options,
  );
  const held = matchHeldScopes(
    getTransactionContext(tx) as SessionAudienceContext,
    resolveSessionAccountAdmissionIntent(options, audience),
  )?.find(
    (scope) =>
      audience.accountIds.every((id) => scope.accountIds.has(id)) &&
      audience.projectionSessionIds.every((id) =>
        scope.projectionSessionIds.has(id),
      ),
  );
  if (held) {
    // Reentry rereads currentness, but a completed same-attempt admission
    // already holds the resources and owns their terminal validation.
    return audience.accountIds;
  }
  // A changed scope still goes through canonical admission. In particular,
  // the transaction may itself add a Follow resource for an already-admitted
  // Account; replaying that write would never make its new resource preexist.
  return fenceSessionAccountCursorAudienceInTx(
    tx,
    audience,
    sessionIds,
    additionalAccountIds,
    options,
  );
}

/**
 * Lock one captured audience, Accounts before Sessions. A grant that commits after
 * the census is not re-read here: this write's change row may miss the newcomer, who
 * learns of it from their next change or open, and content stays authorized at each
 * read (owner, 2026-10-31). A fan-out that does discover a new Account replays
 * through the Account admission owner, which never extends its sorted lock set.
 */
export async function fenceSessionAccountCursorAudienceInTx(
  tx: Tx,
  {
    projectionSessionIds,
    accountIds: resourceAccountIds,
    hasLifecycleAdmissionCandidates,
  }: Readonly<{
    projectionSessionIds: readonly string[];
    accountIds: readonly string[];
    hasLifecycleAdmissionCandidates?: boolean;
  }>,
  sessionIds: readonly string[],
  additionalAccountIds: readonly string[],
  options?: SessionAccountCursorLockOptions,
): Promise<readonly string[]> {
  const resourceAccounts = new Set(resourceAccountIds);
  const serializingAccountIds = new Set(options?.publicationOnlyAccountIds?.filter(id => !resourceAccounts.has(id)));
  const accountIds = serializingAccountIds.size
    ? [...resourceAccountIds, ...serializingAccountIds].sort()
    : resourceAccountIds;
  if (projectionSessionIds.length === 0 && accountIds.length === 0) return [];
  const dialect = resolveDbSqlDialect(
    getDbProviderFromEnv(process.env, 'postgres'),
  );
  const intent = resolveSessionAccountAdmissionIntent(options, { hasLifecycleAdmissionCandidates });
  if (
    dialect === 'postgres' &&
    !options?.includeLifecyclePublications &&
    serializingAccountIds.size === 0 &&
    projectionSessionIds.length > 0 &&
    accountIds.length > 0
  ) {
    await acquireAccountAndSessionFencesInTx(tx, {
      accountIds,
      sessionIds: projectionSessionIds,
      intent,
    });
    // Register the admitted Account audience with markAccountChanged's
    // publication phase; present Accounts are already held so this issues 0 SQLs.
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, {
      includeSingleAccount: true,
      intent,
    });
  } else {
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, {
      includeSingleAccount: true,
      intent,
      serializingAccountIds,
    });
    // Direct captured-audience callers still reserve SQLite's single writer,
    // without querying independently lockable resource scopes it does not have.
    if (dialect === 'sqlite') return accountIds;
    if (projectionSessionIds.length > 0) {
      if (dialect === 'postgres') {
        await tx.$queryRawUnsafe(
          'SELECT "id" FROM "Session" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR NO KEY UPDATE',
          projectionSessionIds,
        );
      } else if (dialect === 'mysql') {
        await tx.$queryRawUnsafe(
          `SELECT \`id\` FROM \`Session\` WHERE \`id\` IN (${projectionSessionIds.map(() => '?').join(', ')}) ORDER BY \`id\` FOR UPDATE`,
          ...projectionSessionIds,
        );
      }
    }
  }
  const context = getTransactionContext(tx) as SessionAudienceContext;
  (context[heldSessionAudiences] ??= []).push({
    sessionIds: normalizeSortedUniqueIds(sessionIds),
    additionalAccountIds: normalizeSortedUniqueIds(additionalAccountIds),
    intent,
    includeLifecyclePublications:
      options?.includeLifecyclePublications === true,
    readAdditionalAccountIdsInTx: options?.readAdditionalAccountIdsInTx,
    projectionSessionIds: new Set(projectionSessionIds),
    accountIds: resourceAccounts,
  });
  return accountIds;
}

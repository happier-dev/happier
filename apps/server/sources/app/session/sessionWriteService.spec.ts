import { SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { sessionDirectGrantProjectionFixture } from '@/app/session/access/sessionAccess.testkit';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
    signAccountContentKeyBindingV1,
    computeContentPublicKeyFingerprint,
    type SessionTranscriptObservationProvenanceV1,
    VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
    API_TOKEN_FULL_GRANT_V1,
    SessionTurnMutationV1Schema,
} from "@happier-dev/protocol";
import tweetnacl from "tweetnacl";
import { createEnvPatcher } from "@/testkit/env";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createDbMocks, createDbTransactionMock, inTxPostgresControlStatementMock, installDbModuleMock } from "../api/testkit/dbMocks";
import { prismaRuntime } from '@/storage/prisma';

const authentication = createPresentUserSessionAccessAuthentication();

type MockFunction = Mock;
type SessionWriteTxMock = {
    $queryRaw?: MockFunction;
    $executeRaw?: MockFunction;
    $queryRawUnsafe?: MockFunction;
    $executeRawUnsafe?: MockFunction;
    homeSettings: { findUnique: MockFunction };
    homeGovernancePolicy: { findUnique: MockFunction };
    account: {
        findUnique: MockFunction;
        findMany: MockFunction;
    };
    accountChange?: { findUnique: MockFunction };
    session: {
        findUnique: MockFunction;
        findFirst: MockFunction;
        findMany: MockFunction;
        update: MockFunction;
        updateMany: MockFunction;
    };
    sessionGrant: {
        findUnique: MockFunction;
        findMany: MockFunction;
    };
    accountSessionReadState: {
        findUnique: MockFunction;
        updateMany: MockFunction;
    };
    accountSessionFollow: {
        findUnique: MockFunction;
        findMany: MockFunction;
    };
    sessionMessage: {
        findFirst: MockFunction;
        findUnique: MockFunction;
        findMany: MockFunction;
        create: MockFunction;
        update: MockFunction;
    };
    sessionPendingMessage: {
        findMany: MockFunction;
        findUnique: MockFunction;
    };
    sessionTurn: {
        findUnique: MockFunction;
        findFirst: MockFunction;
        findMany: MockFunction;
        create: MockFunction;
        update: MockFunction;
    };
    sessionTurnMutationReceipt: {
        findUnique: MockFunction;
        create: MockFunction;
        update: MockFunction;
    };
    usageEvent: { groupBy: MockFunction };
    sessionTeamCredentialBinding: {
        findUnique: MockFunction;
        findMany: MockFunction;
    };
    sessionFollowEdge: {
        findMany: MockFunction;
        findUnique: MockFunction;
    };
    teamMembership: {
        findMany: MockFunction;
        findFirst: MockFunction;
    };

    automationTrigger: {
        findMany: MockFunction;
    };
};

let currentTx: SessionWriteTxMock;

/** The transcript writer's sequence write records meaningful activity at the message's own createdAt. */
function expectMeaningfulActivityInSequenceWrite(): void {
    const createdAt = currentTx.sessionMessage.create.mock.calls[0]?.[0]?.data?.createdAt;
    expect(createdAt).toBeInstanceOf(Date);
    expect(currentTx.session.update.mock.calls[0]?.[0]?.data).toEqual({ seq: { increment: 1 }, meaningfulActivityAt: createdAt });
}
let transactionQueue: SessionWriteTxMock[] = [];

type SessionFixtureRow = Record<string, unknown> & {
    accountId?: string;
    grants?: Array<Partial<ReturnType<typeof sessionDirectGrantProjectionFixture>> & { accountId: string }>;
};

const originalSessionQueries = new WeakMap<SessionWriteTxMock, MockFunction>();
const originalSessionListQueries = new WeakMap<SessionWriteTxMock, MockFunction>();
const originalSessionShareListQueries = new WeakMap<SessionWriteTxMock, MockFunction>();
const originalAccountQueries = new WeakMap<SessionWriteTxMock, MockFunction>();
interface SessionProjectionFixtureState {
    row: SessionFixtureRow | null | undefined;
    pendingDomainRow?: SessionFixtureRow | null;
}
const sessionProjectionState = new WeakMap<SessionWriteTxMock, SessionProjectionFixtureState>();

/**
 * Model additional Prisma projections of the same fixture row without consuming
 * the queued domain snapshots. This is a database-boundary fixture, not an ACL:
 * the real access projector, query compiler and recipient owner still execute.
 */
function withSessionProjectionQueries(tx: SessionWriteTxMock): SessionWriteTxMock {
    // No previous coalesced publication exists unless a test supplies one.
    tx.accountChange ??= { findUnique: vi.fn().mockResolvedValue(null) };
    tx.$queryRaw ??= vi.fn(inTxPostgresControlStatementMock.$queryRaw);
    tx.$executeRaw ??= vi.fn(inTxPostgresControlStatementMock.$executeRaw);
    tx.$executeRawUnsafe ??= vi.fn(async (query: string, ...values: unknown[]) => {
        if (query.includes('UPDATE "AccountSessionReadState"')) {
            if (query.includes('SET "lastViewedSessionSeq" = $1, "unreadSince" = NULL')) {
                const [next, sessionId, accountIds, previous] = values;
                const result = await tx.accountSessionReadState.updateMany({
                    where: {
                        sessionId,
                        accountId: { in: Array.isArray(accountIds) ? [...accountIds] : [] },
                        account: { status: "active" },
                        lastViewedSessionSeq: { gte: previous, lt: next },
                    },
                    data: { lastViewedSessionSeq: next, unreadSince: null },
                }) as { count?: number } | undefined;
                return result?.count ?? 0;
            }
            if (query.includes('SET "unreadSince" = $1')) {
                const [at, sessionId, accountIds, visible] = values;
                const result = await tx.accountSessionReadState.updateMany({
                    where: {
                        sessionId,
                        unreadSince: null,
                        accountId: { in: Array.isArray(accountIds) ? [...accountIds] : [] },
                        account: { status: "active" },
                        lastViewedSessionSeq: { lt: visible },
                    },
                    data: { unreadSince: at },
                }) as { count?: number } | undefined;
                return result?.count ?? 0;
            }
        }
        return inTxPostgresControlStatementMock.$executeRawUnsafe(query, ...values);
    });
    const toPostgresSessionAccessRawRow = (
        sessionId: string,
        row: SessionFixtureRow & { account?: { status?: string } | null },
        queriedAccountIds: readonly string[],
    ) => ({
        id: typeof row.id === "string" ? row.id : sessionId,
        primaryTeamId: typeof row.primaryTeamId === "string" ? row.primaryTeamId : null,
        accountId: typeof row.accountId === "string" ? row.accountId : "",
        seq: typeof row.seq === "number" ? row.seq : 0,
        currentStorageState: typeof row.currentStorageState === "string" ? row.currentStorageState : "hosted",
        acceptedThroughServerSeq: typeof row.acceptedThroughServerSeq === "number" ? row.acceptedThroughServerSeq : null,
        materializationPublicationId: typeof row.materializationPublicationId === "string" ? row.materializationPublicationId : null,
        materializedThroughSourceAt: row.materializedThroughSourceAt === undefined ? null : row.materializedThroughSourceAt,
        publishedThroughServerSeq: typeof row.publishedThroughServerSeq === "number" ? row.publishedThroughServerSeq : null,
        metadataLayoutVersion: typeof row.metadataLayoutVersion === "number" ? row.metadataLayoutVersion : 0,
        latestTurnId: typeof row.latestTurnId === "string" ? row.latestTurnId : null,
        updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(0),
        accountStatus: row.account?.status ?? "active",
        grants: (row.grants ?? [])
            .filter(grant => queriedAccountIds.length === 0 || queriedAccountIds.includes(grant.accountId))
            .map(grant => ({
                id: grant.id ?? `share-${grant.accountId}`,
                principalKind: grant.principalKind ?? "account",
                accountId: grant.accountId,
                teamId: grant.teamId ?? null,
                teamGroupId: grant.teamGroupId ?? null,
                effectiveAt: grant.effectiveAt instanceof Date ? grant.effectiveAt.toISOString() : (grant.effectiveAt ?? null),
                accessLevel: grant.accessLevel ?? "view",
                canApprovePermissions: grant.canApprovePermissions ?? false,
                requiredByTeamPolicy: grant.requiredByTeamPolicy ?? false,
                account: grant.account ?? { status: "active" },
                team: grant.team ?? null,
                teamGroup: grant.teamGroup ?? null,
            })),
    });
    tx.$queryRawUnsafe ??= vi.fn(async (_query: string, accountIds: unknown, ...otherBindings: unknown[]) => {
        if (_query.includes('INSERT INTO "AccountChange"')) {
            if (_query.includes('jsonb_to_recordset') && typeof accountIds === "string") {
                const requests = JSON.parse(accountIds) as Array<{ accountId: string; entityId: string; hint?: unknown }>;
                const [kind, changedAt, sharedHint] = otherBindings;
                const rows: Array<{ accountId: string; cursor: number; entityId: string; hint: unknown }> = [];
                for (const req of requests) {
                    const hintJson = req.hint !== undefined
                        ? (req.hint === null ? null : JSON.stringify(req.hint))
                        : sharedHint;
                    const allocated = await accountCursorRows(_query, req.accountId, kind, req.entityId, changedAt, hintJson);
                    const first = allocated[0];
                    if (first) {
                        rows.push({
                            accountId: req.accountId,
                            cursor: first.cursor,
                            entityId: req.entityId,
                            hint: req.hint !== undefined
                                ? req.hint
                                : (typeof sharedHint === "string" ? JSON.parse(sharedHint) : sharedHint ?? null),
                        });
                    }
                }
                return rows;
            }
            return accountCursorRows(_query, accountIds, ...otherBindings);
        }
        if (_query.includes('clock_timestamp()') && _query.includes('AS milliseconds')) {
            return [{ milliseconds: Date.now() }];
        }
        if (_query.includes('WITH viewer_account AS') && _query.includes('session_access AS (')) {
            const sessionIds = Array.isArray(accountIds) ? accountIds.filter((id): id is string => typeof id === "string") : [];
            const queriedAccountIds = Array.isArray(otherBindings[0])
                ? otherBindings[0].filter((id): id is string => typeof id === "string") : [];
            const viewerAccountId = typeof otherBindings[3] === "string" ? otherBindings[3] : queriedAccountIds[0] ?? "";
            const account = await tx.account.findUnique({
                where: { id: viewerAccountId },
                select: { status: true },
            }) as { status?: string } | null | undefined;
            if (!account) return [];
            const sessionId = sessionIds[0] ?? "";
            const sessionRow = await tx.session.findUnique({
                where: { id: sessionId },
                select: {
                    grants: { where: { OR: [{ accountId: { in: queriedAccountIds } }] } },
                    latestReadyEventSeq: true,
                    latestTurnStatus: true,
                },
            }) as (SessionFixtureRow & {
                account?: { status?: string } | null;
                latestReadyEventSeq?: number | null;
                latestTurnStatus?: string | null;
            }) | null;
            if (!sessionRow) {
                return [{ viewerStatus: account.status ?? null, id: null }];
            }
            const followRow = await tx.accountSessionFollow.findUnique({
                where: { accountId_sessionId: { accountId: viewerAccountId, sessionId } },
            }) as {
                following?: boolean;
                followPolicy?: string | null;
                notifyOnce?: unknown;
                hasPersistentFollow?: boolean;
            } | null | undefined;
            const readRow = await tx.accountSessionReadState.findUnique({
                where: { accountId_sessionId: { accountId: viewerAccountId, sessionId } },
            }) as { lastViewedSessionSeq?: number; unreadSince?: Date | null } | null | undefined;
            return [{
                viewerStatus: account.status ?? null,
                ...toPostgresSessionAccessRawRow(sessionId, sessionRow, queriedAccountIds),
                session_latestReadyEventSeq: sessionRow.latestReadyEventSeq ?? null,
                session_latestTurnStatus: sessionRow.latestTurnStatus ?? null,
                follow_following: followRow?.following ?? null,
                follow_followPolicy: followRow?.followPolicy ?? null,
                follow_notifyOnce: followRow?.notifyOnce ?? null,
                follow_hasPersistentFollow: followRow?.hasPersistentFollow ?? null,
                follow_exists: followRow !== null && followRow !== undefined,
                read_lastViewedSessionSeq: readRow?.lastViewedSessionSeq ?? null,
                read_unreadSince: readRow?.unreadSince ?? null,
                read_exists: readRow !== null && readRow !== undefined,
            }];
        }
        if (!_query.includes('WITH viewer_account AS') && _query.includes('INNER JOIN "Account" owner_acc') && _query.includes('grant_agg."grants" AS "grants"')) {
            const sessionIds = Array.isArray(accountIds) ? accountIds.filter((id): id is string => typeof id === "string") : [];
            const queriedAccountIds = Array.isArray(otherBindings[0])
                ? otherBindings[0].filter((id): id is string => typeof id === "string") : [];
            const rows: ReturnType<typeof toPostgresSessionAccessRawRow>[] = [];
            for (const sessionId of sessionIds) {
                const sessionRow = await tx.session.findUnique({
                    where: { id: sessionId },
                    select: { grants: { where: { OR: [{ accountId: { in: queriedAccountIds } }] } } },
                }) as (SessionFixtureRow & { account?: { status?: string } | null }) | null;
                if (sessionRow) {
                    rows.push(toPostgresSessionAccessRawRow(sessionId, sessionRow, queriedAccountIds));
                }
            }
            return rows;
        }
        // The Account fence also locks owners selected by its Session-id union.
        const ids: unknown[] = typeof accountIds === "string" ? [accountIds] : Array.isArray(accountIds) ? [...accountIds] : [];
        if (_query.includes('IN (SELECT "accountId" FROM "Session"')) {
            const owner = await tx.session.findFirst({
                where: { id: { in: otherBindings[0] } }, select: { accountId: true },
            }) as { accountId?: string } | null;
            if (owner?.accountId) ids.push(owner.accountId);
        }
        return [...new Set(ids.filter((id): id is string => typeof id === "string"))].map(id => ({ id }));
    });
    const sessionQuery = originalSessionQueries.get(tx) ?? tx.session.findUnique;
    const sessionListQuery = originalSessionListQueries.get(tx) ?? tx.session.findMany;
    const sessionShareListQuery = originalSessionShareListQueries.get(tx) ?? tx.sessionGrant.findMany;
    const accountQuery = originalAccountQueries.get(tx) ?? tx.account.findMany;
    originalSessionQueries.set(tx, sessionQuery);
    originalSessionListQueries.set(tx, sessionListQuery);
    originalSessionShareListQueries.set(tx, sessionShareListQuery);
    originalAccountQueries.set(tx, accountQuery);
    const projectionState: SessionProjectionFixtureState = sessionProjectionState.get(tx) ?? { row: undefined };
    sessionProjectionState.set(tx, projectionState);
    let storedRow = projectionState.row;
    let mutationContextRead = false;
    tx.session.findUnique = new Proxy(sessionQuery, {
        async apply(target, thisArg, args) {
            const query = args[0] as { where: { id: string }; select?: Record<string, unknown> };
            const select = query.select ?? {};
            const accessProjection = "grants" in select;
            const audienceProjection = false;
            const ownerProjection = Object.keys(select).length === 1 && select.accountId === true;
            // The mutation context reads its domain row, and an owner context its access projection in the same read.
            const contextRead = "tag" in select && "encryptionMode" in select;
            if (ownerProjection && storedRow !== undefined) return storedRow ? { accountId: storedRow.accountId } : null;
            if (!accessProjection && !audienceProjection || contextRead || storedRow === undefined) {
                const row = "pendingDomainRow" in projectionState
                    ? projectionState.pendingDomainRow
                    : await Reflect.apply(target, thisArg, args) as SessionFixtureRow | null | undefined;
                delete projectionState.pendingDomainRow;
                if (row === null) {
                    storedRow = null;
                } else if (row !== undefined) {
                    storedRow = { ...storedRow, ...row };
                }
                projectionState.row = storedRow;
                mutationContextRead = contextRead;
                if (!accessProjection && !audienceProjection) return storedRow ?? null;
            }
            if (!storedRow) return null;
            const row = {
                id: query.where.id,
                currentStorageState: "hosted",
                account: { status: "active" },
                
                
                ...storedRow,
                grants: (storedRow.grants ?? []).map(share => sessionDirectGrantProjectionFixture({
                    id: share.id ?? `share-${share.accountId}`, accountId: share.accountId,
                    accessLevel: share.accessLevel, canApprovePermissions: share.canApprovePermissions,
                })),
            };
            if (accessProjection && mutationContextRead) {
                const grants = select.grants as { where: { OR: readonly { accountId?: { in: readonly string[] } }[] } };
                for (const accountId of grants.where.OR.flatMap(branch => branch.accountId?.in ?? [])) {
                    if (accountId === row.accountId) continue;
                    const grant = await tx.sessionGrant.findUnique({
                        where: { principalKind: 'account', sessionId_accountId: { sessionId: query.where.id, accountId: accountId } },
                    }) as { accessLevel: "view" | "edit" | "admin"; canApprovePermissions?: boolean } | null | undefined;
                    if (grant !== undefined) {
                        row.grants = row.grants.filter(share => share.accountId !== accountId);
                        if (grant) row.grants.push(sessionDirectGrantProjectionFixture({ id: `share-${accountId}`, accountId: accountId, accessLevel: grant.accessLevel, canApprovePermissions: grant.canApprovePermissions ?? false }));
                    }
                }
            }
            return row;
        },
    });
    tx.account.findMany = new Proxy(accountQuery, {
        async apply(target, thisArg, args) {
            const configured = await Reflect.apply(target, thisArg, args);
            if (configured !== undefined) return configured;
            // Existing domain fixtures carry their owner/direct Account census.
            return storedRow ? [...new Set([storedRow.accountId, ...(storedRow.grants ?? []).map(share => share.accountId)])]
                .filter((id): id is string => typeof id === "string").map(id => ({ id })) : [];
        },
    });
    tx.session.findMany = new Proxy(sessionListQuery, {
        async apply(target, thisArg, args) {
            const query = args[0] as {
                where?: { id?: { in?: string[] } };
                select?: Record<string, unknown>;
            };
            const recipientProjection = Array.isArray(query.where?.id?.in)
                && query.select?.accountId === true
                && typeof query.select?.account === "object";
            if (recipientProjection && storedRow === undefined) {
                // The pre-attempt census and the later selected domain read
                // observe the same fixture row through the real query owners.
                const row = await sessionQuery({ where: { id: query.where!.id!.in![0] } }) as SessionFixtureRow | null | undefined;
                storedRow = row ?? null;
                projectionState.row = storedRow;
                projectionState.pendingDomainRow = storedRow;
            }
            if (!recipientProjection || storedRow === undefined) {
                return await Reflect.apply(target, thisArg, args) ?? [];
            }
            if (!storedRow) return [];
            // Publisher-fence queries select only runtime fields from this same row.
            // Resolve the required owner projection without consuming the queued snapshots.
            const ownerAccountId = storedRow.accountId ?? (await tx.session.findFirst({
                where: { id: query.where!.id!.in![0] }, select: { accountId: true },
            }) as { accountId?: string } | null)?.accountId;
            return query.where!.id!.in!.map((id) => ({
                id,
                currentStorageState: "hosted",
                acceptedThroughServerSeq: null,
                materializationPublicationId: null,
                materializedThroughSourceAt: null,
                publishedThroughServerSeq: null,
                ...storedRow,
                accountId: ownerAccountId,
                account: { status: "active" },
            }));
        },
    });
    tx.sessionGrant.findMany = new Proxy(sessionShareListQuery, {
        async apply(target, thisArg, args) {
            const query = args[0] as { where?: { sessionId?: { in?: string[] } }; select?: Record<string, unknown> };
            const recipientProjection = Array.isArray(query.where?.sessionId?.in)
                && query.select?.sessionId === true
                && query.select?.principalKind === true;
            if (!recipientProjection || storedRow === undefined) {
                return await Reflect.apply(target, thisArg, args);
            }
            if (!storedRow) return [];
            const sessionId = query.where!.sessionId!.in![0]!;
            return (storedRow.grants ?? []).map((share) => ({
                sessionId,
                principalKind: 'account', accountId: share.accountId, teamId: null, teamGroupId: null, effectiveAt: null,
            }));
        },
    });
    return tx;
}

function createAccountContentBinding() {
    const signingKeyPair = tweetnacl.sign.keyPair();
    const contentKeyPair = tweetnacl.box.keyPair();

    return {
        publicKey: Buffer.from(signingKeyPair.publicKey).toString("hex"),
        contentPublicKey: Buffer.from(contentKeyPair.publicKey),
        contentPublicKeySig: Buffer.from(
            signAccountContentKeyBindingV1({
                accountSigningSecretKey: signingKeyPair.secretKey,
                contentPublicKey: contentKeyPair.publicKey,
            }),
        ),
        fingerprint: computeContentPublicKeyFingerprint(
            new Uint8Array(contentKeyPair.publicKey),
        ),
    };
}

function hostedTranscriptPublication(accountId = "u1") {
    return {
        accountId,
        currentStorageState: "hosted" as const,
    };
}

const hasCurrentSessionScopedMachineAccessInTx = vi.fn(async () => true);
vi.mock("@/app/api/socket/sessionScopedBinding", () => ({ hasCurrentSessionScopedMachineAccessInTx }));

const warn = vi.hoisted(() => vi.fn());
vi.mock("@/utils/logging/log", () => ({
    log: vi.fn(),
    warn: (...args: unknown[]) => warn(...args),
}));

const acquireAccountEncryptionTransitionFenceInTx = vi.fn<
    (...args: unknown[]) => Promise<{ status: "ready" }>
>();
vi.mock("@/app/encryption/accountEncryptionTransition", () => ({
    acquireAccountEncryptionTransitionFenceInTx: (...args: unknown[]) =>
        acquireAccountEncryptionTransitionFenceInTx(...args),
}));

const admitSessionLifecycleAutomationRunsTx = vi.fn<
    (...args: unknown[]) => Promise<readonly unknown[]>
>();
vi.mock("@/app/automations/automationSessionLifecycleAdmission", () => ({
    admitSessionLifecycleAutomationRunsTx: (...args: unknown[]) =>
        admitSessionLifecycleAutomationRunsTx(...args),
}));

// SQL result rows at the persistent database boundary; the real cursor owner executes.
const accountCursorRows = vi.hoisted(() => vi.fn<(...bindings: unknown[]) => Promise<Array<{ cursor: number }>>>());

const observeCreateSessionMessageStage = vi.fn<(...args: unknown[]) => void>();
const sessionMessageRoleMismatchCounter = { inc: vi.fn<(...args: unknown[]) => void>() };
vi.mock("@/app/monitoring/metrics/sessionWriteMetrics", () => ({
    observeCreateSessionMessageStage: (...args: unknown[]) => observeCreateSessionMessageStage(...args),
    sessionMessageRoleMismatchCounter,
}));

const dbMocks = createDbMocks({
    homeSettings: ["findUnique"],
    homeGovernancePolicy: ["findUnique"],
    session: ["findUnique"],
    sessionGrant: ["findUnique"],
    sessionMessage: ["findUnique", "findMany"],
    teamMembership: ["findFirst"],
} as const);
const transactionBoundary = createDbTransactionMock(() => withSessionProjectionQueries(transactionQueue.shift() ?? currentTx));
installDbModuleMock({ db: transactionBoundary.wrapDb(dbMocks.db) });
const { inTx } = await import("@/storage/inTx");

const sessionWriteServicePromise = import("./sessionWriteService");

let createSessionMessage: typeof import("./sessionWriteService").createSessionMessage;
let patchSession: typeof import("./sessionWriteService").patchSession;
let updateSessionMetadataEnvelopeTuple: typeof import("./sessionWriteService").updateSessionMetadataEnvelopeTuple;
let applySessionReadCursorOperation: typeof import("./sessionWriteService").applySessionReadCursorOperation;
let applySessionTurnMutation: typeof import("./sessionWriteService").applySessionTurnMutation;
let sessionWriteServiceExports: typeof import("./sessionWriteService");
let updateSessionAgentState: typeof import("./sessionWriteService").updateSessionAgentState;
let updateSessionMetadata: typeof import("./sessionWriteService").updateSessionMetadata;
let updateSessionReadCursor: typeof import("./sessionWriteService").updateSessionReadCursor;
let updateSessionRuntimeActivityProjection: typeof import("./sessionWriteService").updateSessionRuntimeActivityProjection;

describe("sessionWriteService", () => {
    it.each(["ready-local-id", null])("projects the exact committed ready local identity (%s)", async (localId) => {
        currentTx.session.updateMany.mockResolvedValue({ count: 1 });
        const createdAt = new Date(200);
        // The database transaction is the system boundary; only the used session adapter is supplied.
        const tx = currentTx as unknown as Parameters<typeof sessionWriteServiceExports.updateSessionMessageActivityProjection>[0];

        const result = await sessionWriteServiceExports.updateSessionMessageActivityProjection(tx, {
            sessionId: "s1",
            created: { seq: 47, createdAt, localId },
            trustedSessionEventType: "ready",
        });

        expect(result).toEqual({
            latestReadyEventSeq: 47,
            latestReadyEventAt: 200,
            ...(localId ? { latestReadyEventLocalId: localId } : {}),
        });
        expect(currentTx.session.updateMany).toHaveBeenLastCalledWith({
            where: { id: "s1", OR: [{ latestReadyEventSeq: null }, { latestReadyEventSeq: { lt: 47 } }] },
            data: { latestReadyEventSeq: 47, latestReadyEventAt: createdAt },
        });
    });

    const storagePolicyEnv = createEnvPatcher([
        "HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY",
        "HAPPIER_DB_PROVIDER",
    ]);
    afterEach(() => storagePolicyEnv.restore());

    beforeAll(async () => {
        const service: typeof import("./sessionWriteService") = await sessionWriteServicePromise;
        sessionWriteServiceExports = service;
        ({
            applySessionReadCursorOperation,
            createSessionMessage,
            patchSession,
            updateSessionMetadataEnvelopeTuple,
            updateSessionAgentState,
            updateSessionMetadata,
            updateSessionReadCursor,
            updateSessionRuntimeActivityProjection,
        } = service);
        applySessionTurnMutation = service.applySessionTurnMutation;
    }, 60_000);

    beforeEach(() => {
        accountCursorRows.mockReset();
        accountCursorRows.mockResolvedValue([{ cursor: 1 }]);
        observeCreateSessionMessageStage.mockReset();
        sessionMessageRoleMismatchCounter.inc.mockReset();
        acquireAccountEncryptionTransitionFenceInTx.mockReset();
        acquireAccountEncryptionTransitionFenceInTx.mockResolvedValue({ status: "ready" });
        admitSessionLifecycleAutomationRunsTx.mockReset();
        admitSessionLifecycleAutomationRunsTx.mockResolvedValue([]);
        warn.mockReset();
        dbMocks.reset();
        dbMocks.db.homeSettings.findUnique.mockResolvedValue(null);
        dbMocks.db.homeGovernancePolicy.findUnique.mockResolvedValue(null);
        storagePolicyEnv.restore();
        storagePolicyEnv.set("HAPPIER_DB_PROVIDER", "postgres");
        transactionQueue = [];

        currentTx = {
            homeSettings: { findUnique: vi.fn().mockResolvedValue(null) },
            homeGovernancePolicy: { findUnique: vi.fn().mockResolvedValue(null) },
            account: {
                findUnique: vi.fn(),
                findMany: vi.fn(),
            },
            session: {
                findUnique: vi.fn(),
                findFirst: vi.fn().mockResolvedValue({ id: "s1", accountId: "u1" }),
                findMany: vi.fn().mockResolvedValue([]),
                update: vi.fn(),
                updateMany: vi.fn(),
            },
            sessionGrant: {
                findUnique: vi.fn(),
                findMany: vi.fn(),
            },
            accountSessionReadState: {
                findUnique: vi.fn(),
                updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            },
            accountSessionFollow: {
                findUnique: vi.fn().mockResolvedValue(null),
                findMany: vi.fn().mockResolvedValue([]),
            },
            sessionMessage: {
                findFirst: vi.fn(),
                findUnique: vi.fn(),
                findMany: vi.fn().mockResolvedValue([]),
                create: vi.fn(),
                update: vi.fn(),
            },
            sessionPendingMessage: {
                findMany: vi.fn().mockResolvedValue([]),
                findUnique: vi.fn().mockResolvedValue(null),
            },
            sessionTurn: {
                findUnique: vi.fn(),
                findFirst: vi.fn(),
                findMany: vi.fn(),
                create: vi.fn(),
                update: vi.fn(),
            },
            sessionTurnMutationReceipt: {
                findUnique: vi.fn(),
                create: vi.fn(),
                update: vi.fn(),
            },
            usageEvent: { groupBy: vi.fn().mockResolvedValue([]) },
            sessionTeamCredentialBinding: {
                findUnique: vi.fn().mockResolvedValue(null),
                // These Session fixtures have no native credential policy bindings.
                findMany: vi.fn().mockResolvedValue([]),
            },
            sessionFollowEdge: {
                findMany: vi.fn().mockResolvedValue([]),
                findUnique: vi.fn().mockResolvedValue(null),
            },
            // These fixtures have no collective grants or Reports-to parent.
            // Keep the real access census and projection invalidators running
            // against the same empty database relations as the Session rows.
            teamMembership: {
                findMany: vi.fn().mockResolvedValue([]),
                findFirst: vi.fn().mockResolvedValue(null),
            },
            
            
            // No lifecycle Automations add review/wake recipients to these Sessions.
            automationTrigger: {
                findMany: vi.fn().mockResolvedValue([]),
            },
        };
    });

    it("does not expose the legacy primary turn projection mutation adapter", () => {
        expect(Object.prototype.hasOwnProperty.call(sessionWriteServiceExports, "applyPrimaryTurnProjectionMutation")).toBe(false);
    });


    describe("updateSessionRuntimeActivityProjection", () => {
        const owner = {
            accountId: "u1",
            encryptionMode: "plain",
            grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            seq: 10,
            pendingCount: 0,
            pendingBlockedCount: 0,
            lastViewedSessionSeq: null,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            latestTurnStatus: "completed",
            lastRuntimeIssue: null,
            active: true,
            archivedAt: null,
            lastActiveAt: new Date(500),
            publisherGenerationLastActiveAt: new Date(500),
        };

        it("server-stamps and revision-orders a strict snapshot", async () => {
            vi.spyOn(Date, "now").mockReturnValue(1_000);
            currentTx.session.findUnique
                .mockResolvedValue({
                    ...owner,
                    ...hostedTranscriptPublication(),
                    runtimeActivityState: "idle",
                    runtimeActivityActiveCount: 0,
                    runtimeActivityObservedAt: BigInt(900),
                    runtimeActivityRevision: BigInt(4),
                });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));

            const res = await updateSessionRuntimeActivityProjection({
                accountId: "u1",
                machineId: "m1",
                sessionId: "s1",
                boundCommittedFence: new Date(500),
                state: "active",
                activeCount: 1,
            });

            expect(res).toMatchObject({
                status: "applied",
                projection: {
                    runtimeActivityState: "active",
                    runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: 1_000,
                    runtimeActivityRevision: 5,
                },
            });
            expect(res).not.toHaveProperty("becameIdle");
            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: { id: "s1", runtimeActivityRevision: BigInt(4) },
                data: {
                    runtimeActivityState: "active",
                    runtimeActivityActiveCount: 1,
                    runtimeActivityScheduledWake: prismaRuntime.DbNull,
                    runtimeActivityObservedAt: BigInt(1_000),
                    runtimeActivityRevision: BigInt(5),
                },
            });
            expect(accountCursorRows).toHaveBeenCalledTimes(2);
            expect(accountCursorRows.mock.calls.map(([, , , , , hint]) => JSON.parse(String(hint))))
                .toEqual(["u1", "u2"].map(() => ({ runtimeActivityRevision: 5,
                    followSourceChanged: false,
                    usageAccountingChanged: false,
                    memoryInputsChanged: false,
                    memoryIndexableAppendChanged: false,
                    memoryLocalityChanged: false,
                    transcriptSeq: 10,
                    followReceiverAvailabilityChanged: false })));
        });

        it("preserves revision and suppresses participant fanout for an unchanged idle snapshot", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({
                    ...owner,
                    runtimeActivityState: "idle",
                    runtimeActivityActiveCount: 0,
                    runtimeActivityObservedAt: BigInt(900),
                    runtimeActivityRevision: BigInt(4),
                });
            const res = await updateSessionRuntimeActivityProjection({
                accountId: "u1",
                machineId: "m1",
                sessionId: "s1",
                boundCommittedFence: new Date(500),
                state: "idle",
                activeCount: 0,
            });
            expect(res).toMatchObject({ status: "unchanged", projection: { runtimeActivityRevision: 4 } });
            expect(res).not.toHaveProperty("becameIdle");
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it.each(["active", "unknown"] as const)(
            "marks a committed %s-to-idle transition for post-commit Pending reconciliation",
            async (previousState) => {
                currentTx.session.findUnique
                    .mockResolvedValue({
                        ...owner,
                        runtimeActivityState: previousState,
                        runtimeActivityActiveCount: previousState === "active" ? 1 : 0,
                        runtimeActivityObservedAt: BigInt(900),
                        runtimeActivityRevision: BigInt(4),
                    });
                currentTx.session.updateMany.mockResolvedValue({ count: 1 });
                currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));

                const res = await updateSessionRuntimeActivityProjection({
                    accountId: "u1",
                    machineId: "m1",
                    sessionId: "s1",
                    boundCommittedFence: new Date(500),
                    state: "idle",
                    activeCount: 0,
                });

                expect(res).toMatchObject({
                    status: "applied",
                    becameIdle: true,
                    projection: { runtimeActivityState: "idle", runtimeActivityRevision: 5 },
                });
            },
        );

        it("does not mark an applied unknown projection as an idle transition", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({
                    ...owner,
                    runtimeActivityState: "active",
                    runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: BigInt(900),
                    runtimeActivityRevision: BigInt(4),
                });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));

            const res = await updateSessionRuntimeActivityProjection({
                accountId: "u1",
                machineId: "m1",
                sessionId: "s1",
                boundCommittedFence: new Date(500),
                state: "unknown",
                activeCount: 0,
            });

            expect(res).toMatchObject({ status: "applied", projection: { runtimeActivityState: "unknown" } });
            expect(res).not.toHaveProperty("becameIdle");
        });

        it("rejects malformed or cross-field-inconsistent snapshots", async () => {
            const res = await updateSessionRuntimeActivityProjection({
                accountId: "u1",
                machineId: "m1",
                sessionId: "s1",
                boundCommittedFence: new Date(500),
                state: "idle",
                activeCount: 1,
            });
            expect(res).toEqual({ status: "rejected", reason: "invalid-params" });
            expect(currentTx.session.findUnique).not.toHaveBeenCalled();
        });

        it("rejects malformed stored projections instead of normalizing them to unknown", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({
                    ...owner,
                    runtimeActivityState: "active",
                    runtimeActivityActiveCount: 1,
                    runtimeActivityObservedAt: BigInt(900),
                    runtimeActivityRevision: 4.5,
                });

            const res = await updateSessionRuntimeActivityProjection({
                accountId: "u1",
                machineId: "m1",
                sessionId: "s1",
                boundCommittedFence: new Date(500),
                state: "idle",
                activeCount: 0,
            });

            expect(res).toEqual({ status: "rejected", reason: "invalid_storage" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects malformed stored projections while clearing instead of fabricating unknown", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                runtimeActivityState: "active",
                runtimeActivityActiveCount: 1,
                runtimeActivityObservedAt: BigInt(900),
                runtimeActivityRevision: -1,
            });

            await expect(inTx(tx => sessionWriteServiceExports.clearSessionRuntimeActivityProjectionInTx({
                tx,
                sessionId: "s1",
            }))).rejects.toThrow(/invalid stored runtime activity projection/i);
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("does not return a synthetic tuple when an unknown stored projection needs no clear", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                runtimeActivityState: "unknown",
                runtimeActivityActiveCount: 0,
                runtimeActivityObservedAt: null,
                runtimeActivityRevision: BigInt(0),
            });

            await expect(inTx(tx => sessionWriteServiceExports.clearSessionRuntimeActivityProjectionInTx({
                tx,
                sessionId: "s1",
            }))).resolves.toEqual({ didWrite: false });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("createSessionMessage", () => {
        it("persists trusted history chronology only while the exact publisher fence is current", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date("2026-07-20T10:00:00.000Z");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    seq: 0,
                    lastViewedSessionSeq: 0,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 1, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            const ingestedAt = new Date("2026-07-20T11:00:00.000Z");
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-history",
                seq: 1,
                localId: " historical-id ",
                sidechainId: null,
                messageRole: "agent",
                rowRevision: BigInt(0),
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "old" } } } as const,
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                createdAt: ingestedAt,
                updatedAt: ingestedAt,
            });
            accountCursorRows.mockResolvedValue([{ cursor: 2 }]);

            const result = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: " historical-id ",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "old" } } },
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "history" },
                trustedAttentionImpact: { affectsUnread: false, affectsMeaningfulActivity: false },
            });

            expect(result).toMatchObject({
                ok: true,
                didWrite: true,
                message: {
                    localId: " historical-id ",
                    sourceCreatedAt: new Date(100),
                    sourceUpdatedAt: new Date(200),
                    transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                    createdAt: ingestedAt,
                },
                badgeAttentionChanged: false,
            });
            expect(currentTx.sessionMessage.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    localId: " historical-id ",
                    sourceCreatedAt: new Date(100),
                    sourceUpdatedAt: new Date(200),
                    transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                }),
            }));
        });

        it("reuses the fenced publisher authority for a new trusted event instead of reading it twice", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date("2026-07-20T10:00:00.000Z");
            const fencedSession = { accountId: "u1", active: true, archivedAt: null, lastActiveAt: committedFence,
                runtimeActivityRevision: BigInt(1) };
            currentTx.session.findUnique
                .mockResolvedValueOnce(fencedSession)
                .mockResolvedValueOnce({ accountId: "u1", encryptionMode: "e2ee", grants: [], seq: 0, lastViewedSessionSeq: 0,
                    pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, active: true, archivedAt: null })
                .mockResolvedValue(fencedSession);
            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 1, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            const at = new Date("2026-07-20T11:00:00.000Z");
            const content = { t: "encrypted", c: "event" } as const;
            currentTx.sessionMessage.create.mockResolvedValue({ id: "m-event", seq: 1, localId: "event-1", sidechainId: null,
                messageRole: "event", rowRevision: BigInt(0), content, sourceCreatedAt: null, sourceUpdatedAt: null,
                transcriptObservationProvenance: { kind: "non_dependent", source: "background" }, createdAt: at, updatedAt: at });
            accountCursorRows.mockResolvedValue([{ cursor: 2 }]);
            hasCurrentSessionScopedMachineAccessInTx.mockClear();

            const result = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1", sessionId: "s1", localId: "event-1", ciphertext: "event", messageRole: "event",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "background" },
            });

            expect(result).toMatchObject({ ok: true, didWrite: true });
            // One transaction, one publisher-authority decision: the fence.
            // Admitted work carries no second access read (6c42cf6285); the publisher CAS is the one decision.
            expect(hasCurrentSessionScopedMachineAccessInTx).not.toHaveBeenCalled();
            // PostgreSQL: the audience cursor locks hold the Session row, so the fence read is the
            // decision and no guarded fence update is written.
            const fenceWrites = currentTx.session.updateMany.mock.calls.filter(([args]) => args.where?.lastActiveAt !== undefined);
            expect(fenceWrites).toHaveLength(0);
        });

        it("rejects trusted chronology after the publisher fence is superseded", async () => {
            currentTx.session.findUnique.mockResolvedValue({
                accountId: "u1",
                active: true,
                archivedAt: null,
                lastActiveAt: new Date(2),
                runtimeActivityRevision: BigInt(1),
            });

            const result = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: "history-id",
                ciphertext: "cipher",
                publisherAuthority: {
                    accountId: "u1",
                    machineId: "machine-1",
                    sessionId: "s1",
                    committedFence: new Date(1),
                },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 100 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "history" },
            });

            expect(result).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.sessionMessage.create).not.toHaveBeenCalled();
        });

        it("rejects trusted chronology when publisher replacement wins after validation but before persistence", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            // On SQLite, write inTx() opens BEGIN IMMEDIATE (258cb1693dd) so a winning replacement is observed on the fenced read.
            storagePolicyEnv.set("HAPPIER_DB_PROVIDER", "sqlite");
            const committedFence = new Date("2026-07-20T10:00:00.000Z");
            const supersededFence = new Date("2026-07-20T10:00:01.000Z");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: supersededFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    seq: 0,
                    lastViewedSessionSeq: 0,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });
            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 1, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-raced-history",
                seq: 1,
                localId: "history-raced-by-successor",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "old" } } },
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(100),
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            });
            accountCursorRows.mockResolvedValue([{ cursor: 2 }]);

            const result = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: "history-raced-by-successor",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "old" } } },
                messageRole: "agent",
                publisherAuthority: {
                    accountId: "u1",
                    machineId: "machine-1",
                    sessionId: "s1",
                    committedFence,
                },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 100 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "history" },
            });

            expect(result).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionMessage.create).not.toHaveBeenCalled();
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
        });

        it("deduplicates the exact historical identity and rejects chronology regression", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date(10);
            const accessRows = () => {
                currentTx.session.findUnique
                    .mockResolvedValueOnce({ accountId: "u1", active: true, archivedAt: null, lastActiveAt: committedFence, runtimeActivityRevision: BigInt(1) })
                    .mockResolvedValueOnce({ accountId: "u1", encryptionMode: "plain", grants: [], active: true, archivedAt: null });
                currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            };
            const existing = {
                id: "m-history",
                seq: 4,
                localId: "history-id",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "old" } } } as const,
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            const base = {
                actorUserId: "u1",
                sessionId: "s1",
                localId: "history-id",
                content: existing.content,
                messageRole: "agent" as const,
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedTranscriptObservationProvenance: { kind: "non_dependent" as const, source: "history" as const },
            };

            accessRows();
            currentTx.sessionMessage.findUnique.mockResolvedValueOnce(existing);
            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                ...base,
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
            })).resolves.toMatchObject({ ok: true, didWrite: false, didUpdate: false });
            expect(currentTx.sessionMessage.create).not.toHaveBeenCalled();

            currentTx.session.findUnique.mockReset();
            accessRows();
            currentTx.sessionMessage.findUnique.mockResolvedValueOnce(existing);
            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                ...base,
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 199 },
            })).resolves.toEqual({ ok: false, error: "invalid-params" });
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
        });

        it("accepts recovered history for an already-committed legacy localId without rewriting the legacy row", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date(10);
            const existing = {
                id: "m-legacy-history",
                seq: 4,
                localId: "legacy-history-id",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "already committed" } } } as const,
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                rowRevision: BigInt(0),
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.sessionMessage.findUnique.mockResolvedValueOnce(existing);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: existing.localId,
                content: existing.content,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "history" },
            })).resolves.toMatchObject({
                ok: true,
                didWrite: false,
                didUpdate: false,
                message: { id: existing.id, localId: existing.localId },
                recipientCursors: [],
            });

            expect(currentTx.sessionMessage.create).not.toHaveBeenCalled();
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("still rejects non-history provenance over an already-committed legacy localId", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date(10);
            const existing = {
                id: "m-legacy-live",
                seq: 4,
                localId: "legacy-live-id",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "already committed" } } } as const,
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                rowRevision: BigInt(0),
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.sessionMessage.findUnique.mockResolvedValueOnce(existing);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: existing.localId,
                content: existing.content,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "external" },
            })).resolves.toEqual({ ok: false, error: "invalid-params" });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects a newer trusted duplicate observation when snapshot publication owns transcript storage", async () => {
            const committedFence = new Date(10);
            const existing = {
                id: "m-snapshot-owned",
                seq: 4,
                localId: "snapshot-owned-observation",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "encrypted" as const, c: "cipher" },
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent" as const, source: "history" as const },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            currentTx.session.findUnique
                .mockResolvedValue({
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    updatedAt: committedFence,
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                    currentStorageState: "snapshot_complete",
                });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.update.mockResolvedValue({
                ...existing,
                sourceUpdatedAt: new Date(201),
            });
            accountCursorRows.mockResolvedValue([{ cursor: 101 }]);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: existing.localId,
                content: existing.content,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 201 },
                trustedTranscriptObservationProvenance: existing.transcriptObservationProvenance,
            })).resolves.toEqual({
                ok: false,
                error: "invalid-params",
                code: "session_storage_authority_mismatch",
            });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("does not advance trusted currentness for a structured snapshot before its reader floor exists", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date(10);
            const structuredContent = {
                t: "plain" as const,
                v: {
                    v: 1,
                    profile: "pluginTranscriptV1",
                    owner: { pluginId: "acme.preview", contributionLocalId: "review-card" },
                    snapshot: { kind: "text", text: "must not advance" },
                },
            };
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.sessionMessage.findUnique.mockResolvedValueOnce({
                id: "m-structured",
                seq: 4,
                localId: "history-structured",
                sidechainId: null,
                messageRole: "agent",
                content: structuredContent,
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            });
            // Without the publication admission below, the trusted-currentness
            // path would accept the retry and advance this source watermark.
            currentTx.sessionMessage.update.mockResolvedValueOnce({
                id: "m-structured",
                seq: 4,
                localId: "history-structured",
                sidechainId: null,
                messageRole: "agent",
                content: structuredContent,
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(201),
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            });

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: "history-structured",
                content: structuredContent,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 201 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "history" },
            })).resolves.toEqual({
                ok: false,
                error: "invalid-params",
                code: "session_structured_presentation_unavailable",
            });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(currentTx.sessionMessage.create).not.toHaveBeenCalled();
        });

        it.each(["existing", "p2002-race"] as const)(
            "advances identical trusted chronology without publishing a content update through the %s path",
            async (path) => {
                storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
                const committedFence = new Date(10);
                const authorityRow = {
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                };
                const accessRow = {
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    active: true,
                    archivedAt: null,
                };
                const existing = {
                    id: "m-history",
                    seq: 4,
                    localId: "history-id",
                    sidechainId: null,
                    messageRole: "agent",
                    rowRevision: BigInt(0),
                    content: { t: "plain", v: { role: "agent", content: { type: "text", text: "same" } } } as const,
                    sourceCreatedAt: new Date(100),
                    sourceUpdatedAt: new Date(200),
                    transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                    createdAt: new Date(300),
                    updatedAt: new Date(300),
                };
                const watermarked = {
                    ...existing,
                    sourceUpdatedAt: new Date(201),
                    updatedAt: new Date(301),
                };
                const base = {
                    actorUserId: "u1",
                    sessionId: "s1",
                    localId: "history-id",
                    messageRole: "agent" as const,
                    publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                    trustedTranscriptObservationProvenance: { kind: "non_dependent" as const, source: "history" as const },
                };
                const arrangePath = (row: typeof existing) => {
                    currentTx.session.findUnique.mockReset();
                    currentTx.sessionMessage.findUnique.mockReset();
                    currentTx.sessionMessage.create.mockReset();
                    currentTx.sessionMessage.update.mockReset();
                    currentTx.session.update.mockReset();
                    currentTx.session.updateMany.mockReset();
                    currentTx.session.updateMany.mockResolvedValue({ count: 1 });
                    currentTx.session.findUnique
                        .mockResolvedValueOnce(authorityRow)
                        .mockResolvedValueOnce(accessRow);
                    if (path === "existing") {
                        currentTx.session.findUnique.mockResolvedValueOnce(hostedTranscriptPublication());
                        currentTx.sessionMessage.findUnique.mockResolvedValueOnce(row);
                    } else {
                        currentTx.session.findUnique
                            .mockResolvedValueOnce(authorityRow)
                            .mockResolvedValueOnce(accessRow)
                            .mockResolvedValueOnce(hostedTranscriptPublication());
                        currentTx.session.update.mockResolvedValue({ seq: 5, currentStorageState: "hosted" });
                        currentTx.sessionMessage.findUnique
                            .mockResolvedValueOnce(null)
                            .mockResolvedValueOnce(row);
                        currentTx.sessionMessage.create.mockRejectedValueOnce({
                            code: "P2002",
                            meta: { target: ["sessionId", "localId"] },
                        });
                    }
                };

                arrangePath(existing);
                currentTx.sessionMessage.update.mockResolvedValueOnce(watermarked);
                const advanced = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                    ...base,
                    content: existing.content,
                    trustedSourceTimestamps: { createdAt: 100, updatedAt: 201 },
                });

                expect(currentTx.sessionMessage.update).toHaveBeenCalledWith({
                    where: { id: "m-history", rowRevision: BigInt(0) },
                    data: { sourceUpdatedAt: new Date(201), rowRevision: { increment: BigInt(1) } },
                    select: expect.any(Object),
                });
                expect(advanced).toMatchObject({
                    ok: true,
                    didWrite: false,
                    didUpdate: false,
                    badgeAttentionChanged: false,
                    recipientCursors: [],
                    message: { sourceUpdatedAt: new Date(201) },
                });
                expect(accountCursorRows).not.toHaveBeenCalled();

                arrangePath(watermarked);
                const staleContent = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                    ...base,
                    content: { t: "plain", v: { role: "agent", content: { type: "text", text: "stale-different" } } },
                    trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                });

                expect(staleContent).toEqual({ ok: false, error: "invalid-params" });
                expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
                expect(accountCursorRows).not.toHaveBeenCalled();
            },
        );

        it("re-evaluates a trusted watermark after its row-revision CAS loses", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const committedFence = new Date(10);
            const session = {
                accountId: "u1",
                tag: "session",
                encryptionMode: "plain",
                currentStorageState: "hosted",
                grants: [],
                active: true,
                archivedAt: null,
                lastActiveAt: committedFence,
                updatedAt: new Date(20),
            };
            const stale = {
                id: "m-trusted-revision-race",
                seq: 4,
                localId: "trusted-revision-race",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "same" } } } as const,
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent", source: "history" },
                rowRevision: BigInt(0),
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            const reRead = { ...stale, rowRevision: BigInt(1), updatedAt: new Date(301) };
            const advanced = {
                ...reRead,
                sourceUpdatedAt: new Date(201),
                rowRevision: BigInt(2),
                updatedAt: new Date(302),
            };

            currentTx.session.findUnique.mockResolvedValue(session);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.findUnique
                .mockResolvedValueOnce(stale)
                .mockResolvedValueOnce(reRead);
            currentTx.sessionMessage.update
                .mockRejectedValueOnce({ code: "P2025" })
                .mockResolvedValueOnce(advanced);

            const result = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: "trusted-revision-race",
                content: stale.content,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 201 },
                trustedTranscriptObservationProvenance: { kind: "non_dependent", source: "history" },
            });

            expect(result).toMatchObject({
                ok: true,
                didWrite: false,
                didUpdate: false,
                message: { sourceUpdatedAt: new Date(201) },
            });
            if (!result.ok) throw new Error("expected row-revision retry to succeed");
            expect(Object.prototype.hasOwnProperty.call(result.message, "rowRevision")).toBe(false);

            expect(currentTx.sessionMessage.update).toHaveBeenNthCalledWith(1, expect.objectContaining({
                where: { id: stale.id, rowRevision: BigInt(0) },
            }));
            expect(currentTx.sessionMessage.update).toHaveBeenNthCalledWith(2, expect.objectContaining({
                where: { id: stale.id, rowRevision: BigInt(1) },
            }));
        });

        it("revalidates publisher authority before retrying a lost trusted row-revision CAS", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            // SQLite has no row lock: its guarded fence update is where a replacement can still win.
            storagePolicyEnv.set("HAPPIER_DB_PROVIDER", "sqlite");
            const committedFence = new Date(10);
            const session = {
                accountId: "u1",
                tag: "session",
                encryptionMode: "plain",
                currentStorageState: "hosted",
                grants: [],
                active: true,
                archivedAt: null,
                lastActiveAt: committedFence,
                updatedAt: new Date(20),
            };
            const existing = {
                id: "m-trusted-revision-authority",
                seq: 4,
                localId: "trusted-revision-authority",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "plain", v: { role: "agent", content: { type: "text", text: "same" } } } as const,
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: {
                    kind: "non_dependent",
                    source: "history",
                } satisfies SessionTranscriptObservationProvenanceV1,
                rowRevision: BigInt(0),
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };

            currentTx.session.findUnique
                .mockResolvedValueOnce(session)
                .mockResolvedValueOnce(session)
                .mockResolvedValueOnce({ ...session, lastActiveAt: new Date(20) });
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.update.mockRejectedValueOnce({ code: "P2025" });

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                localId: existing.localId,
                content: existing.content,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 201 },
                trustedTranscriptObservationProvenance: existing.transcriptObservationProvenance,
            })).resolves.toEqual({ ok: false, error: "forbidden" });

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.sessionMessage.findUnique).toHaveBeenCalledTimes(1);
            expect(currentTx.sessionMessage.update).toHaveBeenCalledTimes(1);
        });

        it("rejects a trusted local-id retry that changes an established role", async () => {
            const committedFence = new Date(10);
            const existing = {
                id: "m-trusted-role-conflict",
                seq: 4,
                localId: "trusted-role-conflict",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "encrypted" as const, c: "cipher" },
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent" as const, source: "history" as const },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    currentStorageState: "hosted",
                    grants: [],
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: existing.localId,
                messageRole: "user",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                trustedTranscriptObservationProvenance: existing.transcriptObservationProvenance,
            })).resolves.toEqual({
                ok: false,
                error: "invalid-params",
                code: "session_message_role_conflict",
            });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("publishes one trusted local-id role backfill while keeping watermark-only retries silent", async () => {
            const committedFence = new Date(10);
            const existing = {
                id: "m-trusted-role-backfill",
                seq: 4,
                localId: "trusted-role-backfill",
                sidechainId: null,
                messageRole: null,
                rowRevision: BigInt(0),
                content: { t: "encrypted" as const, c: "cipher" },
                sourceCreatedAt: new Date(100),
                sourceUpdatedAt: new Date(200),
                transcriptObservationProvenance: { kind: "non_dependent" as const, source: "history" as const },
                createdAt: new Date(300),
                updatedAt: new Date(300),
            };
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    active: true,
                    archivedAt: null,
                    lastActiveAt: committedFence,
                    runtimeActivityRevision: BigInt(1),
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    currentStorageState: "hosted",
                    grants: [],
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce(hostedTranscriptPublication())
                .mockResolvedValueOnce(hostedTranscriptPublication());
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.update.mockResolvedValue({ ...existing, messageRole: "agent" });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: existing.localId,
                messageRole: "agent",
                publisherAuthority: { accountId: "u1", machineId: "machine-1", sessionId: "s1", committedFence },
                trustedSourceTimestamps: { createdAt: 100, updatedAt: 200 },
                trustedTranscriptObservationProvenance: existing.transcriptObservationProvenance,
            })).resolves.toMatchObject({
                ok: true,
                didWrite: false,
                didUpdate: true,
                badgeAttentionChanged: false,
                recipientCursors: [{ accountId: "u1", cursor: 101 }],
            });

            expect(currentTx.sessionMessage.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: existing.id, rowRevision: BigInt(0) },
                data: { messageRole: "agent", rowRevision: { increment: BigInt(1) } },
            }));
            expect(accountCursorRows).toHaveBeenCalledTimes(1);
        });

        it("returns existing message for (sessionId, localId) without writing or marking changes", async () => {
            currentTx.session.findUnique.mockResolvedValue({ accountId: "u1" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({ code: "P2002" });

            dbMocks.db.session.findUnique.mockResolvedValue({ accountId: "u1" });
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "c1" },
                createdAt: new Date(1),
                updatedAt: new Date(2),
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                content: { t: "encrypted", c: "c1" },
                createdAt: new Date(1),
                updatedAt: new Date(2),
            });
            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "c1",
                localId: "l1",
            });

            expect(res).toEqual({
                ok: true,
                didWrite: false,
                didUpdate: false,
                badgeAttentionChanged: false,
                message: {
                    id: "m1",
                    seq: 4,
                    localId: "l1",
                    sidechainId: null,
                    messageRole: null,
                    inputAdmissionReceipt: null,
                    content: { t: "encrypted", c: "c1" },
                    createdAt: new Date(1),
                    updatedAt: new Date(2),
                },
                recipientCursors: [],
            });
            expect(currentTx.session.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: "s1", currentStorageState: "hosted" },
                select: expect.objectContaining({ seq: true, tag: true, currentStorageState: true }),
                data: expect.objectContaining({ seq: { increment: 1 } }),
            }));
            expect(currentTx.sessionMessage.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({ sessionId: "s1", localId: "l1" }),
                }),
            );
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("does not mutate a P2002 collision after shared edit access is revoked", async () => {
            const session = {
                accountId: "owner",
                encryptionMode: "e2ee",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "editor"  }],
                active: true,
                archivedAt: null,
            };
            const staleWinner = {
                id: "m-revoked-access",
                seq: 4,
                localId: "revoked-access",
                sidechainId: null,
                messageRole: "user",
                content: { t: "encrypted" as const, c: "previous" },
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                createdAt: new Date(1),
                updatedAt: new Date(2),
            };

            currentTx.session.findUnique.mockResolvedValue(session);
            currentTx.sessionGrant.findUnique
                .mockResolvedValueOnce({ accessLevel: "edit" })
                .mockResolvedValueOnce(null);
            currentTx.session.update.mockResolvedValue({ seq: 5, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.update.mockResolvedValue({ ...staleWinner, content: { t: "encrypted", c: "next" } });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]).mockResolvedValueOnce([{ cursor: 102 }]);

            dbMocks.db.session.findUnique.mockResolvedValue(session);
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue({ accessLevel: "edit" });
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(staleWinner);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "editor",
                sessionId: "s1",
                ciphertext: "next",
                localId: staleWinner.localId,
                messageRole: "user",
            })).resolves.toEqual({ ok: false, error: "session-not-found" });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("does not update a stale P2002 collision winner outside its recovery transaction", async () => {
            const session = {
                accountId: "u1",
                encryptionMode: "e2ee",
                currentStorageState: "hosted",
                grants: [],
                active: true,
                archivedAt: null,
            };
            const staleWinner = {
                id: "m-winner-moved",
                seq: 4,
                localId: "winner-moved",
                sidechainId: null,
                messageRole: "user",
                content: { t: "encrypted" as const, c: "previous" },
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                createdAt: new Date(1),
                updatedAt: new Date(2),
            };
            const movedWinner = { ...staleWinner, sidechainId: "sidechain-moved" };

            currentTx.session.findUnique.mockResolvedValue(session);
            currentTx.session.update.mockResolvedValue({ seq: 5, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue(movedWinner);
            currentTx.sessionMessage.update.mockResolvedValue({ ...staleWinner, content: { t: "encrypted", c: "next" } });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            dbMocks.db.session.findUnique.mockResolvedValue(session);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(staleWinner);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "next",
                localId: staleWinner.localId,
                messageRole: "user",
            })).resolves.toEqual({ ok: false, error: "invalid-params" });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects a P2002 collision that changes an established role", async () => {
            const session = {
                accountId: "u1",
                encryptionMode: "e2ee",
                currentStorageState: "hosted",
                grants: [],
                active: true,
                archivedAt: null,
            };
            const existing = {
                id: "m-role-conflict",
                seq: 4,
                localId: "role-conflict",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "encrypted" as const, c: "cipher" },
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                createdAt: new Date(1),
                updatedAt: new Date(2),
            };

            currentTx.session.findUnique.mockResolvedValue(session);
            currentTx.session.update.mockResolvedValue({ seq: 5, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);
            dbMocks.db.session.findUnique.mockResolvedValue(session);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(existing);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: existing.localId,
                messageRole: "user",
            })).resolves.toEqual({
                ok: false,
                error: "invalid-params",
                code: "session_message_role_conflict",
            });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects (sessionId, localId) reuse across sidechains", async () => {
            currentTx.session.findUnique.mockResolvedValue({ accountId: "u1" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({ code: "P2002" });

            dbMocks.db.session.findUnique.mockResolvedValue({ accountId: "u1" });
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: "sc-1",
                content: { t: "encrypted", c: "c1" },
                createdAt: new Date(1),
                updatedAt: new Date(2),
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: "sc-1",
                content: { t: "encrypted", c: "c1" },
                createdAt: new Date(1),
                updatedAt: new Date(2),
            });

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "c1",
                localId: "l1",
                sidechainId: null,
            });

            expect(res).toEqual({ ok: false, error: "invalid-params" });
            expect(currentTx.session.update).toHaveBeenCalledTimes(1);
            expect(currentTx.sessionMessage.create).toHaveBeenCalledTimes(1);
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("preserves Voice History no-attention when a concurrent insert wins and the duplicate reconciles a correction", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");
            const voiceHistorySession = {
                accountId: "u1",
                tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
                encryptionMode: "e2ee",
                currentStorageState: "hosted",
                grants: [],
            };

            currentTx.session.findUnique.mockResolvedValue(voiceHistorySession);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });

            dbMocks.db.session.findUnique.mockResolvedValue(voiceHistorySession);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue({
                id: "m-voice-history",
                seq: 4,
                localId: "voice-history-final",
                sidechainId: null,
                messageRole: "agent",
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "previous" },
                createdAt,
                updatedAt,
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue({
                id: "m-voice-history",
                seq: 4,
                localId: "voice-history-final",
                sidechainId: null,
                messageRole: "agent",
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "previous" },
                createdAt,
                updatedAt,
            });

            currentTx.sessionMessage.update.mockResolvedValue({
                id: "m-voice-history",
                seq: 4,
                localId: "voice-history-final",
                sidechainId: null,
                messageRole: "agent",
                rowRevision: BigInt(1),
                content: { t: "encrypted", c: "corrected" },
                createdAt,
                updatedAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "voice-history",
                ciphertext: "corrected",
                localId: "voice-history-final",
                messageRole: "agent",
            });

            expect(res).toEqual({
                ok: true,
                didWrite: false,
                didUpdate: true,
                badgeAttentionChanged: false,
                attentionImpact: {
                    affectsUnread: false,
                    affectsMeaningfulActivity: false,
                },
                deliveryAccess: expect.any(Map),
                message: expect.objectContaining({
                    id: "m-voice-history",
                    seq: 4,
                    localId: "voice-history-final",
                }),
                recipientCursors: [
                    { accountId: "u1", cursor: 101 },
                ],
            });
            expect(currentTx.sessionMessage.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: "m-voice-history", rowRevision: BigInt(0), toolOutputExpiredAfterDays: null },
                data: {
                    content: { t: "encrypted", c: "corrected" },
                    contentBytes: null,
                    toolOutputBytes: null,
                    surfaceItemReference: prismaRuntime.DbNull,
                    usageTimingV1: prismaRuntime.DbNull,
                    sidechainId: null,
                    messageRole: "agent",
                    rowRevision: { increment: BigInt(1) },
                },
            }));
        });

        it("updates existing message content for (sessionId, localId) when payload changes", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValue({
                accountId: "u1",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({ code: "P2002" });

            dbMocks.db.session.findUnique.mockResolvedValue({
                accountId: "u1",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "prev" },
                createdAt,
                updatedAt,
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "prev" },
                createdAt,
                updatedAt,
            });

            currentTx.sessionMessage.update.mockResolvedValue({
                id: "m1",
                sessionId: "s1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                rowRevision: BigInt(1),
                content: { t: "encrypted", c: "next" },
                createdAt,
                updatedAt,
            });

            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]).mockResolvedValueOnce([{ cursor: 102 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "next",
                localId: "l1",
            });

            expect(res.ok).toBe(true);
            if (!res.ok) throw new Error("expected ok");

            expect(res).toEqual({
                ok: true,
                didWrite: false,
                didUpdate: true,
                badgeAttentionChanged: false,
                attentionImpact: {
                    affectsUnread: true,
                    affectsMeaningfulActivity: true,
                },
                deliveryAccess: expect.any(Map),
                message: expect.objectContaining({ id: "m1", seq: 4, localId: "l1" }),
                recipientCursors: [
                    { accountId: "u1", cursor: 101 },
                    { accountId: "u2", cursor: 102 },
                ],
            });

            // Sequence allocation, then the revision writer's parent touch (sessionMessageRevisionWrite.ts).
            expect(currentTx.session.update).toHaveBeenCalledTimes(2);
            expect(currentTx.session.update).toHaveBeenLastCalledWith({ where: { id: "s1" }, data: { updatedAt: expect.any(Date) }, select: { id: true } });
            expect(currentTx.sessionMessage.create).toHaveBeenCalledTimes(1);
            expect(currentTx.sessionMessage.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: "m1", rowRevision: BigInt(0), toolOutputExpiredAfterDays: null },
                    data: {
                        content: prismaRuntime.JsonNull,
                        contentBytes: new Uint8Array(Buffer.from("next", "base64")),
                        toolOutputBytes: null,
                        surfaceItemReference: prismaRuntime.DbNull,
                        usageTimingV1: prismaRuntime.DbNull,
                        sidechainId: null,
                        messageRole: null,
                        rowRevision: { increment: BigInt(1) },
                    },
                }),
            );
        });

        it("replays an exact immutable divider P2002 winner without rewriting it", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");
            const winner = {
                id: "m-immutable-divider-winner",
                seq: 4,
                localId: "agent-transition:submitted-1",
                sidechainId: null,
                rowRevision: BigInt(0),
                messageRole: "event",
                content: { t: "encrypted" as const, c: "same" },
                createdAt,
                updatedAt,
            };

            currentTx.session.findUnique.mockResolvedValue({
                accountId: "u1",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue(winner);
            dbMocks.db.session.findUnique.mockResolvedValue({
                accountId: "u1",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(winner);

            const result = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "same",
                localId: winner.localId,
                messageRole: "event",
                localIdConflictPolicy: "identical-or-conflict",
            });

            expect(result).toEqual({
                ok: true,
                didWrite: false,
                didUpdate: false,
                badgeAttentionChanged: false,
                message: {
                    id: winner.id,
                    seq: winner.seq,
                    localId: winner.localId,
                    sidechainId: null,
                    messageRole: "event",
                    inputAdmissionReceipt: null,
                    content: winner.content,
                    createdAt,
                    updatedAt,
                },
                recipientCursors: [],
            });
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("returns an immutable local-ID conflict instead of correcting a P2002 winner", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");
            const winner = {
                id: "m-immutable-winner",
                seq: 4,
                localId: "immutable-local-id",
                sidechainId: null,
                rowRevision: BigInt(0),
                messageRole: "event",
                content: { t: "encrypted" as const, c: "winner" },
                createdAt,
                updatedAt,
            };

            currentTx.session.findUnique.mockResolvedValue({
                accountId: "u1",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue(winner);
            currentTx.sessionMessage.update.mockResolvedValue({
                ...winner,
                rowRevision: BigInt(1),
                content: { t: "encrypted", c: "loser" },
            });
            dbMocks.db.session.findUnique.mockResolvedValue({
                accountId: "u1",
                currentStorageState: "hosted",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(winner);
            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]).mockResolvedValueOnce([{ cursor: 102 }]);

            const params = {
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "loser",
                localId: winner.localId,
                messageRole: "event",
                localIdConflictPolicy: "identical-or-conflict" as const,
            } as Parameters<typeof createSessionMessage>[0] & Readonly<{
                localIdConflictPolicy: "identical-or-conflict";
            }>;
            const result = await createSessionMessage(params);

            expect(result).toEqual({ ok: false, error: "local-id-conflict" });
            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("re-evaluates an ordinary local-id correction after its row-revision CAS loses", async () => {
            const initial = {
                t: "encrypted" as const,
                c: "initial",
            };
            const corrected = {
                t: "encrypted" as const,
                c: "corrected",
            };
            const session = {
                accountId: "u1",
                tag: "session",
                encryptionMode: "e2ee",
                currentStorageState: "hosted",
                grants: [],
                active: true,
                archivedAt: null,
            };
            const stale = {
                id: "m-ordinary-revision-race",
                seq: 4,
                localId: "ordinary-revision-race",
                sidechainId: null,
                messageRole: null,
                content: initial,
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                rowRevision: BigInt(0),
                createdAt: new Date(1),
                updatedAt: new Date(2),
            };
            const reRead = {
                ...stale,
                content: corrected,
                messageRole: "user",
                rowRevision: BigInt(1),
                updatedAt: new Date(3),
            };
            const winningCorrection = {
                ...stale,
                messageRole: "agent",
                rowRevision: BigInt(2),
                updatedAt: new Date(4),
            };

            currentTx.session.findUnique.mockResolvedValue(session);
            currentTx.session.update.mockResolvedValue({ seq: 5, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.findUnique
                .mockResolvedValueOnce(stale)
                .mockResolvedValueOnce(reRead);
            currentTx.sessionMessage.update
                .mockRejectedValueOnce({ code: "P2025" })
                .mockResolvedValueOnce(winningCorrection);
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: initial.c,
                localId: stale.localId,
                messageRole: "agent",
            })).resolves.toMatchObject({
                ok: true,
                didWrite: false,
                didUpdate: true,
                message: {
                    content: initial,
                    messageRole: "agent",
                },
            });

            expect(currentTx.sessionMessage.update).toHaveBeenNthCalledWith(1, expect.objectContaining({
                where: { id: stale.id, rowRevision: BigInt(0) },
            }));
            expect(currentTx.sessionMessage.update).toHaveBeenNthCalledWith(2, expect.objectContaining({
                where: { id: stale.id, rowRevision: BigInt(1), toolOutputExpiredAfterDays: null },
                data: expect.objectContaining({ surfaceItemReference: prismaRuntime.DbNull }),
            }));
        });

        it("does not mutate a local-id collision winner after hosted write authority changes", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const initialHostedSession = {
                accountId: "u1",
                encryptionMode: "plain",
                grants: [],
                active: true,
                archivedAt: null,
            };
            const content = {
                t: "plain" as const,
                v: { role: "user", content: { type: "text", text: "collision correction" } },
            };
            const existing = {
                id: "m-collision-authority",
                seq: 4,
                localId: "collision-authority",
                sidechainId: null,
                messageRole: "user",
                content: {
                    t: "plain" as const,
                    v: { role: "user", content: { type: "text", text: "winner" } },
                },
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                createdAt: new Date(1),
                updatedAt: new Date(2),
            };

            currentTx.session.findUnique.mockImplementation(async (args: { select?: unknown }) => {
                const select = args.select;
                if (
                    select
                    && typeof select === "object"
                    && Object.keys(select).length === 1
                    && "currentStorageState" in select
                ) {
                    return { currentStorageState: "machine_only" };
                }
                return initialHostedSession;
            });
            currentTx.session.update.mockResolvedValue({ seq: 5, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });

            dbMocks.db.session.findUnique.mockResolvedValue({
                ...initialHostedSession,
                currentStorageState: "machine_only",
            });
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.update.mockResolvedValue({ ...existing, content });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content,
                localId: "collision-authority",
                messageRole: "user",
            })).resolves.toEqual({
                ok: false,
                error: "invalid-params",
                code: "session_storage_authority_mismatch",
            });

            expect(currentTx.sessionMessage.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("backfills a duplicate role with one private row-revision increment", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");
            const session = {
                accountId: "u1",
                encryptionMode: "e2ee",
                currentStorageState: "hosted",
                grants: [],
                active: true,
                archivedAt: null,
            };
            const existing = {
                id: "m-role",
                seq: 4,
                localId: "role-backfill",
                sidechainId: null,
                messageRole: null,
                content: { t: "encrypted" as const, c: "cipher" },
                createdAt,
                updatedAt,
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                transcriptObservationProvenance: null,
                rowRevision: BigInt(0),
            };

            currentTx.session.findUnique.mockResolvedValue(session);
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            dbMocks.db.session.findUnique.mockResolvedValue(session);
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.findUnique.mockResolvedValue(existing);
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: { target: ["sessionId", "localId"] },
            });
            currentTx.sessionMessage.update.mockResolvedValue({ ...existing, messageRole: "agent" });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            await expect(createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "role-backfill",
                messageRole: "agent",
            })).resolves.toMatchObject({
                ok: true,
                didWrite: false,
                didUpdate: true,
                badgeAttentionChanged: false,
                recipientCursors: [{ accountId: "u1", cursor: 101 }],
            });

            expect(currentTx.sessionMessage.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: "m-role", rowRevision: BigInt(0) },
                data: { messageRole: "agent", rowRevision: { increment: BigInt(1) } },
            }));
            expect(accountCursorRows).toHaveBeenCalledTimes(1);
        });

        it("rejects message creation if actor has no edit access", async () => {
            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique.mockResolvedValue({ accountId: "owner" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u2",
                sessionId: "s1",
                ciphertext: "c1",
            });

            expect(res).toEqual({ ok: false, error: "session-not-found" });
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("creates a message, marks changes for all participants, and returns per-recipient cursors", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique
                // `ensureSessionEditAccess` reads the activity-badge inputs, so the
                // pre-write badge contribution is derived from THIS row.
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                    currentStorageState: "hosted",
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    accountId: "u1",
                    currentStorageState: "hosted",
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m1",
                seq: 10,
                localId: "l1",
                sidechainId: null,
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt,
            });

            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]).mockResolvedValueOnce([{ cursor: 102 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "l1",
            });

            expect(res.ok).toBe(true);
            if (!res.ok || res.didWrite === false) throw new Error("expected ok + didWrite");
            expect(res.didUpdate).toBe(false);

            expect(res.message.id).toBe("m1");
            expect(res.message.seq).toBe(10);
            // Owner D6 (2026-11-04): ordinary messages do not schedule badge-only pushes.
            expect(res.badgeAttentionChanged).toBe(false);
            expect(res.recipientCursors).toEqual([
                { accountId: "u1", cursor: 101 },
                { accountId: "u2", cursor: 102 },
            ]);

            expect(accountCursorRows.mock.calls.map(([, accountId, kind, entityId, , hint]) => ({
                accountId, kind, entityId, hint: JSON.parse(String(hint)),
            }))).toEqual(["u1", "u2"].map(accountId => ({
                accountId, kind: "session", entityId: "s1",
                hint: {
                    lastMessageSeq: 10,
                    lastMessageId: "m1",
                    memoryIndexableAppendChanged: true,
                    memoryLocalityChanged: false,
                    transcriptSeq: 10,
                    followReceiverAvailabilityChanged: false,
                },
            })));
            expect(currentTx.session.findUnique).toHaveBeenCalledTimes(1);
            expect(currentTx.sessionMessage.findUnique).not.toHaveBeenCalled();
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expectMeaningfulActivityInSequenceWrite();
        });

        it("does not make a non-unread system message create unread activity when the session was already read", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: true,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-auth",
                seq: 10,
                localId: "auth-event",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content: { t: "encrypted", c: "cipher" },
                localId: "auth-event",
                messageRole: "event",
                trustedAttentionImpact: {
                    affectsUnread: false,
                    affectsMeaningfulActivity: false,
                },
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res.badgeAttentionChanged).toBe(false);
            expect(currentTx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: {
                    sessionId: "s1",
                    accountId: { in: ["u1"] },
                    account: { status: "active" },
                    lastViewedSessionSeq: { gte: 9, lt: 10 },
                },
                data: { lastViewedSessionSeq: 10, unreadSince: null },
            });
            expect(currentTx.session.update).toHaveBeenNthCalledWith(1, {
                where: { id: "s1", currentStorageState: "hosted" },
                select: expect.objectContaining({ seq: true, tag: true, currentStorageState: true }),
                data: { seq: { increment: 1 } },
            });
            expect(currentTx.session.update).toHaveBeenCalledTimes(1);
        });

        it("keeps hosted Voice transcript-history messages out of unread and meaningful activity", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                tag: "system:voice-transcript-history:v1",
                encryptionMode: "e2ee",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: null,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: false,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-voice-history",
                seq: 10,
                localId: "voice-history-final",
                sidechainId: null,
                messageRole: "agent",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "voice-history",
                content: { t: "encrypted", c: "cipher" },
                localId: "voice-history-final",
                messageRole: "agent",
            });

            expect(res.ok).toBe(true);
            if (!res.ok || res.didWrite === false) throw new Error("expected ok + didWrite");
            expect(res.attentionImpact).toEqual({
                affectsUnread: false,
                affectsMeaningfulActivity: false,
            });
            expect(res.badgeAttentionChanged).toBe(false);
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: {
                    sessionId: "voice-history",
                    accountId: { in: ["u1"] },
                    account: { status: "active" },
                    lastViewedSessionSeq: { gte: 0, lt: 10 },
                },
                data: { lastViewedSessionSeq: 10, unreadSince: null },
            });
        });

        it.each(['e2ee', 'plain'] as const)('keeps owner idle-compaction writes quiet for %s Sessions', async (mode) => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const localId = 'context-compaction:idle:native-compact:completed:8';
            const content: PrismaJson.SessionMessageContent = mode === 'e2ee'
                ? { t: 'encrypted', c: 'opaque' }
                : { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                    data: { type: 'context-compaction', phase: 'completed', trigger: 'idle', lifecycleId: 'native-compact' } } } };
            currentTx.session.findUnique.mockResolvedValueOnce({ accountId: 'u1', encryptionMode: mode, grants: [],
                seq: 9, lastViewedSessionSeq: 9, pendingCount: 0, pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0, latestTurnStatus: null, lastRuntimeIssue: null, active: true, archivedAt: null });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({ id: 'm-idle', seq: 10, localId, sidechainId: null,
                messageRole: 'event', content, createdAt, updatedAt: createdAt });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);
            const result = await createSessionMessage({ authentication, inputAdmission: 'authenticatedAccount',
                actorUserId: 'u1', sessionId: 's1', content, localId, messageRole: 'event' });
            expect(result.ok).toBe(true);
            if (!result.ok || result.didWrite === false) throw new Error('Expected the owner event to be written');
            expect(result.badgeAttentionChanged).toBe(false);
            expect(result.attentionImpact).toEqual({ affectsUnread: false, affectsMeaningfulActivity: false });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.accountSessionReadState.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: { lastViewedSessionSeq: 10, unreadSince: null },
            }));
        });

        it("derives non-unread attention for owner-authored encrypted maintenance event local ids", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: true,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-quota",
                seq: 10,
                localId: "agent-quota-wait:quota-blocked_openai-codex_main:reset_at_1900000:connected_service_group_quota_exhausted",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content: { t: "encrypted", c: "cipher" },
                localId: "agent-quota-wait:quota-blocked_openai-codex_main:reset_at_1900000:connected_service_group_quota_exhausted",
                messageRole: "event",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res.badgeAttentionChanged).toBe(false);
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: {
                    sessionId: "s1",
                    accountId: { in: ["u1"] },
                    account: { status: "active" },
                    lastViewedSessionSeq: { gte: 9, lt: 10 },
                },
                data: { lastViewedSessionSeq: 10, unreadSince: null },
            });
        });

        it("derives non-unread attention for owner-authored plaintext maintenance events", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const content = {
                t: "plain",
                v: {
                    role: "agent",
                    content: {
                        type: "event",
                        id: "quota-wait-event",
                        data: {
                            type: "agent-quota-wait",
                            serviceId: "openai-codex",
                            groupId: "main",
                            resetAtMs: 1_900_000,
                            reason: "connected_service_group_quota_exhausted",
                        },
                    },
                },
            } satisfies PrismaJson.SessionMessageContent;

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "plain",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: true,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-quota-plain",
                seq: 10,
                localId: "agent-quota-wait:quota-blocked_openai-codex_main:reset_at_1900000:connected_service_group_quota_exhausted",
                sidechainId: null,
                messageRole: "event",
                content,
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content,
                localId: "agent-quota-wait:quota-blocked_openai-codex_main:reset_at_1900000:connected_service_group_quota_exhausted",
                messageRole: "event",
            });

            expect(res.ok).toBe(true);
            if (!res.ok || res.didWrite === false) throw new Error("expected ok + didWrite");
            expect(res.badgeAttentionChanged).toBe(false);
            expect(res.attentionImpact).toEqual({
                affectsUnread: false,
                affectsMeaningfulActivity: false,
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: {
                    sessionId: "s1",
                    accountId: { in: ["u1"] },
                    account: { status: "active" },
                    lastViewedSessionSeq: { gte: 9, lt: 10 },
                },
                data: { lastViewedSessionSeq: 10, unreadSince: null },
            });
        });

        it("does not derive non-unread attention from maintenance local ids for shared editors", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: true,
                archivedAt: null,
            });
            currentTx.sessionGrant.findUnique.mockResolvedValue({ accessLevel: "edit" });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-quota",
                seq: 10,
                localId: "agent-quota-recovered:quota-blocked_openai-codex_main:reset_at_1900000:fresh_quota_evidence",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]).mockResolvedValueOnce([{ cursor: 102 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u2",
                sessionId: "s1",
                content: { t: "encrypted", c: "cipher" },
                localId: "agent-quota-recovered:quota-blocked_openai-codex_main:reset_at_1900000:fresh_quota_evidence",
                messageRole: "event",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expectMeaningfulActivityInSequenceWrite();
        });

        it("does not let a non-unread system message clear pre-existing unread activity", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "plain",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 7,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                latestTurnStatus: null,
                lastRuntimeIssue: null,
                active: true,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-auth",
                seq: 10,
                localId: "auth-event",
                sidechainId: null,
                messageRole: "event",
                content: { t: "plain", v: {
                    role: "agent",
                    content: {
                        type: "event",
                        id: "auth-event",
                        data: {
                            type: "connected-service-account-switch",
                            serviceId: "openai-codex",
                            groupId: "group-1",
                            fromProfileId: "profile-a",
                            toProfileId: "profile-b",
                            reason: "usage_limit",
                        },
                    },
                } },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content: { t: "plain", v: {
                    role: "agent",
                    content: {
                        type: "event",
                        id: "auth-event",
                        data: {
                            type: "connected-service-account-switch",
                            serviceId: "openai-codex",
                            groupId: "group-1",
                            fromProfileId: "profile-a",
                            toProfileId: "profile-b",
                            reason: "usage_limit",
                        },
                    },
                } },
                localId: "auth-event",
                messageRole: "event",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res.badgeAttentionChanged).toBe(false);
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.session.update).toHaveBeenCalledTimes(1);
        });

        it("keeps auto-advanced non-unread read cursors monotonic when a concurrent writer already moved them ahead", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [],
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce(hostedTranscriptPublication());
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.accountSessionReadState.updateMany.mockResolvedValue({ count: 0 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m-auth",
                seq: 10,
                localId: "auth-event",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content: { t: "encrypted", c: "cipher" },
                localId: "auth-event",
                messageRole: "event",
                trustedAttentionImpact: {
                    affectsUnread: false,
                    affectsMeaningfulActivity: false,
                },
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res.badgeAttentionChanged).toBe(false);
            expect(currentTx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: {
                    sessionId: "s1",
                    accountId: { in: ["u1"] },
                    account: { status: "active" },
                    lastViewedSessionSeq: { gte: 9, lt: 10 },
                },
                data: { lastViewedSessionSeq: 10, unreadSince: null },
            });
            expect(currentTx.session.update).toHaveBeenCalledTimes(1);
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("captures message and ready timestamps after the session seq increment lock is acquired", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                grants: [],
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m_ready",
                seq: 10,
                localId: "ready-local",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "ready-local",
                messageRole: "event",
                trustedSessionEventType: "ready",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res).toMatchObject({
                readyProjection: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt.getTime(),
                },
            });
            expect(currentTx.session.update).toHaveBeenCalledWith({
                where: { id: "s1", currentStorageState: "hosted" },
                select: expect.objectContaining({ seq: true, tag: true, currentStorageState: true }),
                data: {
                    seq: { increment: 1 },
                    meaningfulActivityAt: expect.any(Date),
                },
            });
            expectMeaningfulActivityInSequenceWrite();
            expect(currentTx.session.updateMany).toHaveBeenNthCalledWith(1, {
                where: {
                    id: "s1",
                    OR: [
                        { latestReadyEventSeq: null },
                        { latestReadyEventSeq: { lt: 10 } },
                    ],
                },
                data: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt,
                },
            });
        });

        it("persists a ready-event projection when a later message already advanced the session seq", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                grants: [],
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            // The ready projection's own guard decides; meaningful activity rides the sequence write.
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m_ready",
                seq: 10,
                localId: "ready-local",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "ready-local",
                messageRole: "event",
                trustedSessionEventType: "ready",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res).toMatchObject({
                readyProjection: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt.getTime(),
                },
            });
            expectMeaningfulActivityInSequenceWrite();
            expect(currentTx.session.updateMany).toHaveBeenNthCalledWith(1, {
                where: {
                    id: "s1",
                    OR: [
                        { latestReadyEventSeq: null },
                        { latestReadyEventSeq: { lt: 10 } },
                    ],
                },
                data: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt,
                },
            });
        });

        it("does not return a ready-event projection when a newer ready event already won", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                grants: [],
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m_ready",
                seq: 10,
                localId: "ready-local",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "ready-local",
                messageRole: "event",
                trustedSessionEventType: "ready",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(currentTx.session.updateMany).toHaveBeenNthCalledWith(1, {
                where: {
                    id: "s1",
                    OR: [
                        { latestReadyEventSeq: null },
                        { latestReadyEventSeq: { lt: 10 } },
                    ],
                },
                data: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt,
                },
            });
            expect(res).toMatchObject({
                ok: true,
                didWrite: true,
            });
            expect(res).not.toHaveProperty("readyProjection");
        });

        it("persists a ready-event projection for owner-authored plaintext ready events without a trusted hint", async () => {
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const readyContent = {
                t: "plain",
                v: {
                    role: "agent",
                    content: {
                        type: "event",
                        id: "ready-event-1",
                        data: { type: "ready" },
                    },
                },
            } satisfies PrismaJson.SessionMessageContent;

            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    grants: [],
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                })
                .mockResolvedValueOnce({
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m_ready_plain",
                seq: 10,
                localId: "ready-plain-local",
                sidechainId: null,
                messageRole: "event",
                content: readyContent,
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content: readyContent,
                localId: "ready-plain-local",
                messageRole: "event",
            });

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expectMeaningfulActivityInSequenceWrite();
            expect(currentTx.session.updateMany).toHaveBeenNthCalledWith(1, {
                where: {
                    id: "s1",
                    OR: [
                        { latestReadyEventSeq: null },
                        { latestReadyEventSeq: { lt: 10 } },
                    ],
                },
                data: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt,
                },
            });
            expect(res).toMatchObject({
                ok: true,
                didWrite: true,
                readyProjection: {
                    latestReadyEventSeq: 10,
                    latestReadyEventAt: createdAt.getTime(),
                    latestReadyEventLocalId: "ready-plain-local",
                },
            });
        });

        it("does not let collaborators project ready state from a supplied ready event hint", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "owner-1",
                    encryptionMode: "e2ee",
                    grants: [],
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                })
                .mockResolvedValueOnce({
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue({ accessLevel: "edit" });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m_collab_ready",
                seq: 10,
                localId: "collab-ready-local",
                sidechainId: null,
                messageRole: "event",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]).mockResolvedValueOnce([{ cursor: 102 }]);

            const res = await createSessionMessage({
                authentication,
                inputAdmission: "authenticatedAccount",
                actorUserId: "collab-1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "collab-ready-local",
                messageRole: "event",
                trustedSessionEventType: "ready",
            } as Parameters<typeof createSessionMessage>[0]);

            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expectMeaningfulActivityInSequenceWrite();
            expect(res).toMatchObject({
                ok: true,
                didWrite: true,
            });
            expect(res).not.toHaveProperty("readyProjection");
        });

        it.each(["event", "agent"])("rejects direct-token %s inputs instead of allowing receipt-less encrypted prompts", async (messageRole) => {
            await expect(createSessionMessage({ authentication: { ...authentication, apiTokenGrant: API_TOKEN_FULL_GRANT_V1 },
                inputAdmission: "authenticatedAccount", actorUserId: "u1", sessionId: "s1", ciphertext: "cipher", messageRole }))
                .resolves.toMatchObject({ ok: false, error: "invalid-params" });
        });
        it("rejects a direct-token plaintext nonuser body even when the supplied wire role says user", async () => {
            await expect(createSessionMessage({ authentication: { ...authentication, apiTokenGrant: API_TOKEN_FULL_GRANT_V1 },
                inputAdmission: "authenticatedAccount", actorUserId: "u1", sessionId: "s1",
                content: { t: "plain", v: { role: "agent", text: "not a user input" } }, messageRole: "user" }))
                .resolves.toMatchObject({ ok: false, error: "invalid-params" });
        });

        it("stores encrypted message role metadata and the verified token's per-input constraints", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");

            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [],
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    seq: 9,
                    lastViewedSessionSeq: 9,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m1",
                seq: 10,
                localId: "l1",
                sidechainId: null,
                messageRole: "user",
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });

            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication: {
                ...authentication, apiTokenGrant: { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ["default"] },
            }, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "l1",
                messageRole: "user",
            });

            expect(res.ok).toBe(true);
            if (!res.ok) throw new Error("expected ok");
            expect(res.message.messageRole).toBe("user");
            expect(currentTx.sessionMessage.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        messageRole: "user",
                        inputAdmissionReceipt: expect.objectContaining({
                            actorAccountId: "u1", callerInputConstraints: { models: null, permissionModes: ["default"] },
                        }),
                    }),
                }),
            );
        });

        it("keeps owner-only message writes on the canonical Prisma + change-marking path", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");
            storagePolicyEnv.set("HAPPIER_DB_PROVIDER", "postgres");

            currentTx.session.findUnique.mockResolvedValue({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                active: true,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m1",
                sessionId: "s1",
                seq: 10,
                localId: "l1",
                sidechainId: null,
                messageRole: null,
                authorAccountId: null,
                content: { t: "encrypted", c: "cipher" },
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                createdAt,
                updatedAt,
            });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "l1",
            });

            expect(res.ok).toBe(true);
            if (!res.ok || res.didWrite === false) throw new Error("expected ok + didWrite");
            expect(res.didUpdate).toBe(false);
            expect(res.message).toEqual({
                id: "m1",
                sessionId: "s1",
                seq: 10,
                localId: "l1",
                sidechainId: null,
                messageRole: null,
                authorAccountId: null,
                authorAccountProfile: null,
                inputAdmissionReceipt: null,
                content: { t: "encrypted", c: "cipher" },
                sourceCreatedAt: null,
                sourceUpdatedAt: null,
                createdAt,
                updatedAt,
            });
            expect(res.recipientCursors).toEqual([{ accountId: "u1", cursor: 101 }]);
            expect(accountCursorRows).toHaveBeenCalledTimes(1);
            expect(currentTx.session.update).toHaveBeenCalledTimes(1);
            const sessionUpdateCall = currentTx.session.update.mock.calls[0]?.[0];
            const sessionProjectionUpdateCall = currentTx.session.updateMany.mock.calls[0]?.[0];
            const messageCreateCall = currentTx.sessionMessage.create.mock.calls[0]?.[0];
            expect(sessionUpdateCall).toEqual({
                where: { id: "s1", currentStorageState: "hosted" },
                select: expect.objectContaining({ seq: true, tag: true, currentStorageState: true }),
                data: {
                    seq: { increment: 1 },
                    meaningfulActivityAt: expect.any(Date),
                },
            });
            expect(messageCreateCall).toEqual(expect.objectContaining({
                data: expect.objectContaining({
                    createdAt: expect.any(Date),
                }),
            }));
            expect(sessionProjectionUpdateCall).toBeUndefined();
            expectMeaningfulActivityInSequenceWrite();
            expect(currentTx.sessionMessage.create).toHaveBeenCalledTimes(1);
            expect(observeCreateSessionMessageStage).toHaveBeenCalledWith(
                expect.objectContaining({ stage: "access", result: "ok" }),
            );
            expect(observeCreateSessionMessageStage).toHaveBeenCalledWith(
                expect.objectContaining({ stage: "persist", result: "ok" }),
            );
            expect(observeCreateSessionMessageStage).toHaveBeenCalledWith(
                expect.objectContaining({ stage: "change_tracking", result: "ok" }),
            );
            expect(observeCreateSessionMessageStage).toHaveBeenCalledWith(
                expect.objectContaining({ stage: "total", result: "ok" }),
            );
        });

        it("preserves duplicate localId handling through the canonical Prisma create path", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            const updatedAt = new Date("2020-01-01T00:00:00.000Z");
            storagePolicyEnv.set("HAPPIER_DB_PROVIDER", "postgres");

            currentTx.session.findUnique.mockResolvedValue({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                active: true,
                archivedAt: null,
            });
            currentTx.session.update.mockResolvedValue({ seq: 10, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockRejectedValue({
                code: "P2002",
                meta: {
                    target: ["sessionId", "localId"],
                },
            });
            dbMocks.db.session.findUnique.mockResolvedValue({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [],
                seq: 9,
                lastViewedSessionSeq: 9,
                pendingCount: 0,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
                active: true,
                archivedAt: null,
            });
            dbMocks.db.sessionGrant.findUnique.mockResolvedValue(null);
            dbMocks.db.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                rowRevision: BigInt(0),
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt,
            });
            currentTx.sessionMessage.findUnique.mockResolvedValue({
                id: "m1",
                seq: 4,
                localId: "l1",
                sidechainId: null,
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt,
            });

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
                localId: "l1",
            });

            expect(res).toEqual({
                ok: true,
                didWrite: false,
                didUpdate: false,
                badgeAttentionChanged: false,
                message: {
                    id: "m1",
                    seq: 4,
                    localId: "l1",
                    sidechainId: null,
                    messageRole: null,
                    inputAdmissionReceipt: null,
                    content: { t: "encrypted", c: "cipher" },
                    createdAt,
                    updatedAt,
                },
                recipientCursors: [],
            });
            expect(currentTx.session.update).toHaveBeenCalledTimes(1);
            expect(currentTx.sessionMessage.create).toHaveBeenCalledTimes(1);
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects encrypted writes when the session encryptionMode is plain (with a stable code)", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique.mockResolvedValue({ accountId: "u1", encryptionMode: "plain" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 1, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m1",
                seq: 1,
                localId: null,
                content: { t: "encrypted", c: "cipher" },
                createdAt,
                updatedAt: createdAt,
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                ciphertext: "cipher",
            });

            expect(res).toEqual({ ok: false, error: "invalid-params", code: "session_encryption_mode_mismatch" });
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionMessage.create).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("stores plain content when the session encryptionMode is plain and storagePolicy is optional", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");

            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique.mockResolvedValue({ accountId: "u1", encryptionMode: "plain" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 1, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m1",
                seq: 1,
                localId: null,
                content: { t: "plain", v: { type: "user", text: "hi" } },
                createdAt,
                updatedAt: createdAt,
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

                const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                    actorUserId: "u1",
                    sessionId: "s1",
                    content: { t: "plain", v: { type: "user", text: "hi" } },
            });

            expect(res.ok).toBe(true);
            expect(currentTx.sessionMessage.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        content: { t: "plain", v: { type: "user", text: "hi" } },
                        messageRole: "user",
                    }),
                }),
            );
        });

        it("lets a valid supplied role override a plaintext envelope role", async () => {
            const createdAt = new Date("2020-01-01T00:00:00.000Z");
            storagePolicyEnv.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");

            currentTx.sessionMessage.findUnique.mockResolvedValue(null);
            currentTx.session.findUnique.mockResolvedValue({ accountId: "u1", encryptionMode: "plain" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.update.mockResolvedValue({ seq: 1, currentStorageState: "hosted" });
            currentTx.sessionMessage.create.mockResolvedValue({
                id: "m1",
                seq: 1,
                localId: null,
                sidechainId: null,
                messageRole: "event",
                content: { t: "plain", v: { role: "agent", content: { type: "acp", data: { type: "tool-call" } } } },
                createdAt,
                updatedAt: createdAt,
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            const res = await createSessionMessage({ authentication, inputAdmission: "authenticatedAccount",
                actorUserId: "u1",
                sessionId: "s1",
                content: { t: "plain", v: { role: "agent", content: { type: "acp", data: { type: "tool-call" } } } },
                messageRole: "event",
            });

            expect(res).toEqual(expect.objectContaining({ ok: true }));
            if (!res.ok) throw new Error("expected ok");
            expect(res.message.messageRole).toBe("event");
            expect(currentTx.sessionMessage.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        messageRole: "event",
                    }),
                }),
            );
        });
    });

    describe("updateSessionMetadata", () => {
        it("rejects layout-zero metadata edits from a non-owner editor", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "edit" });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]).mockResolvedValueOnce([{ cursor: 11 }]);

            const res = await updateSessionMetadata({ authentication,
                actorUserId: "u2",
                sessionId: "s1",
                expectedVersion: 5,
                metadataCiphertext: "shared-editor-write",
            });

            expect(res).toEqual({
                ok: false,
                error: "forbidden",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("still rejects a layout-zero metadata write from a view-only participant", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "view" });

            const res = await updateSessionMetadata({ authentication,
                actorUserId: "u2",
                sessionId: "s1",
                expectedVersion: 5,
                metadataCiphertext: "unauthorized-write",
            });

            expect(res).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("does not return legacy current metadata when layout activation wins the CAS race", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 1,
                    ownerMetadata: "owner-ciphertext",
                    metadataVersion: 6,
                    metadata: "shared-safe",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 0 });

            const res = await updateSessionMetadata({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 5,
                metadataCiphertext: "stale-legacy-write",
            });

            expect(res).toEqual({
                ok: false,
                error: "metadata_privacy_upgrade_required",
            });
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("keeps semantically equal plaintext metadata at the current version without a write", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({ accountId: "u1" })
                .mockResolvedValue({
                    accountId: "u1",
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "{\"a\":1,\"b\":2}",
                    encryptionMode: "plain",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await updateSessionMetadata({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 5,
                metadataCiphertext: "{\"b\":2,\"a\":1}",
            });

            expect(res).toEqual({
                ok: true,
                version: 5,
                metadata: "{\"a\":1,\"b\":2}",
                recipientCursors: [],
                badgeAttentionChanged: false,
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("advances only the private cursor for a semantic metadata no-op", async () => {
            const session = {
                id: "s1", ...hostedTranscriptPublication(),
                metadataLayoutVersion: 0, ownerMetadata: null, metadataVersion: 5,
                metadata: '{"a":1,"b":2}', encryptionMode: "plain", seq: 9,
                account: { status: "active" }, grants: [],  
                latestReadyEventSeq: null, latestTurnStatus: null,
            };
            const privateReadState = {
                findUnique: vi.fn().mockResolvedValue({ lastViewedSessionSeq: 2, unreadSince: new Date(100) }),
                updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            };
            Object.assign(currentTx, { accountSessionReadState: privateReadState });
            currentTx.account.findUnique.mockResolvedValue({ status: "active" });
            currentTx.session.findUnique.mockResolvedValue(session);
            accountCursorRows.mockResolvedValue([{ cursor: 200 }]);

            const result = await updateSessionMetadata({ authentication,
                actorUserId: "u1", sessionId: "s1", expectedVersion: 5,
                metadataCiphertext: '{"b":2,"a":1}', readCursorHintV1: { lastViewedSessionSeq: 8 },
            });

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(privateReadState.updateMany).toHaveBeenCalledWith({
                where: { accountId: "u1", sessionId: "s1", lastViewedSessionSeq: { lt: 8 } },
                data: { lastViewedSessionSeq: 8, unreadSince: new Date(100) },
            });
            expect(result).toMatchObject({
                ok: true, version: 5, metadata: '{"a":1,"b":2}', recipientCursors: [],
                privateReadCursor: { accountId: "u1", lastViewedSessionSeq: 8, actorChangeCursor: 200 },
            });
        });

    });

    describe("updateSessionAgentState", () => {
        it("admits newly pending main-turn request occurrences in the Agent-state transaction", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    tag: "session-tag",
                    grants: [],
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.account.findMany.mockResolvedValueOnce(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const occurrence = {
                requestId: "request-1",
                sourceTurnId: "turn-1",
                requestKind: "user_action" as const,
                occurredAt: 123,
            };
            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                userActionRequiredOccurrences: [occurrence],
            });

            expect(res).toMatchObject({ ok: true, version: 2 });
            expect(admitSessionLifecycleAutomationRunsTx).toHaveBeenCalledWith({
                tx: expect.any(Object),
                accountId: "u1",
                presetPoolSelections: undefined,
                recipientAccountIds: ["u1"],
                sourceSession: expect.objectContaining({ id: "s1", accountId: "u1" }),
                sourceLatestTurnId: "turn-1",
                occurrence: {
                    v: 1,
                    kind: "sessionLifecycle",
                    event: "userActionRequired",
                    sourceSessionId: "s1",
                    sourceTurnId: "turn-1",
                    requestId: "request-1",
                    requestKind: "user_action",
                    occurredAt: 123,
                    facts: { attentionKind: "decision" },
                },
            });
        });

        it("writes the published pending request projection while the parent turn is live", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    tag: "session-tag",
                    grants: [],
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "in_progress",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "in_progress",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.account.findMany.mockResolvedValueOnce(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const params: Parameters<typeof updateSessionAgentState>[0] & { pendingRequestNewestCreatedAt: number } = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                pendingPermissionRequestCount: 2,
                pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: 500,
            };
            const res = await updateSessionAgentState(params);

            expect(res).toMatchObject({
                ok: true,
                pendingPermissionRequestCount: 2,
                pendingUserActionRequestCount: 1,
                pendingRequestObservedAt: 500,
            });
            expect(currentTx.session.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    pendingPermissionRequestCount: 2,
                    pendingUserActionRequestCount: 1,
                    pendingRequestObservedAt: new Date(500),
                }),
            }));
        });

        it("accepts request-owned pending projections after the foreground turn terminalizes", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "plain",
                    tag: "session-tag",
                    grants: [],
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "completed",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "completed",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.account.findMany.mockResolvedValueOnce(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const params: Parameters<typeof updateSessionAgentState>[0] & { pendingRequestNewestCreatedAt: number } = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                pendingPermissionRequestCount: 2,
                pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: 500,
            };
            const res = await updateSessionAgentState(params);

            expect(res).toMatchObject({
                ok: true,
                version: 2,
                pendingPermissionRequestCount: 2,
                pendingUserActionRequestCount: 1,
                pendingRequestObservedAt: 500,
            });
            expect(currentTx.session.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    agentState: "a2",
                    pendingPermissionRequestCount: 2,
                    pendingUserActionRequestCount: 1,
                    pendingRequestObservedAt: new Date(500),
                }),
            }));
        });

        it("rejects layout-zero Agent-state edits from a non-owner admin", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    agentStateVersion: 5,
                    agentState: "legacy-agent-state",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "admin" });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]).mockResolvedValueOnce([{ cursor: 11 }]);

            const res = await updateSessionAgentState({
                actorUserId: "u2",
                sessionId: "s1",
                expectedVersion: 5,
                agentStateCiphertext: "shared-editor-write",
            });

            expect(res).toEqual({
                ok: false,
                error: "forbidden",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("still rejects a layout-zero Agent-state write from an unshared participant", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await updateSessionAgentState({
                actorUserId: "u2",
                sessionId: "s1",
                expectedVersion: 5,
                agentStateCiphertext: "unauthorized-write",
            });

            expect(res).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("does not return legacy current Agent state when a partial split wins the CAS race", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    agentStateVersion: 1,
                    agentState: "legacy-state",
                    seq: 0,
                    pendingCount: 0,
                    pendingBlockedCount: 0,
                    lastViewedSessionSeq: null,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: "partial-split-owner-ciphertext",
                    agentStateVersion: 2,
                    agentState: "private-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 0 });

            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "stale-legacy-state",
            });

            expect(res).toEqual({
                ok: false,
                error: "metadata_privacy_upgrade_required",
            });
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("fences the owner Agent-state CAS writer", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: null,
            });

            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("fences pending request projection writes carried by the legacy Agent-state writer", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                pendingPermissionRequestCount: 2,
                pendingUserActionRequestCount: 1,
            });

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
        });

        it("fences stale pending request projections carried by the legacy Agent-state writer", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "failed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const params: Parameters<typeof updateSessionAgentState>[0] & { pendingRequestNewestCreatedAt: number } = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                pendingPermissionRequestCount: 1,
                pendingUserActionRequestCount: 1,
                pendingRequestNewestCreatedAt: 150,
            };
            const res = await updateSessionAgentState(params);

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
        });

        it("fences count-only pending request projections carried by the legacy Agent-state writer", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "failed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                pendingPermissionRequestCount: 1,
                pendingUserActionRequestCount: 1,
            });

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
        });

        it("fences fresh pending request projections carried by the legacy Agent-state writer", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    pendingRequestObservedAt: null,
                    latestTurnStatus: "failed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const params: Parameters<typeof updateSessionAgentState>[0] & { pendingRequestNewestCreatedAt: number } = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                pendingPermissionRequestCount: 1,
                pendingUserActionRequestCount: 0,
                pendingRequestNewestCreatedAt: 250,
            };
            const res = await updateSessionAgentState(params);

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
        });

        it("fences runtime issue summary boundary input carried by the legacy Agent-state writer", async () => {
            const issue = {
                v: 1,
                scope: "primary_session",
                status: "failed",
                code: "agent_status_error",
                source: "agent_status_error",
                occurredAt: 200,
                provider: "acp",
                sanitizedPreview: "Provider reported an error",
            } as const;

            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: null,
                    latestTurnStatus: null,
                    latestTurnStatusObservedAt: null,
                    lastRuntimeIssueJson: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.sessionTurn.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.create.mockResolvedValue({});
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const params: Parameters<typeof updateSessionAgentState>[0] & {
                runtimeIssueSummaryV1: unknown;
            } = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                runtimeIssueSummaryV1: {
                    latestTurnStatus: "failed",
                    lastRuntimeIssue: issue,
                },
            };
            const res = await updateSessionAgentState(params);

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.findUnique).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.create).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.create).not.toHaveBeenCalled();
            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
        });

        it("does not expose runtimeIssueSummaryV1 in typed update-state params", () => {
            const params: Parameters<typeof updateSessionAgentState>[0] = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                // @ts-expect-error runtimeIssueSummaryV1 was a dev-only update-state bridge and is no longer accepted.
                runtimeIssueSummaryV1: { latestTurnStatus: "failed" },
            };

            expect(params).toMatchObject({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
            });
        });

        it("fences malformed runtime issue summary boundary input carried by the legacy Agent-state writer", async () => {
            const invalidRuntimeIssueSummaryV1: unknown = {
                latestTurnStatus: "failed",
                lastRuntimeIssue: {
                    v: 1,
                    scope: "primary_session",
                    status: "completed",
                    code: "agent_status_error",
                    source: "agent_status_error",
                    occurredAt: 200,
                },
            };
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    agentStateVersion: 1,
                    agentState: "a1",
                    seq: 2,
                    lastViewedSessionSeq: 2,
                    pendingCount: 0,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: null,
                    latestTurnStatus: null,
                    latestTurnStatusObservedAt: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const params: Parameters<typeof updateSessionAgentState>[0] & Record<"runtimeIssueSummaryV1", unknown> = {
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 1,
                agentStateCiphertext: "a2",
                runtimeIssueSummaryV1: invalidRuntimeIssueSummaryV1,
            };
            const res = await updateSessionAgentState(params);

            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.findUnique).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.create).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.create).not.toHaveBeenCalled();
            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
        });

        it("fences before the legacy Agent-state CAS retry path", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({ agentStateVersion: 4, agentState: "aOld" })
                .mockResolvedValueOnce({ agentStateVersion: 5, agentState: "aFresh" });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 0 });

            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 4,
                agentStateCiphertext: null,
            });

            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("fences before the legacy Agent-state CAS missing-row retry path", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({ agentStateVersion: 4, agentState: "aOld" })
                .mockResolvedValueOnce(null);
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 0 });

            const res = await updateSessionAgentState({
                actorUserId: "u1",
                sessionId: "s1",
                expectedVersion: 4,
                agentStateCiphertext: null,
            });

            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("applySessionTurnMutation", () => {
        const beginMutation = {
            v: 1,
            sessionId: "s1",
            mutationId: "mutation-begin",
            turnId: "turn-1",
            action: "begin",
            provider: "codex",
            observedAt: 100,
        } as const;

        const completedTurnRow = {
            id: "row-turn-1",
            sessionId: "s1",
            turnId: "turn-1",
            agentId: "codex",
            agentTurnId: "provider-turn-1",
            initiator: "user",
            workDepth: 0,
            workflowInvocationJson: null,
            status: "completed",
            startedAt: BigInt(100),
            updatedAt: BigInt(200),
            terminalAt: BigInt(200),
            lastRuntimeIssue: null,
            transcriptAnchorsJson: null,
            rollbackState: null,
            rollbackReason: null,
            agentRollbackOrdinal: null,
            rollbackUpdatedAt: null,
            lastMutationId: "mutation-complete",
        };

        const usageLimitIssue = {
            v: 1,
            scope: "primary_session",
            status: "failed",
            code: "usage_limit",
            source: "usage_limit",
            occurredAt: 200,
            provider: "codex",
            agentTurnId: "provider-turn-1",
            sanitizedPreview: "Provider usage limit reached",
            usageLimit: {
                v: 1,
                resetAtMs: null,
                retryAfterMs: null,
                quotaScope: "account",
                recoverability: "switch_account",
                connectedService: {
                    serviceId: "openai-codex",
                    profileId: "old-profile",
                    groupId: "codex-group",
                },
            },
        } as const;

        const failedUsageLimitTurnRow = {
            ...completedTurnRow,
            status: "failed",
            updatedAt: BigInt(200),
            terminalAt: BigInt(200),
            lastRuntimeIssueJson: JSON.stringify(usageLimitIssue),
            lastMutationId: "mutation-failed",
        };

        it("materializes a begun turn without requiring agent state", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssueJson: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                    latestTurnId: null,
                    lastRuntimeIssue: null,
                })
                .mockResolvedValueOnce(hostedTranscriptPublication());
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.create.mockResolvedValue({
                id: "row-turn-1",
                sessionId: "s1",
                turnId: "turn-1",
                agentId: "codex",
                agentTurnId: null,
                status: "in_progress",
                initiator: "user",
                workDepth: 0,
                workflowInvocationJson: null,
                startedAt: BigInt(100),
                updatedAt: BigInt(100),
                terminalAt: null,
                lastRuntimeIssue: null,
                transcriptAnchorsJson: null,
                rollbackState: null,
                rollbackReason: null,
                agentRollbackOrdinal: null,
                rollbackUpdatedAt: null,
                lastMutationId: "mutation-begin",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);
            const dateNowMock = vi.spyOn(Date, "now").mockReturnValue(1_000);
            // Advance at receipt persistence, not incidental clock reads during admission.
            currentTx.sessionTurnMutationReceipt.create.mockImplementation(async () => {
                dateNowMock.mockReturnValue(2_000);
            });

            const res = await (async () => {
                try {
                    return await applySessionTurnMutation({ authentication,
                    actorUserId: "u1",
                    mutation: beginMutation,
                    });
                } finally {
                    dateNowMock.mockRestore();
                }
            })();

            expect(currentTx.sessionTurn.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    sessionId: "s1",
                    turnId: "turn-1",
                    agentId: "codex",
                    status: "in_progress",
                    startedAt: BigInt(100),
                    updatedAt: BigInt(100),
                    transcriptAnchorProjectionVersion: 1,
                    transcriptAnchorMinSeq: null,
                    transcriptAnchorMaxSeq: null,
                    lastMutationId: "mutation-begin",
                }),
            });
            expect(currentTx.session.update).toHaveBeenCalledWith({
                where: { id: "s1" },
                select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
                data: {
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    thinking: true,
                    thinkingAt: new Date(100),
                },
            });
            expect(currentTx.sessionTurnMutationReceipt.create).toHaveBeenCalledWith({
                data: {
                    sessionId: "s1",
                    mutationId: "mutation-begin",
                    turnId: "turn-1",
                    action: "begin",
                    decision: "stale-in-progress",
                    observedAt: BigInt(100),
                    appliedAt: BigInt(1_000),
                },
            });
            expect(currentTx.sessionTurnMutationReceipt.update).toHaveBeenCalledWith({
                where: {
                    sessionId_mutationId: {
                        sessionId: "s1",
                        mutationId: "mutation-begin",
                    },
                },
                data: {
                    turnId: "turn-1",
                    action: "begin",
                    decision: "applied",
                    observedAt: BigInt(100),
                    appliedAt: BigInt(2_000),
                },
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: true,
                latestTurnId: "turn-1",
                latestTurnStatus: "in_progress",
                latestTurnStatusObservedAt: 100,
                lastRuntimeIssue: null,
                recipientCursors: [{ accountId: "u1", cursor: 101 }],
                badgeAttentionChanged: false,
                receipt: {
                    appliedAt: 2_000,
                },
            });
        });

        it("persists transcript anchors and their query projection when beginning a turn", async () => {
            const transcriptAnchors = {
                startUserMessageSeq: 14,
                userMessageSeqs: [14, 16],
                startSeqInclusive: 13,
                endSeqInclusive: 21,
                finalAssistantMessageSeq: 20,
            } as const;
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssueJson: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: null,
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce(hostedTranscriptPublication());
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.create.mockResolvedValue({
                id: "row-turn-1",
                sessionId: "s1",
                turnId: "turn-1",
                agentId: "codex",
                agentTurnId: null,
                status: "in_progress",
                startedAt: BigInt(100),
                updatedAt: BigInt(100),
                terminalAt: null,
                lastRuntimeIssue: null,
                transcriptAnchorsJson: JSON.stringify(transcriptAnchors),
                rollbackState: null,
                rollbackReason: null,
                agentRollbackOrdinal: null,
                rollbackUpdatedAt: null,
                lastMutationId: "mutation-begin-anchored",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 101 }]);

            await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-begin-anchored",
                    transcriptAnchors,
                },
            });

            expect(currentTx.sessionTurn.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    transcriptAnchorsJson: JSON.stringify(transcriptAnchors),
                    transcriptAnchorProjectionVersion: 1,
                    transcriptAnchorMinSeq: 13,
                    transcriptAnchorMaxSeq: 21,
                }),
            });
        });

        it("touches the current active turn and derives a tolerant anchor query projection", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                })
                .mockResolvedValueOnce(hostedTranscriptPublication());
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                updatedAt: BigInt(100),
                lastRuntimeIssueJson: null,
                transcriptAnchorsJson: JSON.stringify({
                    startUserMessageSeq: "legacy-invalid-entry",
                    startSeqInclusive: 11,
                    userMessageSeqs: [4, "legacy-invalid-entry"],
                    endSeqInclusive: null,
                    finalAssistantMessageSeq: 19,
                }),
                lastMutationId: "mutation-begin",
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                updatedAt: BigInt(250),
                lastRuntimeIssueJson: null,
                lastMutationId: "mutation-touch",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 251 }]);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-touch",
                    turnId: "turn-1",
                    action: "touch_active",
                    provider: "codex",
                    agentTurnId: "provider-turn-1",
                    observedAt: 250,
                },
            });

            expect(currentTx.sessionTurn.update).toHaveBeenCalledWith({
                where: { id: "row-turn-1" },
                data: expect.objectContaining({
                    status: "in_progress",
                    updatedAt: BigInt(250),
                    transcriptAnchorProjectionVersion: 1,
                    transcriptAnchorMinSeq: 4,
                    transcriptAnchorMaxSeq: 19,
                    lastMutationId: "mutation-touch",
                }),
            });
            expect(currentTx.session.update).toHaveBeenCalledWith({
                where: { id: "s1" },
                select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
                data: {
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    // A touch is activity: the status keeps the time it began.
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    thinking: true,
                    thinkingAt: new Date(100),
                },
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: true,
                latestTurnId: "turn-1",
                latestTurnStatus: "in_progress",
                latestTurnStatusObservedAt: 100,
                lastRuntimeIssue: null,
                recipientCursors: [{ accountId: "u1", cursor: 251 }],
            });
        });

        it("sanitizes usage-limit runtime issue metadata before persisting a failed turn", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            const unsafeIssue = {
                v: 1,
                scope: "primary_session",
                status: "failed",
                code: "usage_limit",
                source: "usage_limit",
                occurredAt: 250,
                provider: "codex",
                sanitizedPreview: "Usage limit reached",
                usageLimit: {
                    v: 1,
                    resetAtMs: null,
                    retryAfterMs: null,
                    quotaScope: "account",
                    recoverability: "wait",
                    providerLimitId: "Bearer secret-provider-limit-token",
                    planType: "enterprise secret plan",
                    action: {
                        kind: "open_url",
                        url: "https://provider.example/usage?access_token=secret#fragment",
                    },
                },
            } as const;

            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                updatedAt: BigInt(100),
                lastRuntimeIssueJson: null,
                lastMutationId: "mutation-begin",
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                status: "failed",
                updatedAt: BigInt(250),
                terminalAt: BigInt(250),
                lastRuntimeIssueJson: JSON.stringify({
                    ...unsafeIssue,
                    usageLimit: {
                        v: 1,
                        resetAtMs: null,
                        retryAfterMs: null,
                        quotaScope: "account",
                        recoverability: "wait",
                        planType: null,
                    },
                }),
                lastMutationId: "mutation-fail",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 251 }]);

            await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-fail",
                    turnId: "turn-1",
                    action: "fail",
                    provider: "codex",
                    observedAt: 250,
                    issue: unsafeIssue,
                },
            });

            const turnUpdateData = currentTx.sessionTurn.update.mock.calls[0]?.[0]?.data;
            const sessionUpdateData = currentTx.session.update.mock.calls[0]?.[0]?.data;
            const persistedTurnIssue = JSON.parse(turnUpdateData.lastRuntimeIssueJson);
            const persistedSessionIssue = JSON.parse(sessionUpdateData.lastRuntimeIssue);
            expect(persistedTurnIssue.usageLimit).toMatchObject({
                v: 1,
                resetAtMs: null,
                retryAfterMs: null,
                quotaScope: "account",
                recoverability: "wait",
                planType: null,
            });
            expect(persistedTurnIssue.usageLimit).not.toHaveProperty("providerLimitId");
            expect(persistedTurnIssue.usageLimit).not.toHaveProperty("action");
            expect(persistedSessionIssue.usageLimit).not.toHaveProperty("providerLimitId");
            expect(persistedSessionIssue.usageLimit).not.toHaveProperty("action");
        });

        it("preserves request projections when materializing a terminal turn", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            const issue = {
                v: 1,
                scope: "primary_session",
                status: "failed",
                code: "opencode_prompt_submission_failed",
                source: "agent_session_error",
                occurredAt: 250,
                provider: "opencode",
                sanitizedPreview: "Error: TypeError: fetch failed",
            } as const;

            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 1,
                    pendingUserActionRequestCount: 1,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                updatedAt: BigInt(100),
                lastRuntimeIssueJson: null,
                lastMutationId: "mutation-begin",
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                status: "failed",
                updatedAt: BigInt(250),
                terminalAt: BigInt(250),
                lastRuntimeIssueJson: JSON.stringify(issue),
                lastMutationId: "mutation-fail",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 251 }]);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-fail",
                    turnId: "turn-1",
                    action: "fail",
                    provider: "opencode",
                    observedAt: 250,
                    issue,
                },
            });

            expect(currentTx.session.update).toHaveBeenCalledWith({
                where: { id: "s1" },
                select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
                data: expect.objectContaining({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "failed",
                }),
            });
            const turnWrite = currentTx.session.update.mock.calls[0]?.[0].data;
            expect(turnWrite).not.toHaveProperty("pendingPermissionRequestCount");
            expect(turnWrite).not.toHaveProperty("pendingUserActionRequestCount");
            expect(turnWrite).not.toHaveProperty("pendingRequestObservedAt");
            expect(res).toMatchObject({
                ok: true,
                didApply: true,
                latestTurnStatus: "failed",
            });
        });

        it("ignores out-of-order active touches that would move in-progress freshness backwards", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(500),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(500),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                updatedAt: BigInt(500),
                lastRuntimeIssueJson: null,
                lastMutationId: "mutation-touch-newer",
            });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-touch-older",
                    turnId: "turn-1",
                    action: "touch_active",
                    provider: "codex",
                    observedAt: 450,
                },
            });

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    sessionId: "s1",
                    mutationId: "mutation-touch-older",
                    turnId: "turn-1",
                    action: "touch_active",
                    decision: "stale-in-progress",
                    observedAt: BigInt(450),
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "stale-in-progress",
                latestTurnId: "turn-1",
                latestTurnStatus: "in_progress",
                latestTurnStatusObservedAt: 500,
            });
        });

        it("acknowledges duplicate mutation receipts without rewriting rows", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssueJson: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue({ id: "receipt-1" });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-complete",
                    action: "complete",
                    agentTurnId: "provider-turn-1",
                    observedAt: 200,
                },
            });

            expect(currentTx.sessionTurn.create).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "duplicate-mutation",
                latestTurnId: "turn-1",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: 200,
                lastRuntimeIssue: null,
                recipientCursors: [],
                badgeAttentionChanged: false,
            });
        });

        it("returns the persisted receipt for duplicate mutation replays", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-later",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(900),
                    lastRuntimeIssueJson: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-later",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(900),
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue({
                id: "receipt-1",
                sessionId: "s1",
                mutationId: "mutation-replayed",
                turnId: null,
                action: "end_session",
                decision: "missing-turn",
                observedAt: BigInt(111),
                appliedAt: BigInt(222),
            });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-replayed",
                    action: "complete",
                    agentTurnId: "provider-turn-later",
                    observedAt: 999,
                },
            });

            expect(currentTx.sessionTurn.create).not.toHaveBeenCalled();
            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.create).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.update).not.toHaveBeenCalled();
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "duplicate-mutation",
                latestTurnId: "turn-later",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: 900,
                receipt: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-replayed",
                    action: "end_session",
                    decision: "missing-turn",
                    observedAt: 111,
                    appliedAt: 222,
                },
            });
        });

        it("materializes a terminal turn and defers exact-turn ineligible diagnostics without suppressing siblings", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                id: "row-turn-1",
                sessionId: "s1",
                turnId: "turn-1",
                agentId: "codex",
                agentTurnId: "provider-turn-1",
                status: "in_progress",
                startedAt: BigInt(100),
                updatedAt: BigInt(100),
                terminalAt: null,
                lastRuntimeIssue: null,
                transcriptAnchorsJson: null,
                rollbackState: null,
                rollbackReason: null,
                agentRollbackOrdinal: null,
                rollbackUpdatedAt: null,
                lastMutationId: "mutation-begin",
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                lastMutationId: "mutation-complete",
            });
            currentTx.session.update.mockResolvedValue({});
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 102 }]);
            admitSessionLifecycleAutomationRunsTx.mockResolvedValue([
                { triggerId: "trigger-admitted", result: { kind: "admitted", run: { id: "run-1" } } },
                { triggerId: "trigger-ineligible", result: { kind: "ineligible", reason: "definitionInvalid" } },
            ]);

            await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-complete",
                    action: "complete",
                    agentTurnId: "provider-turn-1",
                    observedAt: 200,
                },
            });

            expect(currentTx.session.update).toHaveBeenCalledWith({
                where: { id: "s1" },
                select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
                data: expect.objectContaining({
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    thinking: false,
                    thinkingAt: new Date(200),
                }),
            });
            expect(admitSessionLifecycleAutomationRunsTx).toHaveBeenCalledTimes(1);
            expect(admitSessionLifecycleAutomationRunsTx).toHaveBeenCalledWith({
                tx: expect.any(Object),
                accountId: "u1",
                presetPoolSelections: undefined,
                providerLimited: false,
                recipientAccountIds: ["u1"],
                sourceSession: expect.objectContaining({ id: "s1", accountId: "u1" }),
                sourceTurnFacts: { initiator: "user", workDepth: 0 },
                occurrence: {
                    v: 1,
                    kind: "sessionLifecycle",
                    event: "parentTurnCompleted",
                    sourceSessionId: "s1",
                    sourceTurnId: "turn-1",
                    occurredAt: 200,
                },
            });
            expect(acquireAccountEncryptionTransitionFenceInTx).toHaveBeenCalledWith(
                expect.any(Object),
                "u1",
                "content",
            );
            expect(
                acquireAccountEncryptionTransitionFenceInTx.mock.invocationCallOrder[0]!,
            ).toBeLessThan(currentTx.sessionTurn.update.mock.invocationCallOrder[0]!);
            expect(warn).toHaveBeenCalledOnce();
            expect(warn).toHaveBeenCalledWith(
                {
                    module: "session-write",
                    event: "automation_session_lifecycle_admission_ineligible",
                    reason: "definitionInvalid",
                    triggerId: "trigger-ineligible",
                    accountId: "u1",
                    sourceSessionId: "s1",
                    sourceTurnId: "turn-1",
                },
                "Session lifecycle Automation admission was ineligible after Session settlement",
            );
        });

        it("does not let stale in-progress evidence overwrite a terminal turn", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue(completedTurnRow);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-stale-begin",
                    observedAt: 300,
                },
            });

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    sessionId: "s1",
                    mutationId: "mutation-stale-begin",
                    turnId: "turn-1",
                    action: "begin",
                    decision: "stale-in-progress",
                    observedAt: BigInt(300),
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "terminal-turn",
                latestTurnId: "turn-1",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: 200,
            });
        });

        it("persists a bounded provider checkpoint with rollback eligibility without changing lifecycle status", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                })
                .mockResolvedValueOnce(hostedTranscriptPublication());
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.findMany.mockResolvedValue([{
                id: "s1",
                accountId: "u1",
                currentStorageState: "hosted",
                account: { status: "active" },
            }]);
            currentTx.sessionGrant.findMany.mockResolvedValue([]);
            accountCursorRows.mockResolvedValue([{ cursor: 101 }]);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, endSeqInclusive: 10 }),
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, endSeqInclusive: 10 }),
                rollbackState: "eligible",
                agentRollbackOrdinal: 4,
                rollbackUpdatedAt: BigInt(300),
                lastMutationId: "mutation-rollback-eligible",
            });
            currentTx.sessionTurn.findMany.mockResolvedValue([{
                rollbackState: "eligible",
                transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1 }),
            }]);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-rollback-eligible",
                    turnId: "turn-1",
                    action: "mark_rollback_eligible",
                    agentRollbackOrdinal: 4,
                    transcriptAnchors: {
                        providerCheckpoint: {
                            kind: "grok_prompt_index",
                            promptIndex: 3,
                        },
                    },
                    observedAt: 300,
                },
            });

            expect(res).not.toHaveProperty("reason");
            expect(res).toMatchObject({ ok: true, didApply: true });
            expect(currentTx.sessionTurn.update).toHaveBeenCalledWith({
                where: { id: "row-turn-1" },
                data: expect.objectContaining({
                    status: "completed",
                    rollbackState: "eligible",
                    agentRollbackOrdinal: 4,
                    transcriptAnchorsJson: JSON.stringify({
                        startUserMessageSeq: 1,
                        endSeqInclusive: 10,
                        providerCheckpoint: {
                            kind: "grok_prompt_index",
                            promptIndex: 3,
                        },
                    }),
                    rollbackUpdatedAt: BigInt(300),
                    lastMutationId: "mutation-rollback-eligible",
                }),
            });
            // Non-current annotation touches recency only (6c42cf6285); exact args prove no lifecycle field moved.
            expect(currentTx.session.update).toHaveBeenCalledWith({ where: { id: "s1" }, select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT, data: { updatedAt: expect.any(Date) } });
            expect(res).toMatchObject({
                ok: true,
                didApply: true,
                latestTurnId: "turn-1",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: 200,
                rollbackEligibleTurnStarts: [1],
                recipientCursors: [{ accountId: "u1", cursor: 101 }],
            });
        });

        it("does not mark rollback eligible without trusted transcript anchors", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                transcriptAnchorsJson: null,
            });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-untrusted-rollback",
                    turnId: "turn-1",
                    action: "mark_rollback_eligible",
                    agentRollbackOrdinal: 4,
                    observedAt: 300,
                },
            });

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.update).toHaveBeenCalledWith({
                where: {
                    sessionId_mutationId: {
                        sessionId: "s1",
                        mutationId: "mutation-untrusted-rollback",
                    },
                },
                data: expect.objectContaining({
                    turnId: "turn-1",
                    action: "mark_rollback_eligible",
                    decision: "stale-terminal",
                    observedAt: BigInt(300),
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "terminal-turn",
                latestTurnId: "turn-1",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: 200,
            });
        });

        it("does not mark failed turns rollback eligible", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "failed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "failed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "failed",
                transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: 1, endSeqInclusive: 10 }),
            });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-failed-rollback",
                    turnId: "turn-1",
                    action: "mark_rollback_eligible",
                    observedAt: 300,
                },
            });

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "terminal-turn",
                latestTurnId: "turn-1",
                latestTurnStatus: "failed",
                latestTurnStatusObservedAt: 200,
            });
        });

        it("does not let an older turn terminal event overwrite a newer active latest turn", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-2",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(250),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-2",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(250),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockImplementation(async ({ where }: { where: { sessionId_turnId: { turnId: string } } }) => {
                if (where.sessionId_turnId.turnId === "turn-1") {
                    return {
                        ...completedTurnRow,
                        status: "in_progress",
                        terminalAt: null,
                        updatedAt: BigInt(100),
                    };
                }
                if (where.sessionId_turnId.turnId === "turn-2") {
                    return {
                        ...completedTurnRow,
                        id: "row-turn-2",
                        turnId: "turn-2",
                        status: "in_progress",
                        terminalAt: null,
                        updatedAt: BigInt(250),
                    };
                }
                return null;
            });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-old-complete",
                    turnId: "turn-1",
                    action: "complete",
                    observedAt: 300,
                },
            });

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.session.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.update).toHaveBeenCalledWith({
                where: {
                    sessionId_mutationId: {
                        sessionId: "s1",
                        mutationId: "mutation-old-complete",
                    },
                },
                data: expect.objectContaining({
                    turnId: "turn-1",
                    action: "complete",
                    decision: "stale-terminal",
                    observedAt: BigInt(300),
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "terminal-turn",
                latestTurnId: "turn-2",
                latestTurnStatus: "in_progress",
                latestTurnStatusObservedAt: 250,
            });
        });

        it.each(["in_progress", "cancelled"] as const)("merges appended transcript anchors without dropping previous user message seqs on %s turns", async status => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: status,
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: status,
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status,
                terminalAt: status === "cancelled" ? BigInt(130) : null,
                transcriptAnchorsJson: JSON.stringify({
                    startUserMessageSeq: 1,
                    startSeqInclusive: 2,
                    endSeqInclusive: 8,
                    userMessageSeqs: [1, 3],
                }),
            });
            currentTx.sessionTurn.update.mockImplementation(async (args: { data: { transcriptAnchorsJson?: string } }) => ({
                ...completedTurnRow,
                status,
                terminalAt: status === "cancelled" ? BigInt(130) : null,
                transcriptAnchorsJson: args.data.transcriptAnchorsJson ?? null,
                updatedAt: BigInt(150),
                lastMutationId: "mutation-anchors-2",
            }));
            currentTx.sessionMessage.findFirst.mockResolvedValue({ seq: 10, messageRole: "agent", sidechainId: null });

            const result = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: SessionTurnMutationV1Schema.parse({
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-anchors-2",
                    turnId: "turn-1",
                    action: "append_transcript_anchors",
                    transcriptAnchors: {
                        userMessageSeqs: [3, 5],
                        endSeqInclusive: 12,
                        finalAssistantMessageSeq: 10,
                    },
                    observedAt: 150,
                }),
            });

            expect(result).toMatchObject({ ok: true, didApply: true });
            const updateArg = currentTx.sessionTurn.update.mock.calls[0]?.[0];
            const anchors = JSON.parse(updateArg.data.transcriptAnchorsJson);
            expect(anchors).toEqual({
                startUserMessageSeq: 1,
                startSeqInclusive: 2,
                endSeqInclusive: 12,
                userMessageSeqs: [1, 3, 5],
                finalAssistantMessageSeq: 10,
            });
            expect(updateArg.data).toMatchObject({
                status,
                transcriptAnchorProjectionVersion: 1,
                transcriptAnchorMinSeq: 1,
                transcriptAnchorMaxSeq: 12,
            });
            expect(updateArg.data).not.toHaveProperty("terminalAt");
        });

        it.each(["complete", "append_transcript_anchors"] as const)("rejects a final assistant anchor outside the canonical turn transcript range on %s", async action => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 12,
                    pendingCount: 0,
                    lastViewedSessionSeq: 12,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    seq: 12,
                    pendingCount: 0,
                    lastViewedSessionSeq: 12,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                transcriptAnchorsJson: JSON.stringify({
                    startSeqInclusive: 1,
                    endSeqInclusive: 10,
                    userMessageSeqs: [1],
                }),
            });

            const result = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-invalid-final-anchor",
                    turnId: "turn-1",
                    action,
                    transcriptAnchors: { finalAssistantMessageSeq: 11 },
                    observedAt: 200,
                },
            });

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(result).toEqual({ ok: false, error: "invalid-params" });

            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1", encryptionMode: "e2ee", seq: 12,
                    pendingCount: 0, lastViewedSessionSeq: 12,
                    pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1", latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100), lastRuntimeIssue: null,
                    active: true, archivedAt: null, grants: [],
                })
                .mockResolvedValueOnce({
                    seq: 12, pendingCount: 0, lastViewedSessionSeq: 12,
                    pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1", latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100), lastRuntimeIssue: null,
                    active: true, archivedAt: null,
                });
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                transcriptAnchorsJson: JSON.stringify({
                    startSeqInclusive: 1,
                    endSeqInclusive: 10,
                    userMessageSeqs: [1],
                }),
            });
            currentTx.sessionMessage.findFirst.mockResolvedValue({
                seq: 10,
                messageRole: "agent",
                sidechainId: null,
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                transcriptAnchorsJson: JSON.stringify({
                    startSeqInclusive: 1,
                    endSeqInclusive: 10,
                    userMessageSeqs: [1],
                    finalAssistantMessageSeq: 10,
                }),
            });
            currentTx.session.update.mockResolvedValue({});
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 200 }]);

            const accepted = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-valid-final-anchor",
                    turnId: "turn-1",
                    action,
                    transcriptAnchors: { finalAssistantMessageSeq: 10 },
                    observedAt: 201,
                },
            });

            expect(currentTx.sessionMessage.findFirst).toHaveBeenCalledWith({
                where: { sessionId: "s1", seq: 10 },
                select: { seq: true, messageRole: true, sidechainId: true },
            });
            expect(accepted).toMatchObject({ ok: true, didApply: true });
        });

        it("treats receipt unique conflicts as duplicate mutations", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue(completedTurnRow);
            currentTx.sessionTurnMutationReceipt.create.mockRejectedValue(Object.assign(new Error("duplicate"), { code: "P2002" }));

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-stale-begin",
                    observedAt: 300,
                },
            });

            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "duplicate-mutation",
                latestTurnId: "turn-1",
                latestTurnStatus: "completed",
                latestTurnStatusObservedAt: 200,
                lastRuntimeIssue: null,
                recipientCursors: [],
                badgeAttentionChanged: false,
            });
        });

        it("persists a non-positive decision for an exact end-session target that is missing", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            const dateNowMock = vi.spyOn(Date, "now").mockReturnValue(1_000);
            // Advance at receipt persistence, not incidental clock reads during admission.
            currentTx.sessionTurnMutationReceipt.create.mockImplementation(async () => {
                dateNowMock.mockReturnValue(2_000);
            });
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: null,
                    latestTurnStatus: null,
                    latestTurnStatusObservedAt: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: null,
                    latestTurnStatus: null,
                    latestTurnStatusObservedAt: null,
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-end-empty",
                    action: "end_session",
                    turnId: "turn-missing",
                    observedAt: 300,
                },
            });
            dateNowMock.mockRestore();

            expect(currentTx.sessionTurnMutationReceipt.update).toHaveBeenCalledWith({
                where: {
                    sessionId_mutationId: {
                        sessionId: "s1",
                        mutationId: "mutation-end-empty",
                    },
                },
                data: expect.objectContaining({
                    turnId: "turn-missing",
                    action: "end_session",
                    decision: "missing-turn",
                    observedAt: BigInt(300),
                    appliedAt: BigInt(2_000),
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "no-current-turn",
                receipt: {
                    action: "end_session",
                    turnId: "turn-missing",
                    decision: "missing-turn",
                    appliedAt: 2_000,
                },
            });
        });

        it("replays the stored duplicate receipt after a begin-turn P2002 race", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            const dateNowMock = vi.spyOn(Date, "now").mockReturnValue(150);
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: null,
                    latestTurnStatus: null,
                    latestTurnStatusObservedAt: null,
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                })
                .mockResolvedValueOnce({
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.create.mockRejectedValue(Object.assign(new Error("duplicate turn"), { code: "P2002" }));
            currentTx.sessionTurnMutationReceipt.update.mockResolvedValue({});

            const res = await (async () => {
                try {
                    return await applySessionTurnMutation({ authentication,
                        actorUserId: "u1",
                        mutation: beginMutation,
                    });
                } finally {
                    dateNowMock.mockRestore();
                }
            })();

            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "duplicate-mutation",
                latestTurnId: "turn-1",
                latestTurnStatus: "in_progress",
                latestTurnStatusObservedAt: 100,
                lastRuntimeIssue: null,
                recipientCursors: [],
                badgeAttentionChanged: false,
                receipt: {
                    sessionId: "s1",
                    mutationId: "mutation-begin",
                    turnId: "turn-1",
                    action: "begin",
                    decision: "duplicate-mutation",
                    observedAt: 100,
                    appliedAt: 150,
                },
            });
        });

        it("allows a newer accepted turn to become in-progress after a terminal turn", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "completed",
                    latestTurnStatusObservedAt: BigInt(200),
                    lastRuntimeIssueJson: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                    currentStorageState: "hosted",
                    lastRuntimeIssue: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.create.mockResolvedValue({
                ...completedTurnRow,
                id: "row-turn-2",
                turnId: "turn-2",
                agentTurnId: null,
                status: "in_progress",
                startedAt: BigInt(300),
                updatedAt: BigInt(300),
                terminalAt: null,
                lastMutationId: "mutation-next-begin",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 102 }]);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    ...beginMutation,
                    mutationId: "mutation-next-begin",
                    turnId: "turn-2",
                    observedAt: 300,
                },
            });

            expect(currentTx.session.update).toHaveBeenCalledWith({
                where: { id: "s1" },
                select: SESSION_TRANSCRIPT_PUBLICATION_RECIPIENT_PROJECTION_SELECT,
                data: {
                    latestTurnId: "turn-2",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(300),
                    lastRuntimeIssue: null,
                    thinking: true,
                    thinkingAt: new Date(300),
                },
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: true,
                latestTurnId: "turn-2",
                latestTurnStatus: "in_progress",
                latestTurnStatusObservedAt: 300,
            });
        });

        it("terminalizes only the active current turn on session end", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-1",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(100),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-1",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: "in_progress",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                status: "in_progress",
                terminalAt: null,
                updatedAt: BigInt(100),
            });
            currentTx.sessionTurn.update.mockResolvedValue({
                ...completedTurnRow,
                status: "cancelled",
                updatedAt: BigInt(400),
                terminalAt: BigInt(400),
                lastMutationId: "mutation-end",
            });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 103 }]);

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "mutation-end",
                    turnId: "turn-1",
                    action: "end_session",
                    observedAt: 400,
                },
            });

            expect(currentTx.sessionTurn.update).toHaveBeenCalledWith({
                where: { id: "row-turn-1" },
                data: expect.objectContaining({
                    status: "cancelled",
                    updatedAt: BigInt(400),
                    terminalAt: BigInt(400),
                    lastRuntimeIssueJson: null,
                    lastMutationId: "mutation-end",
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: true,
                latestTurnId: "turn-1",
                latestTurnStatus: "cancelled",
                latestTurnStatusObservedAt: 400,
            });
        });

        it.each(["completed", "failed", "cancelled"] as const)(
            "acknowledges exact daemon end after runtime terminalization of a %s turn without rewriting it",
            async (status) => {
                expect(typeof applySessionTurnMutation).toBe("function");
                currentTx.session.findUnique
                    .mockResolvedValueOnce({
                        accountId: "u1",
                        encryptionMode: "e2ee",
                        seq: 5,
                        pendingCount: 0,
                        lastViewedSessionSeq: 5,
                        pendingPermissionRequestCount: 0,
                        pendingUserActionRequestCount: 0,
                        latestTurnId: "turn-1",
                        latestTurnStatus: status,
                        latestTurnStatusObservedAt: BigInt(200),
                        lastRuntimeIssue: null,
                        active: true,
                        archivedAt: null,
                        grants: [],
                    })
                    .mockResolvedValueOnce({
                        latestTurnId: "turn-1",
                        latestTurnStatus: status,
                        latestTurnStatusObservedAt: BigInt(200),
                        lastRuntimeIssue: null,
                        active: true,
                        archivedAt: null,
                    });
                currentTx.sessionGrant.findUnique.mockResolvedValue(null);
                currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
                currentTx.sessionTurn.findUnique.mockResolvedValue({
                    ...completedTurnRow,
                    status,
                });

                const res = await applySessionTurnMutation({ authentication,
                    actorUserId: "u1",
                    mutation: {
                        v: 1,
                        sessionId: "s1",
                        mutationId: `daemon-end-${status}`,
                        action: "end_session",
                        turnId: "turn-1",
                        observedAt: 400,
                    },
                });

                expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
                expect(currentTx.session.update).not.toHaveBeenCalled();
                expect(currentTx.sessionTurnMutationReceipt.update).toHaveBeenCalledWith({
                    where: {
                        sessionId_mutationId: {
                            sessionId: "s1",
                            mutationId: `daemon-end-${status}`,
                        },
                    },
                    data: expect.objectContaining({
                        turnId: "turn-1",
                        action: "end_session",
                        decision: "duplicate-terminal",
                        observedAt: BigInt(400),
                    }),
                });
                expect(res).toMatchObject({
                    ok: true,
                    didApply: false,
                    reason: "terminal-turn",
                    receipt: {
                        turnId: "turn-1",
                        action: "end_session",
                        decision: "duplicate-terminal",
                    },
                    latestTurnId: "turn-1",
                    latestTurnStatus: status,
                    latestTurnStatusObservedAt: 200,
                    recipientCursors: [],
                    badgeAttentionChanged: false,
                });
            },
        );

        it("does not let a stale end-session settlement cancel a turn begun after the observed exit", async () => {
            expect(typeof applySessionTurnMutation).toBe("function");
            const dateNowMock = vi.spyOn(Date, "now")
                .mockReturnValueOnce(1_000)
                .mockReturnValueOnce(2_000)
                .mockReturnValue(3_000);
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnId: "turn-2",
                    latestTurnStatus: "in_progress",
                    latestTurnStatusObservedAt: BigInt(500),
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                    grants: [],
                })
                .mockResolvedValueOnce({
                    latestTurnId: "turn-2",
                    seq: 5,
                    pendingCount: 0,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    latestTurnStatus: "in_progress",
                    lastRuntimeIssue: null,
                    active: true,
                    archivedAt: null,
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.sessionTurnMutationReceipt.findUnique.mockResolvedValue(null);
            // The replacement runner's turn began at 500 — AFTER the daemon observed the dead
            // runner's exit at 400. The queued settlement must not cancel it.
            currentTx.sessionTurn.findUnique.mockResolvedValue({
                ...completedTurnRow,
                turnId: "turn-2",
                status: "in_progress",
                startedAt: BigInt(500),
                updatedAt: BigInt(500),
                terminalAt: null,
            });

            const res = await applySessionTurnMutation({ authentication,
                actorUserId: "u1",
                mutation: {
                    v: 1,
                    sessionId: "s1",
                    mutationId: "daemon-exit-turn-settlement:s1:400",
                    action: "end_session",
                    turnId: "turn-2",
                    observedAt: 400,
                },
            });
            dateNowMock.mockRestore();

            expect(currentTx.sessionTurn.update).not.toHaveBeenCalled();
            expect(currentTx.sessionTurnMutationReceipt.update).toHaveBeenCalledWith({
                where: {
                    sessionId_mutationId: {
                        sessionId: "s1",
                        mutationId: "daemon-exit-turn-settlement:s1:400",
                    },
                },
                data: expect.objectContaining({
                    action: "end_session",
                    turnId: "turn-2",
                    decision: "stale-terminal",
                }),
            });
            expect(res).toMatchObject({
                ok: true,
                didApply: false,
                reason: "terminal-turn",
                latestTurnId: "turn-2",
                latestTurnStatus: "in_progress",
            });
        });
    });

    describe("private read cursor operations", () => {
        function readTx(params: {
            seq?: number;
            cursor?: number;
            owner?: string;
            publication?: Record<string, unknown>;
        } = {}) {
            const row = {
                id: "s1", ...hostedTranscriptPublication(params.owner ?? "u1"),
                seq: params.seq ?? 8, latestReadyEventSeq: null, latestTurnStatus: "in_progress",
                account: { status: "active" }, grants: [],   ...params.publication,
            };
            const tx = {
                ...currentTx,
                account: { findUnique: vi.fn().mockResolvedValue({ status: "active" }), findMany: vi.fn() },
                session: { ...currentTx.session, findUnique: vi.fn().mockResolvedValue(row) },
                accountSessionReadState: {
                    findUnique: vi.fn().mockResolvedValue({ lastViewedSessionSeq: params.cursor ?? 8, unreadSince: null }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
            };
            return { tx, row };
        }

        it.each([
            { incoming: 9, cursor: 3, seq: 8, expected: 8, didChange: true },
            { incoming: 4, cursor: 5, seq: 8, expected: 5, didChange: false },
            { incoming: 9, cursor: 0, seq: 0, expected: 0, didChange: false },
        ])("updateSessionReadCursor clamps $incoming and never regresses cursor $cursor", async ({ incoming, cursor, seq, expected, didChange }) => {
            const { tx } = readTx({ cursor, seq });
            currentTx = tx;
            accountCursorRows.mockResolvedValue([{ cursor: 200 }]);
            const result = await updateSessionReadCursor({ authentication,  actorUserId: "u1", sessionId: "s1", lastViewedSessionSeq: incoming });
            expect(result).toMatchObject({
                ok: true, accountId: "u1", lastViewedSessionSeq: expected, visibleSessionSeq: seq,
                didChange, actorChangeCursor: didChange ? 200 : null,
            });
            expect(tx.session.updateMany).not.toHaveBeenCalled();
            expect(currentTx.account.findMany).not.toHaveBeenCalled();
            if (didChange) {
                expect(tx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                    where: { accountId: "u1", sessionId: "s1", lastViewedSessionSeq: { lt: expected } },
                    data: { lastViewedSessionSeq: expected, unreadSince: null },
                });
                expect(accountCursorRows.mock.calls.map(([, accountId, kind, entityId, , hint]) => ({
                    accountId, kind, entityId, hint: typeof hint === "string" ? JSON.parse(hint) : hint,
                }))).toContainEqual({
                    accountId: "u1", kind: "session", entityId: "s1",
                    hint: { lastViewedSessionSeq: expected, teamSharedResourcesAffect: false, followReceiverAvailabilityChanged: false },
                });
            } else {
                expect(tx.accountSessionReadState.updateMany).not.toHaveBeenCalled();
                expect(accountCursorRows).not.toHaveBeenCalled();
            }
        });

        it("applySessionReadCursorOperation does not scan transcript messages when unauthorized", async () => {
            const { tx } = readTx({ owner: "owner" });
            currentTx = tx;
            expect(await applySessionReadCursorOperation({ authentication,  actorUserId: "intruder", sessionId: "s1", operation: { kind: "mark-unread" } }))
                .toEqual({ ok: false, error: "forbidden" });
            expect(dbMocks.db.sessionMessage.findMany).not.toHaveBeenCalled();
            expect(tx.sessionMessage.findMany).not.toHaveBeenCalled();
            expect(tx.accountSessionReadState.updateMany).not.toHaveBeenCalled();
        });

        it("applySessionReadCursorOperation scans outside transactions and reauthorizes before lowering", async () => {
            const lifecycle: string[] = [];
            const initial = readTx({ seq: 11, cursor: 11 });
            const final = readTx({ seq: 11, cursor: 11 });
            initial.tx.account.findUnique.mockImplementation(async () => {
                lifecycle.push("initial-authorization");
                return { status: "active" };
            });
            final.tx.account.findUnique.mockImplementation(async () => {
                lifecycle.push("final-authorization");
                return { status: "active" };
            });
            final.tx.accountSessionReadState.updateMany.mockImplementation(async () => {
                lifecycle.push("lower-cursor");
                return { count: 1 };
            });
            transactionQueue.push(initial.tx, final.tx);
            dbMocks.db.sessionMessage.findMany.mockImplementation(async (args) => {
                if (args.select?.transcriptObservationProvenance) {
                    lifecycle.push("external-scan");
                    return [
                        { id: "m11", seq: 11, transcriptObservationProvenance: { kind: "non_dependent", source: "history" } },
                        { id: "m10", seq: 10, transcriptObservationProvenance: { kind: "non_dependent", source: "background" } },
                        { id: "m7", seq: 7, transcriptObservationProvenance: { kind: "non_dependent", source: "guessed" } },
                    ];
                }
                return [
                    { id: "m10", content: { t: "plain", v: { role: "agent", content: { type: "event", id: "quota", data: {
                        type: "agent-quota-wait", serviceId: "openai-codex", groupId: "main", resetAtMs: 1_900_000,
                        reason: "connected_service_group_quota_exhausted",
                    } } } } },
                    { id: "m7", content: { malformed: true } },
                ];
            });
            accountCursorRows.mockResolvedValue([{ cursor: 200 }]);
            const result = await applySessionReadCursorOperation({ authentication,  actorUserId: "u1", sessionId: "s1", operation: { kind: "mark-unread" } });
            // Repeated admission reads in one transaction are one lifecycle stage.
            expect(lifecycle.filter((stage, index) => stage !== lifecycle[index - 1])).toEqual([
                "initial-authorization", "external-scan", "final-authorization", "lower-cursor",
            ]);
            expect(initial.tx.sessionMessage.findMany).not.toHaveBeenCalled();
            expect(final.tx.sessionMessage.findMany).not.toHaveBeenCalled();
            expect(dbMocks.db.sessionMessage.findMany).toHaveBeenNthCalledWith(2, {
                where: { sessionId: "s1", sidechainId: null, id: { in: ["m10"] } },
                select: { id: true, content: true, contentBytes: true, localId: true },
            });
            expect(dbMocks.db.sessionMessage.findMany).toHaveBeenNthCalledWith(3, {
                where: { sessionId: "s1", sidechainId: null, id: { in: ["m7"] } },
                select: { id: true, content: true, contentBytes: true, localId: true },
            });
            expect(final.tx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: { accountId: "u1", sessionId: "s1", lastViewedSessionSeq: { gt: 6 } },
                data: { lastViewedSessionSeq: 6, unreadSince: expect.any(Date) },
            });
            expect(result).toMatchObject({ ok: true, accountId: "u1", lastViewedSessionSeq: 6, actorChangeCursor: 200, didChange: true, readState: "unread" });
        });

        it("applySessionReadCursorOperation rejects access revoked during the external scan", async () => {
            const initial = readTx();
            const final = readTx({ owner: "other" });
            transactionQueue.push(initial.tx, final.tx);
            dbMocks.db.sessionMessage.findMany.mockResolvedValue([]);
            expect(await applySessionReadCursorOperation({ authentication,  actorUserId: "u1", sessionId: "s1", operation: { kind: "mark-unread" } }))
                .toEqual({ ok: false, error: "forbidden" });
            expect(final.tx.accountSessionReadState.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("applySessionReadCursorOperation does not lower a stale scan when fresh state is already unread", async () => {
            const initial = readTx({ seq: 7, cursor: 7 });
            const final = readTx({ seq: 9, cursor: 7 });
            transactionQueue.push(initial.tx, final.tx);
            dbMocks.db.sessionMessage.findMany
                .mockResolvedValueOnce([{ id: "m7", seq: 7, transcriptObservationProvenance: null }])
                .mockResolvedValueOnce([{ id: "m7", content: { t: "encrypted", c: "ciphertext" } }]);
            expect(await applySessionReadCursorOperation({ authentication,  actorUserId: "u1", sessionId: "s1", operation: { kind: "mark-unread" } }))
                .toMatchObject({ ok: true, lastViewedSessionSeq: 7, didChange: false, actorChangeCursor: null, readState: "unread" });
            expect(final.tx.accountSessionReadState.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it.each([
            { seq: 8, cursor: 8, messageSeq: null, expected: 7, publication: {} },
            { seq: 742, cursor: 742, messageSeq: 739, expected: 738, publication: { latestReadyEventSeq: 110, latestTurnStatus: "completed" } },
            { seq: 12, cursor: 12, messageSeq: 8, expected: 7, publication: { currentStorageState: "server_partial", acceptedThroughServerSeq: 8 } },
        ])("applySessionReadCursorOperation marks unread at material published boundary $expected", async ({ seq, cursor, messageSeq, expected, publication }) => {
            const { tx } = readTx({ seq, cursor, publication });
            currentTx = tx;
            if (messageSeq === null) dbMocks.db.sessionMessage.findMany.mockResolvedValue([]);
            else dbMocks.db.sessionMessage.findMany
                .mockResolvedValueOnce([{ id: "material", seq: messageSeq, transcriptObservationProvenance: null }])
                .mockResolvedValueOnce([{ id: "material", content: { t: "encrypted", c: "ciphertext" } }]);
            const result = await applySessionReadCursorOperation({ authentication,  actorUserId: "u1", sessionId: "s1", operation: { kind: "mark-unread" } });
            expect(result).toMatchObject({ ok: true, lastViewedSessionSeq: expected, readState: "unread", didChange: true });
            expect(tx.accountSessionReadState.updateMany).toHaveBeenCalledWith({
                where: { accountId: "u1", sessionId: "s1", lastViewedSessionSeq: { gt: expected } },
                data: { lastViewedSessionSeq: expected, unreadSince: expect.any(Date) },
            });
            if (publication.currentStorageState === "server_partial") {
                expect(dbMocks.db.sessionMessage.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
                    where: { sessionId: "s1", sidechainId: null, seq: { lte: 8 } },
                }));
            }
        });

        it("applySessionReadCursorOperation marks read without scanning and clears private unread time", async () => {
            const { tx } = readTx({ cursor: 3 });
            currentTx = tx;
            accountCursorRows.mockResolvedValue([{ cursor: 200 }]);
            const result = await applySessionReadCursorOperation({ authentication,  actorUserId: "u1", sessionId: "s1", operation: { kind: "mark-read" } });
            expect(result).toMatchObject({
                ok: true, accountId: "u1", lastViewedSessionSeq: 8, unreadSince: null,
                actorChangeCursor: 200, didChange: true, readState: "read",
                viewerReadState: { state: "tracking", lastViewedSessionSeq: 8, unreadSince: null },
            });
            expect(dbMocks.db.sessionMessage.findMany).not.toHaveBeenCalled();
            expect(tx.session.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("patchSession", () => {
        it("rejects layout-zero atomic patches from a non-owner editor", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "edit" });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]).mockResolvedValueOnce([{ cursor: 11 }]);

            const res = await patchSession({ authentication,
                actorUserId: "u2",
                sessionId: "s1",
                metadata: { ciphertext: "shared-editor-write", expectedVersion: 5 },
                agentState: { ciphertext: null, expectedVersion: 9 },
            });

            expect(res).toEqual({
                ok: false,
                error: "forbidden",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("atomically records a conditioned layout-zero model intent only while inactive", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [],
                })
                .mockResolvedValue({
                    active: false,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    encryptionMode: "e2ee",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: {
                    ciphertext: "inactive-model-intent",
                    expectedVersion: 5,
                },
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    active: false,
                    metadataVersion: 5,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "inactive-model-intent",
                    metadataBytes: null,
                    metadataVersion: 6,
                },
            });
            expect(res).toEqual({
                ok: true,
                recipientCursors: expect.any(Array),
                metadata: {
                    version: 6,
                    value: "inactive-model-intent",
                },
            });
        });

        it("rejects a conditioned layout-zero model intent when the initial row is active", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [],
                })
                .mockResolvedValue({
                    active: true,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    encryptionMode: "e2ee",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: {
                    ciphertext: "inactive-model-intent",
                    expectedVersion: 5,
                },
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
            });

            expect(res).toEqual({
                ok: false,
                error: "session_active",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects a conditioned layout-zero model intent when a claim wins its CAS race", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [],
                })
                .mockResolvedValueOnce({
                    active: false,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    encryptionMode: "e2ee",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                })
                .mockResolvedValueOnce({
                    active: false,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    encryptionMode: "e2ee",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                })
                .mockResolvedValue({
                    accountId: "u1",
                    active: true,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: {
                    ciphertext: "inactive-model-intent",
                    expectedVersion: 5,
                },
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    active: false,
                    metadataVersion: 5,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "inactive-model-intent",
                    metadataBytes: null,
                    metadataVersion: 6,
                },
            });
            expect(res).toEqual({
                ok: false,
                error: "session_active",
            });
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("keeps an ordinary layout-zero metadata CAS unfenced by active state", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    encryptionMode: "e2ee",
                    grants: [],
                })
                .mockResolvedValueOnce({
                    active: true,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    encryptionMode: "e2ee",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                })
                .mockResolvedValueOnce({
                    active: true,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    encryptionMode: "e2ee",
                    agentStateVersion: 9,
                    agentState: "legacy-agent-state",
                })
                .mockResolvedValue({ ...hostedTranscriptPublication(), accountId: "u1" });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.account.findMany.mockResolvedValueOnce(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: {
                    ciphertext: "ordinary-active-write",
                    expectedVersion: 5,
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataVersion: 5,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "ordinary-active-write",
                    metadataBytes: null,
                    metadataVersion: 6,
                },
            });
            expect(res).toEqual({
                ok: true,
                recipientCursors: [{ accountId: "u1", cursor: 10 }],
                metadata: {
                    version: 6,
                    value: "ordinary-active-write",
                },
            });
        });

        it("still rejects a layout-zero atomic patch from a view-only participant", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                encryptionMode: "e2ee",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "view" });

            const res = await patchSession({ authentication,
                actorUserId: "u2",
                sessionId: "s1",
                metadata: { ciphertext: "unauthorized-write", expectedVersion: 5 },
            });

            expect(res).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("fences legacy writers after the privacy layout activates", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({ accountId: "u1" })
                .mockResolvedValue({
                    accountId: "u1",
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-safe",
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: { ciphertext: "legacy-whole-bag", expectedVersion: 5 },
                agentState: { ciphertext: "owner-full-state", expectedVersion: 9 },
            });

            expect(res).toEqual({
                ok: false,
                error: "metadata_privacy_upgrade_required",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("fences before the legacy atomic patch version-mismatch path", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({ accountId: "u1" })
                .mockResolvedValue({
                    accountId: "u1",
                    metadataVersion: 5,
                    metadata: "mCurrent",
                    agentStateVersion: 9,
                    agentState: "aCurrent",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: { ciphertext: "mNew", expectedVersion: 4 },
                agentState: { ciphertext: null, expectedVersion: 9 },
            });

            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("fences the owner legacy atomic patch writer", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValue({
                    metadataVersion: 1,
                    metadata: "m1",
                    agentStateVersion: 2,
                    agentState: "a2",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]).mockResolvedValueOnce([{ cursor: 11 }]);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: { ciphertext: "mNew", expectedVersion: 1 },
                agentState: { ciphertext: null, expectedVersion: 2 },
            });

            expect(res).toEqual({ ok: false, error: "metadata_privacy_upgrade_required" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("does not return legacy tuple values when a future layout wins the atomic CAS race", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1" })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 1,
                    metadata: "legacy-metadata",
                    agentStateVersion: 2,
                    agentState: "legacy-state",
                })
                .mockResolvedValueOnce({
                    metadataLayoutVersion: 2,
                    ownerMetadata: null,
                    metadataVersion: 2,
                    metadata: "future-metadata",
                    agentStateVersion: 3,
                    agentState: "future-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValue({ count: 0 });

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: { ciphertext: "stale-metadata", expectedVersion: 1 },
                agentState: { ciphertext: "stale-state", expectedVersion: 2 },
            });

            expect(res).toEqual({
                ok: false,
                error: "metadata_privacy_upgrade_required",
            });
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("keeps semantic metadata and exact Agent-state no-ops version-stable", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({ accountId: "u1" })
                .mockResolvedValue({
                    accountId: "u1",
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 1,
                    metadata: "{\"a\":1,\"b\":2}",
                    encryptionMode: "plain",
                    agentStateVersion: 2,
                    agentState: "same-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: {
                    ciphertext: "{\"b\":2,\"a\":1}",
                    expectedVersion: 1,
                },
                agentState: {
                    ciphertext: "same-state",
                    expectedVersion: 2,
                },
            });

            expect(res).toEqual({
                ok: true,
                recipientCursors: [],
                metadata: { version: 1, value: "{\"a\":1,\"b\":2}" },
                agentState: { version: 2, value: "same-state" },
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("increments only the changed field while fencing every supplied version and the layout", async () => {
            currentTx.session.findUnique
                .mockResolvedValue({
                    accountId: "u1",
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    metadataVersion: 1,
                    metadata: "{\"a\":1}",
                    encryptionMode: "plain",
                    agentStateVersion: 2,
                    agentState: "before",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });

            const res = await patchSession({ authentication,
                actorUserId: "u1",
                sessionId: "s1",
                metadata: {
                    ciphertext: "{ \"a\": 1 }",
                    expectedVersion: 1,
                },
                agentState: {
                    ciphertext: "after",
                    expectedVersion: 2,
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataVersion: 1,
                    agentStateVersion: 2,
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    agentState: "after",
                    agentStateBytes: null,
                    agentStateVersion: 3,
                },
            });
            expect(res).toEqual({
                ok: true,
                recipientCursors: expect.any(Array),
                metadata: { version: 1, value: "{\"a\":1}" },
                agentState: { version: 3, value: "after" },
            });
        });
    });

    describe("updateSessionMetadataEnvelopeTuple", () => {
        const previousOwnerMetadataCiphertext =
            "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==";
        const caseOnlyDistinctPreviousOwnerMetadataCiphertext =
            "oRoBAGMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==";
        const ownerMetadataCiphertext =
            "oRohIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzh6m869PVe0miAb8CnDsASVAnt9+tG1Zg==";
        const previousOwnerMetadataEnvelope = { t: "encrypted", c: previousOwnerMetadataCiphertext } as const;
        const caseOnlyDistinctPreviousOwnerMetadataEnvelope = { t: "encrypted", c: caseOnlyDistinctPreviousOwnerMetadataCiphertext } as const;
        const ownerMetadataEnvelope = { t: "encrypted", c: ownerMetadataCiphertext } as const;
        const storedPreviousOwnerMetadata = JSON.stringify(previousOwnerMetadataEnvelope);
        const storedCaseOnlyDistinctPreviousOwnerMetadata = JSON.stringify(caseOnlyDistinctPreviousOwnerMetadataEnvelope);
        const storedOwnerMetadata = JSON.stringify(ownerMetadataEnvelope);

        beforeEach(() => {
            storagePolicyEnv.set("HAPPIER_DB_PROVIDER", "postgres");
            const accountContentBinding =
                createAccountContentBinding();
            currentTx.account.findUnique.mockResolvedValue({
                encryptionMode: "e2ee",
                publicKey: accountContentBinding.publicKey,
                contentPublicKey:
                    accountContentBinding.contentPublicKey,
                contentPublicKeySig:
                    accountContentBinding.contentPublicKeySig,
            });
            withSessionProjectionQueries(currentTx);
            currentTx.$executeRawUnsafe = vi.fn(async () => 1);
        });

        it.each([
            {
                accountMode: "plain" as const,
                account: {
                    encryptionMode: "plain",
                    publicKey: null,
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                },
                ownerEnvelope: ownerMetadataEnvelope,
            },
            {
                accountMode: "e2ee" as const,
                account: null,
                ownerEnvelope: {
                    t: "plain" as const,
                    v: { v: 1 as const },
                },
            },
        ])("rejects a $accountMode Account owner-envelope mismatch after admission without Session effects", async ({
            account,
            accountMode,
            ownerEnvelope,
        }) => {
            if (account) {
                currentTx.account.findUnique.mockResolvedValue(account);
            }
            currentTx.session.findUnique.mockResolvedValue({ accountId: "u1", encryptionMode: accountMode, grants: [] });

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: ownerEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(res).toEqual({
                ok: false,
                error: "invalid-params",
            });
            expect(currentTx.$queryRawUnsafe).toHaveBeenCalledWith(
                'SELECT "id" FROM "Account" WHERE "id" = $1 FOR KEY SHARE', "u1",
            );
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("admits actor Account content before owner Session access", async () => {
            const callLog: string[] = [];
            const queryRaw = currentTx.$queryRawUnsafe!;
            currentTx.$queryRawUnsafe = vi.fn(
                async (query: string, ...bindings: unknown[]) => {
                    if (query === 'SELECT "id" FROM "Account" WHERE "id" = $1 FOR KEY SHARE') {
                        callLog.push(`fence:${bindings[0]}`);
                    }
                    return queryRaw(query, ...bindings);
                },
            );
            currentTx.session.findUnique
                .mockImplementationOnce(async () => {
                    callLog.push("session:access");
                    return { accountId: "u1", grants: [] };
                })
                .mockImplementationOnce(async () => {
                    callLog.push("session:tuple");
                    return {
                        metadataLayoutVersion: 1,
                        metadataVersion: 4,
                        metadata: "shared-old",
                        ownerMetadata: storedPreviousOwnerMetadata,
                        agentStateVersion: 8,
                        agentState: "agent-old",
                    };
                });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValue([{ cursor: 10 }]);

            await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(callLog).toContain("fence:u1");
            expect(callLog.indexOf("fence:u1")).toBeLessThan(callLog.indexOf("session:tuple"));
        });

        it("atomically records a conditioned owner tuple only while inactive", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: false,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    metadata: "shared-old",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                    agentState: "agent-old",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.account.findMany.mockResolvedValueOnce(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner_inactive_model_intent",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    active: false,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "shared-new",
                    metadataBytes: null,
                    metadataVersion: 5,
                    ownerMetadata: storedOwnerMetadata,
                    metadataLayoutVersion: 1,
                    agentState: "agent-new",
                    agentStateBytes: null,
                    agentStateVersion: 9,
                },
            });
            expect(res).toEqual({
                ok: true,
                // Tuple publication context (6c42cf6285); empty when the row has no pending request.
                runtimeProjection: {},
                recipientCursors: [{ accountId: "u1", cursor: 10 }],
                sessionOwnerId: "u1",
                ownerAccountMode: "e2ee",
                changed: { ownerMetadata: true, agentState: true },
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 5, value: "shared-new" },
                agentStateVersion: 9,
                ownerMetadata: { value: storedOwnerMetadata },
                agentState: { version: 9, value: "agent-new" },
            });
        });

        it("rejects a conditioned owner tuple when the initial row is active", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: true,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    metadata: "shared-old",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                    agentState: "agent-old",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner_inactive_model_intent",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(res).toEqual({
                ok: false,
                error: "session_active",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("preserves an exact conditioned lost-ack result after the Session activates", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: true,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-new",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "agent-new",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner_inactive_model_intent",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(res).toEqual({
                ok: true,
                recipientCursors: [],
                sessionOwnerId: "u1",
                ownerAccountMode: "e2ee",
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 5, value: "shared-new" },
                agentStateVersion: 9,
                ownerMetadata: { value: storedOwnerMetadata },
                agentState: { version: 9, value: "agent-new" },
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects a conditioned owner tuple when a claim wins its CAS race", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: false,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    metadata: "shared-old",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                    agentState: "agent-old",
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: true,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    metadata: "shared-old",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                    agentState: "agent-old",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner_inactive_model_intent",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    active: false,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "shared-new",
                    metadataBytes: null,
                    metadataVersion: 5,
                    ownerMetadata: storedOwnerMetadata,
                    metadataLayoutVersion: 1,
                    agentState: "agent-new",
                    agentStateBytes: null,
                    agentStateVersion: 9,
                },
            });
            expect(res).toEqual({
                ok: false,
                error: "session_active",
            });
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("preserves an exact conditioned lost-ack result found after a zero-count CAS reread", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: false,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    metadata: "shared-old",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                    agentState: "agent-old",
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: true,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-new",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "agent-new",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner_inactive_model_intent",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sessionExpectation: {
                    kind: "inactive_model_intent",
                },
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(res).toEqual({
                ok: true,
                recipientCursors: [],
                sessionOwnerId: "u1",
                ownerAccountMode: "e2ee",
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 5, value: "shared-new" },
                agentStateVersion: 9,
                ownerMetadata: { value: storedOwnerMetadata },
                agentState: { version: 9, value: "agent-new" },
            });
            expect(currentTx.session.updateMany).toHaveBeenCalledTimes(1);
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("keeps an ordinary owner tuple CAS unfenced by active state", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    active: true,
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    metadata: "shared-old",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                    agentState: "agent-old",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });
            currentTx.account.findMany.mockResolvedValueOnce(["u1"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 4,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-new",
                    expectedVersion: 8,
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataLayoutVersion: 1,
                    metadataVersion: 4,
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 8,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "shared-new",
                    metadataBytes: null,
                    metadataVersion: 5,
                    ownerMetadata: storedOwnerMetadata,
                    metadataLayoutVersion: 1,
                    agentState: "agent-new",
                    agentStateBytes: null,
                    agentStateVersion: 9,
                },
            });
            expect(res).toEqual({
                ok: true,
                // Tuple publication context (6c42cf6285); empty when the row has no pending request.
                runtimeProjection: {},
                recipientCursors: [{ accountId: "u1", cursor: 10 }],
                sessionOwnerId: "u1",
                ownerAccountMode: "e2ee",
                changed: { ownerMetadata: true, agentState: true },
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 5, value: "shared-new" },
                agentStateVersion: 9,
                ownerMetadata: { value: storedOwnerMetadata },
                agentState: { version: 9, value: "agent-new" },
            });
        });

        it("does not acquire the Account fence for a shared-editor mutation", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-old",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({
                accessLevel: "edit",
            });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]).mockResolvedValueOnce([{ cursor: 11 }]);

            await updateSessionMetadataEnvelopeTuple({ authentication,
                mode: "shared_editor",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sharedMetadata: {
                    ciphertext: "shared-new",
                    expectedVersion: 5,
                },
            });

            expect(currentTx.$queryRawUnsafe).not.toHaveBeenCalledWith(
                'SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE', expect.anything(),
            );
        });

        it("requires authenticated ownership even when a share grants edit access", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "edit" });

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: { ciphertext: "shared-safe", expectedVersion: 4 },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: { ciphertext: "owner-full-state", expectedVersion: 8 },
            });

            expect(res).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("refuses owner tuple writes while activation remains closed on a layout-zero row", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 0,
                    metadataVersion: 4,
                    metadata: "legacy-whole-bag",
                    ownerMetadata: null,
                    agentStateVersion: 8,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: { ciphertext: "shared-safe", expectedVersion: 4 },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: { ciphertext: "owner-full-state", expectedVersion: 8 },
            });

            expect(res).toEqual({
                ok: false,
                error: "metadata_privacy_upgrade_required",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("treats a lost acknowledgement retry of the exact resulting tuple as idempotent", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-safe",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: { ciphertext: "shared-safe", expectedVersion: 4 },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: { ciphertext: "owner-full-state", expectedVersion: 8 },
            });

            expect(res).toEqual({
                ok: true,
                recipientCursors: [],
                sessionOwnerId: "u1",
                ownerAccountMode: "e2ee",
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 5, value: "shared-safe" },
                agentStateVersion: 9,
                ownerMetadata: { value: storedOwnerMetadata },
                agentState: { version: 9, value: "owner-full-state" },
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects a stale pre-reseal owner ciphertext even when shared and Agent versions are current", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-current",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "agent-current",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 1 });

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: ownerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-stale-writer-replacement",
                    expectedVersion: 5,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-stale-writer-replacement",
                    expectedVersion: 9,
                },
            });

            expect(res).toEqual({
                ok: false,
                error: "version-mismatch",
                current: {
                    metadataLayoutVersion: 1,
                    sharedMetadata: {
                        version: 5,
                        value: "shared-current",
                    },
                    ownerMetadata: {
                        value: storedPreviousOwnerMetadata,
                    },
                    agentState: {
                        version: 9,
                        value: "agent-current",
                    },
                },
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("keeps the case-exact expected owner ciphertext in the atomic Session-row CAS", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-current",
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "agent-current",
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-current",
                    ownerMetadata:
                        storedCaseOnlyDistinctPreviousOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "agent-current",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: previousOwnerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "shared-replacement",
                    expectedVersion: 5,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: {
                    ciphertext: "agent-replacement",
                    expectedVersion: 9,
                },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    ownerMetadata: storedPreviousOwnerMetadata,
                    agentStateVersion: 9,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "shared-replacement",
                    metadataBytes: null,
                    metadataVersion: 6,
                    ownerMetadata: storedOwnerMetadata,
                    metadataLayoutVersion: 1,
                    agentState: "agent-replacement",
                    agentStateBytes: null,
                    agentStateVersion: 10,
                },
            });
            expect(res).toEqual({
                ok: false,
                error: "version-mismatch",
                current: {
                    metadataLayoutVersion: 1,
                    sharedMetadata: {
                        version: 5,
                        value: "shared-current",
                    },
                    ownerMetadata: {
                        value:
                            storedCaseOnlyDistinctPreviousOwnerMetadata,
                    },
                    agentState: {
                        version: 9,
                        value: "agent-current",
                    },
                },
            });
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("lets an editor update only the shared envelope on an already split row", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-old",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "edit" });
            currentTx.session.updateMany.mockResolvedValue({ count: 1 });
            currentTx.account.findMany.mockResolvedValue(["u1", "u2"].map(id => ({ id })));
            accountCursorRows.mockResolvedValueOnce([{ cursor: 10 }]).mockResolvedValueOnce([{ cursor: 11 }]);

            const res = await updateSessionMetadataEnvelopeTuple({ authentication,
                mode: "shared_editor",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: "shared-new", expectedVersion: 5 },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    ownerMetadata: storedOwnerMetadata,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "shared-new",
                    metadataBytes: null,
                    metadataVersion: 6,
                },
            });
            expect(res).toEqual({
                ok: true,
                // Tuple publication context (6c42cf6285); empty when the row has no pending request.
                runtimeProjection: {},
                recipientCursors: [
                    { accountId: "u1", cursor: 10 },
                    { accountId: "u2", cursor: 11 },
                ],
                sessionOwnerId: "u1",
                ownerAccountMode: "e2ee",
                changed: { ownerMetadata: false, agentState: false },
                metadataLayoutVersion: 1,
                sharedMetadata: { version: 6, value: "shared-new" },
                agentStateVersion: 9,
                ownerMetadata: { value: storedOwnerMetadata },
                agentState: {
                    version: 9,
                    value: "owner-full-state",
                },
            });
        });

        it("requires renameSession, not generic edit, for a rename-intent shared envelope write", async () => {
            currentTx.session.findUnique.mockResolvedValueOnce({
                accountId: "u1",
                grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
            });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "edit" });

            const res = await updateSessionMetadataEnvelopeTuple({ authentication,
                mode: "shared_editor",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                mutationIntent: "rename_session",
                sharedMetadata: { ciphertext: "shared-new", expectedVersion: 5 },
            });

            expect(res).toEqual({ ok: false, error: "forbidden" });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("returns a tuple conflict for an admitted rename without re-evaluating Admin access", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-old",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 6,
                    metadata: "concurrent-shared",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique
                .mockResolvedValueOnce({ accessLevel: "admin" })
                .mockResolvedValueOnce({ accessLevel: "edit" });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });

            const res = await updateSessionMetadataEnvelopeTuple({ authentication,
                mode: "shared_editor",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                mutationIntent: "rename_session",
                sharedMetadata: { ciphertext: "shared-new", expectedVersion: 5 },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    ownerMetadata: storedOwnerMetadata,
                },
                data: { metadata: "shared-new", metadataBytes: null, metadataVersion: 6, usageTimingV1: { v: 1, metadata: null, agentState: null } },
            });
            expect(res).toMatchObject({ ok: false, error: "version-mismatch", current: {
                metadataLayoutVersion: 1, sharedMetadata: { version: 6, value: "concurrent-shared" },
            } });
            expect(currentTx.sessionGrant.findUnique).toHaveBeenCalledTimes(1);
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("returns a tuple conflict for an admitted shared edit without re-evaluating access", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    metadata: "shared-old",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 6,
                    metadata: "concurrent-shared",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique
                .mockResolvedValueOnce({ accessLevel: "edit" })
                .mockResolvedValueOnce({ accessLevel: "view" });
            currentTx.session.updateMany.mockResolvedValueOnce({ count: 0 });

            const res = await updateSessionMetadataEnvelopeTuple({ authentication,
                mode: "shared_editor",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: "shared-new", expectedVersion: 5 },
            });

            expect(currentTx.session.updateMany).toHaveBeenCalledWith({
                where: {
                    id: "s1",
                    metadataLayoutVersion: 1,
                    metadataVersion: 5,
                    ownerMetadata: storedOwnerMetadata,
                },
                data: {
                    usageTimingV1: { v: 1, metadata: null, agentState: null },
                    metadata: "shared-new",
                    metadataBytes: null,
                    metadataVersion: 6,
                },
            });
            expect(res).toMatchObject({ ok: false, error: "version-mismatch", current: {
                metadataLayoutVersion: 1, sharedMetadata: { version: 6, value: "concurrent-shared" },
            } });
            expect(currentTx.sessionGrant.findUnique).toHaveBeenCalledTimes(1);
            expect(accountCursorRows).not.toHaveBeenCalled();
        });

        it("rejects shared-editor writes until the owner has atomically split the row", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({
                    accountId: "u1",
                    grants: [{ id: 'account-grant', principalKind: 'account', teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, account: { status: 'active' }, team: null, teamGroup: null,  accountId: "u2"  }],
                })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 0,
                    metadataVersion: 5,
                    metadata: "legacy-whole-bag",
                    ownerMetadata: null,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValueOnce({ accessLevel: "edit" });

            const res = await updateSessionMetadataEnvelopeTuple({ authentication,
                mode: "shared_editor",
                actorUserId: "u2",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: "shared-new", expectedVersion: 5 },
            });

            expect(res).toEqual({
                ok: false,
                error: "metadata_privacy_upgrade_required",
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
        });

        it("does not let a stale owner tuple overwrite a newer shared-editor envelope", async () => {
            currentTx.session.findUnique
                .mockResolvedValueOnce({ accountId: "u1", grants: [] })
                .mockResolvedValueOnce({
                    displayProjectionV1: null,
                    metadataLayoutVersion: 1,
                    metadataVersion: 6,
                    metadata: "shared-editor-newer",
                    ownerMetadata: storedOwnerMetadata,
                    agentStateVersion: 9,
                    agentState: "owner-full-state",
                });
            currentTx.sessionGrant.findUnique.mockResolvedValue(null);

            const res = await updateSessionMetadataEnvelopeTuple({
                mode: "owner",
                actorUserId: "u1",
                sessionId: "s1",
                metadataLayoutVersion: 1,
                expectedOwnerMetadata: ownerMetadataEnvelope,
                sharedMetadata: {
                    ciphertext: "stale-owner-shared-copy",
                    expectedVersion: 5,
                },
                ownerMetadata: ownerMetadataEnvelope,
                agentState: { ciphertext: "owner-full-state-next", expectedVersion: 9 },
            });

            expect(res).toEqual({
                ok: false,
                error: "version-mismatch",
                current: {
                    metadataLayoutVersion: 1,
                    sharedMetadata: {
                        version: 6,
                        value: "shared-editor-newer",
                    },
                    ownerMetadata: {
                        value: storedOwnerMetadata,
                    },
                    agentState: {
                        version: 9,
                        value: "owner-full-state",
                    },
                },
            });
            expect(currentTx.session.updateMany).not.toHaveBeenCalled();
            expect(accountCursorRows).not.toHaveBeenCalled();
        });
    });
});

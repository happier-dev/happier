import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { projectSessionAccessCapabilitiesV1 } from "@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1";

import { eventRouter } from "@/app/events/connectionEventRouter";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import type { EffectiveSessionAccess } from "./sessionAccess";
import {
    applySessionAccessMembershipImpactsInTx,
    captureSessionAccessMembershipImpactsInTx,
} from "./sessionAccessMembershipImpact";
import { applySessionAccessTransitionsEffectsInTx } from "./sessionAccessTransitionEffects";

type ObservedPrismaQuery = Readonly<{
    model?: string;
    action: string;
}>;

function isTransactionControlSql(sql: string): boolean {
    return /^\s*(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\b/i.test(sql);
}

function isSessionSelectSql(sql: string): boolean {
    return /\bSELECT\b[\s\S]*?\bFROM\s+(?:["`]?main["`]?\.)?["`]?Session["`]?(?![A-Za-z0-9_])/i.test(sql);
}

function isAccountSeqUpdateSql(sql: string): boolean {
    return /\bUPDATE\b[\s\S]*["`]?Account["`]?[\s\S]*\bSET\b[\s\S]*["`]?seq["`]?\s*=\s*[\s\S]*["`]?seq["`]?\s*\+/i.test(sql);
}

function isAccountChangeSql(sql: string): boolean {
    return /["`]?AccountChange["`]?(?![A-Za-z0-9_])/i.test(sql);
}

function makeViewAccess(accountId: string, sessionId: string): EffectiveSessionAccess {
    return {
        accountId,
        sessionId,
        level: "view",
        sources: [],
        audienceContext: null,
        relationshipKinds: ["team"],
        capabilities: projectSessionAccessCapabilitiesV1({
            owner: false,
            grants: [{ accessLevel: "view", canApprovePermissions: false }],
        }),
    };
}

describe("W8-2 — Batched session access transition candidate lookup and share publication (SQLite integration)", () => {
    let harness: LightSqliteHarness | undefined;
    let captureSql = false;
    let observedSql: string[] = [];

    async function observeOperation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedPrismaQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action }) => {
                queries.push({ model, action });
            },
        });
        captureSql = true;
        try {
            const result = await run();
            const dataSql = observedSql.filter((sql) => !isTransactionControlSql(sql));
            return { result, queries, sqlStatements: [...observedSql], dataSql };
        } finally {
            captureSql = false;
            stop();
        }
    }

    async function createE2eeAccount() {
        const binding = createSignedAccountContentBinding();
        return await db.account.create({
            data: {
                publicKey: binding.publicKey,
                encryptionMode: "e2ee",
                contentPublicKey: Buffer.from(binding.contentPublicKey),
                contentPublicKeySig: Buffer.from(binding.contentPublicKeySig),
            },
            select: { id: true, seq: true },
        });
    }

    async function createPlainAccount() {
        return await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true, seq: true },
        });
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-access-transition-batch-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                if (captureSql) observedSql.push(sql);
            },
        });
    }, 600_000);

    afterEach(() => {
        eventRouter.clearIo();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("batches N=25 candidate Session lookups and share AccountChange writes into O(1) SQL with exact row, FK, cursor, wake, and idempotent replay parity", async () => {
        const ownerE2ee = await createE2eeAccount();
        const ownerLayout0 = await createPlainAccount();
        const ownerLayout1 = await createPlainAccount();
        const ownerSelfGranted = await createE2eeAccount();
        const member1 = await createPlainAccount();
        const member2 = await createPlainAccount();

        const e2eeSessionIds: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: ownerE2ee.id,
                    tag: randomUUID(),
                    encryptionMode: "e2ee",
                    metadata: JSON.stringify({ t: "encrypted", c: "" }),
                    metadataLayoutVersion: 1,
                    currentStorageState: "hosted",
                },
                select: { id: true },
            });
            e2eeSessionIds.push(session.id);
        }

        const layout0SessionIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: ownerLayout0.id,
                    tag: randomUUID(),
                    encryptionMode: "plain",
                    metadata: "{}",
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                    currentStorageState: "hosted",
                },
                select: { id: true },
            });
            layout0SessionIds.push(session.id);
        }

        // Additional edge-case sessions that must NOT trigger owner share wakes:
        // 1) Plain layout-1 sessions (already upgraded, not E2EE).
        const layout1SessionIds: string[] = [];
        for (let i = 0; i < 5; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: ownerLayout1.id,
                    tag: randomUUID(),
                    encryptionMode: "plain",
                    metadata: JSON.stringify({ v: 1 }),
                    ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
                    metadataLayoutVersion: 1,
                    currentStorageState: "hosted",
                },
                select: { id: true },
            });
            layout1SessionIds.push(session.id);
        }

        // 2) Layout-0 session whose owner already has an additional publication in this transition.
        const alreadyPublishedSession = await db.session.create({
            data: {
                accountId: ownerLayout0.id,
                tag: randomUUID(),
                encryptionMode: "plain",
                metadata: "{}",
                metadataLayoutVersion: 0,
                ownerMetadata: null,
                currentStorageState: "hosted",
            },
            select: { id: true },
        });

        // 3) E2EE session where the owner itself is the only granted account.
        const selfGrantedSession = await db.session.create({
            data: {
                accountId: ownerSelfGranted.id,
                tag: randomUUID(),
                encryptionMode: "e2ee",
                metadata: JSON.stringify({ t: "encrypted", c: "" }),
                metadataLayoutVersion: 1,
                currentStorageState: "hosted",
            },
            select: { id: true },
        });

        const sortedE2eeIds = [...e2eeSessionIds].sort();
        const sortedLayout0Ids = [...layout0SessionIds].sort();

        const buildTransitions = (granteeId: string) => [
            ...[...e2eeSessionIds].reverse().map((sessionId) => ({
                sessionId,
                before: new Map<string, EffectiveSessionAccess | null>([[granteeId, null]]),
                after: new Map<string, EffectiveSessionAccess | null>([[granteeId, makeViewAccess(granteeId, sessionId)]]),
                audienceFenced: true as const,
            })),
            ...[...layout0SessionIds].reverse().map((sessionId) => ({
                sessionId,
                before: new Map<string, EffectiveSessionAccess | null>([[granteeId, null]]),
                after: new Map<string, EffectiveSessionAccess | null>([[granteeId, makeViewAccess(granteeId, sessionId)]]),
                audienceFenced: true as const,
            })),
            ...layout1SessionIds.map((sessionId) => ({
                sessionId,
                before: new Map<string, EffectiveSessionAccess | null>([[granteeId, null]]),
                after: new Map<string, EffectiveSessionAccess | null>([[granteeId, makeViewAccess(granteeId, sessionId)]]),
                audienceFenced: true as const,
            })),
            {
                sessionId: alreadyPublishedSession.id,
                before: new Map<string, EffectiveSessionAccess | null>([[granteeId, null]]),
                after: new Map<string, EffectiveSessionAccess | null>([[granteeId, makeViewAccess(granteeId, alreadyPublishedSession.id)]]),
                additionalPublicationAccountIds: [ownerLayout0.id],
                audienceFenced: true as const,
            },
            {
                sessionId: selfGrantedSession.id,
                before: new Map<string, EffectiveSessionAccess | null>([[ownerSelfGranted.id, null]]),
                after: new Map<string, EffectiveSessionAccess | null>([[ownerSelfGranted.id, makeViewAccess(ownerSelfGranted.id, selfGrantedSession.id)]]),
                audienceFenced: true as const,
            },
        ];

        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        const wakesFor = (accountId: string) => wakes.mock.calls.filter(([update]) => update.userId === accountId);
        try {
            // 1. First grant transition across 32 Sessions (25 candidate share wakes).
            const first = await observeOperation(() => inTx((tx) =>
                applySessionAccessTransitionsEffectsInTx(tx, buildTransitions(member1.id)),
            ));

            // Zero N+1 point queries on Session, Account, or AccountChange.
            expect(first.queries.filter((q) => q.model === "Session" && q.action === "findFirst")).toHaveLength(0);
            expect(first.queries.filter((q) => q.model === "Session" && q.action === "findUnique")).toHaveLength(0);
            expect(first.queries.filter((q) => q.model === "Account" && q.action === "update")).toHaveLength(0);
            expect(first.queries.filter((q) => q.model === "AccountChange" && q.action === "upsert")).toHaveLength(0);

            // O(1) SQL statement budgets:
            // - Session SELECTs: 1 candidate findMany + 1 share FK findMany + 1 session FK findMany (<= 3, vs >= 58 on RED)
            // - Account seq UPDATEs: 1 share batch + 1 session batch (<= 2, vs 26 on RED)
            // - AccountChange SQL: deleteMany + createMany for share, findMany + deleteMany + createMany for session (<= 5, vs >= 53 on RED)
            expect(first.dataSql.filter(isSessionSelectSql).length).toBeLessThanOrEqual(3);
            expect(first.dataSql.filter(isAccountSeqUpdateSql).length).toBeLessThanOrEqual(2);
            expect(first.dataSql.filter(isAccountChangeSql).length).toBeLessThanOrEqual(5);
            // Total non-transaction SQL across both share + session batches stays O(1) (<= 14 vs >= 130 on RED).
            expect(first.dataSql.length).toBeLessThanOrEqual(14);

            // Exact Account.seq increments for every participant.
            const [afterE2ee, afterLayout0, afterLayout1, afterSelfOwner] = await Promise.all([
                db.account.findUniqueOrThrow({ where: { id: ownerE2ee.id }, select: { seq: true } }),
                db.account.findUniqueOrThrow({ where: { id: ownerLayout0.id }, select: { seq: true } }),
                db.account.findUniqueOrThrow({ where: { id: ownerLayout1.id }, select: { seq: true } }),
                db.account.findUniqueOrThrow({ where: { id: ownerSelfGranted.id }, select: { seq: true } }),
            ]);
            expect(afterE2ee.seq).toBe(ownerE2ee.seq + 15);
            expect(afterLayout0.seq).toBe(ownerLayout0.seq + 10);
            expect(afterLayout1.seq).toBe(ownerLayout1.seq);
            // Self-granted owner receives its own "session" projection change (1), never a "share" wake.
            expect(afterSelfOwner.seq).toBe(ownerSelfGranted.seq + 1);

            // Exact AccountChange rows, sessionId FK links, monotonic cursors, and null hints.
            const e2eeShareRows = await db.accountChange.findMany({
                where: { accountId: ownerE2ee.id, kind: "share" },
                orderBy: { cursor: "asc" },
                select: {
                    kind: true,
                    entityId: true,
                    cursor: true,
                    hint: true,
                    sessionId: true,
                    machineId: true,
                    artifactId: true,
                    accountPetPackageId: true,
                },
            });
            expect(e2eeShareRows).toEqual(sortedE2eeIds.map((sessionId, index) => ({
                kind: "share",
                entityId: sessionId,
                cursor: ownerE2ee.seq + index + 1,
                hint: null,
                sessionId,
                machineId: null,
                artifactId: null,
                accountPetPackageId: null,
            })));

            const layout0ShareRows = await db.accountChange.findMany({
                where: { accountId: ownerLayout0.id, kind: "share" },
                orderBy: { cursor: "asc" },
                select: {
                    kind: true,
                    entityId: true,
                    cursor: true,
                    hint: true,
                    sessionId: true,
                    machineId: true,
                    artifactId: true,
                    accountPetPackageId: true,
                },
            });
            expect(layout0ShareRows).toEqual(sortedLayout0Ids.map((sessionId, index) => ({
                kind: "share",
                entityId: sessionId,
                cursor: ownerLayout0.seq + index + 1,
                hint: null,
                sessionId,
                machineId: null,
                artifactId: null,
                accountPetPackageId: null,
            })));

            expect(await db.accountChange.count({ where: { accountId: ownerLayout1.id, kind: "share" } })).toBe(0);
            expect(await db.accountChange.count({ where: { accountId: ownerSelfGranted.id, kind: "share" } })).toBe(0);

            // Single coalesced wake per woken owner carrying exact cursors, entityIds, rows, and system-record targets.
            expect(wakesFor(ownerE2ee.id)).toHaveLength(1);
            expect(wakesFor(ownerE2ee.id)[0]?.[0]).toMatchObject({
                accountChangeFromCursor: ownerE2ee.seq + 1,
                payload: {
                    body: {
                        t: "account-change",
                        changeKinds: ["share"],
                        entityIds: sortedE2eeIds,
                        sessionSystemRecords: sortedE2eeIds.map((sessionId) => ({ sessionId })),
                    },
                },
                accountChangeRows: sortedE2eeIds.map((sessionId, index) => ({
                    cursor: ownerE2ee.seq + index + 1,
                    kind: "share",
                    entityId: sessionId,
                    hint: null,
                })),
            });
            expect(wakesFor(ownerLayout0.id)).toHaveLength(1);
            expect(wakesFor(ownerLayout0.id)[0]?.[0]).toMatchObject({
                accountChangeFromCursor: ownerLayout0.seq + 1,
                payload: {
                    body: {
                        t: "account-change",
                        changeKinds: ["share"],
                        entityIds: sortedLayout0Ids,
                    },
                },
            });
            expect(wakesFor(ownerLayout1.id)).toHaveLength(0);

            // 2. Repeated grant transition (second member joins same Sessions):
            // idempotent upsert on (accountId, kind, entityId) without duplicates, monotonic cursors 16..30 / 11..20.
            const second = await observeOperation(() => inTx((tx) =>
                applySessionAccessTransitionsEffectsInTx(tx, buildTransitions(member2.id)),
            ));
            expect(second.queries.filter((q) => q.model === "Session" && q.action === "findFirst")).toHaveLength(0);
            expect(second.queries.filter((q) => q.model === "AccountChange" && q.action === "upsert")).toHaveLength(0);
            expect(second.dataSql.filter(isSessionSelectSql).length).toBeLessThanOrEqual(3);
            expect(second.dataSql.filter(isAccountSeqUpdateSql).length).toBeLessThanOrEqual(2);
            expect(second.dataSql.filter(isAccountChangeSql).length).toBeLessThanOrEqual(5);

            const replayedE2eeRows = await db.accountChange.findMany({
                where: { accountId: ownerE2ee.id, kind: "share" },
                orderBy: { cursor: "asc" },
                select: { entityId: true, cursor: true, sessionId: true, hint: true },
            });
            expect(replayedE2eeRows).toEqual(sortedE2eeIds.map((sessionId, index) => ({
                entityId: sessionId,
                cursor: ownerE2ee.seq + 15 + index + 1,
                sessionId,
                hint: null,
            })));

            const replayedLayout0Rows = await db.accountChange.findMany({
                where: { accountId: ownerLayout0.id, kind: "share" },
                orderBy: { cursor: "asc" },
                select: { entityId: true, cursor: true, sessionId: true, hint: true },
            });
            expect(replayedLayout0Rows).toEqual(sortedLayout0Ids.map((sessionId, index) => ({
                entityId: sessionId,
                cursor: ownerLayout0.seq + 10 + index + 1,
                sessionId,
                hint: null,
            })));
            expect(wakesFor(ownerE2ee.id)).toHaveLength(2);
            expect(wakesFor(ownerLayout0.id)).toHaveLength(2);
        } finally {
            wakes.mockRestore();
        }
    });

    it("short-circuits empty transition lists and revocation-only transitions with zero candidate queries or share wakes", async () => {
        const owner = await createE2eeAccount();
        const member = await createPlainAccount();
        const sessionIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    encryptionMode: "e2ee",
                    metadata: JSON.stringify({ t: "encrypted", c: "" }),
                    metadataLayoutVersion: 1,
                    currentStorageState: "hosted",
                },
                select: { id: true },
            });
            sessionIds.push(session.id);
        }

        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        try {
            // 1. Empty transition list: 0 data SQL statements and 0 wakes.
            const emptyRun = await observeOperation(() => inTx((tx) =>
                applySessionAccessTransitionsEffectsInTx(tx, []),
            ));
            expect(emptyRun.dataSql).toHaveLength(0);
            expect(wakes).not.toHaveBeenCalled();

            // 2. Revocation-only transitions (grantedAccountIds empty): 0 candidate Session queries, 0 share rows, 0 owner wakes.
            const revokeRun = await observeOperation(() => inTx((tx) =>
                applySessionAccessTransitionsEffectsInTx(
                    tx,
                    sessionIds.map((sessionId) => ({
                        sessionId,
                        before: new Map<string, EffectiveSessionAccess | null>([[member.id, makeViewAccess(member.id, sessionId)]]),
                        after: new Map<string, EffectiveSessionAccess | null>([[member.id, null]]),
                        audienceFenced: true as const,
                    })),
                ),
            ));
            expect(revokeRun.queries.filter((q) => q.model === "Session" && q.action === "findFirst")).toHaveLength(0);
            expect(
                revokeRun.dataSql.filter((sql) => isSessionSelectSql(sql) && /encryptionMode|metadataLayoutVersion/i.test(sql)),
            ).toHaveLength(0);
            expect(await db.accountChange.count({ where: { accountId: owner.id, kind: "share" } })).toBe(0);
            expect(wakes.mock.calls.filter(([update]) => update.userId === owner.id)).toHaveLength(0);
        } finally {
            wakes.mockRestore();
        }
    });

    it("batches end-to-end Team membership grant impacts across N=25 shared E2EE Sessions without N+1 Session or AccountChange queries", async () => {
        const owner = await createE2eeAccount();
        const admitted = await createE2eeAccount();
        const team = await db.team.create({ data: { name: "W8-2 Batch Team" }, select: { id: true } });
        const grantEffectiveAt = new Date(Date.now() - 60_000);

        const sessionIds: string[] = [];
        for (let i = 0; i < 25; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    encryptionMode: "e2ee",
                    metadata: JSON.stringify({ t: "encrypted", c: "" }),
                    metadataLayoutVersion: 1,
                    currentStorageState: "hosted",
                    grants: {
                        create: [{
                            principalKind: "team",
                            teamId: team.id,
                            accessLevel: "view",
                            effectiveAt: grantEffectiveAt,
                        }],
                    },
                },
                select: { id: true },
            });
            sessionIds.push(session.id);
        }

        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        try {
            const observed = await observeOperation(() => inTx(async (tx) => {
                const impacts = await captureSessionAccessMembershipImpactsInTx(tx, {
                    accountIds: [admitted.id],
                    changes: [{ kind: "teamMembership", teamId: team.id }],
                });
                await tx.teamMembership.create({
                    data: {
                        teamId: team.id,
                        accountId: admitted.id,
                        role: "member",
                        sessionAccessStartsAt: null,
                    },
                });
                await applySessionAccessMembershipImpactsInTx(tx, { impacts: impacts.values() });
            }));

            expect(observed.queries.filter((q) => q.model === "Session" && q.action === "findFirst")).toHaveLength(0);
            expect(observed.queries.filter((q) => q.model === "Session" && q.action === "findUnique")).toHaveLength(0);
            expect(observed.queries.filter((q) => q.model === "Account" && q.action === "update")).toHaveLength(0);
            expect(observed.queries.filter((q) => q.model === "AccountChange" && q.action === "upsert")).toHaveLength(0);
            expect(observed.dataSql.filter(isAccountSeqUpdateSql).length).toBeLessThanOrEqual(2);
            expect(observed.dataSql.filter(isAccountChangeSql).length).toBeLessThanOrEqual(5);

            const sortedIds = [...sessionIds].sort();
            const shareRows = await db.accountChange.findMany({
                where: { accountId: owner.id, kind: "share" },
                orderBy: { cursor: "asc" },
                select: { kind: true, entityId: true, cursor: true, sessionId: true, hint: true },
            });
            expect(shareRows).toEqual(sortedIds.map((sessionId, index) => ({
                kind: "share",
                entityId: sessionId,
                cursor: owner.seq + index + 1,
                sessionId,
                hint: null,
            })));
            expect(wakes.mock.calls.filter(([update]) => update.userId === owner.id)).toHaveLength(1);
        } finally {
            wakes.mockRestore();
        }
    });
});

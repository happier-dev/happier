import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { settleSessionFollowInputFromReceiptInTx } from "@/app/session/follow/sessionFollowRuleProgress";
import { beginViewerReadTrackingOnFollowEntriesInTx } from "@/app/session/personal/readState";
import {
    listReservedAccountScopedKvRowsInTx,
    type ReservedAccountScopedKvRowDomain,
} from "@/app/kv/reservedAccountScopedKvRow";
import { reorderSessionOrganizationInTx } from "@/app/session/organization/organizationOrdering";
import { hashSessionOrganizationKey } from "@/app/session/organization/hashKeys";
import { fetchSessionOrganizationSnapshot } from "@/app/session/organization/organizationQueries";
import { readSessionTurnsForRowsInTx } from "@/app/api/routes/session/readSessionTurns";
import { readTeamMutationAdmissionAccountIdsInTx } from "@/app/teams/memberships/sessionAccessEffects";
import { readCollectionRecipientKeysInTx } from "@/app/plugins/data/collections/sharingStorage";
import { resolveConfiguredWebAppOAuthReturnUrlFromEnv } from "@/app/api/routes/connect/oauthExternal/oauthExternalConfig";
import { backgroundDeliveryAuthentication } from "@/app/session/access/sessionAccessAuthentication";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function countSqlBindParameters(sql: string): number {
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    let count = 0;
    for (let i = 0; i < withoutStrings.length; i += 1) {
        if (withoutStrings.charCodeAt(i) === 63) count += 1;
    }
    return count;
}

type TestKvEnvelope = { t: "plain"; v: { id: string } };
const testKvDomain: ReservedAccountScopedKvRowDomain<TestKvEnvelope> = {
    label: "w62 kv cost test",
    parseStoredEnvelope(value) {
        if (typeof value !== "object" || value === null) return null;
        const env = value as { t?: unknown; v?: { id?: unknown } };
        if (env.t === "plain" && typeof env.v?.id === "string") {
            return { t: "plain", v: { id: env.v.id } };
        }
        return null;
    },
    parseCandidateEnvelope(value) {
        return this.parseStoredEnvelope(value);
    },
    assertEnvelopeForMode(envelope, mode) {
        if (mode !== "plain" || envelope.t !== "plain") throw new Error("mode mismatch");
    },
};

describe("W62-SERVER-P6 Scale-to-500k SQL N+1, Redundant Reads, SQLite P2029 & Hot-Path Allocations (Pass #6)", () => {
    let harness: LightSqliteHarness | undefined;
    let maxObservedBinds = 0;
    let maxObservedSql = "";

    function resetBindTracker() {
        maxObservedBinds = 0;
        maxObservedSql = "";
    }

    function expectPortableBindCeiling(label: string) {
        expect(
            maxObservedBinds,
            `${label} exceeded SQLite 999 bind-parameter ceiling (${maxObservedBinds} binds): ${maxObservedSql.slice(0, 200)}`,
        ).toBeLessThanOrEqual(999);
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w62-srv-p6-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                const binds = countSqlBindParameters(sql);
                if (binds > maxObservedBinds) {
                    maxObservedBinds = binds;
                    maxObservedSql = sql;
                }
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. Session follow-rule 2N Session lookup batching and personal read-state grouped UPDATE", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });

        // 1a: settleSessionFollowInputFromReceiptInTx with 15 distinct (source, destination) pairs -> <=2 Session SELECTs (not 2*15=30)
        const destSession = await db.session.create({
            data: { accountId: account.id, tag: `w62-dest-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const followSourceSessions: string[] = [];
        for (let i = 0; i < 15; i += 1) {
            const s = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `w62-src-${i}-${randomUUID()}`,
                    encryptionMode: "plain",
                    metadata: "{}",
                    archivedAt: new Date(),
                },
                select: { id: true },
            });
            followSourceSessions.push(s.id);
        }
        const followSources = followSourceSessions.map((srcId, i) => ({
            sourceSessionId: srcId,
            destinationSessionId: destSession.id,
            rule: { ruleId: `rule-${i}`, version: 1, name: `Rule ${i}` },
            sourceTurn: { turnId: `turn-${i}`, event: "finished" as const, settledSeq: 1 },
            selectedDelivery: "direct" as const,
        }));
        resetBindTracker();
        const { summary: followSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => settleSessionFollowInputFromReceiptInTx(tx, {
                destinationSessionId: destSession.id,
                receipt: {
                    v: 1,
                    admittedTarget: { accountId: account.id, machineId: "w62-follow-machine", installationId: "inst-w62" },
                    followDeliveryV1: {
                        v: 1,
                        original: {
                            sourceSessionId: followSourceSessions[0]!,
                            sourceTurn: { turnId: "turn-0", event: "finished", settledSeq: 1 },
                        },
                    },
                    followRelations: [],
                    followSources,
                } as any,
            })),
        );
        expectPortableBindCeiling("settleSessionFollowInputFromReceiptInTx(15 pairs)");
        expect(countTableVerb(followSummary!, "SELECT", "Session")).toBeLessThanOrEqual(2);

        // 1c: beginViewerReadTrackingOnFollowEntriesInTx updating 40 existing rows at the same seq -> 1 UPDATE (not 40)
        const trackedSessions: string[] = [];
        for (let i = 0; i < 40; i += 1) {
            const s = await db.session.create({
                data: { accountId: account.id, tag: `w62-rs-${i}-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
                select: { id: true },
            });
            trackedSessions.push(s.id);
        }
        await db.accountSessionReadState.createMany({
            data: trackedSessions.map((sessionId) => ({
                accountId: account.id,
                sessionId,
                lastViewedSessionSeq: 1,
                unreadSince: new Date(),
            })),
        });
        resetBindTracker();
        const { summary: readStateSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => beginViewerReadTrackingOnFollowEntriesInTx({
                tx,
                accountId: account.id,
                entries: trackedSessions.map((sessionId) => ({
                    sessionId,
                    wasTracked: false,
                    visibleSessionSeq: 5,
                })),
            })),
        );
        expectPortableBindCeiling("beginViewerReadTrackingOnFollowEntriesInTx(40 existing rows)");
        expect(countTableVerb(readStateSummary!, "UPDATE", "AccountSessionReadState")).toBe(1);
        const updatedReadStates = await db.accountSessionReadState.findMany({
            where: { accountId: account.id, sessionId: { in: trackedSessions } },
            select: { lastViewedSessionSeq: true, unreadSince: true },
        });
        expect(updatedReadStates.every((r) => r.lastViewedSessionSeq === 5 && r.unreadSince === null)).toBe(true);
    });

    it("2. Reserved KV pagination cuts UserKVStore SELECTs 2x (1 vs 2) and survives 1,050 physicalKeys without SQLite P2029", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const prefix = "@happier/account/profiles/v1/";
        const keys = ["a", "b", "c", "d", "e"];
        await db.userKVStore.createMany({
            data: keys.map((id) => ({
                accountId: account.id,
                key: `${prefix}${id}`,
                version: 0,
                value: new TextEncoder().encode(JSON.stringify({ t: "plain", v: { id } })),
            })),
        });

        // 2a: Paginated full page must issue ONLY 1 UserKVStore SELECT (take: limit + 1), never a second findFirst
        resetBindTracker();
        const { result: page1, summary: page1Summary } = await captureSqlTelemetry(() =>
            inTx((tx) => listReservedAccountScopedKvRowsInTx(tx, {
                accountId: account.id,
                physicalPrefix: prefix,
                domain: testKvDomain,
                limit: 2,
            })),
        );
        expect(page1).toMatchObject({
            status: "listed",
            rows: [{ physicalKey: `${prefix}a` }, { physicalKey: `${prefix}b` }],
            nextCursor: `${prefix}b`,
            complete: true,
        });
        expect(countTableVerb(page1Summary!, "SELECT", "UserKVStore")).toBe(1);

        // Exact-size page (limit === total rows) must also issue 1 SELECT and return nextCursor: null
        const { result: exactPage, summary: exactSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => listReservedAccountScopedKvRowsInTx(tx, {
                accountId: account.id,
                physicalPrefix: prefix,
                domain: testKvDomain,
                limit: 5,
            })),
        );
        expect(exactPage).toMatchObject({ status: "listed", nextCursor: null });
        expect(countTableVerb(exactSummary!, "SELECT", "UserKVStore")).toBe(1);

        // 2b: 1,050 physicalKeys in both unpaginated (singleStatementKeys raw SQL) and paginated paths must stay <=999 binds
        const largeKeys = Array.from({ length: 1_050 }, (_, i) => `${prefix}k-${String(i).padStart(4, "0")}`);
        await db.userKVStore.createMany({
            data: [largeKeys[0]!, largeKeys[1_049]!].map((key, idx) => ({
                accountId: account.id,
                key,
                version: 0,
                value: new TextEncoder().encode(JSON.stringify({ t: "plain", v: { id: `hit-${idx}` } })),
            })),
        });

        resetBindTracker();
        const unpaginated = await inTx((tx) => listReservedAccountScopedKvRowsInTx(tx, {
            accountId: account.id,
            physicalPrefix: prefix,
            physicalKeys: largeKeys,
            domain: testKvDomain,
        }));
        expectPortableBindCeiling("listReservedAccountScopedKvRowsInTx(1050 physicalKeys unpaginated)");
        expect(unpaginated.status).toBe("listed");
        if (unpaginated.status === "listed") {
            expect(unpaginated.rows.map((r) => r.physicalKey)).toEqual([largeKeys[0], largeKeys[1_049]]);
        }

        resetBindTracker();
        const paginated = await inTx((tx) => listReservedAccountScopedKvRowsInTx(tx, {
            accountId: account.id,
            physicalPrefix: prefix,
            physicalKeys: largeKeys,
            limit: 1,
            domain: testKvDomain,
        }));
        expectPortableBindCeiling("listReservedAccountScopedKvRowsInTx(1050 physicalKeys paginated)");
        expect(paginated.status).toBe("listed");
        if (paginated.status === "listed") {
            expect(paginated.rows.map((r) => r.physicalKey)).toEqual([largeKeys[0]]);
            expect(paginated.nextCursor).toBe(largeKeys[0]);
        }
    });

    it("3. Organization reorder (no post-write SELECT), 1,050-entity workflow snapshot & 1,050-session readSessionTurns P2029", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });

        // 3a: reorderSessionOrganizationInTx eliminates redundant post-write SELECT
        const folderIds = Array.from({ length: 200 }, (_, i) => `w62-f-${String(199 - i).padStart(3, "0")}-${randomUUID().slice(0, 6)}`);
        await db.sessionOrganizationFolder.createMany({
            data: folderIds.map((id, i) => ({
                id,
                accountId: account.id,
                folderKey: `folder-${String(199 - i).padStart(3, "0")}`,
                folderHash: hashSessionOrganizationKey(`folder-${String(199 - i).padStart(3, "0")}`),
                sortKey: `sk-${String(199 - i).padStart(3, "0")}`,
                displayDbValue: JSON.stringify({ t: "plain", v: { name: `Folder ${i}` } }),
            })),
        });
        const entries = folderIds.map((id, i) => ({
            itemKind: "folder" as const,
            itemKey: id,
            sortKey: `sk-${String(199 - i).padStart(3, "0")}`,
        }));
        resetBindTracker();
        const { result: reorderRes, summary: reorderSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => reorderSessionOrganizationInTx(tx, {
                accountId: account.id,
                request: { scopeKind: "workspace", scopeKey: "root", entries },
                authentication: backgroundDeliveryAuthentication(),
            })),
        );
        expectPortableBindCeiling("reorderSessionOrganizationInTx(200 entries)");
        expect("orderEntries" in reorderRes).toBe(true);
        if ("orderEntries" in reorderRes && reorderRes.orderEntries) {
            expect(reorderRes.orderEntries).toHaveLength(200);
            expect(reorderRes.orderEntries[0]!.sortKey).toBe("sk-000");
            expect(reorderRes.orderEntries[199]!.sortKey).toBe("sk-199");
        }
        // Only the preflight collision SELECT should run; zero post-write SELECT!
        expect(countTableVerb(reorderSummary!, "SELECT", "SessionOrganizationOrderEntry")).toBe(1);

        // 3b: fetchSessionOrganizationSnapshot workflow-only with 1,050 assignmentEntityIds
        const workflowIds = Array.from({ length: 1_050 }, (_, i) => `wf-${String(i).padStart(4, "0")}`);
        await db.organizationFolderAssignment.create({
            data: { accountId: account.id, entityKind: "workflow", entityId: workflowIds[1_049]!, folderId: folderIds[0]! },
        });
        resetBindTracker();
        const { result: snapshot, summary: snapSummary } = await captureSqlTelemetry(() =>
            fetchSessionOrganizationSnapshot({
                accountId: account.id,
                authentication: backgroundDeliveryAuthentication(),
                request: {
                    entityKind: "workflow",
                    includeFolders: false,
                    includeTags: false,
                    includeLabels: false,
                    includeAllFolderAssignments: false,
                    assignmentEntityIds: workflowIds,
                    orderScopes: [],
                } as any,
            }),
        );
        expectPortableBindCeiling("fetchSessionOrganizationSnapshot(1050 workflow assignmentEntityIds)");
        expect(countTableVerb(snapSummary!, "SELECT", "OrganizationFolderAssignment")).toBeGreaterThanOrEqual(2);
        expect(snapshot.entityFolderAssignments).toEqual([
            { entityId: workflowIds[1_049]!, folderId: folderIds[0]!, entityKind: "workflow" },
        ]);

        // 3c: readSessionTurnsForRowsInTx with 1,050 allowed sessionIds
        const sessionForTurns = await db.session.create({
            data: {
                accountId: account.id,
                tag: `w62-turns-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
                currentStorageState: "hosted",
            },
        });
        const turnNow = BigInt(Date.now());
        await db.sessionTurn.create({
            data: {
                sessionId: sessionForTurns.id,
                turnId: "turn-1",
                status: "in_progress",
                initiator: "user",
                startedAt: turnNow,
                updatedAt: turnNow,
            },
        });
        const turnSessionIds = [
            ...Array.from({ length: 1_049 }, (_, i) => `w62-missing-sess-${String(i).padStart(4, "0")}`),
            sessionForTurns.id,
        ];
        const rowsMap = new Map<string, any>();
        const decisionsMap = new Map<string, any>();
        for (const sid of turnSessionIds) {
            rowsMap.set(sid, { ...sessionForTurns, id: sid });
            decisionsMap.set(sid, { status: "allowed", access: { accessLevel: "owner" } });
        }
        resetBindTracker();
        const { result: turnsRes, summary: turnsSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readSessionTurnsForRowsInTx(tx, {
                userId: account.id,
                authentication: backgroundDeliveryAuthentication(),
                sessionIds: turnSessionIds,
                rows: rowsMap,
                decisions: decisionsMap,
            })),
        );
        expectPortableBindCeiling("readSessionTurnsForRowsInTx(1050 sessions)");
        expect(countTableVerb(turnsSummary!, "SELECT", "SessionTurn")).toBeGreaterThanOrEqual(2);
        const hitTurn = turnsRes.get(sessionForTurns.id);
        expect(hitTurn?.status).toBe("fulfilled");
        expect(hitTurn?.status === "fulfilled" ? hitTurn.value.status : null).toBe(200);
        if (hitTurn?.status === "fulfilled" && hitTurn.value.status === 200) {
            expect(hitTurn.value.body.turns).toHaveLength(1);
        }
    });

    it("4. Teams 1,050-group readTeamMutationAdmissionAccountIdsInTx P2029 and Plugin Collections 1,050-row readCollectionRecipientKeysInTx P2029", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const team = await db.team.create({ data: { name: `w62-team-${randomUUID()}` }, select: { id: true } });
        const groupIds = Array.from({ length: 1_050 }, (_, i) => `w62-grp-${String(i).padStart(4, "0")}`);

        // 5a: readTeamMutationAdmissionAccountIdsInTx with 1,050 teamGroupIds -> >=2 portable chunks, <=955 binds
        resetBindTracker();
        const { result: admittedAccounts, summary: teamSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readTeamMutationAdmissionAccountIdsInTx(tx, {
                teamId: team.id,
                accountIds: [account.id],
                discussions: "unchanged",
                membershipChange: { kind: "teamGroupMembership", teamId: team.id, teamGroupIds: groupIds },
            })),
        );
        expectPortableBindCeiling("readTeamMutationAdmissionAccountIdsInTx(1050 teamGroupIds)");
        expect(maxObservedBinds).toBeLessThanOrEqual(960);
        expect(countTableVerb(teamSummary!, "SELECT", "TeamMembership")).toBeGreaterThanOrEqual(2);
        expect(admittedAccounts).toContain(account.id);

        // 5b: readCollectionRecipientKeysInTx with 1,050 rowIds -> >=2 portable chunks, <=960 binds
        const rowIds = Array.from({ length: 1_050 }, (_, i) => `w62-row-${String(i).padStart(4, "0")}`);
        resetBindTracker();
        const { result: recipientKeys, summary: colSummary } = await captureSqlTelemetry(() =>
            inTx((tx) => readCollectionRecipientKeysInTx(tx, {
                ownerAccountId: account.id,
                actorAccountId: account.id,
                pluginId: "example.plugin",
                collectionId: "items",
                rowIds,
            })),
        );
        expectPortableBindCeiling("readCollectionRecipientKeysInTx(1050 rowIds)");
        expect(maxObservedBinds).toBeLessThanOrEqual(960);
        expect(countTableVerb(colSummary!, "SELECT", "PluginCollectionKeyEnvelope")).toBeGreaterThanOrEqual(2);
        expect(recipientKeys.size).toBe(0);
    });

    it("5. Hot-path zero-RegExp suffix matching in oauthExternalConfig", () => {
        const realRegExp = globalThis.RegExp;
        let dynamicSuffixRegExpCalls = 0;
        const RegExpSpy = new Proxy(realRegExp, {
            construct(target, args, newTarget) {
                if (typeof args[0] === "string" && args[0].includes("github")) {
                    dynamicSuffixRegExpCalls += 1;
                }
                return Reflect.construct(target, args, newTarget);
            },
        });
        vi.stubGlobal("RegExp", RegExpSpy);
        expect(
            resolveConfiguredWebAppOAuthReturnUrlFromEnv(
                { NODE_ENV: "test", HAPPIER_WEBAPP_OAUTH_RETURN_URL_BASE: "https://app.example.com/oauth/github/" },
                "github",
            ),
        ).toBe("https://app.example.com/oauth/github");
        expect(
            resolveConfiguredWebAppOAuthReturnUrlFromEnv(
                { NODE_ENV: "test", HAPPIER_WEBAPP_OAUTH_RETURN_URL_BASE: "https://app.example.com/oauth" },
                "github",
            ),
        ).toBe("https://app.example.com/oauth/github");
        expect(
            resolveConfiguredWebAppOAuthReturnUrlFromEnv(
                { NODE_ENV: "test", HAPPIER_WEBAPP_URL: "https://app.example.com/oauth/github/" },
                "github",
            ),
        ).toBe("https://app.example.com/oauth/github");
        expect(
            resolveConfiguredWebAppOAuthReturnUrlFromEnv(
                { NODE_ENV: "test", HAPPIER_WEBAPP_URL: "https://app.example.com" },
                "github",
            ),
        ).toBe("https://app.example.com/oauth/github");
        expect(dynamicSuffixRegExpCalls).toBe(0);
    });
});

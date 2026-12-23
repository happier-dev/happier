import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from "@happier-dev/protocol";
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from "@happier-dev/protocol/machines/machineAccessV1";
import {
    projectVerifiedOtherResourceRecipientV1,
    sealAccountRecipientDataKey,
} from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import type { Fastify } from "@/app/api/types";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { auth } from "@/app/auth/auth";
import { readCurrentAccountPqBindingInTx } from "@/app/encryption/accountContentKeyAdmission";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { kvRoutes } from "../kv/kvRoutes";
import { machinesRoutes } from "../machines/machinesRoutes";
import { taskRoutes } from "./taskRoutes";

const STRONG_SHA256_ETAG_RE = /^"[0-9a-f]{64}"$/;
const HOST_FACTS_ACCEPT = "application/json;happier-machine-projection=host-facts";

function parseVaryTokens(value: string | string[] | undefined): string[] {
    if (!value) return [];
    const list = Array.isArray(value) ? value : [value];
    return list
        .flatMap((entry) => entry.split(","))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean);
}

const plainTask = (title: string) => ({
    t: "plain" as const,
    v: { id: "task", title, done: false, linkedSessions: [] },
});

const routeEnv: NodeJS.ProcessEnv = {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
};

describe("Tasks and Machine detail ETag / 304 (real SQLite + real auth)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-tasks-machine-etag-v2-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            env: routeEnv,
        });
    }, 600_000);

    afterEach(async () => {
        harness.resetEnv(routeEnv);
        await harness.resetDbTables([
            () => db.machineGrant.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.taskKeyEnvelope.deleteMany(),
            () => db.taskGrant.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    const registerTaskAndKvRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = (app) => {
        kvRoutes(app as unknown as Fastify);
        taskRoutes(app as unknown as Fastify);
    };

    const registerMachineRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = (app) => {
        machinesRoutes(app as unknown as Fastify);
    };

    it("enforces scoped 200/304 byte savings, legacy unconditional reads, principal/account isolation, mutation invalidation, grant revocation, and sign-in revocation across all 4 /v1/tasks* GET routes", async () => {
        const ownerA = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const memberB = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" },
            select: { id: true },
        });
        const team = await db.team.create({ data: { name: `etag-team-${randomUUID()}` }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: ownerA.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: memberB.id, role: "member" } });

        // Separate PQ-enrolled E2EE owner + member in a team to prove real DB mutation invalidation on /v1/tasks/recipients/owed.
        const e2eeOwner = await createEnrolledE2eeFixtureAccount();
        const e2eeMember = await createEnrolledE2eeFixtureAccount();
        const e2eeTeam = await db.team.create({ data: { name: `etag-e2ee-team-${randomUUID()}` }, select: { id: true } });
        await db.teamMembership.create({ data: { teamId: e2eeTeam.id, accountId: e2eeOwner.id, role: "owner" } });
        await db.teamMembership.create({ data: { teamId: e2eeTeam.id, accountId: e2eeMember.id, role: "member" } });

        const tokenA = await auth.createToken(ownerA.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        const terminalTokenA = await auth.createToken(ownerA.id, undefined, {
            kind: "terminal",
            authority: "account_automation",
            signIn: "new",
        });
        const tokenB = await auth.createToken(memberB.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        const e2eeOwnerToken = await auth.createToken(e2eeOwner.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        const e2eeTerminalToken = await auth.createToken(e2eeOwner.id, undefined, {
            kind: "terminal",
            authority: "account_automation",
            signIn: "new",
        });

        const compatHeader = {
            "x-happier-account-stored-content-protocol": String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
        };
        const headersA = { authorization: `Bearer ${tokenA}`, ...compatHeader };
        const terminalHeadersA = { authorization: `Bearer ${terminalTokenA}`, ...compatHeader };
        const headersB = { authorization: `Bearer ${tokenB}`, ...compatHeader };
        const e2eeHeaders = { authorization: `Bearer ${e2eeOwnerToken}`, ...compatHeader };
        const e2eeTerminalHeaders = { authorization: `Bearer ${e2eeTerminalToken}`, ...compatHeader };

        const byteReport: Array<{ label: string; bytes200: number; bytes304: number }> = [];

        await withAuthenticatedTestApp(registerTaskAndKvRoutes, async (app) => {
            // (1) GET /v1/tasks — empty identical JSON across ownerA, memberB, and terminalA -> mutate by creating taskA.
            const listFirst = await app.inject({ method: "GET", url: "/v1/tasks", headers: headersA });
            expect(listFirst.statusCode, listFirst.body).toBe(200);
            const listEtagA = String(listFirst.headers.etag ?? "");
            expect(listEtagA).toMatch(STRONG_SHA256_ETAG_RE);
            expect(listFirst.headers["cache-control"]).toBe("private, no-cache");
            expect(parseVaryTokens(listFirst.headers.vary)).toContain("authorization");
            expect(listFirst.rawPayload.byteLength).toBeGreaterThan(0);

            // Repeat unconditional legacy GET returns full 200 payload.
            const listLegacy = await app.inject({ method: "GET", url: "/v1/tasks", headers: headersA });
            expect(listLegacy.statusCode).toBe(200);
            expect(listLegacy.rawPayload.byteLength).toBe(listFirst.rawPayload.byteLength);
            expect(listLegacy.headers.etag).toBe(listEtagA);

            // Conditional GET returns 0-byte 304.
            const list304 = await app.inject({
                method: "GET",
                url: "/v1/tasks",
                headers: { ...headersA, "if-none-match": listEtagA },
            });
            expect(list304.statusCode).toBe(304);
            expect(list304.rawPayload.byteLength).toBe(0);
            expect(list304.headers.etag).toBe(listEtagA);
            byteReport.push({ label: "GET /v1/tasks", bytes200: listFirst.rawPayload.byteLength, bytes304: 0 });

            // Cross-account isolation on identical empty JSON: memberB NEVER gets 304 with ownerA's ETag.
            const listCrossAccount = await app.inject({
                method: "GET",
                url: "/v1/tasks",
                headers: { ...headersB, "if-none-match": listEtagA },
            });
            expect(listCrossAccount.statusCode).toBe(200);
            expect(listCrossAccount.body).toBe(listFirst.body);
            expect(listCrossAccount.headers.etag).not.toBe(listEtagA);

            // Same-Account distinct principal isolation (terminal vs account): NEVER cross-304.
            const listTerminal = await app.inject({
                method: "GET",
                url: "/v1/tasks",
                headers: { ...terminalHeadersA, "if-none-match": listEtagA },
            });
            expect(listTerminal.statusCode).toBe(200);
            expect(listTerminal.body).toBe(listFirst.body);
            expect(listTerminal.headers.etag).not.toBe(listEtagA);

            // Mutate DB: seed taskA for ownerA and taskB for memberB -> stale ETag returns fresh 200 + new ETag.
            const taskIdA = `task-a-${randomUUID().slice(0, 8)}`;
            const taskIdB = `task-b-${randomUUID().slice(0, 8)}`;
            await db.userKVStore.create({
                data: {
                    accountId: ownerA.id,
                    key: `todo.${taskIdA}`,
                    value: new TextEncoder().encode(JSON.stringify(plainTask("Initial task A"))),
                },
            });
            await db.userKVStore.create({
                data: {
                    accountId: memberB.id,
                    key: `todo.${taskIdB}`,
                    value: new TextEncoder().encode(JSON.stringify(plainTask("Initial task B"))),
                },
            });

            const listAfterCreate = await app.inject({
                method: "GET",
                url: "/v1/tasks",
                headers: { ...headersA, "if-none-match": listEtagA },
            });
            expect(listAfterCreate.statusCode).toBe(200);
            const listEtagA2 = String(listAfterCreate.headers.etag ?? "");
            expect(listEtagA2).toMatch(STRONG_SHA256_ETAG_RE);
            expect(listEtagA2).not.toBe(listEtagA);
            expect(listAfterCreate.json()).toMatchObject({
                tasks: [expect.objectContaining({ taskId: taskIdA })],
            });
            const listSettled304 = await app.inject({
                method: "GET",
                url: "/v1/tasks",
                headers: { ...headersA, "if-none-match": listEtagA2 },
            });
            expect(listSettled304.statusCode).toBe(304);
            expect(listSettled304.rawPayload.byteLength).toBe(0);

            // (2) GET /v1/tasks/recipients/owed — identical empty JSON across e2eeOwner, ownerA, and e2eeTerminal -> mutate by adding e2ee task + team grant.
            const owedFirst = await app.inject({ method: "GET", url: "/v1/tasks/recipients/owed", headers: e2eeHeaders });
            expect(owedFirst.statusCode, owedFirst.body).toBe(200);
            const owedEtag1 = String(owedFirst.headers.etag ?? "");
            expect(owedEtag1).toMatch(STRONG_SHA256_ETAG_RE);
            expect(owedFirst.headers["cache-control"]).toBe("private, no-cache");
            expect(parseVaryTokens(owedFirst.headers.vary)).toContain("authorization");
            expect(owedFirst.rawPayload.byteLength).toBeGreaterThan(0);

            const owedLegacy = await app.inject({ method: "GET", url: "/v1/tasks/recipients/owed", headers: e2eeHeaders });
            expect(owedLegacy.statusCode).toBe(200);
            expect(owedLegacy.rawPayload.byteLength).toBe(owedFirst.rawPayload.byteLength);

            const owed304 = await app.inject({
                method: "GET",
                url: "/v1/tasks/recipients/owed",
                headers: { ...e2eeHeaders, "if-none-match": owedEtag1 },
            });
            expect(owed304.statusCode).toBe(304);
            expect(owed304.rawPayload.byteLength).toBe(0);
            byteReport.push({ label: "GET /v1/tasks/recipients/owed", bytes200: owedFirst.rawPayload.byteLength, bytes304: 0 });

            const owedCrossAccount = await app.inject({
                method: "GET",
                url: "/v1/tasks/recipients/owed",
                headers: { ...headersA, "if-none-match": owedEtag1 },
            });
            expect(owedCrossAccount.statusCode).toBe(200);
            expect(owedCrossAccount.body).toBe(owedFirst.body);
            expect(owedCrossAccount.headers.etag).not.toBe(owedEtag1);

            const owedTerminal = await app.inject({
                method: "GET",
                url: "/v1/tasks/recipients/owed",
                headers: { ...e2eeTerminalHeaders, "if-none-match": owedEtag1 },
            });
            expect(owedTerminal.statusCode).toBe(200);
            expect(owedTerminal.body).toBe(owedFirst.body);
            expect(owedTerminal.headers.etag).not.toBe(owedEtag1);

            const e2eeTaskId = `task-owed-${randomUUID().slice(0, 8)}`;
            const e2eeRow = await db.userKVStore.create({
                data: {
                    accountId: e2eeOwner.id,
                    key: `todo.${e2eeTaskId}`,
                    value: new TextEncoder().encode(JSON.stringify({
                        t: "encrypted",
                        k: "task",
                        c: privacyKit.encodeBase64(new Uint8Array(64).fill(5)),
                    })),
                },
                select: { id: true },
            });
            const ownerPqBinding = await inReadSnapshot((tx) => readCurrentAccountPqBindingInTx(tx, e2eeOwner.id));
            if (!ownerPqBinding) throw new Error("Expected PQ-enrolled e2eeOwner binding");
            const ownerKeyEnvelope = await sealAccountRecipientDataKey({
                recipient: { kind: "other", recipient: projectVerifiedOtherResourceRecipientV1(ownerPqBinding.binding) },
                purpose: "task",
                dataKey: tweetnacl.randomBytes(32),
                randomBytes: tweetnacl.randomBytes,
            });
            await db.taskKeyEnvelope.create({
                data: {
                    taskId: e2eeRow.id,
                    recipientAccountId: e2eeOwner.id,
                    encryptedDataKey: privacyKit.decodeBase64(ownerKeyEnvelope.encryptedDataKey),
                    recipientContentPublicKeyFingerprint: ownerKeyEnvelope.recipientContentPublicKeyFingerprint,
                },
            });
            await db.taskGrant.create({
                data: {
                    taskId: e2eeRow.id,
                    principalKind: "team",
                    teamId: e2eeTeam.id,
                    accessLevel: "view",
                    createdByAccountId: e2eeOwner.id,
                },
            });

            const owedAfterGrant = await app.inject({
                method: "GET",
                url: "/v1/tasks/recipients/owed",
                headers: { ...e2eeHeaders, "if-none-match": owedEtag1 },
            });
            expect(owedAfterGrant.statusCode, owedAfterGrant.body).toBe(200);
            const owedEtag2 = String(owedAfterGrant.headers.etag ?? "");
            expect(owedEtag2).toMatch(STRONG_SHA256_ETAG_RE);
            expect(owedEtag2).not.toBe(owedEtag1);
            expect(owedAfterGrant.json()).toMatchObject({
                items: [
                    expect.objectContaining({
                        taskId: e2eeTaskId,
                        recipients: [expect.objectContaining({ recipientAccountId: e2eeMember.id })],
                    }),
                ],
            });
            const owedSettled304 = await app.inject({
                method: "GET",
                url: "/v1/tasks/recipients/owed",
                headers: { ...e2eeHeaders, "if-none-match": owedEtag2 },
            });
            expect(owedSettled304.statusCode).toBe(304);
            expect(owedSettled304.rawPayload.byteLength).toBe(0);

            // (3) GET /v1/tasks/:ownerAccountId/:taskId/grants — identical empty grants across ownerA/taskA, memberB/taskB, terminalA -> mutate via PUT /grants.
            const taskAUrl = `/v1/tasks/${ownerA.id}/${taskIdA}`;
            const taskAGrantsUrl = `${taskAUrl}/grants`;
            const taskBGrantsUrl = `/v1/tasks/${memberB.id}/${taskIdB}/grants`;

            const grantsFirst = await app.inject({ method: "GET", url: taskAGrantsUrl, headers: headersA });
            expect(grantsFirst.statusCode, grantsFirst.body).toBe(200);
            const grantsEtag1 = String(grantsFirst.headers.etag ?? "");
            expect(grantsEtag1).toMatch(STRONG_SHA256_ETAG_RE);
            expect(grantsFirst.headers["cache-control"]).toBe("private, no-cache");
            expect(parseVaryTokens(grantsFirst.headers.vary)).toContain("authorization");
            expect(grantsFirst.rawPayload.byteLength).toBeGreaterThan(0);

            const grantsLegacy = await app.inject({ method: "GET", url: taskAGrantsUrl, headers: headersA });
            expect(grantsLegacy.statusCode).toBe(200);
            expect(grantsLegacy.rawPayload.byteLength).toBe(grantsFirst.rawPayload.byteLength);

            const grants304 = await app.inject({
                method: "GET",
                url: taskAGrantsUrl,
                headers: { ...headersA, "if-none-match": grantsEtag1 },
            });
            expect(grants304.statusCode).toBe(304);
            expect(grants304.rawPayload.byteLength).toBe(0);
            byteReport.push({ label: "GET /v1/tasks/:owner/:id/grants", bytes200: grantsFirst.rawPayload.byteLength, bytes304: 0 });

            // Cross-account isolation on identical empty grants JSON.
            const grantsCrossAccount = await app.inject({
                method: "GET",
                url: taskBGrantsUrl,
                headers: { ...headersB, "if-none-match": grantsEtag1 },
            });
            expect(grantsCrossAccount.statusCode).toBe(200);
            expect(grantsCrossAccount.headers.etag).not.toBe(grantsEtag1);

            // Same-Account distinct principal isolation.
            const grantsTerminal = await app.inject({
                method: "GET",
                url: taskAGrantsUrl,
                headers: { ...terminalHeadersA, "if-none-match": grantsEtag1 },
            });
            expect(grantsTerminal.statusCode).toBe(200);
            expect(grantsTerminal.body).toBe(grantsFirst.body);
            expect(grantsTerminal.headers.etag).not.toBe(grantsEtag1);

            // Real mutation via PUT /grants (grants team view access so memberB can read taskA).
            const teamPrincipal = { kind: "team" as const, teamId: team.id };
            const putGrant = await app.inject({
                method: "PUT",
                url: taskAGrantsUrl,
                headers: headersA,
                payload: { principal: teamPrincipal, accessLevel: "view" },
            });
            expect(putGrant.statusCode, putGrant.body).toBe(200);

            const grantsAfterPut = await app.inject({
                method: "GET",
                url: taskAGrantsUrl,
                headers: { ...headersA, "if-none-match": grantsEtag1 },
            });
            expect(grantsAfterPut.statusCode).toBe(200);
            const grantsEtag2 = String(grantsAfterPut.headers.etag ?? "");
            expect(grantsEtag2).toMatch(STRONG_SHA256_ETAG_RE);
            expect(grantsEtag2).not.toBe(grantsEtag1);
            expect(grantsAfterPut.json()).toMatchObject({
                grants: [expect.objectContaining({ principal: teamPrincipal, accessLevel: "view" })],
            });
            const grantsSettled304 = await app.inject({
                method: "GET",
                url: taskAGrantsUrl,
                headers: { ...headersA, "if-none-match": grantsEtag2 },
            });
            expect(grantsSettled304.statusCode).toBe(304);
            expect(grantsSettled304.rawPayload.byteLength).toBe(0);

            // (4) GET /v1/tasks/:ownerAccountId/:taskId — unconditional 200, 0-byte 304, principal + collaborator isolation, PUT mutation, and grant revocation.
            const detailFirst = await app.inject({ method: "GET", url: taskAUrl, headers: headersA });
            expect(detailFirst.statusCode, detailFirst.body).toBe(200);
            const detailEtag1 = String(detailFirst.headers.etag ?? "");
            expect(detailEtag1).toMatch(STRONG_SHA256_ETAG_RE);
            expect(detailFirst.headers["cache-control"]).toBe("private, no-cache");
            expect(parseVaryTokens(detailFirst.headers.vary)).toContain("authorization");
            expect(detailFirst.rawPayload.byteLength).toBeGreaterThan(0);

            const detailLegacy = await app.inject({ method: "GET", url: taskAUrl, headers: headersA });
            expect(detailLegacy.statusCode).toBe(200);
            expect(detailLegacy.rawPayload.byteLength).toBe(detailFirst.rawPayload.byteLength);

            const detail304 = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...headersA, "if-none-match": detailEtag1 },
            });
            expect(detail304.statusCode).toBe(304);
            expect(detail304.rawPayload.byteLength).toBe(0);
            byteReport.push({ label: "GET /v1/tasks/:owner/:id", bytes200: detailFirst.rawPayload.byteLength, bytes304: 0 });

            // Same-Account distinct principal isolation on identical JSON.
            const detailTerminal = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...terminalHeadersA, "if-none-match": detailEtag1 },
            });
            expect(detailTerminal.statusCode).toBe(200);
            expect(detailTerminal.body).toBe(detailFirst.body);
            expect(detailTerminal.headers.etag).not.toBe(detailEtag1);

            // Same-URL collaborator cross-account isolation: memberB presenting ownerA's ETag NEVER gets 304.
            const detailMember = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...headersB, "if-none-match": detailEtag1 },
            });
            expect(detailMember.statusCode, detailMember.body).toBe(200);
            const detailEtagMember = String(detailMember.headers.etag ?? "");
            expect(detailEtagMember).toMatch(STRONG_SHA256_ETAG_RE);
            expect(detailEtagMember).not.toBe(detailEtag1);
            const detailMember304 = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...headersB, "if-none-match": detailEtagMember },
            });
            expect(detailMember304.statusCode).toBe(304);
            expect(detailMember304.rawPayload.byteLength).toBe(0);

            // Collaborator grant revocation BEFORE 304: removing team grant makes memberB's conditional GET return 404 (never 304, no ETag).
            const deleteGrant = await app.inject({
                method: "DELETE",
                url: taskAGrantsUrl,
                headers: headersA,
                payload: { principal: teamPrincipal },
            });
            expect(deleteGrant.statusCode, deleteGrant.body).toBe(200);

            const memberAfterRevoke = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...headersB, "if-none-match": detailEtagMember },
            });
            expect(memberAfterRevoke.statusCode).toBe(404);
            expect(memberAfterRevoke.headers.etag).toBeUndefined();

            // Real PUT content mutation invalidates ownerA's ETag.
            const putTask = await app.inject({
                method: "PUT",
                url: taskAUrl,
                headers: headersA,
                payload: { content: plainTask("Updated task A"), expectedVersion: 0 },
            });
            expect(putTask.statusCode, putTask.body).toBe(200);

            const detailAfterPut = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...headersA, "if-none-match": detailEtag1 },
            });
            expect(detailAfterPut.statusCode).toBe(200);
            const detailEtag2 = String(detailAfterPut.headers.etag ?? "");
            expect(detailEtag2).toMatch(STRONG_SHA256_ETAG_RE);
            expect(detailEtag2).not.toBe(detailEtag1);
            expect(detailAfterPut.json()).toMatchObject({ version: 1, content: plainTask("Updated task A") });

            const detailSettled304 = await app.inject({
                method: "GET",
                url: taskAUrl,
                headers: { ...headersA, "if-none-match": detailEtag2 },
            });
            expect(detailSettled304.statusCode).toBe(304);
            expect(detailSettled304.rawPayload.byteLength).toBe(0);

            // ------------------------------------------------------------------
            // Refresh live currently-matching ETags across all 4 task routes,
            // verify each returns 304 before revocation, then prove 401 before
            // 304 on missing auth, invalid bearer, revoked AccountSignIn, and
            // suspended Account.
            // ------------------------------------------------------------------
            const ownerATaskUrls = [
                "/v1/tasks",
                "/v1/tasks/recipients/owed",
                taskAUrl,
                taskAGrantsUrl,
            ] as const;

            const liveOwnerAEtags: Array<readonly [string, string]> = [];
            for (const url of ownerATaskUrls) {
                const fresh = await app.inject({ method: "GET", url, headers: headersA });
                expect(fresh.statusCode, `${url} live fetch A`).toBe(200);
                const etag = String(fresh.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                const verify304 = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": etag },
                });
                expect(verify304.statusCode, `${url} must hit 304 before revocation`).toBe(304);
                liveOwnerAEtags.push([url, etag]);
            }

            const memberBTaskUrls = [
                "/v1/tasks",
                "/v1/tasks/recipients/owed",
                `/v1/tasks/${memberB.id}/${taskIdB}`,
                taskBGrantsUrl,
            ] as const;
            const liveMemberBEtags: Array<readonly [string, string]> = [];
            for (const url of memberBTaskUrls) {
                const fresh = await app.inject({ method: "GET", url, headers: headersB });
                expect(fresh.statusCode, `${url} live fetch B`).toBe(200);
                const etag = String(fresh.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                const verify304 = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersB, "if-none-match": etag },
                });
                expect(verify304.statusCode, `${url} must hit 304 before suspension`).toBe(304);
                liveMemberBEtags.push([url, etag]);
            }

            // Missing auth & invalid bearer -> 401, no ETag.
            for (const [url, etag] of liveOwnerAEtags) {
                const missing = await app.inject({ method: "GET", url, headers: { "if-none-match": etag } });
                expect(missing.statusCode, `${url} missing auth`).toBe(401);
                expect(missing.headers.etag).toBeUndefined();

                const invalid = await app.inject({
                    method: "GET",
                    url,
                    headers: { authorization: "Bearer invalid-token", "if-none-match": etag },
                });
                expect(invalid.statusCode, `${url} invalid bearer`).toBe(401);
                expect(invalid.headers.etag).toBeUndefined();
            }

            // Real AccountSignIn revocation on ownerA -> 401 (NEVER 304, NO ETag) across all 4 routes.
            const signInsA = await db.accountSignIn.findMany({ where: { accountId: ownerA.id }, select: { id: true } });
            expect(signInsA.length).toBeGreaterThan(0);
            for (const signIn of signInsA) {
                expect(await inTx((tx) => revokeAccountSignInInTx(tx, ownerA.id, signIn.id))).toBe(true);
            }
            for (const [url, etag] of liveOwnerAEtags) {
                const revokedRes = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": etag },
                });
                expect(revokedRes.statusCode, `${url} revoked sign-in must return 401 before 304`).toBe(401);
                expect(revokedRes.headers.etag).toBeUndefined();
            }

            // Real account suspension on memberB -> 401 (NEVER 304, NO ETag) across all 4 routes.
            await db.account.update({ where: { id: memberB.id }, data: { status: "suspended" } });
            for (const [url, etag] of liveMemberBEtags) {
                const suspendedRes = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersB, "if-none-match": etag },
                });
                expect(suspendedRes.statusCode, `${url} suspended account must return 401 before 304`).toBe(401);
                expect(suspendedRes.headers.etag).toBeUndefined();
            }

            console.info(
                `TASKS_ETAG_V2_BYTES ${byteReport.map((r) => `${r.label}:${r.bytes200}->${r.bytes304}`).join(" ")}`,
            );
        }, { authentication: "real" });
    }, 120_000);

    it("enforces scoped 200/304 byte savings, Accept/access-class Vary isolation, cross-account/principal isolation, mutation invalidation, grant revocation, and auth revocation on GET /v1/machines/:id", async () => {
        const accountA = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });
        const accountB = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
            select: { id: true },
        });

        const tokenA = await auth.createToken(accountA.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });
        const terminalTokenA = await auth.createToken(accountA.id, undefined, {
            kind: "terminal",
            authority: "account_automation",
            signIn: "new",
        });
        const tokenB = await auth.createToken(accountB.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });

        const headersA = { authorization: `Bearer ${tokenA}` };
        const terminalHeadersA = { authorization: `Bearer ${terminalTokenA}` };
        const headersB = { authorization: `Bearer ${tokenB}` };

        const machineIdA = `mach-a-${randomUUID().slice(0, 8)}`;
        const machineIdA2 = `mach-a2-${randomUUID().slice(0, 8)}`;
        const machineIdB = `mach-b-${randomUUID().slice(0, 8)}`;

        await withAuthenticatedTestApp(registerMachineRoutes, async (app) => {
            for (const [id, headers] of [
                [machineIdA, headersA],
                [machineIdA2, headersA],
                [machineIdB, headersB],
            ] as const) {
                const created = await app.inject({
                    method: "POST",
                    url: "/v1/machines",
                    headers,
                    payload: {
                        id,
                        metadata: "m".repeat(4096),
                        daemonState: "d".repeat(4096),
                        dataEncryptionKey: null,
                    },
                });
                expect(created.statusCode, created.body).toBe(200);
            }

            // Grant Account B view access on machineA so we prove same-URL cross-account isolation and grant revocation.
            await db.machineGrant.create({
                data: {
                    machineId: machineIdA,
                    principalKind: "account",
                    accountId: accountB.id,
                    accessLevel: "view",
                    createdByAccountId: accountA.id,
                },
            });

            const urlA = `/v1/machines/${machineIdA}`;
            const urlA2 = `/v1/machines/${machineIdA2}`;
            const urlB = `/v1/machines/${machineIdB}`;

            // 1. Unconditional legacy GET -> 200 (>8 KiB), strong SHA-256 ETag, Cache-Control, Vary.
            const first = await app.inject({ method: "GET", url: urlA, headers: headersA });
            expect(first.statusCode, first.body).toBe(200);
            expect(first.rawPayload.byteLength).toBeGreaterThan(8000);
            const etagA = String(first.headers.etag ?? "");
            expect(etagA).toMatch(STRONG_SHA256_ETAG_RE);
            expect(first.headers["cache-control"]).toBe("private, no-cache");
            const varyTokens = parseVaryTokens(first.headers.vary);
            expect(varyTokens).toContain("authorization");
            expect(varyTokens).toContain("accept");
            expect(varyTokens).toContain(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1.toLowerCase());

            // Repeat unconditional legacy GET returns full 200 body.
            const legacy = await app.inject({ method: "GET", url: urlA, headers: headersA });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.rawPayload.byteLength).toBe(first.rawPayload.byteLength);
            expect(legacy.headers.etag).toBe(etagA);

            // 2. Conditional GET -> 304 with 0 payload bytes.
            const hit304 = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, "if-none-match": etagA },
            });
            expect(hit304.statusCode).toBe(304);
            expect(hit304.rawPayload.byteLength).toBe(0);
            expect(hit304.headers.etag).toBe(etagA);
            expect(hit304.headers["cache-control"]).toBe("private, no-cache");
            const hitVary = parseVaryTokens(hit304.headers.vary);
            expect(hitVary).toContain("authorization");
            expect(hitVary).toContain("accept");

            // 3. Accept projection variation (host-facts vs full) never cross-304s.
            const hostFacts = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, accept: HOST_FACTS_ACCEPT, "if-none-match": etagA },
            });
            expect(hostFacts.statusCode, hostFacts.body).toBe(200);
            const hostFactsEtag = String(hostFacts.headers.etag ?? "");
            expect(hostFactsEtag).toMatch(STRONG_SHA256_ETAG_RE);
            expect(hostFactsEtag).not.toBe(etagA);
            const hostFacts304 = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, accept: HOST_FACTS_ACCEPT, "if-none-match": hostFactsEtag },
            });
            expect(hostFacts304.statusCode).toBe(304);
            expect(hostFacts304.rawPayload.byteLength).toBe(0);

            // 4. Access-class header variation never cross-304s.
            const withAccessClass = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: "1", "if-none-match": etagA },
            });
            expect(withAccessClass.statusCode, withAccessClass.body).toBe(200);
            expect(String(withAccessClass.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
            expect(withAccessClass.headers.etag).not.toBe(etagA);

            // 5. Cross-machine isolation (same Account A on machineA2 presenting machineA's ETag): NEVER 304.
            const crossMachine = await app.inject({
                method: "GET",
                url: urlA2,
                headers: { ...headersA, "if-none-match": etagA },
            });
            expect(crossMachine.statusCode).toBe(200);
            expect(crossMachine.headers.etag).not.toBe(etagA);

            // 6. Same-Account distinct principal isolation (terminal vs account on same URL with identical JSON): NEVER 304.
            const terminalScope = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...terminalHeadersA, "if-none-match": etagA },
            });
            expect(terminalScope.statusCode, terminalScope.body).toBe(200);
            expect(terminalScope.body).toBe(first.body);
            expect(terminalScope.headers.etag).not.toBe(etagA);

            // 7. Same-URL collaborator cross-account isolation + grant revocation before 304.
            const sharedB = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersB, "if-none-match": etagA },
            });
            expect(sharedB.statusCode, sharedB.body).toBe(200);
            const sharedBEtag = String(sharedB.headers.etag ?? "");
            expect(sharedBEtag).toMatch(STRONG_SHA256_ETAG_RE);
            expect(sharedBEtag).not.toBe(etagA);
            const sharedB304 = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersB, "if-none-match": sharedBEtag },
            });
            expect(sharedB304.statusCode).toBe(304);
            expect(sharedB304.rawPayload.byteLength).toBe(0);

            await db.machineGrant.deleteMany({ where: { machineId: machineIdA, accountId: accountB.id } });
            const sharedBAfterRevoke = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersB, "if-none-match": sharedBEtag },
            });
            expect(sharedBAfterRevoke.statusCode).toBe(404);
            expect(sharedBAfterRevoke.headers.etag).toBeUndefined();

            // 8. Real DB mutation invalidates ETag immediately -> fresh 200 with new ETag -> settles to 0-byte 304.
            await db.machine.update({
                where: { id: machineIdA },
                data: { daemonStateVersion: 2, seq: 2 },
            });
            const afterUpdate = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, "if-none-match": etagA },
            });
            expect(afterUpdate.statusCode).toBe(200);
            const etagA2 = String(afterUpdate.headers.etag ?? "");
            expect(etagA2).toMatch(STRONG_SHA256_ETAG_RE);
            expect(etagA2).not.toBe(etagA);
            expect(afterUpdate.json()).toMatchObject({ machine: { id: machineIdA, daemonStateVersion: 2, seq: 2 } });

            const settled304 = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, "if-none-match": etagA2 },
            });
            expect(settled304.statusCode).toBe(304);
            expect(settled304.rawPayload.byteLength).toBe(0);

            // Live ETag for accountB's own machineB before suspension test.
            const liveB = await app.inject({ method: "GET", url: urlB, headers: headersB });
            expect(liveB.statusCode).toBe(200);
            const liveBEtag = String(liveB.headers.etag ?? "");
            expect(liveBEtag).toMatch(STRONG_SHA256_ETAG_RE);
            const liveB304 = await app.inject({
                method: "GET",
                url: urlB,
                headers: { ...headersB, "if-none-match": liveBEtag },
            });
            expect(liveB304.statusCode).toBe(304);

            // 9. Auth re-evaluation BEFORE 304: missing auth, invalid bearer, revoked AccountSignIn, and suspended Account -> 401 (never 304, no ETag).
            const missingAuth = await app.inject({ method: "GET", url: urlA, headers: { "if-none-match": etagA2 } });
            expect(missingAuth.statusCode).toBe(401);
            expect(missingAuth.headers.etag).toBeUndefined();

            const invalidAuth = await app.inject({
                method: "GET",
                url: urlA,
                headers: { authorization: "Bearer invalid-token", "if-none-match": etagA2 },
            });
            expect(invalidAuth.statusCode).toBe(401);
            expect(invalidAuth.headers.etag).toBeUndefined();

            const signInsA = await db.accountSignIn.findMany({ where: { accountId: accountA.id }, select: { id: true } });
            expect(signInsA.length).toBeGreaterThan(0);
            for (const signIn of signInsA) {
                expect(await inTx((tx) => revokeAccountSignInInTx(tx, accountA.id, signIn.id))).toBe(true);
            }
            const revokedRes = await app.inject({
                method: "GET",
                url: urlA,
                headers: { ...headersA, "if-none-match": etagA2 },
            });
            expect(revokedRes.statusCode).toBe(401);
            expect(revokedRes.headers.etag).toBeUndefined();

            await db.account.update({ where: { id: accountB.id }, data: { status: "suspended" } });
            const suspendedRes = await app.inject({
                method: "GET",
                url: urlB,
                headers: { ...headersB, "if-none-match": liveBEtag },
            });
            expect(suspendedRes.statusCode).toBe(401);
            expect(suspendedRes.headers.etag).toBeUndefined();

            console.info(
                `MACHINE_DETAIL_ETAG_V2_BYTES ${urlA}:${first.rawPayload.byteLength}->${hit304.rawPayload.byteLength} hostFacts:${hostFacts.rawPayload.byteLength}->${hostFacts304.rawPayload.byteLength}`,
            );
        }, { authentication: "real" });
    }, 120_000);
});

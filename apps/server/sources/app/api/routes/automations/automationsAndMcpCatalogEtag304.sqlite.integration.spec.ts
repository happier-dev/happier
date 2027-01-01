import { createHash, randomUUID } from "node:crypto";
import { signMachineInstallationMessage } from "@happier-dev/protocol/machines/identity/installationSignature";
import { installationKeyPairFixture } from "../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from "@happier-dev/protocol";
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from "@happier-dev/protocol/mcp/servers/serverRowsV1";
import { AUTOMATION_TEMPLATE_V02_PLAIN } from "@happier-dev/protocol/testing/accountScopedCipherFixtures";

import type { Fastify } from "@/app/api/types";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    createTrustedMachineInstallation,
    encodePluginInstallationPublisherHeader,
} from "@/testkit/pluginInstallationPublisherTestkit";
import { registerMcpServerCatalogRoutes } from "@/app/account/mcp/registerMcpServerCatalogRoutes";
import { automationRoutes } from "./automationRoutes";

const STRONG_SHA256_ETAG_RE = /^"[0-9a-f]{64}"$/;

function parseVaryTokens(value: string | string[] | undefined): string[] {
    if (!value) return [];
    const list = Array.isArray(value) ? value : [value];
    return list
        .flatMap((entry) => entry.split(","))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean);
}

function createSignedGetPublisherHeader(params: Readonly<{
    keyPair: ReturnType<typeof installationKeyPairFixture>;
    machineId: string;
    installationId: string;
    path: string;
}>): string {
    const proof = {
        v: 1 as const,
        alg: "ml-dsa-65-machine-installation-v1" as const,
        machineId: params.machineId,
        installationId: params.installationId,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        method: "GET" as const,
        path: params.path,
        bodySha256Base64Url: createHash("sha256")
            .update(stringifyPluginInstallationManifestCanonicalJsonV1(null))
            .digest("base64url"),
        signatureBase64Url: "",
    };
    const signingInput = createPluginInstallationManifestPublisherSigningInputV1({
        proof: {
            v: proof.v,
            alg: proof.alg,
            machineId: proof.machineId,
            installationId: proof.installationId,
            issuedAt: proof.issuedAt,
            nonce: proof.nonce,
            method: proof.method,
            path: proof.path,
            bodySha256Base64Url: proof.bodySha256Base64Url,
        },
    });
    return encodePluginInstallationPublisherHeader({
        proof: {
            ...proof,
            signatureBase64Url: Buffer.from(
                signMachineInstallationMessage(signingInput, params.keyPair.secretKey),
            ).toString("base64url"),
        },
    });
}

const routeEnv: NodeJS.ProcessEnv = {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
};

describe("Automations v3 and MCP catalog ETag / 304 (real SQLite + real auth)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automations-mcp-etag-v2-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            env: routeEnv,
        });
    }, 600_000);

    afterEach(async () => {
        harness.resetEnv(routeEnv);
        await harness.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    const registerRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = (app) => {
        automationRoutes(app as unknown as Fastify);
        registerMcpServerCatalogRoutes(app as unknown as Fastify);
    };

    it("enforces scoped 200/304 byte savings, legacy unconditional reads, cross-account & distinct-principal isolation, real DB mutation invalidation, and auth revocation across /v3/automations* and MCP catalog GET routes", async () => {
        const accountA = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain", settingsVersion: 1 },
            select: { id: true },
        });
        const accountB = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "plain", settingsVersion: 1 },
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

        const machineIdA = `mach-auto-a-${randomUUID().slice(0, 8)}`;
        const installationIdA = `inst-auto-a-${randomUUID().slice(0, 8)}`;
        const keyPairA = installationKeyPairFixture();
        await createTrustedMachineInstallation({
            accountId: accountA.id,
            machineId: machineIdA,
            installationId: installationIdA,
            keyPair: keyPairA,
        });

        const machineIdB = `mach-auto-b-${randomUUID().slice(0, 8)}`;
        const installationIdB = `inst-auto-b-${randomUUID().slice(0, 8)}`;
        const keyPairB = installationKeyPairFixture();
        await createTrustedMachineInstallation({
            accountId: accountB.id,
            machineId: machineIdB,
            installationId: installationIdB,
            keyPair: keyPairB,
        });

        const workerHeadersA = (path: string) => ({
            ...headersA,
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedGetPublisherHeader({
                keyPair: keyPairA,
                machineId: machineIdA,
                installationId: installationIdA,
                path,
            }),
        });
        const workerTerminalHeadersA = (path: string) => ({
            ...terminalHeadersA,
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedGetPublisherHeader({
                keyPair: keyPairA,
                machineId: machineIdA,
                installationId: installationIdA,
                path,
            }),
        });
        const workerHeadersB = (path: string) => ({
            ...headersB,
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedGetPublisherHeader({
                keyPair: keyPairB,
                machineId: machineIdB,
                installationId: installationIdB,
                path,
            }),
        });

        const byteReport: Array<{ label: string; bytes200: number; bytes304: number }> = [];

        await withAuthenticatedTestApp(registerRoutes, async (app) => {
            // ------------------------------------------------------------------
            // Part 1: Identical empty/default JSON routes across Account A, Account B,
            // and Account A's distinct terminal/account_automation principal.
            // Proves legacy unconditional 200, 0-byte conditional 304, cross-account
            // isolation, and same-account distinct-principal isolation.
            // ------------------------------------------------------------------
            const identicalDefaultRoutes = [
                { label: "GET /v3/automations (empty)", url: "/v3/automations" },
                { label: "GET /v3/automations/runs (empty)", url: "/v3/automations/runs" },
                { label: "GET /v3/automations/settings", url: "/v3/automations/settings" },
                { label: "GET /v3/automations/settings/hosted-escrow", url: "/v3/automations/settings/hosted-escrow" },
                { label: "GET /v1/account/entity-rows/mcp", url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1 },
            ] as const;

            const initialEtags = new Map<string, string>();
            for (const route of identicalDefaultRoutes) {
                const first = await app.inject({ method: "GET", url: route.url, headers: headersA });
                expect(first.statusCode, `${route.url}: ${first.body}`).toBe(200);
                const etagA = String(first.headers.etag ?? "");
                expect(etagA, `${route.url} expected strong SHA-256 ETag`).toMatch(STRONG_SHA256_ETAG_RE);
                expect(first.headers["cache-control"]).toBe("private, no-cache");
                expect(parseVaryTokens(first.headers.vary)).toContain("authorization");
                expect(first.rawPayload.byteLength).toBeGreaterThan(0);
                initialEtags.set(route.url, etagA);

                // Unconditional legacy repeat GET still returns full 200 payload.
                const legacyRepeat = await app.inject({ method: "GET", url: route.url, headers: headersA });
                expect(legacyRepeat.statusCode).toBe(200);
                expect(legacyRepeat.rawPayload.byteLength).toBe(first.rawPayload.byteLength);
                expect(legacyRepeat.headers.etag).toBe(etagA);

                // Conditional GET with matching ETag returns 0-byte 304.
                const conditional304 = await app.inject({
                    method: "GET",
                    url: route.url,
                    headers: { ...headersA, "if-none-match": etagA },
                });
                expect(conditional304.statusCode, `${route.url} expected 304`).toBe(304);
                expect(conditional304.rawPayload.byteLength).toBe(0);
                expect(conditional304.headers.etag).toBe(etagA);
                expect(conditional304.headers["cache-control"]).toBe("private, no-cache");
                expect(parseVaryTokens(conditional304.headers.vary)).toContain("authorization");
                byteReport.push({ label: route.label, bytes200: first.rawPayload.byteLength, bytes304: 0 });

                // Cross-account isolation on identical JSON body: Account B NEVER gets 304.
                const crossAccount = await app.inject({
                    method: "GET",
                    url: route.url,
                    headers: { ...headersB, "if-none-match": etagA },
                });
                expect(crossAccount.statusCode, `${route.url} cross-account must not 304`).toBe(200);
                expect(crossAccount.body).toBe(first.body);
                expect(crossAccount.headers.etag).toMatch(STRONG_SHA256_ETAG_RE);
                expect(crossAccount.headers.etag).not.toBe(etagA);

                // Same-Account distinct principal isolation (terminal/account_automation vs account/present_user).
                const distinctPrincipal = await app.inject({
                    method: "GET",
                    url: route.url,
                    headers: { ...terminalHeadersA, "if-none-match": etagA },
                });
                expect(distinctPrincipal.statusCode, `${route.url} distinct principal must not 304`).toBe(200);
                expect(distinctPrincipal.body).toBe(first.body);
                expect(distinctPrincipal.headers.etag).toMatch(STRONG_SHA256_ETAG_RE);
                expect(distinctPrincipal.headers.etag).not.toBe(etagA);
            }

            // ------------------------------------------------------------------
            // Part 2: Seed real automation & run for Account A and Account B; prove
            // mutation invalidation on list routes, plus scoped 200/304, isolation,
            // and real DB mutation invalidation on detail & run routes.
            // ------------------------------------------------------------------
            const now = new Date();
            const automationA = await db.automation.create({
                data: {
                    accountId: accountA.id,
                    name: "ETag workflow A",
                    targetType: "new_session",
                    templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
                    templateVersion: 1,
                },
                select: { id: true },
            });
            const runA = await db.automationRun.create({
                data: {
                    accountId: accountA.id, linkedAccountId: accountA.id,
                    automationId: automationA.id,
                    causeKind: "manual",
                    causeOccurredAt: now,
                    state: "queued",
                    scheduledAt: now,
                    dueAt: now,
                },
                select: { id: true },
            });
            const automationB = await db.automation.create({
                data: {
                    accountId: accountB.id,
                    name: "ETag workflow B",
                    targetType: "new_session",
                    templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
                    templateVersion: 1,
                },
                select: { id: true },
            });
            const runB = await db.automationRun.create({
                data: {
                    accountId: accountB.id, linkedAccountId: accountB.id,
                    automationId: automationB.id,
                    causeKind: "manual",
                    causeOccurredAt: now,
                    state: "queued",
                    scheduledAt: now,
                    dueAt: now,
                },
                select: { id: true },
            });

            // Stale empty-list ETags for /v3/automations and /v3/automations/runs now invalidate -> 200 + new ETag -> 304.
            for (const listUrl of ["/v3/automations", "/v3/automations/runs"] as const) {
                const afterCreate = await app.inject({
                    method: "GET",
                    url: listUrl,
                    headers: { ...headersA, "if-none-match": initialEtags.get(listUrl)! },
                });
                expect(afterCreate.statusCode, `${listUrl} after seed must return 200`).toBe(200);
                const newEtag = String(afterCreate.headers.etag ?? "");
                expect(newEtag).toMatch(STRONG_SHA256_ETAG_RE);
                expect(newEtag).not.toBe(initialEtags.get(listUrl));
                const settled304 = await app.inject({
                    method: "GET",
                    url: listUrl,
                    headers: { ...headersA, "if-none-match": newEtag },
                });
                expect(settled304.statusCode).toBe(304);
                expect(settled304.rawPayload.byteLength).toBe(0);
                byteReport.push({ label: `GET ${listUrl} (populated)`, bytes200: afterCreate.rawPayload.byteLength, bytes304: 0 });
            }

            // Detail & per-automation run routes for Account A.
            const detailUrlA = `/v3/automations/${automationA.id}`;
            const runsByAutoUrlA = `/v3/automations/${automationA.id}/runs`;
            const runDetailUrlA = `/v3/automations/${automationA.id}/runs/${runA.id}`;

            const detailEtags = new Map<string, string>();
            for (const url of [detailUrlA, runsByAutoUrlA, runDetailUrlA] as const) {
                const first = await app.inject({ method: "GET", url, headers: headersA });
                expect(first.statusCode, `${url}: ${first.body}`).toBe(200);
                const etag = String(first.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                expect(first.headers["cache-control"]).toBe("private, no-cache");
                expect(parseVaryTokens(first.headers.vary)).toContain("authorization");
                expect(first.rawPayload.byteLength).toBeGreaterThan(0);
                detailEtags.set(url, etag);

                const legacy = await app.inject({ method: "GET", url, headers: headersA });
                expect(legacy.statusCode).toBe(200);
                expect(legacy.rawPayload.byteLength).toBe(first.rawPayload.byteLength);

                const hit304 = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": etag },
                });
                expect(hit304.statusCode).toBe(304);
                expect(hit304.rawPayload.byteLength).toBe(0);
                byteReport.push({ label: `GET ${url.replace(automationA.id, ":id").replace(runA.id, ":runId")}`, bytes200: first.rawPayload.byteLength, bytes304: 0 });

                // Same-Account distinct principal isolation (terminal vs account) on identical detail JSON.
                const terminal = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...terminalHeadersA, "if-none-match": etag },
                });
                expect(terminal.statusCode).toBe(200);
                expect(terminal.body).toBe(first.body);
                expect(terminal.headers.etag).not.toBe(etag);

                // Cross-account access to Account A's automation/run returns 404 (NEVER 304, NO ETag).
                const crossDenied = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersB, "if-none-match": etag },
                });
                expect(crossDenied.statusCode, `${url} cross-account must return 404`).toBe(404);
                expect(crossDenied.headers.etag).toBeUndefined();
            }

            // Mutate automationA name -> invalidates /v3/automations/:id.
            await db.automation.update({
                where: { id: automationA.id },
                data: { name: "ETag workflow A updated" },
            });
            const detailAfterMut = await app.inject({
                method: "GET",
                url: detailUrlA,
                headers: { ...headersA, "if-none-match": detailEtags.get(detailUrlA)! },
            });
            expect(detailAfterMut.statusCode).toBe(200);
            expect(detailAfterMut.headers.etag).not.toBe(detailEtags.get(detailUrlA));
            expect(detailAfterMut.json()).toMatchObject({ name: "ETag workflow A updated" });
            const detailSettled304 = await app.inject({
                method: "GET",
                url: detailUrlA,
                headers: { ...headersA, "if-none-match": String(detailAfterMut.headers.etag) },
            });
            expect(detailSettled304.statusCode).toBe(304);
            expect(detailSettled304.rawPayload.byteLength).toBe(0);

            // Mutate runA state -> invalidates /v3/automations/:id/runs and /v3/automations/:id/runs/:runId.
            await db.automationRun.update({
                where: { id: runA.id },
                data: { state: "cancelled" },
            });
            for (const url of [runsByAutoUrlA, runDetailUrlA] as const) {
                const afterRunMut = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": detailEtags.get(url)! },
                });
                expect(afterRunMut.statusCode).toBe(200);
                expect(afterRunMut.headers.etag).not.toBe(detailEtags.get(url));
                const settled = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": String(afterRunMut.headers.etag) },
                });
                expect(settled.statusCode).toBe(304);
                expect(settled.rawPayload.byteLength).toBe(0);
            }

            // ------------------------------------------------------------------
            // Part 3: Worker GET routes (/v3/automations/worker/assignments and
            // /v3/automations/worker/run-lifecycle) with real Ed25519 publisher proofs.
            // ------------------------------------------------------------------
            const workerAssignmentsPath = "/v3/automations/worker/assignments";
            const workerAssignmentsUrlA = `${workerAssignmentsPath}?machineId=${encodeURIComponent(machineIdA)}`;
            const workerAssignmentsUrlB = `${workerAssignmentsPath}?machineId=${encodeURIComponent(machineIdB)}`;
            const workerLifecyclePath = "/v3/automations/worker/run-lifecycle";
            const workerLifecycleUrlA = `${workerLifecyclePath}?machineId=${encodeURIComponent(machineIdA)}`;
            const workerLifecycleUrlB = `${workerLifecyclePath}?machineId=${encodeURIComponent(machineIdB)}`;

            const workerAssignmentsFirst = await app.inject({
                method: "GET",
                url: workerAssignmentsUrlA,
                headers: workerHeadersA(workerAssignmentsPath),
            });
            expect(workerAssignmentsFirst.statusCode, workerAssignmentsFirst.body).toBe(200);
            const workerAssignmentsEtag1 = String(workerAssignmentsFirst.headers.etag ?? "");
            expect(workerAssignmentsEtag1).toMatch(STRONG_SHA256_ETAG_RE);
            expect(workerAssignmentsFirst.headers["cache-control"]).toBe("private, no-cache");
            expect(parseVaryTokens(workerAssignmentsFirst.headers.vary)).toEqual(
                expect.arrayContaining(["authorization", PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1.toLowerCase()]),
            );
            const workerAssignments304 = await app.inject({
                method: "GET",
                url: workerAssignmentsUrlA,
                headers: { ...workerHeadersA(workerAssignmentsPath), "if-none-match": workerAssignmentsEtag1 },
            });
            expect(workerAssignments304.statusCode).toBe(304);
            expect(workerAssignments304.rawPayload.byteLength).toBe(0);
            byteReport.push({
                label: "GET /v3/automations/worker/assignments",
                bytes200: workerAssignmentsFirst.rawPayload.byteLength,
                bytes304: 0,
            });

            // Distinct principal isolation on worker assignments (terminal vs account).
            const workerAssignmentsTerminal = await app.inject({
                method: "GET",
                url: workerAssignmentsUrlA,
                headers: { ...workerTerminalHeadersA(workerAssignmentsPath), "if-none-match": workerAssignmentsEtag1 },
            });
            expect(workerAssignmentsTerminal.statusCode).toBe(200);
            expect(workerAssignmentsTerminal.body).toBe(workerAssignmentsFirst.body);
            expect(workerAssignmentsTerminal.headers.etag).not.toBe(workerAssignmentsEtag1);

            // Cross-account / cross-machine isolation on worker assignments.
            const workerAssignmentsB = await app.inject({
                method: "GET",
                url: workerAssignmentsUrlB,
                headers: { ...workerHeadersB(workerAssignmentsPath), "if-none-match": workerAssignmentsEtag1 },
            });
            expect(workerAssignmentsB.statusCode).toBe(200);
            expect(workerAssignmentsB.headers.etag).not.toBe(workerAssignmentsEtag1);

            const workerLifecycleFirst = await app.inject({
                method: "GET",
                url: workerLifecycleUrlA,
                headers: workerHeadersA(workerLifecyclePath),
            });
            expect(workerLifecycleFirst.statusCode, workerLifecycleFirst.body).toBe(200);
            const workerLifecycleEtag1 = String(workerLifecycleFirst.headers.etag ?? "");
            expect(workerLifecycleEtag1).toMatch(STRONG_SHA256_ETAG_RE);
            expect(workerLifecycleFirst.headers["cache-control"]).toBe("private, no-cache");
            expect(parseVaryTokens(workerLifecycleFirst.headers.vary)).toEqual(
                expect.arrayContaining(["authorization", PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1.toLowerCase()]),
            );
            const workerLifecycle304 = await app.inject({
                method: "GET",
                url: workerLifecycleUrlA,
                headers: { ...workerHeadersA(workerLifecyclePath), "if-none-match": workerLifecycleEtag1 },
            });
            expect(workerLifecycle304.statusCode).toBe(304);
            expect(workerLifecycle304.rawPayload.byteLength).toBe(0);
            byteReport.push({
                label: "GET /v3/automations/worker/run-lifecycle",
                bytes200: workerLifecycleFirst.rawPayload.byteLength,
                bytes304: 0,
            });

            const workerLifecycleTerminal = await app.inject({
                method: "GET",
                url: workerLifecycleUrlA,
                headers: { ...workerTerminalHeadersA(workerLifecyclePath), "if-none-match": workerLifecycleEtag1 },
            });
            expect(workerLifecycleTerminal.statusCode).toBe(200);
            expect(workerLifecycleTerminal.body).toBe(workerLifecycleFirst.body);
            expect(workerLifecycleTerminal.headers.etag).not.toBe(workerLifecycleEtag1);

            // Mutate run-lifecycle sources -> invalidates worker/run-lifecycle ETag.
            const execRunId = `exec-run-${randomUUID().slice(0, 8)}`;
            await db.automationTrigger.create({
                data: {
                    automationId: automationA.id,
                    kind: "runLifecycle",
                    enabled: true,
                    remainingOccurrences: 1,
                    sourceRunId: execRunId,
                    sourceRunMachineId: machineIdA,
                    runLifecycleConfigurationJson: JSON.stringify({
                        kind: "runLifecycle",
                        source: { kind: "execution_run", machineId: machineIdA, runId: execRunId },
                        condition: "terminal",
                    }),
                },
            });
            const workerLifecycleAfterMut = await app.inject({
                method: "GET",
                url: workerLifecycleUrlA,
                headers: { ...workerHeadersA(workerLifecyclePath), "if-none-match": workerLifecycleEtag1 },
            });
            expect(workerLifecycleAfterMut.statusCode, workerLifecycleAfterMut.body).toBe(200);
            expect(workerLifecycleAfterMut.headers.etag).not.toBe(workerLifecycleEtag1);
            expect((workerLifecycleAfterMut.json() as { sources: unknown[] }).sources).toHaveLength(1);
            const workerLifecycleSettled304 = await app.inject({
                method: "GET",
                url: workerLifecycleUrlA,
                headers: { ...workerHeadersA(workerLifecyclePath), "if-none-match": String(workerLifecycleAfterMut.headers.etag) },
            });
            expect(workerLifecycleSettled304.statusCode).toBe(304);
            expect(workerLifecycleSettled304.rawPayload.byteLength).toBe(0);

            // ------------------------------------------------------------------
            // Part 4: Real HTTP mutations invalidate /v3/automations/settings,
            // /v3/automations/worker/assignments, /v3/automations/settings/hosted-escrow,
            // and /v1/account/entity-rows/mcp.
            // ------------------------------------------------------------------
            const putSettings = await app.inject({
                method: "PUT",
                url: "/v3/automations/settings",
                headers: headersA,
                payload: { maxActiveRunsPerMachine: 6, runRetention: "thirtyDays" },
            });
            expect(putSettings.statusCode, putSettings.body).toBe(200);

            const settingsAfterMut = await app.inject({
                method: "GET",
                url: "/v3/automations/settings",
                headers: { ...headersA, "if-none-match": initialEtags.get("/v3/automations/settings")! },
            });
            expect(settingsAfterMut.statusCode).toBe(200);
            expect(settingsAfterMut.headers.etag).not.toBe(initialEtags.get("/v3/automations/settings"));

            const workerAssignmentsAfterSettings = await app.inject({
                method: "GET",
                url: workerAssignmentsUrlA,
                headers: { ...workerHeadersA(workerAssignmentsPath), "if-none-match": workerAssignmentsEtag1 },
            });
            expect(workerAssignmentsAfterSettings.statusCode).toBe(200);
            expect(workerAssignmentsAfterSettings.headers.etag).not.toBe(workerAssignmentsEtag1);
            expect(workerAssignmentsAfterSettings.json()).toMatchObject({
                settings: { maxActiveRunsPerMachine: 6 },
            });

            const putHostedEscrow = await app.inject({
                method: "PUT",
                url: "/v3/automations/settings/hosted-escrow",
                headers: headersA,
                payload: { enabled: true },
            });
            expect(putHostedEscrow.statusCode, putHostedEscrow.body).toBe(200);
            const hostedEscrowAfterMut = await app.inject({
                method: "GET",
                url: "/v3/automations/settings/hosted-escrow",
                headers: { ...headersA, "if-none-match": initialEtags.get("/v3/automations/settings/hosted-escrow")! },
            });
            expect(hostedEscrowAfterMut.statusCode).toBe(200);
            expect(hostedEscrowAfterMut.headers.etag).not.toBe(initialEtags.get("/v3/automations/settings/hosted-escrow"));
            expect(hostedEscrowAfterMut.json()).toMatchObject({ enabled: true });

            const postMcpCatalog = await app.inject({
                method: "POST",
                url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1,
                headers: headersA,
                payload: {
                    expectedRevision: "absent",
                    sourceSettingsVersion: 1,
                    content: { t: "plain", v: { v: 1, servers: [], bindings: [] } },
                },
            });
            expect(postMcpCatalog.statusCode, postMcpCatalog.body).toBe(200);
            const mcpAfterMut = await app.inject({
                method: "GET",
                url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1,
                headers: { ...headersA, "if-none-match": initialEtags.get(MCP_SERVER_CATALOG_ROWS_ROUTE_V1)! },
            });
            expect(mcpAfterMut.statusCode).toBe(200);
            expect(mcpAfterMut.headers.etag).not.toBe(initialEtags.get(MCP_SERVER_CATALOG_ROWS_ROUTE_V1));
            const mcpSettled304 = await app.inject({
                method: "GET",
                url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1,
                headers: { ...headersA, "if-none-match": String(mcpAfterMut.headers.etag) },
            });
            expect(mcpSettled304.statusCode).toBe(304);
            expect(mcpSettled304.rawPayload.byteLength).toBe(0);

            // ------------------------------------------------------------------
            // Part 5: Auth re-evaluation BEFORE 304 across all 10 live GET routes
            // (+ trigger-recipient-context). Refresh live currently-matching ETags,
            // prove each hits 304 before revocation, then prove 401 (NEVER 304,
            // NO ETag) on missing auth, invalid bearer, revoked AccountSignIn, and
            // suspended Account.
            // ------------------------------------------------------------------
            type RouteCheck = Readonly<{
                url: string;
                buildHeaders: () => Record<string, string>;
            }>;

            const accountARoutes: readonly RouteCheck[] = [
                { url: "/v3/automations", buildHeaders: () => headersA },
                { url: detailUrlA, buildHeaders: () => headersA },
                { url: "/v3/automations/runs", buildHeaders: () => headersA },
                { url: runsByAutoUrlA, buildHeaders: () => headersA },
                { url: runDetailUrlA, buildHeaders: () => headersA },
                { url: "/v3/automations/settings", buildHeaders: () => headersA },
                { url: "/v3/automations/settings/hosted-escrow", buildHeaders: () => headersA },
                { url: workerAssignmentsUrlA, buildHeaders: () => workerHeadersA(workerAssignmentsPath) },
                { url: workerLifecycleUrlA, buildHeaders: () => workerHeadersA(workerLifecyclePath) },
                { url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1, buildHeaders: () => headersA },
            ];

            const liveAccountAEtags: Array<Readonly<{ check: RouteCheck; etag: string }>> = [];
            for (const check of accountARoutes) {
                const fresh = await app.inject({ method: "GET", url: check.url, headers: check.buildHeaders() });
                expect(fresh.statusCode, `${check.url} live fetch A`).toBe(200);
                const etag = String(fresh.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                const verify304 = await app.inject({
                    method: "GET",
                    url: check.url,
                    headers: { ...check.buildHeaders(), "if-none-match": etag },
                });
                expect(verify304.statusCode, `${check.url} must hit 304 before revocation`).toBe(304);
                liveAccountAEtags.push({ check, etag });
            }

            const accountBRoutes: readonly RouteCheck[] = [
                { url: "/v3/automations", buildHeaders: () => headersB },
                { url: `/v3/automations/${automationB.id}`, buildHeaders: () => headersB },
                { url: "/v3/automations/runs", buildHeaders: () => headersB },
                { url: `/v3/automations/${automationB.id}/runs`, buildHeaders: () => headersB },
                { url: `/v3/automations/${automationB.id}/runs/${runB.id}`, buildHeaders: () => headersB },
                { url: "/v3/automations/settings", buildHeaders: () => headersB },
                { url: "/v3/automations/settings/hosted-escrow", buildHeaders: () => headersB },
                { url: workerAssignmentsUrlB, buildHeaders: () => workerHeadersB(workerAssignmentsPath) },
                { url: workerLifecycleUrlB, buildHeaders: () => workerHeadersB(workerLifecyclePath) },
                { url: MCP_SERVER_CATALOG_ROWS_ROUTE_V1, buildHeaders: () => headersB },
            ];

            const liveAccountBEtags: Array<Readonly<{ check: RouteCheck; etag: string }>> = [];
            for (const check of accountBRoutes) {
                const fresh = await app.inject({ method: "GET", url: check.url, headers: check.buildHeaders() });
                expect(fresh.statusCode, `${check.url} live fetch B`).toBe(200);
                const etag = String(fresh.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                const verify304 = await app.inject({
                    method: "GET",
                    url: check.url,
                    headers: { ...check.buildHeaders(), "if-none-match": etag },
                });
                expect(verify304.statusCode, `${check.url} must hit 304 before suspension`).toBe(304);
                liveAccountBEtags.push({ check, etag });
            }

            // Missing auth & invalid bearer -> 401 (never 304, no ETag).
            for (const { check, etag } of liveAccountAEtags) {
                const missing = await app.inject({
                    method: "GET",
                    url: check.url,
                    headers: { "if-none-match": etag },
                });
                expect(missing.statusCode, `${check.url} missing auth`).toBe(401);
                expect(missing.headers.etag).toBeUndefined();

                const invalid = await app.inject({
                    method: "GET",
                    url: check.url,
                    headers: { authorization: "Bearer invalid-token", "if-none-match": etag },
                });
                expect(invalid.statusCode, `${check.url} invalid bearer`).toBe(401);
                expect(invalid.headers.etag).toBeUndefined();
            }

            // Revoke Account A's real AccountSignIn via revokeAccountSignInInTx -> 401 (never 304, no ETag).
            const signInsA = await db.accountSignIn.findMany({ where: { accountId: accountA.id }, select: { id: true } });
            expect(signInsA.length).toBeGreaterThan(0);
            for (const signIn of signInsA) {
                expect(await inTx((tx) => revokeAccountSignInInTx(tx, accountA.id, signIn.id))).toBe(true);
            }
            for (const { check, etag } of liveAccountAEtags) {
                const revokedRes = await app.inject({
                    method: "GET",
                    url: check.url,
                    headers: { ...check.buildHeaders(), "if-none-match": etag },
                });
                expect(revokedRes.statusCode, `${check.url} revoked sign-in must return 401 before 304`).toBe(401);
                expect(revokedRes.headers.etag).toBeUndefined();
            }

            // Trigger-recipient-context also fails closed with 401 on revoked sign-in and emits no ETag.
            const triggerCtxRevoked = await app.inject({
                method: "GET",
                url: `/v3/automations/${automationA.id}/trigger-recipient-context?triggerId=trig-1&triggerRevision=1`,
                headers: { ...headersA, "if-none-match": "\"deadbeef\"" },
            });
            expect(triggerCtxRevoked.statusCode).toBe(401);
            expect(triggerCtxRevoked.headers.etag).toBeUndefined();

            // Suspend Account B (`status: "suspended"`) -> 401 (never 304, no ETag).
            await db.account.update({ where: { id: accountB.id }, data: { status: "suspended" } });
            for (const { check, etag } of liveAccountBEtags) {
                const suspendedRes = await app.inject({
                    method: "GET",
                    url: check.url,
                    headers: { ...check.buildHeaders(), "if-none-match": etag },
                });
                expect(suspendedRes.statusCode, `${check.url} suspended account must return 401 before 304`).toBe(401);
                expect(suspendedRes.headers.etag).toBeUndefined();
            }

            console.info(
                `AUTOMATIONS_MCP_ETAG_V2_BYTES ${byteReport.map((r) => `${r.label}:${r.bytes200}->${r.bytes304}`).join(" ")}`,
            );
        }, { authentication: "real" });
    }, 120_000);
});

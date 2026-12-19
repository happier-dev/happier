import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    createSessionSubagentCustodyKeyV1,
    createSessionSubagentCustodyPlainContentFingerprintV1,
    type SessionSubagentCustodyScopeV1,
} from "@happier-dev/protocol";
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import {
    SESSION_SYSTEM_RECORDS_PLUGIN_ID_HEADER,
    SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER,
    SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
} from "@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes";

import type { Fastify } from "@/app/api/types";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { auth } from "@/app/auth/auth";
import {
    initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests,
} from "@/app/session/systemRecords/sessionSystemRecordProtocolContract";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerSessionSubagentCustodyRoutes } from "./registerSessionSubagentCustodyRoutes";
import { registerSessionSystemRecordRoutes } from "./registerSessionSystemRecordRoutes";
import { registerSessionTurnMutationRoute } from "./registerSessionTurnMutationRoute";

const STRONG_SHA256_ETAG_RE = /^"[0-9a-f]{64}"$/;

function parseVaryTokens(value: string | string[] | undefined): string[] {
    if (!value) return [];
    const list = Array.isArray(value) ? value : [value];
    return list
        .flatMap((entry) => entry.split(","))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean);
}

const routeEnv: NodeJS.ProcessEnv = {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
};

describe("Session subresources ETag / 304 (real SQLite + real auth)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-subresources-etag-v2-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            env: routeEnv,
        });
        await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
    }, 600_000);

    afterEach(async () => {
        harness.resetEnv(routeEnv);
        await harness.resetDbTables([
            () => db.sessionSubagentCustodyReceipt.deleteMany(),
            () => db.sessionSubagentCustodyRetiredSource.deleteMany(),
            () => db.sessionSubagentCustody.deleteMany(),
            () => db.sessionSystemRecord.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        await harness?.close();
    });

    const registerAllRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = (app) => {
        registerSessionTurnMutationRoute(app as unknown as Fastify);
        registerSessionSystemRecordRoutes(app as unknown as Fastify);
        registerSessionSubagentCustodyRoutes(app as unknown as Fastify);
    };

    function buildCustodyUrl(sessionId: string, scope: SessionSubagentCustodyScopeV1): { url: string; custodyKey: string } {
        const custodyKey = createSessionSubagentCustodyKeyV1({ ...scope, sessionId });
        const query = new URLSearchParams({
            pluginId: scope.pluginId,
            contributionId: scope.contributionId,
            sourceCustody: JSON.stringify(scope.sourceCustody),
            custodyKey,
        });
        return { url: `/v2/sessions/${sessionId}/subagents/custody?${query.toString()}`, custodyKey };
    }

    it("enforces 200/304 byte savings, legacy unconditional reads, scope/principal/header isolation, real DB mutation invalidation, and auth revocation across all 8 session subresource GET routes", async () => {
        const accountA = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "Session ETag Account A" },
            select: { id: true },
        });
        const accountB = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "Session ETag Account B" },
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

        const sessionA = await db.session.create({
            data: {
                tag: `etag-a1-${randomUUID()}`,
                accountId: accountA.id,
                encryptionMode: "plain",
                active: true,
                metadata: JSON.stringify({ path: "/workspace", host: "box-a" }),
                metadataVersion: 1,
            },
            select: { id: true },
        });
        const sessionA2 = await db.session.create({
            data: {
                tag: `etag-a2-${randomUUID()}`,
                accountId: accountA.id,
                encryptionMode: "plain",
                active: true,
                metadata: JSON.stringify({ path: "/workspace-2", host: "box-a" }),
                metadataVersion: 1,
            },
            select: { id: true },
        });
        const sessionB = await db.session.create({
            data: {
                tag: `etag-b1-${randomUUID()}`,
                accountId: accountB.id,
                encryptionMode: "plain",
                active: true,
                metadata: JSON.stringify({ path: "/workspace-b", host: "box-b" }),
                metadataVersion: 1,
            },
            select: { id: true },
        });

        // Grant Account B read-only collaborator access to sessionA so we also prove
        // cross-account isolation on the EXACT SAME session URL and grant revocation.
        await db.sessionGrant.create({
            data: {
                principalKind: "account",
                sessionId: sessionA.id,
                createdByAccountId: accountA.id,
                accountId: accountB.id,
                accessLevel: "view",
            },
        });

        const custodyScope: SessionSubagentCustodyScopeV1 = {
            pluginId: "acme.agent",
            contributionId: "assistant",
            sourceCustody: { kind: "managed", immutableGenerationId: "generation-etag-v2", installSource: "npm" },
        };
        const custodyA = buildCustodyUrl(sessionA.id, custodyScope);
        const custodyA2 = buildCustodyUrl(sessionA2.id, custodyScope);
        const custodyB = buildCustodyUrl(sessionB.id, custodyScope);

        const byteReport: Array<{ label: string; bytes200: number; bytes304: number }> = [];

        await withAuthenticatedTestApp(registerAllRoutes, async (app) => {
            async function verifySessionRouteContract(params: Readonly<{
                label: string;
                urlA: string;
                urlA2: string;
                urlB: string;
                requiredVaryHeaders?: readonly string[];
                checkSharedSessionB?: boolean;
                extraHeaders?: Readonly<Record<string, string>>;
                mutate?: () => Promise<void>;
                assertMutatedBody?: (body: unknown) => void;
            }>): Promise<string> {
                const reqHeadersA = { ...headersA, ...(params.extraHeaders ?? {}) };
                const reqTerminalHeadersA = { ...terminalHeadersA, ...(params.extraHeaders ?? {}) };
                const reqHeadersB = { ...headersB, ...(params.extraHeaders ?? {}) };
                const expectedVary = ["authorization", ...(params.requiredVaryHeaders ?? []).map((h) => h.toLowerCase())];

                // 1. Unconditional legacy/released client GET -> 200 + strong SHA-256 ETag + full JSON payload.
                const first = await app.inject({ method: "GET", url: params.urlA, headers: reqHeadersA });
                expect(first.statusCode, `${params.label}: ${first.body}`).toBe(200);
                const etagA = String(first.headers.etag ?? "");
                expect(etagA, `${params.label} missing strong SHA-256 ETag`).toMatch(STRONG_SHA256_ETAG_RE);
                expect(first.headers["cache-control"]).toBe("private, no-cache");
                const varyTokens = parseVaryTokens(first.headers.vary);
                for (const token of expectedVary) {
                    expect(varyTokens, `${params.label} Vary missing ${token}`).toContain(token);
                }
                const bytes200 = first.rawPayload.byteLength;
                expect(bytes200).toBeGreaterThan(0);

                // Repeat unconditional GET (legacy client without If-None-Match) still returns full 200 payload.
                const legacyRepeat = await app.inject({ method: "GET", url: params.urlA, headers: reqHeadersA });
                expect(legacyRepeat.statusCode).toBe(200);
                expect(legacyRepeat.rawPayload.byteLength).toBe(bytes200);
                expect(legacyRepeat.headers.etag).toBe(etagA);

                // 2. Conditional GET with matching If-None-Match -> 304 Not Modified with 0 payload bytes.
                const hit304 = await app.inject({
                    method: "GET",
                    url: params.urlA,
                    headers: { ...reqHeadersA, "if-none-match": etagA },
                });
                expect(hit304.statusCode, `${params.label} conditional repeat`).toBe(304);
                expect(hit304.rawPayload.byteLength).toBe(0);
                expect(hit304.headers.etag).toBe(etagA);
                expect(hit304.headers["cache-control"]).toBe("private, no-cache");
                const hitVaryTokens = parseVaryTokens(hit304.headers.vary);
                for (const token of expectedVary) {
                    expect(hitVaryTokens).toContain(token);
                }

                byteReport.push({ label: params.label, bytes200, bytes304: hit304.rawPayload.byteLength });

                // 3. Cross-session isolation (same Account A on sessionA2 presenting sessionA's ETag): NEVER 304.
                const crossSession = await app.inject({
                    method: "GET",
                    url: params.urlA2,
                    headers: { ...reqHeadersA, "if-none-match": etagA },
                });
                expect(crossSession.statusCode, `${params.label} cross-session must not 304`).toBe(200);
                expect(String(crossSession.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
                expect(crossSession.headers.etag).not.toBe(etagA);

                // 4. Cross-account isolation (Account B on sessionB presenting Account A's ETag): NEVER 304.
                const crossAccount = await app.inject({
                    method: "GET",
                    url: params.urlB,
                    headers: { ...reqHeadersB, "if-none-match": etagA },
                });
                expect(crossAccount.statusCode, `${params.label} cross-account must not 304`).toBe(200);
                expect(String(crossAccount.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
                expect(crossAccount.headers.etag).not.toBe(etagA);

                // 5. Same-URL cross-account isolation (collaborator Account B reading sessionA with Account A's ETag): NEVER 304.
                if (params.checkSharedSessionB) {
                    const sharedB = await app.inject({
                        method: "GET",
                        url: params.urlA,
                        headers: { ...reqHeadersB, "if-none-match": etagA },
                    });
                    expect(sharedB.statusCode, `${params.label} collaborator on same session must not 304`).toBe(200);
                    expect(sharedB.body).toBe(first.body);
                    expect(String(sharedB.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
                    expect(sharedB.headers.etag).not.toBe(etagA);
                }

                // 6. Same-Account distinct principal isolation (terminal vs account token on same sessionA URL): NEVER 304.
                const terminalScope = await app.inject({
                    method: "GET",
                    url: params.urlA,
                    headers: { ...reqTerminalHeadersA, "if-none-match": etagA },
                });
                expect(terminalScope.statusCode, `${params.label} terminal principal must not 304`).toBe(200);
                expect(terminalScope.body).toBe(first.body);
                expect(String(terminalScope.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
                expect(terminalScope.headers.etag).not.toBe(etagA);

                // 7. Real DB mutation invalidation -> stale ETag returns fresh 200 + new ETag, then settles to 0-byte 304.
                if (params.mutate) {
                    await params.mutate();
                    const afterMutation = await app.inject({
                        method: "GET",
                        url: params.urlA,
                        headers: { ...reqHeadersA, "if-none-match": etagA },
                    });
                    expect(afterMutation.statusCode, `${params.label} after mutation: ${afterMutation.body}`).toBe(200);
                    const nextEtag = String(afterMutation.headers.etag ?? "");
                    expect(nextEtag).toMatch(STRONG_SHA256_ETAG_RE);
                    expect(nextEtag).not.toBe(etagA);
                    expect(afterMutation.rawPayload.byteLength).toBeGreaterThan(0);
                    params.assertMutatedBody?.(afterMutation.json());

                    const settled304 = await app.inject({
                        method: "GET",
                        url: params.urlA,
                        headers: { ...reqHeadersA, "if-none-match": nextEtag },
                    });
                    expect(settled304.statusCode).toBe(304);
                    expect(settled304.rawPayload.byteLength).toBe(0);
                    expect(settled304.headers.etag).toBe(nextEtag);
                    return nextEtag;
                }

                return etagA;
            }

            // (1) GET /v1/sessions/:sessionId/turns (+ protocol header Vary isolation)
            const turnsUrlA = `/v1/sessions/${sessionA.id}/turns`;
            const turnsUrlA2 = `/v1/sessions/${sessionA2.id}/turns`;
            const turnsUrlB = `/v1/sessions/${sessionB.id}/turns`;
            const now = Date.now();
            const etagTurnsNoHeader = await verifySessionRouteContract({
                label: "GET /v1/sessions/:id/turns",
                urlA: turnsUrlA,
                urlA2: turnsUrlA2,
                urlB: turnsUrlB,
                requiredVaryHeaders: [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER],
                checkSharedSessionB: true,
                mutate: async () => {
                    await db.sessionTurn.create({
                        data: {
                            sessionId: sessionA.id,
                            turnId: "turn-etag-1",
                            status: "completed",
                            startedAt: BigInt(now - 2000),
                            updatedAt: BigInt(now - 1000),
                            terminalAt: BigInt(now - 1000),
                            transcriptAnchorProjectionVersion: 1,
                            transcriptAnchorMinSeq: 1,
                            transcriptAnchorMaxSeq: 2,
                            transcriptAnchorsJson: JSON.stringify({
                                startSeqInclusive: 1,
                                endSeqInclusive: 2,
                                startUserMessageSeq: 1,
                                userMessageSeqs: [1],
                            }),
                        },
                    });
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    turns: [expect.objectContaining({ turnId: "turn-etag-1", status: "completed" })],
                }),
            });

            // Protocol header isolation on /turns: distinct x-happier-account-stored-content-protocol never cross-304s.
            const turnsWithProtocol = await app.inject({
                method: "GET",
                url: turnsUrlA,
                headers: {
                    ...headersA,
                    [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                    "if-none-match": etagTurnsNoHeader,
                },
            });
            expect(turnsWithProtocol.statusCode).toBe(200);
            expect(String(turnsWithProtocol.headers.etag ?? "")).toMatch(STRONG_SHA256_ETAG_RE);
            expect(turnsWithProtocol.headers.etag).not.toBe(etagTurnsNoHeader);

            // (2) GET /v2/sessions/:sessionId/permission-mediation-records
            const mediationListUrlA = `/v2/sessions/${sessionA.id}/permission-mediation-records`;
            const mediationListUrlA2 = `/v2/sessions/${sessionA2.id}/permission-mediation-records`;
            const mediationListUrlB = `/v2/sessions/${sessionB.id}/permission-mediation-records`;
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/permission-mediation-records",
                urlA: mediationListUrlA,
                urlA2: mediationListUrlA2,
                urlB: mediationListUrlB,
                mutate: async () => {
                    const put = await app.inject({
                        method: "PUT",
                        url: `/v2/sessions/${sessionA.id}/permission-mediation-records/turn-med-1/req-med-1`,
                        headers: headersA,
                        payload: {
                            kind: "remote_settlement.v1",
                            content: { t: "plain", v: { state: "settled-list" } },
                            expectedRevision: null,
                        },
                    });
                    expect(put.statusCode, put.body).toBe(200);
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    records: [expect.objectContaining({ kind: "remote_settlement.v1" })],
                }),
            });

            // (3) GET /v2/sessions/:sessionId/permission-mediation-records/:turnId/:requestId
            const mediationReadUrlA = `/v2/sessions/${sessionA.id}/permission-mediation-records/turn-med-2/req-med-2`;
            const mediationReadUrlA2 = `/v2/sessions/${sessionA2.id}/permission-mediation-records/turn-med-2/req-med-2`;
            const mediationReadUrlB = `/v2/sessions/${sessionB.id}/permission-mediation-records/turn-med-2/req-med-2`;
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/permission-mediation-records/:turnId/:requestId",
                urlA: mediationReadUrlA,
                urlA2: mediationReadUrlA2,
                urlB: mediationReadUrlB,
                mutate: async () => {
                    const put = await app.inject({
                        method: "PUT",
                        url: mediationReadUrlA,
                        headers: headersA,
                        payload: {
                            kind: "remote_settlement.v1",
                            content: { t: "plain", v: { state: "settled-single" } },
                            expectedRevision: null,
                        },
                    });
                    expect(put.statusCode, put.body).toBe(200);
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    record: expect.objectContaining({ kind: "remote_settlement.v1" }),
                }),
            });

            // (4) GET /v2/sessions/:sessionId/system-records/latest (starts empty across A/A2/B/sharedA/terminalA)
            const sysLatestUrlA = `/v2/sessions/${sessionA.id}/system-records/latest?namespace=memory&kind=synopsis.v1`;
            const sysLatestUrlA2 = `/v2/sessions/${sessionA2.id}/system-records/latest?namespace=memory&kind=synopsis.v1`;
            const sysLatestUrlB = `/v2/sessions/${sessionB.id}/system-records/latest?namespace=memory&kind=synopsis.v1`;
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/system-records/latest",
                urlA: sysLatestUrlA,
                urlA2: sysLatestUrlA2,
                urlB: sysLatestUrlB,
                checkSharedSessionB: true,
                mutate: async () => {
                    const put = await app.inject({
                        method: "PUT",
                        url: `/v2/sessions/${sessionA.id}/system-records`,
                        headers: headersA,
                        payload: {
                            namespace: "memory",
                            kind: "synopsis.v1",
                            localId: "synopsis-1",
                            content: { t: "plain", v: { v: 1, seqTo: 1, updatedAtMs: 1, synopsis: "synopsis one" } },
                        },
                    });
                    expect(put.statusCode, put.body).toBe(200);
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    record: expect.objectContaining({ localId: "synopsis-1" }),
                }),
            });

            // (5) GET /v2/sessions/:sessionId/system-records/record (starts absent for localId=synopsis-2)
            const sysRecordUrlA = `/v2/sessions/${sessionA.id}/system-records/record?namespace=memory&localId=synopsis-2`;
            const sysRecordUrlA2 = `/v2/sessions/${sessionA2.id}/system-records/record?namespace=memory&localId=synopsis-2`;
            const sysRecordUrlB = `/v2/sessions/${sessionB.id}/system-records/record?namespace=memory&localId=synopsis-2`;
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/system-records/record",
                urlA: sysRecordUrlA,
                urlA2: sysRecordUrlA2,
                urlB: sysRecordUrlB,
                requiredVaryHeaders: [
                    SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER,
                    SESSION_SYSTEM_RECORDS_PLUGIN_ID_HEADER,
                ],
                checkSharedSessionB: true,
                mutate: async () => {
                    const put = await app.inject({
                        method: "PUT",
                        url: `/v2/sessions/${sessionA.id}/system-records`,
                        headers: headersA,
                        payload: {
                            namespace: "memory",
                            kind: "synopsis.v1",
                            localId: "synopsis-2",
                            content: { t: "plain", v: { v: 1, seqTo: 2, updatedAtMs: 2, synopsis: "synopsis two" } },
                        },
                    });
                    expect(put.statusCode, put.body).toBe(200);
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    record: expect.objectContaining({ localId: "synopsis-2" }),
                }),
            });

            // (6) GET /v2/sessions/:sessionId/system-records (+ V1 protocol & plugin-id header Vary isolation)
            const sysListUrlA = `/v2/sessions/${sessionA.id}/system-records?namespace=memory&kind=synopsis.v1`;
            const sysListUrlA2 = `/v2/sessions/${sessionA2.id}/system-records?namespace=memory&kind=synopsis.v1`;
            const sysListUrlB = `/v2/sessions/${sessionB.id}/system-records?namespace=memory&kind=synopsis.v1`;
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/system-records",
                urlA: sysListUrlA,
                urlA2: sysListUrlA2,
                urlB: sysListUrlB,
                requiredVaryHeaders: [
                    SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER,
                    SESSION_SYSTEM_RECORDS_PLUGIN_ID_HEADER,
                ],
                mutate: async () => {
                    const put = await app.inject({
                        method: "PUT",
                        url: `/v2/sessions/${sessionA.id}/system-records`,
                        headers: headersA,
                        payload: {
                            namespace: "memory",
                            kind: "synopsis.v1",
                            localId: "synopsis-3",
                            content: { t: "plain", v: { v: 1, seqTo: 3, updatedAtMs: 3, synopsis: "synopsis three" } },
                        },
                    });
                    expect(put.statusCode, put.body).toBe(200);
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    records: expect.arrayContaining([expect.objectContaining({ localId: "synopsis-3" })]),
                }),
            });

            // V1 plugin header isolation on /system-records: distinct x-happier-plugin-id returning identical empty page never cross-304s.
            const pluginListUrl = `/v2/sessions/${sessionA.id}/system-records?owner=plugin&namespace=notes&kind=note.v1`;
            const pluginNotesRes = await app.inject({
                method: "GET",
                url: pluginListUrl,
                headers: {
                    ...headersA,
                    [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
                    [SESSION_SYSTEM_RECORDS_PLUGIN_ID_HEADER]: "acme.notes",
                },
            });
            expect(pluginNotesRes.statusCode, pluginNotesRes.body).toBe(200);
            const pluginNotesEtag = String(pluginNotesRes.headers.etag ?? "");
            expect(pluginNotesEtag).toMatch(STRONG_SHA256_ETAG_RE);

            const pluginOtherRes = await app.inject({
                method: "GET",
                url: pluginListUrl,
                headers: {
                    ...headersA,
                    [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
                    [SESSION_SYSTEM_RECORDS_PLUGIN_ID_HEADER]: "acme.other",
                    "if-none-match": pluginNotesEtag,
                },
            });
            expect(pluginOtherRes.statusCode, pluginOtherRes.body).toBe(200);
            expect(pluginOtherRes.body).toBe(pluginNotesRes.body);
            expect(pluginOtherRes.headers.etag).not.toBe(pluginNotesEtag);

            // (7) GET /v2/sessions/:sessionId/subagents/custody/capability
            const custodyCapUrlA = `/v2/sessions/${sessionA.id}/subagents/custody/capability`;
            const custodyCapUrlA2 = `/v2/sessions/${sessionA2.id}/subagents/custody/capability`;
            const custodyCapUrlB = `/v2/sessions/${sessionB.id}/subagents/custody/capability`;
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/subagents/custody/capability",
                urlA: custodyCapUrlA,
                urlA2: custodyCapUrlA2,
                urlB: custodyCapUrlB,
                checkSharedSessionB: true,
            });

            // Prove collaborator scope revocation BEFORE 304: Account B obtains a live matching ETag on sessionA,
            // then its SessionGrant is removed -> conditional GET returns 404 (NEVER 304, NO ETag).
            const sharedCapBeforeRevoke = await app.inject({ method: "GET", url: custodyCapUrlA, headers: headersB });
            expect(sharedCapBeforeRevoke.statusCode).toBe(200);
            const sharedCapEtagB = String(sharedCapBeforeRevoke.headers.etag ?? "");
            expect(sharedCapEtagB).toMatch(STRONG_SHA256_ETAG_RE);

            const sharedTurnsBeforeRevoke = await app.inject({ method: "GET", url: turnsUrlA, headers: headersB });
            expect(sharedTurnsBeforeRevoke.statusCode).toBe(200);
            const sharedTurnsEtagB = String(sharedTurnsBeforeRevoke.headers.etag ?? "");
            expect(sharedTurnsEtagB).toMatch(STRONG_SHA256_ETAG_RE);

            await db.sessionGrant.deleteMany({ where: { sessionId: sessionA.id, accountId: accountB.id } });

            const revokedSharedCap = await app.inject({
                method: "GET",
                url: custodyCapUrlA,
                headers: { ...headersB, "if-none-match": sharedCapEtagB },
            });
            expect(revokedSharedCap.statusCode).toBe(404);
            expect(revokedSharedCap.headers.etag).toBeUndefined();

            const revokedSharedTurns = await app.inject({
                method: "GET",
                url: turnsUrlA,
                headers: { ...headersB, "if-none-match": sharedTurnsEtagB },
            });
            expect(revokedSharedTurns.statusCode).toBe(404);
            expect(revokedSharedTurns.headers.etag).toBeUndefined();

            // (8) GET /v2/sessions/:sessionId/subagents/custody
            await verifySessionRouteContract({
                label: "GET /v2/sessions/:id/subagents/custody",
                urlA: custodyA.url,
                urlA2: custodyA2.url,
                urlB: custodyB.url,
                mutate: async () => {
                    const content = { t: "plain" as const, v: { step: 1, note: "custody-v1" } };
                    const post = await app.inject({
                        method: "POST",
                        url: `/v2/sessions/${sessionA.id}/subagents/custody/mutations`,
                        headers: headersA,
                        payload: {
                            operationId: `op-${randomUUID()}`,
                            scope: custodyScope,
                            custodyKey: custodyA.custodyKey,
                            subagentId: "subagent-etag-1",
                            groupId: null,
                            expectedRevision: null,
                            status: "running",
                            contentFingerprint: createSessionSubagentCustodyPlainContentFingerprintV1(content.v),
                            content,
                        },
                    });
                    expect(post.statusCode, post.body).toBe(200);
                },
                assertMutatedBody: (body) => expect(body).toMatchObject({
                    records: [expect.objectContaining({ subagentId: "subagent-etag-1", status: "running" })],
                }),
            });

            // ------------------------------------------------------------------
            // Refresh live currently-matching ETags across ALL 8 GET routes on
            // sessionA (Account A) and sessionB (Account B), verify each hits 304
            // before revocation, then prove auth re-evaluation BEFORE 304.
            // ------------------------------------------------------------------
            const allRouteUrlsA = [
                turnsUrlA,
                mediationListUrlA,
                mediationReadUrlA,
                sysListUrlA,
                sysRecordUrlA,
                sysLatestUrlA,
                custodyCapUrlA,
                custodyA.url,
            ] as const;

            const allRouteUrlsB = [
                turnsUrlB,
                mediationListUrlB,
                mediationReadUrlB,
                sysListUrlB,
                sysRecordUrlB,
                sysLatestUrlB,
                custodyCapUrlB,
                custodyB.url,
            ] as const;

            const liveEtagsA: Array<readonly [string, string]> = [];
            for (const url of allRouteUrlsA) {
                const fresh = await app.inject({ method: "GET", url, headers: headersA });
                expect(fresh.statusCode, `${url} live fetch A`).toBe(200);
                const etag = String(fresh.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                const verifyHit = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": etag },
                });
                expect(verifyHit.statusCode, `${url} must hit 304 before revocation`).toBe(304);
                liveEtagsA.push([url, etag]);
            }

            const liveEtagsB: Array<readonly [string, string]> = [];
            for (const url of allRouteUrlsB) {
                const fresh = await app.inject({ method: "GET", url, headers: headersB });
                expect(fresh.statusCode, `${url} live fetch B`).toBe(200);
                const etag = String(fresh.headers.etag ?? "");
                expect(etag).toMatch(STRONG_SHA256_ETAG_RE);
                const verifyHit = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersB, "if-none-match": etag },
                });
                expect(verifyHit.statusCode, `${url} must hit 304 before suspension`).toBe(304);
                liveEtagsB.push([url, etag]);
            }

            // Missing and malformed bearers with live matching ETags -> 401, no ETag.
            for (const [url, etag] of liveEtagsA) {
                const missing = await app.inject({
                    method: "GET",
                    url,
                    headers: { "if-none-match": etag },
                });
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

            // Revoke Account A's real AccountSignIn in SQLite -> 401 (NEVER 304, NO ETag) across all 8 routes.
            const signInsA = await db.accountSignIn.findMany({
                where: { accountId: accountA.id },
                select: { id: true },
            });
            expect(signInsA.length).toBeGreaterThan(0);
            for (const signIn of signInsA) {
                const revoked = await inTx((tx) => revokeAccountSignInInTx(tx, accountA.id, signIn.id));
                expect(revoked).toBe(true);
            }

            for (const [url, etag] of liveEtagsA) {
                const revokedRes = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersA, "if-none-match": etag },
                });
                expect(revokedRes.statusCode, `${url} revoked sign-in must return 401 before 304`).toBe(401);
                expect(revokedRes.headers.etag).toBeUndefined();
            }

            // Suspend Account B in SQLite -> 401 (NEVER 304, NO ETag) across all 8 routes.
            await db.account.update({ where: { id: accountB.id }, data: { status: "suspended" } });
            for (const [url, etag] of liveEtagsB) {
                const suspendedRes = await app.inject({
                    method: "GET",
                    url,
                    headers: { ...headersB, "if-none-match": etag },
                });
                expect(suspendedRes.statusCode, `${url} suspended account must return 401 before 304`).toBe(401);
                expect(suspendedRes.headers.etag).toBeUndefined();
            }

            console.info(
                `SESSION_SUBRESOURCES_ETAG_V2_BYTES ${byteReport.map((r) => `${r.label}:${r.bytes200}->${r.bytes304}`).join(" ")}`,
            );
        }, { authentication: "real" });
    }, 120_000);
});

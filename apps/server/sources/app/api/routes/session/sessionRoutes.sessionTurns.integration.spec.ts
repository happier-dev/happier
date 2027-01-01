import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { UpdateBodySchema } from "@happier-dev/protocol";
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilityHttpHeadersV1 } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { SessionTurnsProjectionV1Schema } from "@happier-dev/protocol/sessions/turns/sessionTurnV1";
import type { SessionTurnMutationV1 } from "@happier-dev/protocol/sessions/turns/sessionTurnMutationV1";
import { eventRouter } from "@/app/events/eventRouter";
import { publishSessionAfterCommit } from "@/app/session/publishSessionAfterCommit";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { applySessionTurnMutation } from "@/app/session/sessionWriteService";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { sessionRoutes } from "./sessionRoutes";

const authentication = createPresentUserSessionAccessAuthentication();

describe("sessionRoutes session turns (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-turns-", initAuth: false });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionTurnMutationReceipt.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.sessionGrant.deleteMany({ where: { principalKind: 'account' } }),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each(["running", "unrelated", "continuing", "continuing through a second wait"] as const)(
        "withdraws the exact waiting question with %s work",
        async scenario => {
            const account = await db.account.create({ data: { publicKey: "pk-turn-withdraw", encryptionMode: "plain" } });
            const session = await db.session.create({
                data: { tag: "turn-withdraw", accountId: account.id, encryptionMode: "plain",
                    metadata: JSON.stringify({ t: "plain", v: {} }) },
            });
            await withAuthenticatedTestApp(app => sessionRoutes(app), async app => {
                let observedAt = 100;
                const mutate = async (data: { turnId: string; action: "begin" | "wait" | "cancel";
                    reason?: string; transcriptAnchors?: { continuesTurnId: string } }) => {
                    const response = await app.inject({
                        method: "POST", url: `/v1/sessions/${session.id}/turns/mutations`,
                        headers: { "x-test-user-id": account.id },
                        payload: { v: 1, sessionId: session.id, mutationId: String(++observedAt), observedAt, ...data },
                    });
                    expect(response.statusCode).toBe(200);
                };
                await mutate({ turnId: "waiting", action: "begin" });
                if (scenario !== "running") {
                    await mutate({ turnId: "waiting", action: "wait" });
                    const chained = scenario === "continuing through a second wait";
                    if (chained) {
                        await mutate({ turnId: "second", action: "begin", transcriptAnchors: { continuesTurnId: "waiting" } });
                        await mutate({ turnId: "second", action: "wait" });
                    }
                    await mutate({ turnId: "current", action: "begin",
                        ...(scenario === "unrelated" ? {} : { transcriptAnchors: { continuesTurnId: chained ? "second" : "waiting" } }),
                    });
                }
                await mutate({ turnId: "waiting", action: "cancel", reason: "question_withdrawn" });
                expect(await db.sessionTurn.findUniqueOrThrow({ where: {
                    sessionId_turnId: { sessionId: session.id, turnId: "waiting" },
                } })).toMatchObject({ status: scenario === "running" ? "in_progress" : scenario === "unrelated" ? "cancelled" : "waiting" });
                if (scenario !== "running") {
                    expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
                        .toMatchObject({ latestTurnId: "current", latestTurnStatus: "in_progress" });
                }
            });
        },
    );

    it.each(["Stop first", "same time", "refusal first"] as const)(
        "keeps the stopped refusal off the Session when the writes arrive %s",
        async (order) => {
            const account = await db.account.create({ data: { publicKey: "pk-turn-refusal-stop", encryptionMode: "plain" } });
            const session = await db.session.create({
                data: {
                    tag: "turn-refusal-stop",
                    accountId: account.id,
                    encryptionMode: "plain",
                    metadata: JSON.stringify({ t: "plain", v: {} }),
                },
            });
            await withAuthenticatedTestApp(
                (app) => sessionRoutes(app as any),
                async (app) => {
                    const headers = { "x-test-user-id": account.id };
                    const mutate = async (mutation: SessionTurnMutationV1) => {
                        const res = await app.inject({
                            method: "POST", url: `/v1/sessions/${session.id}/turns/mutations`,
                            headers, payload: mutation,
                        });
                        expect(res.statusCode).toBe(200);
                        return res.json();
                    };
                    const readPage = async () => {
                        const res = await app.inject({ method: "GET", url: `/v2/sessions/${session.id}`, headers });
                        expect(res.statusCode).toBe(200);
                        return res.json().session;
                    };
                    const turn = { v: 1, sessionId: session.id, turnId: "refused-turn" } as const;
                    const refusalAt = order === "Stop first" ? 300 : 200;
                    const stopAt = order === "refusal first" ? 300 : 200;
                    const issue = {
                        v: 1, scope: "primary_session", status: "failed", code: "usage_limit",
                        source: "usage_limit", occurredAt: refusalAt,
                    } as const;
                    const refuse = () => mutate({ ...turn, action: "fail", mutationId: "refuse", observedAt: refusalAt, issue });
                    const stop = () => mutate({ ...turn, action: "cancel", reason: "explicit_stop", mutationId: "stop", observedAt: stopAt });
                    await mutate({ ...turn, action: "begin", agentId: "claude", mutationId: "begin", observedAt: 100 });

                    if (order === "Stop first") {
                        await stop();
                        await refuse();
                    } else {
                        await refuse();
                        expect(await readPage()).toMatchObject({ latestTurnStatus: "failed", lastRuntimeIssue: issue });
                        await stop();
                    }
                    expect(await readPage()).toMatchObject({
                        latestTurnId: turn.turnId, latestTurnStatus: "cancelled", lastRuntimeIssue: null,
                    });

                    const next = { ...turn, turnId: "next-turn" };
                    await mutate({ ...next, action: "begin", agentId: "claude", mutationId: "next-begin", observedAt: 400 });
                    const newIssue = { ...issue, occurredAt: 500 };
                    await mutate({ ...next, action: "fail", mutationId: "next-refuse", observedAt: 500, issue: newIssue });
                    expect(await readPage()).toMatchObject({
                        latestTurnId: next.turnId, latestTurnStatus: "failed", lastRuntimeIssue: newIssue,
                    });
                },
            );
        },
    );

    it("accepts the initial begin mutation through the HTTP route", async () => {
        const account = await db.account.create({
            data: {
                publicKey: "pk-session-turn-begin",
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: "session-turn-begin",
                accountId: account.id,
                encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }),
                agentState: null,
            },
            select: { id: true },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: `/v1/sessions/${session.id}/turns/mutations`,
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        v: 1,
                        sessionId: session.id,
                        mutationId: "begin-1",
                        turnId: "turn-1",
                        action: "begin",
                        provider: "codex",
                        observedAt: 100,
                    },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toMatchObject({
                    success: true,
                    applied: true,
                    receipt: {
                        v: 1,
                        sessionId: session.id,
                        mutationId: "begin-1",
                        turnId: "turn-1",
                        action: "begin",
                        decision: "applied",
                        observedAt: 100,
                    },
                });

                const projectionRes = await app.inject({
                    method: "GET",
                    url: `/v1/sessions/${session.id}/turns`,
                    headers: { "x-test-user-id": account.id },
                });

                expect(projectionRes.statusCode).toBe(200);
                expect(projectionRes.json()).toMatchObject({
                    v: 1,
                    sessionId: session.id,
                    latestTurnId: "turn-1",
                    turns: [
                        {
                            turnId: "turn-1",
                            agentId: "codex",
                            status: "in_progress",
                            startedAt: 100,
                            updatedAt: 100,
                            lastMutationId: "begin-1",
                        },
                    ],
                });
            },
        );

        await expect(db.session.findUnique({
            where: { id: session.id },
            select: {
                latestTurnId: true,
                latestTurnStatus: true,
                latestTurnStatusObservedAt: true,
                lastRuntimeIssue: true,
            },
        })).resolves.toEqual({
            latestTurnId: "turn-1",
            latestTurnStatus: "in_progress",
            latestTurnStatusObservedAt: BigInt(100),
            lastRuntimeIssue: null,
        });
        await expect(db.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId: session.id, turnId: "turn-1" } },
            select: {
                status: true,
                lastRuntimeIssueJson: true,
            },
        })).resolves.toEqual({
            status: "in_progress",
            lastRuntimeIssueJson: null,
        });
        await expect(db.sessionTurnMutationReceipt.findUnique({
            where: { sessionId_mutationId: { sessionId: session.id, mutationId: "begin-1" } },
            select: {
                action: true,
                decision: true,
                observedAt: true,
            },
        })).resolves.toEqual({
            action: "begin",
            decision: "applied",
            observedAt: BigInt(100),
        });
    });

    it("records confirmed rollback marks on interrupted turns without changing their terminal lifecycle", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-session-turn-rollback", encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: {
                tag: "session-turn-rollback",
                accountId: account.id,
                encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }),
                agentState: null,
            },
        });

        await withAuthenticatedTestApp(sessionRoutes, async (app) => {
            const url = `/v1/sessions/${session.id}/turns`;
            const headers = { "x-test-user-id": account.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
            type TurnMutation<Mutation = SessionTurnMutationV1> = Mutation extends SessionTurnMutationV1
                ? Omit<Mutation, "v" | "sessionId" | "mutationId">
                : never;
            let mutationCount = 0;
            async function write(mutation: TurnMutation & { futureTurn?: boolean }, decision: "applied" | "stale-terminal" = "applied") {
                const response = await app.inject({
                    method: "POST",
                    url: `${url}/mutations`,
                    headers,
                    payload: { v: 1, sessionId: session.id, mutationId: `rollback-${++mutationCount}`, ...mutation },
                });
                expect(response.statusCode).toBe(200);
                expect.soft(response.json()).toMatchObject({
                    applied: decision === "applied",
                    receipt: { turnId: "turnId" in mutation ? mutation.turnId : undefined, decision },
                });
            }

            await write({ action: "begin", turnId: "kept", agentId: "codex", observedAt: 100 });
            await write({ action: "complete", turnId: "kept", observedAt: 110 });
            await write({ action: "begin", turnId: "completed", agentId: "codex", observedAt: 120 });
            await write({ action: "complete", turnId: "completed", observedAt: 130, futureTurn: true });
            await write({ action: "begin", turnId: "cancelled", agentId: "codex", observedAt: 140 });
            await write({ action: "cancel", turnId: "cancelled", observedAt: 150 });
            await write({
                action: "append_transcript_anchors", turnId: "cancelled", observedAt: 155,
                transcriptAnchors: { userMessageSeqs: [14], startSeqInclusive: 14, endSeqInclusive: 19 },
            });
            await write({ action: "begin", turnId: "failed", agentId: "codex", observedAt: 160 });
            const failure = {
                v: 1, scope: "primary_session", status: "failed", code: "session_host_lost",
                source: "agent_process_exit", occurredAt: 170,
            } as const;
            await write({ action: "fail", turnId: "failed", observedAt: 170, issue: failure });
            await write({ action: "begin", turnId: "waiting", agentId: "codex", observedAt: 180 });
            await write({ action: "wait", turnId: "waiting", observedAt: 190 });
            await write({ action: "begin", turnId: "in-flight", agentId: "codex", observedAt: 200 });

            await write({
                action: "mark_rollback_eligible", turnId: "cancelled", observedAt: 210, agentRollbackOrdinal: 2,
            }, "stale-terminal");
            for (const [index, turnId] of ["completed", "cancelled", "failed"].entries()) {
                await write({
                    action: "mark_rolled_back", turnId, observedAt: 220 + index,
                    restoredToTurnId: "kept", agentRollbackOrdinal: index + 1,
                });
            }
            for (const turnId of ["waiting", "in-flight"]) {
                await write({
                    action: "mark_rolled_back", turnId, observedAt: 230, restoredToTurnId: "kept",
                }, "stale-terminal");
            }

            const response = await app.inject({ method: "GET", url, headers });
            expect(response.statusCode).toBe(200);
            const { turns } = SessionTurnsProjectionV1Schema.parse(response.json());
            const byId = new Map(turns.map(turn => [turn.turnId, turn]));
            expect.soft(byId.get("completed")).toMatchObject({
                status: "completed", terminalAt: 130, rollback: { state: "rolled_back", agentRollbackOrdinal: 1 },
            });
            expect.soft(byId.get("cancelled")).toMatchObject({
                status: "cancelled", terminalAt: 150, rollback: { state: "rolled_back", agentRollbackOrdinal: 2 },
                transcriptAnchors: { startSeqInclusive: 14, endSeqInclusive: 19 },
            });
            expect.soft(byId.get("failed")).toMatchObject({
                status: "failed", terminalAt: 170, lastRuntimeIssue: failure,
                rollback: { state: "rolled_back", agentRollbackOrdinal: 3 },
            });
            expect(byId.get("failed")?.transcriptAnchors?.finalAssistantMessageSeq).toBeUndefined();
            for (const [turnId, status] of [["kept", "completed"], ["waiting", "waiting"], ["in-flight", "in_progress"]]) {
                expect(byId.get(turnId)?.status).toBe(status);
                expect(byId.get(turnId)?.rollback?.state).not.toBe("rolled_back");
            }
        });

        await expect.soft(db.sessionTurn.findUniqueOrThrow({
            where: { sessionId_turnId: { sessionId: session.id, turnId: "cancelled" } },
            select: { status: true, terminalAt: true, rollbackState: true, agentRollbackOrdinal: true },
        })).resolves.toEqual({
            status: "cancelled", terminalAt: BigInt(150), rollbackState: "rolled_back", agentRollbackOrdinal: 2,
        });
    });

    it("acknowledges an HTTP turn mutation on commit, before its client fan-out", async () => {
        const account = await db.account.create({ data: { publicKey: "pk-session-turn-ack", encryptionMode: "plain" }, select: { id: true } });
        const session = await db.session.create({
            data: { tag: "session-turn-ack", accountId: account.id, encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }), agentState: null },
            select: { id: true },
        });
        let releaseFanOut!: () => void;
        const fanOutHeld = new Promise<void>(resolve => { releaseFanOut = resolve; });
        const emitted: string[] = [];
        // Socket delivery is the network boundary: hold it to observe what the HTTP response waits for.
        const emit = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(async (params) => {
            await fanOutHeld;
            emitted.push(params.userId);
        });
        try {
            await withAuthenticatedTestApp((app) => sessionRoutes(app as any), async (app) => {
                const response = await app.inject({
                    method: "POST",
                    url: `/v1/sessions/${session.id}/turns/mutations`,
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: { v: 1, sessionId: session.id, mutationId: "begin-ack", turnId: "turn-ack", action: "begin",
                        provider: "codex", observedAt: 100 },
                });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ success: true, applied: true });
                // Committed and acknowledged; the fan-out is still held and then still delivered.
                expect(await db.sessionTurn.count({ where: { sessionId: session.id, turnId: "turn-ack" } })).toBe(1);
                expect(emitted).toEqual([]);
                releaseFanOut();
                await vi.waitFor(() => expect(emitted.length).toBeGreaterThan(0));
                expect(new Set(emitted)).toEqual(new Set([account.id]));
            });
        } finally {
            releaseFanOut();
            emit.mockRestore();
        }
    });

    it("preserves request-owned pending counts through the terminal HTTP mutation", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-session-turn-pending-clear", encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: {
                tag: "session-turn-pending-clear", accountId: account.id, encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }), active: true,
                pendingPermissionRequestCount: 2, pendingUserActionRequestCount: 1,
                pendingRequestObservedAt: new Date(150),
            },
        });
        await expect(applySessionTurnMutation({
            actorUserId: account.id, authentication,
            mutation: {
                v: 1, sessionId: session.id, mutationId: "pending-begin", turnId: "turn-pending",
                action: "begin", provider: "codex", observedAt: 100,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        // Keep the real HTTP owner, database, and payload builder beneath the transport boundary.
        const updates = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const response = await app.inject({
                    method: "POST", url: `/v1/sessions/${session.id}/turns/mutations`,
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        v: 1, sessionId: session.id, mutationId: "pending-cancel", turnId: "turn-pending",
                        action: "cancel", provider: "codex", observedAt: 200,
                    },
                });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ success: true, applied: true });
                // A terminal foreground turn cannot settle Session-wide request authority.
                await expect(db.session.findUniqueOrThrow({
                    where: { id: session.id },
                    select: { pendingPermissionRequestCount: true, pendingUserActionRequestCount: true, pendingRequestObservedAt: true },
                })).resolves.toEqual({
                    pendingPermissionRequestCount: 2, pendingUserActionRequestCount: 1, pendingRequestObservedAt: new Date(150),
                });
                const terminalUpdates = updates.mock.calls.filter(([update]) =>
                    update.payload.body.t === "update-session" && update.payload.body.latestTurnStatus === "cancelled",
                );
                expect(terminalUpdates).toHaveLength(1);
                const body = UpdateBodySchema.parse(terminalUpdates[0]![0].payload.body);
                expect(body).not.toHaveProperty("pendingPermissionRequestCount");
                expect(body).not.toHaveProperty("pendingUserActionRequestCount");
                expect(body).not.toHaveProperty("pendingRequestObservedAt");
            });
        } finally {
            updates.mockRestore();
        }
    });

    it.each([
        { pendingAt: 250, newerTurn: false, settledNewerTurn: false, label: "newer request evidence" },
        { pendingAt: 50, newerTurn: false, settledNewerTurn: false, label: "request evidence preceding the turn" },
        { pendingAt: null, newerTurn: false, settledNewerTurn: false, label: "requests without turn-lifetime evidence" },
        { pendingAt: 150, newerTurn: true, settledNewerTurn: false, label: "a newer active foreground turn" },
        { pendingAt: 450, newerTurn: true, settledNewerTurn: true, label: "a newer terminal foreground turn" },
    ])("preserves pending authority for $label on cancellation", async ({ pendingAt, newerTurn, settledNewerTurn }) => {
        const account = await db.account.create({
            data: { publicKey: `pk-pending-neighbor-${pendingAt}-${newerTurn}`, encryptionMode: "plain" },
        });
        const pending = {
            pendingPermissionRequestCount: 2,
            pendingUserActionRequestCount: 1,
            pendingRequestObservedAt: pendingAt === null ? null : new Date(pendingAt),
        };
        const session = await db.session.create({
            data: {
                tag: `pending-neighbor-${pendingAt}-${newerTurn}`, accountId: account.id,
                encryptionMode: "plain", metadata: JSON.stringify({ t: "plain", v: {} }), active: true,
                ...pending,
            },
        });
        const begin = (turnId: string, observedAt: number) => applySessionTurnMutation({
            actorUserId: account.id, authentication,
            mutation: {
                v: 1, sessionId: session.id, mutationId: `begin-${turnId}`, turnId,
                action: "begin", provider: "codex", observedAt,
            },
        });
        await expect(begin("turn-old", 100)).resolves.toMatchObject({ ok: true, didApply: true });
        if (newerTurn) {
            await expect(begin("turn-new", 300)).resolves.toMatchObject({ ok: true, didApply: true });
            if (settledNewerTurn) {
                await expect(applySessionTurnMutation({
                    actorUserId: account.id, authentication,
                    mutation: {
                        v: 1, sessionId: session.id, mutationId: "complete-new", turnId: "turn-new",
                        action: "complete", provider: "codex", observedAt: 400,
                    },
                })).resolves.toMatchObject({ ok: true, didApply: true });
            }
        }
        // Begin itself never owns pending-request settlement.
        const readPending = () => db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { pendingPermissionRequestCount: true, pendingUserActionRequestCount: true, pendingRequestObservedAt: true },
        });
        await expect(readPending()).resolves.toEqual(pending);
        const updates = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const response = await app.inject({
                    method: "POST", url: `/v1/sessions/${session.id}/turns/mutations`,
                    headers: { "content-type": "application/json", "x-test-user-id": account.id },
                    payload: {
                        v: 1, sessionId: session.id, mutationId: "cancel-old", turnId: "turn-old",
                        action: "cancel", provider: "codex", observedAt: 200,
                    },
                });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ success: true, applied: !newerTurn || settledNewerTurn });
                await expect(readPending()).resolves.toEqual(pending);
                // The response follows the commit; the Session's fan-out follows in commit order.
                await publishSessionAfterCommit(session.id, "test barrier", async () => {});
                const terminalUpdates = updates.mock.calls.filter(([update]) =>
                    update.payload.body.t === "update-session" && update.payload.body.latestTurnStatus === "cancelled",
                );
                expect(terminalUpdates).toHaveLength(newerTurn ? 0 : 1);
                for (const [update] of terminalUpdates) {
                    const body = UpdateBodySchema.parse(update.payload.body);
                    expect(body).not.toHaveProperty("pendingPermissionRequestCount");
                    expect(body).not.toHaveProperty("pendingUserActionRequestCount");
                    expect(body).not.toHaveProperty("pendingRequestObservedAt");
                }
            });
        } finally {
            updates.mockRestore();
        }
    });

    it("refuses a direct host turn mutation for a finite external snapshot before writing a receipt or projection", async () => {
        const account = await db.account.create({
            data: {
                publicKey: "pk-session-turn-finite-owner",
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: "session-turn-finite-owner",
                accountId: account.id,
                encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }),
                agentState: null,
                seq: 1,
                currentStorageState: "snapshot_complete",
                acceptedThroughServerSeq: 1,
                materializationPublicationId: "finite-turn-owner-publication",
                materializedThroughSourceAt: 1_700_000_000_000n,
                publishedThroughServerSeq: 1,
            },
            select: { id: true },
        });

        await expect(applySessionTurnMutation({
            actorUserId: account.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: session.id,
                mutationId: "finite-owner-begin",
                turnId: "finite-owner-turn",
                action: "begin",
                provider: "codex",
                observedAt: 100,
                transcriptAnchors: { endSeqInclusive: 1 },
            },
        })).resolves.toEqual({
            ok: false,
            error: "invalid-params",
            code: "session_storage_authority_mismatch",
        });

        await expect(db.sessionTurn.count({
            where: { sessionId: session.id },
        })).resolves.toBe(0);
        await expect(db.sessionTurnMutationReceipt.count({
            where: { sessionId: session.id },
        })).resolves.toBe(0);
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: {
                latestTurnId: true,
                latestTurnStatus: true,
                latestTurnStatusObservedAt: true,
                lastRuntimeIssue: true,
            },
        })).resolves.toEqual({
            latestTurnId: null,
            latestTurnStatus: null,
            latestTurnStatusObservedAt: null,
            lastRuntimeIssue: null,
        });
    });

    it("refuses a replayed host turn mutation after its session becomes a finite snapshot", async () => {
        const account = await db.account.create({
            data: {
                publicKey: "pk-session-turn-finite-replay",
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                tag: "session-turn-finite-replay",
                accountId: account.id,
                encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }),
                agentState: null,
            },
            select: { id: true },
        });
        const mutation = {
            v: 1 as const,
            sessionId: session.id,
            mutationId: "finite-replay-begin",
            turnId: "finite-replay-turn",
            action: "begin" as const,
            provider: "codex",
            observedAt: 100,
        };

        await expect(applySessionTurnMutation({
            actorUserId: account.id,
            authentication,
            mutation,
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await db.session.update({
            where: { id: session.id },
            data: {
                currentStorageState: "snapshot_complete",
                acceptedThroughServerSeq: 0,
                materializationPublicationId: "finite-turn-replay-publication",
                materializedThroughSourceAt: 1_700_000_000_000n,
                publishedThroughServerSeq: 0,
            },
        });

        await expect(applySessionTurnMutation({
            actorUserId: account.id,
            authentication,
            mutation,
        })).resolves.toEqual({
            ok: false,
            error: "invalid-params",
            code: "session_storage_authority_mismatch",
        });
        await expect(db.sessionTurnMutationReceipt.count({
            where: { sessionId: session.id },
        })).resolves.toBe(1);
    });

    it("keeps the connected account of a failed turn private from a hosted Session's view-only guest", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk-turn-account-owner", encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { publicKey: "pk-turn-account-guest", encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            tag: "turn-account-privacy", accountId: owner.id, encryptionMode: "plain",
            metadata: JSON.stringify({ v: 1 }), metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
        } });
        await db.sessionGrant.create({ data: {
            principalKind: "account", sessionId: session.id, createdByAccountId: owner.id,
            accountId: guest.id, accessLevel: "view",
        } });

        const connectedService = { serviceId: "happier.agent.codex/openai-codex", profileId: "private-profile", groupId: "private-pool", groupExhausted: true } as const;
        const issue = {
            v: 1, scope: "primary_session", status: "failed", code: "usage_limit", source: "usage_limit", occurredAt: 200,
            usageLimit: {
                v: 1, resetAtMs: 1000, retryAfterMs: null, quotaScope: "account", recoverability: "manual", connectedService, planType: "private-plan", effectiveRemainingPct: 0, utilization: 100,
                quotaSnapshotRef: { serviceId: connectedService.serviceId, profileId: connectedService.profileId, groupId: connectedService.groupId, fetchedAtMs: 100 },
                action: { kind: "open_url", url: "https://example.test/account/private-profile" },
            },
        } as const;
        const turn = { v: 1, sessionId: session.id, turnId: "private-account-turn" } as const;
        await db.sessionMessage.create({ data: {
            sessionId: session.id, seq: 1, localId: "private-message", messageRole: "agent",
            content: { t: "plain", v: { role: "agent", content: { type: "event", data: { type: "message", message: "Turn failed" } },
                meta: { source: "runtime", runtimeIssueV1: issue } } },
            deliveryResolution: { notDelivered: { reason: "quota_exhausted", runtimeIssueV1: issue } },
        } });
        const updates = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        try {
            await withAuthenticatedTestApp(sessionRoutes, async (app) => {
                const headersFor = (accountId: string) => ({
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                    "x-test-user-id": accountId,
                });
                const mutate = async (payload: SessionTurnMutationV1) => {
                    const response = await app.inject({
                        method: "POST", url: `/v1/sessions/${session.id}/turns/mutations`,
                        headers: headersFor(owner.id), payload,
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ success: true, applied: true });
                };
                await mutate({ ...turn, action: "begin", mutationId: "begin", observedAt: 100 });
                await mutate({ ...turn, action: "fail", mutationId: "fail", observedAt: 200, issue });
                await publishSessionAfterCommit(session.id, "test barrier", async () => {});

                for (const accountId of [owner.id, guest.id]) {
                    const headers = headersFor(accountId);
                    const listed = await app.inject({ method: "GET", url: "/v2/sessions?limit=10", headers });
                    expect(listed.statusCode, listed.body).toBe(200);
                    const hydrated = await app.inject({ method: "GET", url: `/v2/sessions/${session.id}`, headers });
                    expect(hydrated.statusCode, hydrated.body).toBe(200);
                    const turns = await app.inject({ method: "GET", url: `/v1/sessions/${session.id}/turns`, headers });
                    expect(turns.statusCode, turns.body).toBe(200);
                    const failedUpdate = updates.mock.calls.map(([update]) => update).find(({ userId, payload }) =>
                        userId === accountId && payload.body.t === "update-session" && payload.body.latestTurnStatus === "failed",
                    );
                    const page = await app.inject({ method: "GET", url: `/v1/sessions/${session.id}/messages`, headers });
                    expect(page.statusCode, page.body).toBe(200);
                    const message = page.json().messages.find(({ localId }: { localId: string }) => localId === "private-message");
                    const issues = {
                        message: message?.content.v.meta.runtimeIssueV1,
                        delivery: message?.notDelivered?.runtimeIssueV1,
                        list: listed.json().sessions.find(({ id }: { id: string }) => id === session.id)?.lastRuntimeIssue,
                        hydration: hydrated.json().session.lastRuntimeIssue,
                        turnHistory: turns.json().turns.find(({ turnId }: { turnId: string }) => turnId === turn.turnId)?.lastRuntimeIssue,
                        socket: failedUpdate?.payload.body.t === "update-session" ? failedUpdate.payload.body.lastRuntimeIssue : undefined,
                    };
                    for (const [surface, projected] of Object.entries(issues)) {
                        expect.soft(projected, surface).toMatchObject({ code: issue.code, usageLimit: { resetAtMs: 1000 } });
                        if (accountId === owner.id) {
                            expect.soft(projected, surface).toHaveProperty("usageLimit.connectedService", connectedService);
                        } else {
                            expect.soft(projected, surface).toHaveProperty("usageLimit.connectedService", {
                                serviceId: connectedService.serviceId, profileId: null, groupId: null,
                            });
                            expect.soft(projected, surface).not.toHaveProperty("usageLimit.quotaSnapshotRef");
                            expect.soft(projected, surface).not.toHaveProperty("usageLimit.planType");
                            expect.soft(projected, surface).not.toHaveProperty("usageLimit.effectiveRemainingPct");
                            expect.soft(projected, surface).not.toHaveProperty("usageLimit.utilization");
                            expect.soft(projected, surface).not.toHaveProperty("usageLimit.action");
                        }
                    }
                }
            });
        } finally {
            updates.mockRestore();
        }
    });

    it("does not let a host turn mutation extend a finite snapshot that a viewer can poll", async () => {
        const owner = await db.account.create({
            data: {
                publicKey: "pk-session-turn-finite-route-owner",
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const viewer = await db.account.create({
            data: {
                publicKey: "pk-session-turn-finite-route-viewer",
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const publicationObservedAt = 1_700_000_000_000;
        const session = await db.session.create({
            data: {
                tag: "session-turn-finite-route",
                accountId: owner.id,
                encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }),
                agentState: null,
                seq: 1,
                currentStorageState: "snapshot_complete",
                acceptedThroughServerSeq: 1,
                materializationPublicationId: "finite-turn-route-publication",
                materializedThroughSourceAt: BigInt(publicationObservedAt),
                publishedThroughServerSeq: 1,
            },
            select: { id: true },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: viewer.id,
                accessLevel: "view",
            },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 1,
                localId: "finite-turn-anchor",
                messageRole: "user",
                content: {
                    t: "plain",
                    v: {
                        role: "user",
                        content: { type: "text", text: "published anchor" },
                    },
                },
            },
        });

        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app as any),
            async (app) => {
                const mutation = await app.inject({
                    method: "POST",
                    url: `/v1/sessions/${session.id}/turns/mutations`,
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": owner.id,
                    },
                    payload: {
                        v: 1,
                        sessionId: session.id,
                        mutationId: "finite-route-begin",
                        turnId: "finite-route-turn",
                        action: "begin",
                        provider: "codex",
                        observedAt: 100,
                        transcriptAnchors: { endSeqInclusive: 1 },
                    },
                });

                expect(mutation.statusCode, mutation.body).toBe(400);
                expect(mutation.json()).toEqual({
                    error: "Invalid parameters",
                    code: "session_storage_authority_mismatch",
                });

                const projection = await app.inject({
                    method: "GET",
                    url: `/v1/sessions/${session.id}/turns`,
                    headers: { "x-test-user-id": viewer.id },
                });
                expect(projection.statusCode, projection.body).toBe(200);
                expect(projection.json()).toEqual({
                    v: 1,
                    sessionId: session.id,
                    updatedAt: publicationObservedAt,
                    turns: [],
                });
            },
        );

        await expect(db.sessionTurn.count({
            where: { sessionId: session.id },
        })).resolves.toBe(0);
        await expect(db.sessionTurnMutationReceipt.count({
            where: { sessionId: session.id },
        })).resolves.toBe(0);
    });
});

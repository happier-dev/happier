import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyRequest } from "fastify";
import type { Socket } from "socket.io";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import type { RuntimeTranscriptProjectionSession } from "@happier-dev/agent-session-host/projectRuntimeTranscriptEvent";
import { SessionTurnsProjectionV1Schema } from "@happier-dev/protocol/sessions/turns/sessionTurnV1";
import type { SessionTurnMutationV1 } from "@happier-dev/protocol/sessions/turns/sessionTurnMutationV1";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerSessionTurnMutationRoute } from "@/app/api/routes/session/registerSessionTurnMutationRoute";
import { countSessionPersonalAttentionRowsInTx } from "./queries";
import { stageObservedExit } from "../../../../../cli/src/daemon/sessions/stageObservedExit";

import { db } from "@/storage/db";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { applySessionReadCursorOperation, applySessionTurnMutation, updateSessionAgentState, updateSessionMessageActivityProjection, updateSessionMetadata } from "@/app/session/sessionWriteService";
import { createLegacyLayout0SessionInTx } from "@/app/session/create/createLegacyLayout0Session";
import { writeSessionTranscriptMessageInTx } from "@/app/session/sessionTranscriptWrite";
import { registerSessionOrganizationRoutes } from "@/app/api/routes/session/registerSessionOrganizationRoutes";
import { registerSessionReadStateRoutes } from "@/app/api/routes/session/registerSessionReadStateRoutes";
import { sessionUpdateHandler } from "@/app/api/socket/sessionUpdateHandler";
import { createAuthenticatedFakeSocket, getSocketHandler } from "@/app/api/testkit/socketHarness";
import { eventRouter, type ClientConnection } from "@/app/events/eventRouter";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";

import {
    advanceCaughtUpViewerReadCursorsInTx,
    applyViewerReadCursorOperation,
    applyViewerReadCursorOperationInTx,
    beginViewerReadTrackingOnFollowEntryInTx,
    initializeSessionOwnerReadStateInTx,
    stampViewerUnreadEntryInTx,
} from "./readState";
import { loadSessionViewerProjection } from "./projection";
import { listSessionsForAccount } from "@/app/session/listing/service";
import { createV2SessionListServerTiming } from "@/app/session/listing/timing";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import { decodeBase64 } from "privacy-kit";
import { PersistedPersonalFollowOnceV1Schema } from "@happier-dev/protocol/sessions/follow/accountFollow";
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from "@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1";
import { setAccountFollowRule } from "@/app/session/follow/accountFollowRuleService";
import { setSessionAutoFollowPreferences } from "@/app/session/follow/accountFollowService";
import { deleteSessionAccessGrantInTx, putSessionAccessGrantInTx } from "@/app/session/access/sessionAccessGrantService";
import { normalizeSessionListFilterV1 } from "@happier-dev/protocol/sessions/listFilter/sessionListFilterV1";
import { readSessionDetail } from "@/app/api/routes/session/registerSessionListingRoutes";
import { evaluateAccountStoredContentCompatibility } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { SessionViewerProjectionV1Schema } from "@happier-dev/protocol/sessions/personal/viewer";
import { registerSessionReadBatchRoute } from "@/app/api/routes/session/registerSessionReadBatchRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { SessionReadBatchResponseV1Schema } from "@happier-dev/protocol/sessions/read/sessionReadBatchV1";
import { observeSqliteRequests, selectsField } from "@/testkit/observeSqliteRequests";
import { markAccountChanged } from "@/app/changes/markAccountChanged";

const authentication = createPresentUserSessionAccessAuthentication();

describe("private viewer read state (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let markAllSql: string[] | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-viewer-read-state-",
            initAuth: false,
            onSqliteStatementAttempt: sql => { markAllSql?.push(sql); },
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.discussionReadState.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.accountSessionReadState.deleteMany(),
            () => db.sessionGrant.deleteMany({ where: { principalKind: 'account' } }),
            () => db.userKVStore.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createSharedSession(params: { seq: number }) {
        const [owner, collaborator] = await Promise.all([
            db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } }),
            db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } }),
        ]);
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: crypto.randomUUID(),
                metadata: "{}",
                seq: params.seq,
                currentStorageState: "hosted",
                active: true,
            },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account',
                sessionId: session.id,
                accountId: collaborator.id,
                createdByAccountId: owner.id,
                accessLevel: "edit",
            },
        });
        await inTx(async (tx) => {
            await initializeSessionOwnerReadStateInTx(tx, {
                accountId: owner.id,
                sessionId: session.id,
                lastViewedSessionSeq: params.seq,
            });
        });
        return { owner, collaborator, session };
    }

    it("marks the Inbox through one Home write with private partial results and chunked SQL", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 1 });
        const sessionIds = Array.from({ length: 1_025 }, () => crypto.randomUUID());
        const cursorSequence = (index: number) => index + 2;
        await db.session.createMany({
            data: sessionIds.map((id, index) => ({
                id, accountId: owner.id, tag: id, metadata: "{}", seq: cursorSequence(index), currentStorageState: "hosted",
            })),
        });
        await db.accountSessionReadState.createMany({
            data: sessionIds.map(sessionId => ({ sessionId, accountId: owner.id, lastViewedSessionSeq: 0 })),
        });
        const forbiddenId = crypto.randomUUID();
        await db.session.create({ data: {
            id: forbiddenId, accountId: collaborator.id, tag: forbiddenId, metadata: "{}", seq: 4, currentStorageState: "hosted",
        } });

        await db.accountSessionReadState.create({ data: {
            accountId: collaborator.id, sessionId: forbiddenId, lastViewedSessionSeq: 1,
        } });
        await withAuthenticatedTestApp(registerSessionReadStateRoutes, async app => {
            const headers = { "x-test-user-id": owner.id };
            // A singular request through the same authentication and route registration is the control.
            expect((await app.inject({ method: "POST", url: `/v2/sessions/${session.id}/read-state`, headers,
                payload: { state: "read" } })).statusCode).toBe(200);

            const queryCounts: number[] = [];
            for (const [offset, count] of [[0, 2], [2, 20], [22, 1_003]] as const) {
                const ids = sessionIds.slice(offset, offset + count);
                const queries: string[] = [];
                const emit = vi.spyOn(eventRouter, "emitUpdate");
                let result;
                markAllSql = queries;
                try {
                    result = await app.inject({ method: "POST", url: "/v2/sessions/read-state", headers,
                        payload: { sessionIds: [...ids, forbiddenId] } });
                    expect(emit.mock.calls.filter(([input]) => input.payload.body.t === "account-change")
                        .map(([input]) => input.userId)).toEqual([owner.id]);
                } finally {
                    markAllSql = undefined;
                    emit.mockRestore();
                }
                expect(result.statusCode).toBe(200);
                expect(result.json()).toEqual({ results: [
                    ...ids.map((sessionId, index) => expect.objectContaining({
                        sessionId, success: true, state: "read", lastViewedSessionSeq: cursorSequence(offset + index), didChange: true,
                        viewer: expect.objectContaining({
                            readState: { state: "tracking", lastViewedSessionSeq: cursorSequence(offset + index), unreadSince: null },
                        }),
                    })),
                    { sessionId: forbiddenId, error: "Forbidden" },
                ] });
                queryCounts.push(queries.length);
            }
            expect(queryCounts[1]).toBe(queryCounts[0]);
            expect(queryCounts[2]).toBeLessThan(queryCounts[1]! * 6);
            const emit = vi.spyOn(eventRouter, "emitUpdate");
            try {
                const repeat = await app.inject({ method: "POST", url: "/v2/sessions/read-state", headers,
                    payload: { sessionIds: sessionIds.slice(0, 2) } });
                expect(repeat.statusCode).toBe(200);
                expect(repeat.json().results.map((row: { didChange: boolean }) => row.didChange)).toEqual([false, false]);
                expect(emit.mock.calls.filter(([input]) => input.payload.body.t === "account-change")).toEqual([]);
            } finally { emit.mockRestore(); }
        });
        const saved = await db.accountSessionReadState.findMany({ where: { accountId: owner.id },
            select: { sessionId: true, lastViewedSessionSeq: true } });
        const bySession = new Map(saved.map(row => [row.sessionId, row.lastViewedSessionSeq]));
        expect(sessionIds.map(id => bySession.get(id))).toEqual(sessionIds.map((_, index) => cursorSequence(index)));
        expect(bySession.has(forbiddenId)).toBe(false);
        expect(await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: collaborator.id, sessionId: forbiddenId } },
        })).toMatchObject({ lastViewedSessionSeq: 1 });
    });

    it("marks the shown position while preserving newer unread activity and newer read positions", async () => {
        const { owner, session } = await createSharedSession({ seq: 2 });
        const unreadSince = new Date();
        await db.session.update({ where: { id: session.id }, data: { seq: 9 } });
        await db.accountSessionReadState.update({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } }, data: { unreadSince },
        });
        await withAuthenticatedTestApp(registerSessionReadStateRoutes, async app => {
            const post = (shownSessionSeqs?: Record<string, number>) => app.inject({
                method: "POST", url: "/v2/sessions/read-state", headers: { "x-test-user-id": owner.id },
                payload: { sessionIds: [session.id], ...(shownSessionSeqs ? { shownSessionSeqs } : {}) },
            });
            const expectRead = async (positions: Record<string, number> | undefined, expected: object) => {
                const response = await post(positions);
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ results: [{ sessionId: session.id, success: true, ...expected }] });
            };
            await expectRead({ [session.id]: 5 }, { state: "unread", lastViewedSessionSeq: 5, didChange: true,
                viewer: { readState: { state: "tracking", lastViewedSessionSeq: 5, unreadSince: unreadSince.getTime() } } });
            await expectRead({ [session.id]: 3 }, { state: "unread", lastViewedSessionSeq: 5, didChange: false });
            await expectRead({ [session.id]: 15 }, { state: "read", lastViewedSessionSeq: 9, didChange: true });
            await db.session.update({ where: { id: session.id }, data: { seq: 11 } });
            await expectRead(undefined, { state: "read", lastViewedSessionSeq: 11, didChange: true });
        });
    });

    it("returns the declared validation errors for malformed Session writes without saving them", async () => {
        const { owner, session } = await createSharedSession({ seq: 1 });
        const accountId = owner.id;
        const readStatePath = `/v2/sessions/${session.id}/read-state`;
        const before = await db.accountSessionReadState.findUniqueOrThrow({
            where: { accountId_sessionId: { accountId, sessionId: session.id } },
        });
        await withAuthenticatedTestApp(app => {
            registerSessionReadStateRoutes(app);
            registerSessionOrganizationRoutes(app);
        }, async app => {
            const headers = { "x-test-user-id": accountId };
            const cases = [
                [readStatePath, { state: "pending" }, "invalid-read-state"],
                [readStatePath, { state: "unread", accountId: "another-account" }, "invalid-read-state"],
                ["/v2/session-organization/labels", {
                    labelKind: "workspace", scopeKey: "home:/project", display: { t: "encrypted", c: "x".repeat(70 * 1024) },
                }, "invalid-session-organization-label"],
                ["/v2/session-organization/tags", {
                    tagKey: "tag", sortKey: "a", display: { t: "plain" },
                }, "invalid-session-organization-tag"],
            ] as const;
            const results = [];
            for (const [url, payload] of cases) {
                const response = await app.inject({ method: "POST", url, headers, payload });
                results.push({ url, status: response.statusCode, body: response.json() });
            }
            expect(results).toEqual(cases.map(([url, , error]) => ({ url, status: 400, body: { error } })));
        });
        expect(await db.accountSessionReadState.findUniqueOrThrow({
            where: { accountId_sessionId: { accountId, sessionId: session.id } },
        })).toEqual(before);
        expect(await db.sessionOrganizationLabel.count({ where: { accountId } })).toBe(0);
        expect(await db.sessionOrganizationTag.count({ where: { accountId } })).toBe(0);
    });

    it("inserts the owner cursor for a fresh Session with one SQL statement", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const sessionId = await inTx(async tx => {
            const session = await tx.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}" } });
            const { summary } = await captureSqlTelemetry(() => initializeSessionOwnerReadStateInTx(tx, {
                accountId: owner.id, sessionId: session.id,
            }));
            expect(summary?.sqlCount).toBe(1);
            return session.id;
        });
        expect(await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: owner.id, sessionId } },
        })).toMatchObject({ lastViewedSessionSeq: 0, unreadSince: null });
    });

    it("projects a never-opened personal rule's inception boundary without enrollment and clears it through the normal read cursor", async () => {
        const { collaborator, session } = await createSharedSession({ seq: 0 });
        await db.session.update({ where: { id: session.id }, data: { encryptionMode: "plain", metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }) } });
        const append = async (createdAt: number) => inTx(tx => writeSessionTranscriptMessageInTx(tx, {
            sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "plain", storagePolicy: "optional",
            content: { t: "plain", v: { role: "user", content: { type: "text", text: "Original" } } },
            localId: crypto.randomUUID(), sidechainId: null, messageRole: "user", createdAt: new Date(createdAt),
        }));
        expect(await append(0)).toMatchObject({ ok: true });
        const ruleId = crypto.randomUUID();
        const created = await setAccountFollowRule({ accountId: collaborator.id, authentication, ruleId,
            mutation: { receiver: { kind: "account" }, expectedVersion: -1, content: { t: "plain", v: {
                v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: "important" },
            } } } });
        if (!created.ok) throw new Error(created.error);
        const inception = created.value.rule.inception;
        if (!inception) throw new Error("Missing rule inception");
        const read = () => loadSessionViewerProjection({ accountId: collaborator.id, sessionId: session.id, authentication });
        const ruleState = { ruleId, ruleVersion: created.value.rule.version,
            readState: { state: "tracking", lastViewedSessionSeq: 1, unreadSince: null } };
        expect(await read()).toMatchObject({ readState: { state: "not_started" }, ruleReadStates: [ruleState] });
        expect(await append(inception.createdAt + 1)).toMatchObject({ ok: true });
        expect(await read()).toMatchObject({ readState: { state: "not_started" }, ruleReadStates: [{ ...ruleState,
            readState: { ...ruleState.readState, unreadSince: inception.createdAt } }] });
        const detail = await readSessionDetail({ userId: collaborator.id, sessionId: session.id, authentication,
            accessProjectionVersion: 1, storedContentCompatibility: evaluateAccountStoredContentCompatibility({
                status: "valid", declaration: { v: 1, protocolVersion: 4 },
            }) });
        expect(detail.status).toBe(200);
        if (detail.status !== 200) throw new Error("Detail read did not succeed");
        expect(SessionViewerProjectionV1Schema.parse(detail.body.session.viewer)).toMatchObject({ ruleReadStates: [{ ...ruleState,
            readState: { ...ruleState.readState, unreadSince: inception.createdAt } }] });
        const second = await db.session.create({ data: { accountId: session.accountId, tag: crypto.randomUUID(),
            encryptionMode: "plain", metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }), currentStorageState: "hosted" } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: second.id, createdByAccountId: session.accountId,
            accountId: collaborator.id, accessLevel: "view" } });
        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            let ruleCensusReads = 0;
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === "UserKVStore" || request.rawSql?.includes("UserKVStore")) ruleCensusReads += 1;
            } });
            try {
                const response = await app.inject({ method: "POST", url: "/v2/sessions/read-batch",
                    headers: { "x-test-user-id": collaborator.id, "x-happier-account-stored-content-protocol": "4" }, payload: {
                        sessionIds: [session.id, second.id, "inaccessible-source", session.id], accessProjectionVersion: 1,
                        includeSnapshot: true, includeTurns: false, includeMessages: false,
                    } });
                expect(response.statusCode).toBe(200);
                const batch = SessionReadBatchResponseV1Schema.parse(response.json());
                expect(batch.results[0]?.detail).toMatchObject({ status: 200, body: { session: { viewer: { ruleReadStates: [{ ...ruleState,
                    readState: { ...ruleState.readState, unreadSince: inception.createdAt } }] } } } });
                expect(batch.results[1]?.detail).toMatchObject({ status: 200, body: { session: { viewer: { ruleReadStates: [{ ...ruleState,
                    readState: { ...ruleState.readState, lastViewedSessionSeq: 0 } }] } } } });
                expect(batch.results[2]?.detail).toMatchObject({ status: 404 });
                expect(batch.results[3]?.detail).toEqual(batch.results[0]?.detail);
                expect(ruleCensusReads).toBe(1);
            } finally { stop(); }
        });
        for (const initialLegacy of [false, true]) {
            const listed = await listSessionsForAccount({ userId: collaborator.id, authentication,
                source: initialLegacy ? { kind: "legacy", storage: "active", includeAttention: true } : {
                    kind: "query", query: { v: 1, storage: "active", includeInactive: true,
                        scope: "all_accessible", attention: "any", audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, limit: 50 } },
                rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}),
            });
            expect(listed?.sessions.find(row => row.id === session.id)?.viewer).toMatchObject({ ruleReadStates: [{ ...ruleState,
                readState: { ...ruleState.readState, unreadSince: inception.createdAt } }] });
        }
        const identity = { accountId: collaborator.id, sessionId: session.id };
        expect(await db.accountSessionReadState.count({ where: identity })).toBe(0);
        expect(await db.accountSessionFollow.count({ where: identity })).toBe(0);
        expect(await applyViewerReadCursorOperation({ ...identity, operation: { kind: "mark-read" }, authentication }))
            .toMatchObject({ ok: true });
        expect(await read()).toMatchObject({ ruleReadStates: [{ ...ruleState,
            readState: { ...ruleState.readState, lastViewedSessionSeq: 2 } }] });
        expect(await db.accountSessionReadState.count({ where: identity })).toBe(1);
        expect(await db.accountSessionFollow.count({ where: identity })).toBe(0);
    });

    it.each(["unread", "caught up", "open permission", "person stopped", "writer unavailable", "writer failed"] as const)(
        "projects an observed exit into personal attention for a viewer who is %s",
        async scenario => {
            const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "e2ee",
                currentStorageState: "hosted", active: true,
            } });
            await inTx(tx => initializeSessionOwnerReadStateInTx(tx, {
                accountId: owner.id, sessionId: session.id, lastViewedSessionSeq: 0,
            }));
            const identity = { accountId: owner.id, sessionId: session.id, authentication };
            const read = () => loadSessionViewerProjection(identity);
            const look = () => applyViewerReadCursorOperation({ ...identity, operation: { kind: "mark-read" } });
            const inbox = () => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId: owner.id, authentication, where: {} }));
            const app = createAuthenticatedTestApp();
            registerSessionTurnMutationRoute(app);
            const send = async (payload: SessionTurnMutationV1) => {
                const response = await app.inject({
                    method: "POST", url: `/v1/sessions/${session.id}/turns/mutations`,
                    headers: { "x-test-user-id": owner.id }, payload,
                });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const hostLost = scenario !== "person stopped";
            const hasMarker = hostLost && scenario !== "writer unavailable" && scenario !== "writer failed";
            const headers = { "x-test-user-id": owner.id };
            let failedWrite = scenario === "writer failed";
            const writeMarker: NonNullable<RuntimeTranscriptProjectionSession["enqueueAgentMessageCommitted"]> = async (
                _provider, body, options,
            ) => {
                if (failedWrite) throw new Error("Transcript storage temporarily unavailable");
                expect(body).toMatchObject({ type: "turn_failed" });
                expect(options.meta).toMatchObject({ runtimeIssueV1: { code: "session_host_lost" } });
                const committed = await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                    sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "e2ee", storagePolicy: "optional",
                    content: { t: "encrypted", c: "ZmFrZSBjaXBoZXJ0ZXh0" }, localId: options.localId,
                    sidechainId: null, messageRole: "event", createdAt: new Date(options.createdAt ?? now),
                }));
                if (!committed.ok) throw new Error("Failure marker was not committed");
                return { persisted: true, delivered: true, committedSequence: committed.message.seq };
            };
            const now = Date.now();
            const turnId = crypto.randomUUID();
            try {
                expect(await send({ v: 1, sessionId: session.id, turnId, action: "begin", mutationId: turnId,
                    observedAt: now })).toMatchObject({ applied: true });
                const appended = await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                    sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "e2ee", storagePolicy: "optional",
                    content: { t: "encrypted", c: "ZmFrZSBjaXBoZXJ0ZXh0" }, localId: crypto.randomUUID(),
                    sidechainId: null, messageRole: "agent", createdAt: new Date(now + 1),
                }));
                if (!appended.ok) throw new Error("Initial transcript row was not committed");
                if (scenario === "caught up" || !hasMarker) {
                    expect(await look()).toMatchObject({ ok: true, lastViewedSessionSeq: appended.message.seq });
                    expect(await read()).toMatchObject({
                        readState: { state: "tracking", lastViewedSessionSeq: appended.message.seq },
                        attention: { needsAttention: false },
                    });
                }
                if (scenario === "open permission") {
                    await db.session.update({ where: { id: session.id }, data: { pendingPermissionRequestCount: 1 } });
                    expect((await read())?.attention.reasons).toContain("permission_required");
                }
                // Runner presence is retired before the daemon stages the exact end.
                await db.session.update({ where: { id: session.id }, data: { active: false } });
                const observe = async (observedAt: number, expected: {
                    applied: boolean;
                    receipt: { decision: "applied" | "duplicate-terminal" };
                }) => stageObservedExit({
                    trackedSession: { pid: 41, sessionRunnerPid: 42, happySessionId: session.id, activeTurnId: turnId },
                    hostLost, observedAt,
                    enqueueExactTurnEnd: async mutation => expect(await send(mutation)).toMatchObject(expected),
                    releaseMarkerEvidence: async () => {},
                    withFailureTranscript: async (_exit, use) => {
                        if (scenario === "writer unavailable") return;
                        const response = await app.inject({
                            method: "GET", url: `/v1/sessions/${session.id}/turns?turnIds=${turnId}`, headers,
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        await use({
                            turns: SessionTurnsProjectionV1Schema.parse(response.json()),
                            session: { sessionId: session.id, enqueueAgentMessageCommitted: writeMarker },
                            appendAnchors: async mutation => { await send(mutation); },
                        });
                    },
                });
                await observe(now + 2, { applied: true, receipt: { decision: "applied" } });
                expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: session.id, turnId } } }))
                    .toMatchObject({ status: hostLost ? "failed" : "cancelled" });
                const markerSeq = appended.message.seq + 1;
                if (hasMarker) {
                    const turn = await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: { sessionId: session.id, turnId } } });
                    expect.soft(JSON.parse(turn.transcriptAnchorsJson ?? "{}")).toMatchObject({ endSeqInclusive: markerSeq });
                }
                const reasons = (await read())?.attention.reasons;
                if (hasMarker) {
                    expect.soft(reasons).toContain("failed");
                    expect.soft(await inbox()).toBe(1);
                } else {
                    expect(reasons).not.toContain("failed");
                    expect(await inbox()).toBe(0);
                }
                if (scenario === "open permission") expect(reasons).not.toContain("permission_required");
                expect(await look()).toMatchObject({ ok: true });
                expect((await read())?.attention.reasons).not.toContain("failed");
                expect(await inbox()).toBe(0);
                failedWrite = false;
                await observe(now + 2, { applied: false, receipt: { decision: "applied" } });
                await observe(now + 3, { applied: false, receipt: { decision: "duplicate-terminal" } });
                expect(await inbox()).toBe(0);
                const markers = await db.sessionMessage.findMany({ where: { sessionId: session.id, messageRole: "event" } });
                expect.soft(markers.map(marker => ({ localId: marker.localId, seq: marker.seq }))).toEqual(
                    hasMarker ? [{ localId: `${turnId}:turn_failed`, seq: markerSeq }] : [],
                );
            } finally { await app.close(); }
        },
    );

    it("clears only the reading viewer's committed failure anchor and preserves it across unrelated updates and reload", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { encryptionMode: "plain" } });
        await db.accountSessionFollow.create({ data: { accountId: collaborator.id, sessionId: session.id,
            following: true, followPolicy: JSON.stringify({ preset: "everything" }) } });
        await inTx(tx => beginViewerReadTrackingOnFollowEntryInTx({ tx, accountId: collaborator.id,
            sessionId: session.id, wasTracked: false }));
        const read = (accountId: string) => loadSessionViewerProjection({ accountId, sessionId: session.id, authentication });
        const list = async (initialLegacy = false) => listSessionsForAccount({ userId: owner.id, authentication,
            source: initialLegacy ? { kind: "legacy", storage: "active", includeAttention: true } : {
                kind: "query", query: { v: 1, storage: "active", includeInactive: true,
                    scope: "all_accessible", attention: "any", audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, limit: 50 } },
            rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}),
        });
        const failWithoutAssistantOutput = async (turnId: string, observedAt: number) => {
            const base = { v: 1 as const, sessionId: session.id, turnId };
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
                ...base, action: "begin", mutationId: crypto.randomUUID(), observedAt,
            } })).toMatchObject({ ok: true });
            const marker = await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "plain", storagePolicy: "optional",
                content: { t: "plain", v: { role: "agent", content: { type: "acp", agentId: "codex",
                    data: { type: "turn_failed", id: turnId } } } },
                localId: `${turnId}:turn_failed`, sidechainId: null, messageRole: "event", createdAt: new Date(observedAt + 1),
            }));
            expect(marker).toMatchObject({ ok: true });
            if (!marker.ok) throw new Error("failure marker was not committed");
            const seq = marker.message.seq;
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
                ...base, action: "append_transcript_anchors", mutationId: crypto.randomUUID(), observedAt: observedAt + 2,
                transcriptAnchors: { startSeqInclusive: seq, endSeqInclusive: seq, finalAssistantMessageSeq: null },
            } })).toMatchObject({ ok: true });
            expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication, mutation: {
                ...base, action: "fail", mutationId: crypto.randomUUID(), observedAt: observedAt + 3,
                issue: { v: 1, scope: "primary_session", status: "failed", code: "test_failure", source: "unknown",
                    occurredAt: observedAt + 3 },
            } })).toMatchObject({ ok: true });
            return seq;
        };
        const firstSeq = await failWithoutAssistantOutput("first-empty-failure", 100);
        expect(firstSeq).toBeGreaterThan(5);
        // A late historical update is not the current failure's identity.
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: "historical-failure",
            status: "failed", startedAt: 1, updatedAt: 999,
            transcriptAnchorsJson: JSON.stringify({ endSeqInclusive: 5 }) } });
        expect(await read(owner.id)).toMatchObject({ latestFailureSeq: firstSeq, attention: { primary: "failed" } });
        expect((await list())?.sessions.find(row => row.id === session.id)?.viewer)
            .toMatchObject({ latestFailureSeq: firstSeq, attention: { primary: "failed" } });
        expect((await list(true))?.sessions.find(row => row.id === session.id)?.viewer)
            .toMatchObject({ latestFailureSeq: firstSeq, attention: { primary: "failed" } });
        // Reading projections (including peeks) does not acknowledge anything.
        expect(await read(owner.id)).toMatchObject({ attention: { primary: "failed" } });
        expect(await applyViewerReadCursorOperation({ accountId: owner.id, sessionId: session.id,
            operation: { kind: "mark-read" }, authentication })).toMatchObject({ ok: true });
        expect((await read(owner.id))?.attention.reasons).not.toContain("failed");
        expect((await read(collaborator.id))?.attention.reasons).toContain("failed");
        await db.session.update({ where: { id: session.id }, data: { seq: firstSeq + 4, active: false } });
        expect(await read(owner.id)).toMatchObject({ latestFailureSeq: firstSeq });
        expect((await read(owner.id))?.attention.reasons).not.toContain("failed");
        expect((await list())?.sessions.find(row => row.id === session.id)?.viewer?.attention.reasons).not.toContain("failed");
        expect(await applyViewerReadCursorOperation({ accountId: owner.id, sessionId: session.id,
            operation: { kind: "mark-read" }, authentication })).toMatchObject({ ok: true });
        const nextSeq = await failWithoutAssistantOutput("second-empty-failure", 200);
        expect(nextSeq).toBeGreaterThan(firstSeq + 4);
        expect(await read(owner.id)).toMatchObject({ latestFailureSeq: nextSeq, attention: { primary: "failed" } });
        expect(await db.session.findUnique({ where: { id: session.id }, select: { latestTurnStatus: true } }))
            .toEqual({ latestTurnStatus: "failed" });
        await db.sessionTurn.update({ where: { sessionId_turnId: { sessionId: session.id, turnId: "second-empty-failure" } },
            data: { transcriptAnchorsJson: "invalid" } });
        expect(await read(owner.id)).toMatchObject({ latestFailureSeq: null });
        expect((await read(owner.id))?.attention.reasons).not.toContain("failed");
    });

    it.each(["message", "finished_with_message", "request"] as const)(
        "represents an app-closed owner's committed %s effect through the real personal projection without enrollment",
        async kind => {
            const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
            const session = await inTx(tx => createLegacyLayout0SessionInTx(tx, {
                accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", agentState: null,
                encryptionMode: "plain", requestedStorageState: undefined, dataEncryptionKey: null,
            }));
            const read = () => loadSessionViewerProjection({ accountId: owner.id, sessionId: session.id, authentication });
            expect(await read()).toMatchObject({ readState: { state: "tracking", lastViewedSessionSeq: 0 },
                attention: { needsAttention: false } });
            const appendOriginal = async () => {
                expect(await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                    sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "plain", storagePolicy: "optional",
                    content: { t: "plain", v: kind === "finished_with_message"
                        ? { role: "agent", content: { type: "acp", agentId: "codex", data: { type: "task_complete", id: session.id } } }
                        : { role: "user", content: { type: "text", text: "Original source material" } } },
                    localId: crypto.randomUUID(), sidechainId: null, messageRole: kind === "finished_with_message" ? "event" : "user", createdAt: new Date(100),
                }))).toMatchObject({ ok: true });
            };
            if (kind === "message") await appendOriginal();
            else {
                const turnId = crypto.randomUUID();
                const original = { v: 1, sessionId: session.id, turnId };
                expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication,
                    mutation: { ...original, action: "begin", mutationId: crypto.randomUUID(), observedAt: 100 },
                })).toMatchObject({ ok: true, didApply: true });
                if (kind === "finished_with_message") {
                    await appendOriginal();
                    expect(await db.sessionMessage.findFirst({ where: { sessionId: session.id } })).toMatchObject({
                        content: { t: "plain", v: { role: "agent", content: { type: "acp", data: { type: "task_complete" } } } },
                    });
                }
                if (kind === "request") {
                    const requestId = crypto.randomUUID();
                    // Only a running Agent can still be asking.
                    await db.session.update({ where: { id: session.id }, data: { active: true } });
                    expect(await updateSessionAgentState({ actorUserId: owner.id, sessionId: session.id, expectedVersion: 0,
                        agentStateCiphertext: JSON.stringify({ requests: { [requestId]: {
                            kind: "user_action", tool: "AskUserQuestion", arguments: {}, createdAt: 150,
                        } } }), pendingUserActionRequestCount: 1,
                        userActionRequiredOccurrences: [{ sourceTurnId: turnId, requestId, requestKind: "user_action", occurredAt: 150 }],
                    })).toMatchObject({ ok: true });
                } else {
                    const mutation = { ...original, mutationId: crypto.randomUUID(), observedAt: 200 };
                    expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication,
                        mutation: kind === "finished_with_message" ? { ...mutation, action: "complete" } : { ...mutation, action: "fail",
                            issue: { v: 1, scope: "primary_session", status: "failed", code: "test_failure", source: "unknown", occurredAt: 200 } },
                    })).toMatchObject({ ok: true, didApply: true });
                }
            }
            const reason = kind === "message" || kind === "finished_with_message" ? "unread" : "user_action_required";
            expect(await read()).toMatchObject({ attention: { needsAttention: true, reasons: expect.arrayContaining([reason]) } });
            expect(await db.accountSessionFollow.count({ where: { accountId: owner.id, sessionId: session.id } })).toBe(0);
            if (kind === "message" || kind === "finished_with_message") {
                expect(await applyViewerReadCursorOperation({ accountId: owner.id, sessionId: session.id,
                    operation: { kind: "mark-read" }, authentication })).toMatchObject({ ok: true });
                // This source-backed representation is current attention, not historical delivery custody.
                expect(await read()).toMatchObject({ attention: { needsAttention: false } });
            }
        },
    );

    it("lets a tracked view-only reader change its own frontier without changing another Account", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.sessionGrant.updateMany({ where: { principalKind: 'account', sessionId: session.id, accountId: collaborator.id }, data: { accessLevel: "view" } });
        await db.accountSessionFollow.create({ data: { accountId: collaborator.id, sessionId: session.id, following: true, followPolicy: JSON.stringify({ preset: "custom", events: {} }) } });
        await inTx(async (tx) => {
            await beginViewerReadTrackingOnFollowEntryInTx({
                tx,
                accountId: collaborator.id,
                sessionId: session.id,
                wasTracked: false,
            });
        });
        await db.session.update({ where: { id: session.id }, data: { seq: 9 } });

        let frontierReads = 0;
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === "AccountSessionReadState" && request.action.startsWith("find")
                || request.model === "Session" && selectsField(request, "accountReadStates")) frontierReads += 1;
        } });
        try {
            const marked = await applyViewerReadCursorOperation({
                accountId: collaborator.id,
                sessionId: session.id,
                operation: { kind: "mark-read" },
                authentication,
            });
            expect(marked).toMatchObject({ ok: true, didChange: true, lastViewedSessionSeq: 9 });
            expect(frontierReads).toBe(1);
        } finally { stop(); }

        const rows = await db.accountSessionReadState.findMany({
            where: { sessionId: session.id },
            orderBy: { accountId: "asc" },
        });
        const byAccount = new Map(rows.map((row) => [row.accountId, row.lastViewedSessionSeq]));
        expect(byAccount.get(collaborator.id)).toBe(9);
        expect(byAccount.get(owner.id)).toBe(5);
    });

    it.each(["single", "batch"] as const)("publishes the first %s Mark as read to the acting Account", async (entry) => {
        const { collaborator, session } = await createSharedSession({ seq: 5 });
        await db.accountChange.deleteMany();
        const emit = vi.spyOn(eventRouter, "emitUpdate");
        try {
            await withAuthenticatedTestApp(registerSessionReadStateRoutes, async app => {
                const headers = { "x-test-user-id": collaborator.id };
                const response = await app.inject(entry === "single"
                    ? { method: "POST", url: `/v2/sessions/${session.id}/read-state`, headers, payload: { state: "read" } }
                    : { method: "POST", url: "/v2/sessions/read-state", headers, payload: { sessionIds: [session.id] } });
                expect(response.statusCode).toBe(200);
                expect(await db.accountSessionReadState.findUnique({
                    where: { accountId_sessionId: { accountId: collaborator.id, sessionId: session.id } },
                })).toMatchObject({ lastViewedSessionSeq: 5 });
                expect(await db.accountChange.findMany({ select: { accountId: true, kind: true, entityId: true } })).toEqual([
                    { accountId: collaborator.id, kind: "session", entityId: session.id },
                ]);
                expect(emit.mock.calls.filter(([input]) => input.payload.body.t === "account-change")
                    .map(([input]) => input.userId)).toEqual([collaborator.id]);
                expect(entry === "single" ? response.json() : response.json().results[0])
                    .toMatchObject({ success: true, lastViewedSessionSeq: 5, didChange: true });
            });
        } finally { emit.mockRestore(); }
    });

    it("lets an accessible untracked reader mark its own frontier without enrolling it in attention", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.sessionGrant.updateMany({ where: { principalKind: 'account', sessionId: session.id, accountId: collaborator.id }, data: { accessLevel: "view" } });

        const marked = await applyViewerReadCursorOperation({
            accountId: collaborator.id,
            sessionId: session.id,
            operation: { kind: "mark-unread" },
            authentication,
        });

        expect(marked).toMatchObject({ ok: true, didChange: true, readState: "unread", lastViewedSessionSeq: 4 });
        const rows = await db.accountSessionReadState.findMany({ where: { sessionId: session.id } });
        expect(rows.find((row) => row.accountId === collaborator.id)).toMatchObject({ lastViewedSessionSeq: 4 });
        expect(rows.find((row) => row.accountId === collaborator.id)?.unreadSince).toBeInstanceOf(Date);
        expect(rows.find((row) => row.accountId === owner.id)).toMatchObject({ lastViewedSessionSeq: 5, unreadSince: null });

        // The reader's own frontier is visible to that reader; owner-or-Follow
        // tracking still decides attention, badge membership and automatic stamping.
        const viewer = await loadSessionViewerProjection({ accountId: collaborator.id, sessionId: session.id, authentication });
        expect(viewer?.readState).toEqual({ state: "tracking", lastViewedSessionSeq: 4, unreadSince: expect.any(Number) });
        expect(viewer?.attention.needsAttention).toBe(false);

        const read = await applyViewerReadCursorOperation({
            accountId: collaborator.id, sessionId: session.id, operation: { kind: "mark-read" }, authentication,
        });
        expect(read).toMatchObject({ ok: true, didChange: true, readState: "read", lastViewedSessionSeq: 5 });
    });

    it("seeds only the main frontier when an untracked reader marks a Session that has Discussions", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.sessionGrant.updateMany({ where: { principalKind: 'account', sessionId: session.id, accountId: collaborator.id }, data: { accessLevel: "view" } });
        await db.discussion.create({
            data: {
                ownerAccountId: owner.id, encryptionMode: "plain", dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                anchorSessionId: session.id, anchorV1: { kind: "session", sessionId: session.id },
                creationLocalId: crypto.randomUUID(),
                creationEqualityEvidenceV1: { kind: "plainDigest", digest: crypto.randomUUID() },
                createdByAccountId: owner.id,
                titleContent: { t: "plain", v: { v: 1, title: "Topic" } },
                messageSeq: 1,
                lastMessageAt: new Date(),
            },
        });

        const marked = await applyViewerReadCursorOperation({
            accountId: collaborator.id,
            sessionId: session.id,
            operation: { kind: "mark-unread" },
            authentication,
        });

        expect(marked).toMatchObject({ ok: true, didChange: true, lastViewedSessionSeq: 4 });
        // Session read operations cannot enroll an independent Discussion reader.
        expect(await db.discussionReadState.count({
            where: { accountId: collaborator.id, discussion: { anchorSessionId: session.id } },
        })).toBe(0);
    });

    it("never enrolls an untracked reader through an automatic advance or a composed acknowledgement", async () => {
        const { collaborator, session } = await createSharedSession({ seq: 5 });

        expect(await applyViewerReadCursorOperation({
            accountId: collaborator.id, sessionId: session.id, operation: { kind: "advance", lastViewedSessionSeq: 5 }, authentication,
        })).toEqual({ ok: false, error: "session-not-tracked" });
        expect(await inTx((tx) => applyViewerReadCursorOperationInTx(tx, {
            accountId: collaborator.id, sessionId: session.id, operation: { kind: "mark-read" }, authentication,
        }))).toEqual({ ok: false, error: "session-not-tracked" });
        expect(await db.accountSessionReadState.count({
            where: { sessionId: session.id, accountId: collaborator.id },
        })).toBe(0);
    });

    it("serializes the acting viewer on HTTP read success for owners and accessible readers alike", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { seq: 9 } });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        let authenticatedAccountId = owner.id;
        // Authentication is the network boundary; all access, cursor and projection owners stay real.
        app.decorate("authenticate", async (request: FastifyRequest) => {
            request.userId = authenticatedAccountId;
            request.authTokenKind = "account";
            request.authAuthority = "present_user";
        });
        registerSessionReadStateRoutes(app);
        try {
            const url = `/v2/sessions/${session.id}/read-state`;
            const marked = await app.inject({ method: "POST", url, payload: { state: "read" } });
            expect(marked.statusCode).toBe(200);
            expect(marked.json()).toMatchObject({
                success: true, state: "read", lastViewedSessionSeq: 9, didChange: true,
                viewer: { readState: { state: "tracking", lastViewedSessionSeq: 9, unreadSince: null } },
            });
            authenticatedAccountId = collaborator.id;
            const untracked = await app.inject({ method: "POST", url, payload: { state: "unread" } });
            expect(untracked.statusCode).toBe(200);
            expect(untracked.json()).toMatchObject({
                success: true, state: "unread", lastViewedSessionSeq: 8, didChange: true,
                viewer: { readState: { state: "tracking", lastViewedSessionSeq: 8 }, attention: { needsAttention: false } },
            });
            expect(await db.accountSessionReadState.count({ where: { accountId: collaborator.id, sessionId: session.id } })).toBe(1);
            expect(await db.accountSessionReadState.findUnique({
                where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
            })).toMatchObject({ lastViewedSessionSeq: 9, unreadSince: null });
        } finally {
            await app.close();
        }
    });

    it("retires the Team default viewer's private read cursor on access loss", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { encryptionMode: "plain", metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }) } });
        await db.sessionGrant.deleteMany({ where: { sessionId: session.id } });
        const team = await db.team.create({ data: { name: crypto.randomUUID() } });
        try {
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                { teamId: team.id, accountId: collaborator.id, role: "member" },
            ] });
            const grant = { actorAccountId: owner.id, sessionId: session.id, authentication,
                subject: { kind: "team" as const, teamId: team.id }, grant: { accessLevel: "view" as const, canApprovePermissions: false } };
            const addAccess = () => inTx(tx => putSessionAccessGrantInTx(tx, grant));
            const input = { accountId: collaborator.id, sessionId: session.id };
            const read = () => loadSessionViewerProjection({ ...input, authentication });
            expect(await addAccess()).toMatchObject({ ok: true });
            expect(await setSessionAutoFollowPreferences({ accountId: collaborator.id,
                preferences: { assigned: false, direct: false, team: true, group: false } })).toMatchObject({ ok: true });
            expect(await read()).toMatchObject({ readState: { state: "not_started" }, follow: {
                follows: false, notificationLevel: null, defaultRelationships: { team: true },
            } });
            const socket = createAuthenticatedFakeSocket();
            const transport = socket as unknown as Socket;
            sessionUpdateHandler(collaborator.id, transport, { connectionType: "user-scoped", socket: transport, userId: collaborator.id });
            const open = async (lastViewedSessionSeq: number, startTracking = false) => {
                const ack = vi.fn();
                await getSocketHandler(socket, "update-read-cursor")({ sid: session.id, lastViewedSessionSeq, startTracking }, ack);
                return ack.mock.calls[0]?.[0];
            };
            expect(await open(3, true)).toMatchObject({ result: "success",
                viewer: { readState: { state: "tracking", lastViewedSessionSeq: 3, unreadSince: null } } });
            expect(await open(5)).toMatchObject({ result: "success",
                viewer: { readState: { state: "tracking", lastViewedSessionSeq: 5, unreadSince: null } } });
            expect(await db.accountSessionFollow.count({ where: input })).toBe(0);
            let lastOpened = 5;
            await withAuthenticatedTestApp(registerSessionReadBatchRoute, async secondDevice => {
                const reopened = async () => {
                    const response = await secondDevice.inject({ method: "POST", url: "/v2/sessions/read-batch",
                        headers: { "x-test-user-id": collaborator.id, "x-happier-account-stored-content-protocol": "4" },
                        payload: { sessionIds: [session.id], accessProjectionVersion: 1, includeSnapshot: true,
                            includeTurns: false, includeMessages: false } });
                    expect(response.statusCode).toBe(200);
                    return SessionReadBatchResponseV1Schema.parse(response.json()).results[0]?.detail;
                };
                const addMessage = (kind: "message" | "silent" | "sidechain" | "internal") =>
                    inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                        sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "plain", storagePolicy: "optional",
                        content: { t: "plain", v: kind === "silent" || kind === "internal"
                            ? { role: "agent", content: { type: "event", id: kind, data: kind === "silent"
                                ? { type: "context-compaction", phase: "completed", trigger: "idle" }
                                : { type: "agent-state-sharing-degraded", serviceId: "test", code: "test" } } }
                            : { role: "user", content: { type: "text", text: "A new message" } } },
                        localId: crypto.randomUUID(), sidechainId: kind === "sidechain" ? "branch" : null,
                        messageRole: kind === "silent" || kind === "internal" ? "event" : "user", createdAt: new Date(),
                    }));
                for (const kind of ["silent", "sidechain", "internal"] as const) {
                    const written = await addMessage(kind);
                    if (!written.ok) throw new Error("Missing transcript row");
                    expect(await read(), kind).toMatchObject({ readState: { state: "tracking", unreadSince: null } });
                }
                for (const event of ["message", "finished", "failed"] as const) {
                    if (event === "message") {
                        expect(await addMessage("message")).toMatchObject({ ok: true });
                        expect(await read()).toMatchObject({ readState: { state: "tracking", unreadSince: expect.any(Number) } });
                        expect(await addMessage("silent")).toMatchObject({ ok: true });
                    } else {
                        const turn = { v: 1 as const, sessionId: session.id, turnId: crypto.randomUUID() };
                        const beginAt = Date.now();
                        expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication,
                            mutation: { ...turn, action: "begin", mutationId: crypto.randomUUID(), observedAt: beginAt },
                        })).toMatchObject({ ok: true, didApply: true });
                        const marker = await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
                            sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "plain", storagePolicy: "optional",
                            content: { t: "plain", v: { role: "agent", content: { type: "acp", agentId: "codex",
                                data: { type: event === "finished" ? "task_complete" : "turn_failed", id: turn.turnId } } } },
                            localId: crypto.randomUUID(), sidechainId: null, messageRole: "event", createdAt: new Date(beginAt + 1),
                        }));
                        if (!marker.ok) throw new Error("Missing turn marker");
                        const seq = marker.message.seq;
                        if (event === "finished") {
                            await inTx(tx => updateSessionMessageActivityProjection(tx, {
                                sessionId: session.id, created: marker.message, trustedSessionEventType: "ready",
                            }));
                        }
                        expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication,
                            mutation: { ...turn, action: "append_transcript_anchors", mutationId: crypto.randomUUID(), observedAt: beginAt + 2,
                                transcriptAnchors: { startSeqInclusive: seq, endSeqInclusive: seq, finalAssistantMessageSeq: null } },
                        })).toMatchObject({ ok: true, didApply: true });
                        const end = { ...turn, mutationId: crypto.randomUUID(), observedAt: beginAt + 3 };
                        expect(await applySessionTurnMutation({ actorUserId: owner.id, authentication,
                            mutation: event === "finished" ? { ...end, action: "complete" } : { ...end, action: "fail",
                                issue: { v: 1, scope: "primary_session", status: "failed", code: "test_failure",
                                    source: "unknown", occurredAt: end.observedAt } },
                        })).toMatchObject({ ok: true, didApply: true });
                    }
                    const detail = await reopened();
                    expect(detail).toMatchObject({ status: 200, body: { session: { viewer: {
                        readState: { state: "tracking", lastViewedSessionSeq: lastOpened },
                    } } } });
                    if (detail?.status !== 200 || !detail.body.session) throw new Error("Missing Session detail");
                    const nextSeq = detail.body.session.seq - (event === "message" ? 1 : 0);
                    expect(nextSeq).toBeGreaterThan(lastOpened);
                    if (event === "finished") expect(detail.body.session.latestReadyEventSeq).toBeGreaterThan(lastOpened);
                    if (event === "failed") expect(SessionViewerProjectionV1Schema.parse(detail.body.session.viewer).latestFailureSeq)
                        .toBeGreaterThan(lastOpened);
                    expect(await open(nextSeq)).toMatchObject({ result: "success",
                        viewer: { readState: { state: "tracking", lastViewedSessionSeq: nextSeq, unreadSince: null } } });
                    expect(await reopened()).toMatchObject({ status: 200, body: { session: { viewer: {
                        readState: { state: "tracking", lastViewedSessionSeq: nextSeq, unreadSince: null },
                    } } } });
                    lastOpened = nextSeq;
                }
            });
            expect(await inTx(tx => deleteSessionAccessGrantInTx(tx, grant))).toMatchObject({
                ok: true, effects: { revokedAccountIds: [collaborator.id] },
            });
            expect(await db.accountSessionReadState.count({ where: input })).toBe(0);
            expect(await open(lastOpened, true)).toMatchObject({ result: "forbidden" });
            expect(await addAccess()).toMatchObject({ ok: true });
            const regrantedSeq = lastOpened + 4;
            await db.session.update({ where: { id: session.id }, data: { seq: regrantedSeq } });
            expect(await read()).toMatchObject({ readState: { state: "not_started" } });
            expect(await open(regrantedSeq, true)).toMatchObject({ result: "success",
                viewer: { readState: { state: "tracking", lastViewedSessionSeq: regrantedSeq, unreadSince: null } } });
        } finally {
            await db.sessionGrant.deleteMany({ where: { teamId: team.id } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it("keeps a fulfilled Follow Once when an automatic opening starts the private cursor", async () => {
        const { collaborator, session } = await createSharedSession({ seq: 5 });
        const follow = { accountId: collaborator.id, sessionId: session.id };
        const notifyOnce = JSON.stringify(PersistedPersonalFollowOnceV1Schema.parse({
            v: 1, state: "fulfilled", once: { kind: "turn_finished", sourceTurnId: "turn" },
            baseline: SESSION_FOLLOW_ZERO_FRONTIER_V1, occurrence: { event: "ready", agentStateVersion: 1, turnId: "turn" },
        }));
        await db.accountSessionFollow.create({ data: { ...follow, hasPersistentFollow: false, notifyOnce } });
        const socket = createAuthenticatedFakeSocket();
        const transport = socket as unknown as Socket;
        sessionUpdateHandler(collaborator.id, transport, { connectionType: "user-scoped", socket: transport, userId: collaborator.id });
        const update = getSocketHandler(socket, "update-read-cursor");
        const ack = vi.fn();
        await update({ sid: session.id, lastViewedSessionSeq: 2, startTracking: true }, ack);
        expect(ack).toHaveBeenLastCalledWith(expect.objectContaining({ result: "success", lastViewedSessionSeq: 2 }));
        expect(await db.accountSessionFollow.findUnique({ where: { accountId_sessionId: follow } })).toMatchObject({ notifyOnce });

        await update({ sid: session.id, operation: "mark-read" }, ack);
        expect(await db.accountSessionFollow.findUnique({ where: { accountId_sessionId: follow } })).toMatchObject({ notifyOnce: null });
    });

    it("returns private viewer socket acknowledgements for advance and deliberate read operations", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { seq: 9 } });
        // The Socket transport is the boundary; the service, access and projection are real.
        const socket = createAuthenticatedFakeSocket();
        const transport = socket as unknown as Socket;
        sessionUpdateHandler(owner.id, transport, {
            connectionType: "session-scoped", socket: transport, userId: owner.id, sessionId: session.id,
        });
        const handler = getSocketHandler(socket, "update-read-cursor");
        const callback = vi.fn();

        await handler({ sid: session.id, lastViewedSessionSeq: 99 }, callback);
        expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({
            result: "success", lastViewedSessionSeq: 9,
            viewer: expect.objectContaining({ readState: { state: "tracking", lastViewedSessionSeq: 9, unreadSince: null } }),
        }));
        await handler({ sid: session.id, operation: "mark-unread", lastViewedSessionSeq: 99 }, callback);
        expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({
            result: "success", lastViewedSessionSeq: 8, didChange: true, readState: "unread",
            viewer: expect.objectContaining({ readState: { state: "tracking", lastViewedSessionSeq: 8, unreadSince: expect.any(Number) } }),
        }));
        await handler({ sid: session.id, operation: "mark-read" }, callback);
        expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({
            result: "success", lastViewedSessionSeq: 9, didChange: true, readState: "read",
        }));
        expect(await db.accountSessionReadState.count({ where: { accountId: collaborator.id, sessionId: session.id } })).toBe(0);
        expect(await db.accountChange.count({ where: { accountId: collaborator.id, sessionId: session.id } })).toBe(0);
    });

    it.each(["HTTP", "socket"] as const)("acknowledges a saved %s cursor when notification cannot read its projection", async (entry) => {
        const { owner, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { seq: 9 } });
        const headers = { "x-test-user-id": owner.id, "x-happier-account-stored-content-protocol": "4" };
        await withAuthenticatedTestApp(registerSessionReadStateRoutes, async app => {
            let failedProjectionRead = false;
            const restore = observeSqliteRequests({ before: request => {
                if (!failedProjectionRead && request.model === "Session" && request.action === "findFirst"
                    && selectsField(request, "accountReadStates") && selectsField(request, "sessionPins")) {
                    failedProjectionRead = true;
                    throw new Error("test database unavailable for read-cursor notification");
                }
            } });
            const callback = vi.fn();
            let response: { statusCode: number; body: string; json(): unknown } | undefined;
            try {
                if (entry === "HTTP") {
                    response = await app.inject({
                        method: "POST", url: `/v2/sessions/${session.id}/read-state`, headers, payload: { state: "read" },
                    });
                } else {
                    const sender = createAuthenticatedFakeSocket({ id: "cursor-sender" });
                    const socket = sender as unknown as Socket;
                    sessionUpdateHandler(owner.id, socket, { connectionType: "user-scoped", userId: owner.id, socket });
                    await getSocketHandler(sender, "update-read-cursor")({ sid: session.id, operation: "mark-read" }, callback);
                }
            } finally { restore(); }
            expect(failedProjectionRead).toBe(true);
            await withAuthenticatedTestApp(registerSessionReadBatchRoute, async secondDevice => {
                const reopened = await secondDevice.inject({ method: "POST", url: "/v2/sessions/read-batch", headers,
                    payload: { sessionIds: [session.id], accessProjectionVersion: 1, includeSnapshot: true,
                        includeTurns: false, includeMessages: false } });
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(SessionReadBatchResponseV1Schema.parse(reopened.json()).results[0]?.detail).toMatchObject({
                    status: 200, body: { session: { viewer: { readState: { state: "tracking", lastViewedSessionSeq: 9, unreadSince: null } } } },
                });
            });
            if (entry === "HTTP") {
                if (!response) throw new Error("Missing HTTP read cursor response");
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ success: true, state: "read", lastViewedSessionSeq: 9, didChange: true });
            } else {
                expect(callback).toHaveBeenCalledWith(expect.objectContaining({
                    result: "success", readState: "read", lastViewedSessionSeq: 9, didChange: true,
                }));
            }
        });
    });

    it("does not repair missing tracking initialization through an automatic or composed cursor write", async () => {
        const { owner, session } = await createSharedSession({ seq: 5 });
        await db.accountSessionReadState.deleteMany({ where: { accountId: owner.id, sessionId: session.id } });

        const result = await applyViewerReadCursorOperation({
            accountId: owner.id, sessionId: session.id, operation: { kind: "advance", lastViewedSessionSeq: 5 }, authentication,
        });

        expect(result).toEqual({ ok: false, error: "internal" });
        expect(await inTx((tx) => applyViewerReadCursorOperationInTx(tx, {
            accountId: owner.id, sessionId: session.id, operation: { kind: "mark-read" }, authentication,
        }))).toEqual({ ok: false, error: "internal" });
        expect(await db.accountSessionReadState.count({ where: { sessionId: session.id } })).toBe(0);
        expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it("starts a fresh Follow at the current ceiling rather than replaying the interval away", async () => {
        const { collaborator, session } = await createSharedSession({ seq: 5 });
        await inTx(async (tx) => {
            await beginViewerReadTrackingOnFollowEntryInTx({
                tx, accountId: collaborator.id, sessionId: session.id, wasTracked: false,
            });
        });
        await db.session.update({ where: { id: session.id }, data: { seq: 40 } });
        await inTx(async (tx) => {
            await beginViewerReadTrackingOnFollowEntryInTx({
                tx, accountId: collaborator.id, sessionId: session.id, wasTracked: false,
            });
        });

        const row = await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: collaborator.id, sessionId: session.id } },
        });
        expect(row?.lastViewedSessionSeq).toBe(40);
        expect(row?.unreadSince).toBeNull();
    });

    it("preserves an already tracked frontier when Follow entry is re-applied", async () => {
        const { owner, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { seq: 12 } });
        await inTx(async (tx) => {
            await beginViewerReadTrackingOnFollowEntryInTx({
                tx, accountId: owner.id, sessionId: session.id, wasTracked: true,
            });
        });

        const row = await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
        });
        expect(row?.lastViewedSessionSeq).toBe(5);
    });

    it("advances only caught-up cursors on a non-unread message and never creates a row", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await inTx(async (tx) => {
            await beginViewerReadTrackingOnFollowEntryInTx({
                tx, accountId: collaborator.id, sessionId: session.id, wasTracked: false,
            });
        });
        await db.accountSessionReadState.update({
            where: { accountId_sessionId: { accountId: collaborator.id, sessionId: session.id } },
            data: { lastViewedSessionSeq: 2, unreadSince: new Date(1_000) },
        });
        await db.session.update({ where: { id: session.id }, data: { seq: 7 } });

        const advanced = await inTx(async (tx) => await advanceCaughtUpViewerReadCursorsInTx(tx, {
            sessionId: session.id,
            previousVisibleSeq: 5,
            nextVisibleSeq: 7,
        }));

        expect(advanced).toBe(1);
        const rows = await db.accountSessionReadState.findMany({ where: { sessionId: session.id } });
        const byAccount = new Map(rows.map((row) => [row.accountId, row.lastViewedSessionSeq]));
        expect(byAccount.get(owner.id)).toBe(7);
        expect(byAccount.get(collaborator.id)).toBe(2);
        expect(rows).toHaveLength(2);
    });

    it("never regresses a cursor already beyond a non-unread publication transition", async () => {
        const { owner, session } = await createSharedSession({ seq: 12 });

        const advanced = await inTx(tx => advanceCaughtUpViewerReadCursorsInTx(tx, {
            sessionId: session.id,
            previousVisibleSeq: 9,
            nextVisibleSeq: 10,
        }));

        const row = await db.accountSessionReadState.findUniqueOrThrow({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
        });
        expect(row.lastViewedSessionSeq).toBe(12);
        expect(advanced).toBe(0);
    });

    it("stamps the unread-entry instant once per read-to-unread transition", async () => {
        const { owner, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { seq: 6 } });

        const first = new Date(10_000);
        const second = new Date(20_000);
        await inTx(async (tx) => await stampViewerUnreadEntryInTx(tx, {
            sessionId: session.id, visibleSessionSeq: 6, at: first,
        }));
        await inTx(async (tx) => await stampViewerUnreadEntryInTx(tx, {
            sessionId: session.id, visibleSessionSeq: 7, at: second,
        }));

        const row = await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
        });
        expect(row?.unreadSince?.getTime()).toBe(first.getTime());
        expect(row?.lastViewedSessionSeq).toBe(5);
    });

    it("lowers a manual unread frontier and stamps a fresh instant", async () => {
        const { owner, session } = await createSharedSession({ seq: 5 });

        const result = await applyViewerReadCursorOperation({
            accountId: owner.id,
            sessionId: session.id,
            operation: { kind: "mark-unread" },
            authentication,
        });

        expect(result.ok).toBe(true);
        const row = await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
        });
        expect(row?.lastViewedSessionSeq).toBeLessThan(5);
        expect(row?.unreadSince).not.toBeNull();
    });

    it("wakes only the acting Account, never the other reader", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { seq: 9 } });
        await db.accountChange.deleteMany();

        const result = await applySessionReadCursorOperation({
            actorUserId: owner.id,
            sessionId: session.id,
            operation: { kind: "mark-read" },
            authentication,
        });

        expect(result.ok).toBe(true);
        const ownerRead = await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
        });
        expect(ownerRead?.lastViewedSessionSeq).toBe(9);
        const changes = await db.accountChange.findMany({ select: { accountId: true, kind: true, hint: true } });
        expect(changes).toEqual([{
            accountId: owner.id,
            kind: 'session',
            hint: expect.objectContaining({
                lastViewedSessionSeq: 9, teamSharedResourcesAffect: false, teamSharedResourcesUnchangedSinceCursor: 0,
            }),
        }]);
        expect(changes.some((change) => change.accountId === collaborator.id)).toBe(false);
    });

    it("retains the archive cursor when a subsequent private read-state write coalesces onto its row", async () => {
        const { owner, session } = await createSharedSession({ seq: 5 });
        const archivedAt = new Date();
        const where = { accountId_kind_entityId: { accountId: owner.id, kind: 'session', entityId: session.id } };
        await inTx(async tx => {
            await tx.session.update({ where: { id: session.id }, data: { archivedAt } });
            await markAccountChanged(tx, { accountId: owner.id, kind: 'session', entityId: session.id,
                hint: { archivedAt: archivedAt.getTime() }, sessionRowWrittenInTx: true });
        });
        const archived = await db.accountChange.findUniqueOrThrow({ where });
        expect(archived.hint).toMatchObject({ archivedAt: archivedAt.getTime() });
        expect(archived.hint).not.toHaveProperty('teamSharedResourcesUnchangedSinceCursor');

        for (const kind of ['mark-unread', 'mark-read'] as const) {
            const result = await applySessionReadCursorOperation({
                actorUserId: owner.id, sessionId: session.id, operation: { kind }, authentication,
            });
            expect(result).toMatchObject({ ok: true, didChange: true });
        }
        const rows = await db.accountChange.findMany({ where: { accountId: owner.id, kind: 'session', entityId: session.id } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ cursor: archived.cursor + 2, hint: {
            lastViewedSessionSeq: 5, teamSharedResourcesAffect: false, teamSharedResourcesUnchangedSinceCursor: archived.cursor,
        } });
    });

    it("initializes owner tracking in the released creation transaction", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const socket = createAuthenticatedFakeSocket();
        const connection: ClientConnection = {
            connectionType: "user-scoped", userId: owner.id, socket: socket as unknown as Socket,
        };
        eventRouter.addConnection(owner.id, connection);
        try {
            const session = await inTx(tx => createLegacyLayout0SessionInTx(tx, {
                accountId: owner.id, tag: crypto.randomUUID(), metadata: "{}", agentState: null,
                encryptionMode: "plain", requestedStorageState: undefined, dataEncryptionKey: null,
            }));
            expect(await db.accountSessionReadState.findUnique({
                where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
            })).toMatchObject({ lastViewedSessionSeq: 0, unreadSince: null });
            expect(socket.emit).toHaveBeenCalledWith("update", expect.objectContaining({
                body: expect.objectContaining({ t: "new-session", id: session.id,
                    viewer: expect.objectContaining({ readState: { state: "tracking", lastViewedSessionSeq: 0, unreadSince: null } }),
                }),
            }));
        } finally {
            eventRouter.removeConnection(owner.id, connection);
        }
    });

    it("leaves a retained unfollowed frontier inert on source mutations", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await inTx(tx => beginViewerReadTrackingOnFollowEntryInTx({
            tx, accountId: collaborator.id, sessionId: session.id, wasTracked: false,
        }));
        await inTx(tx => advanceCaughtUpViewerReadCursorsInTx(tx, {
            sessionId: session.id, previousVisibleSeq: 5, nextVisibleSeq: 6,
        }));
        await inTx(tx => stampViewerUnreadEntryInTx(tx, {
            sessionId: session.id, visibleSessionSeq: 7, at: new Date(42_000),
        }));
        const rows = await db.accountSessionReadState.findMany({ where: { sessionId: session.id } });
        expect(rows.find(row => row.accountId === collaborator.id)).toMatchObject({ lastViewedSessionSeq: 5, unreadSince: null });
        expect(rows.find(row => row.accountId === owner.id)).toMatchObject({ lastViewedSessionSeq: 6, unreadSince: new Date(42_000) });
    });

    it("routes the released owner metadata cursor hint to the private frontier", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.session.update({ where: { id: session.id }, data: { encryptionMode: "plain", seq: 9 } });
        await db.accountChange.deleteMany();
        const result = await updateSessionMetadata({
            actorUserId: owner.id, sessionId: session.id, expectedVersion: session.metadataVersion,
            metadataCiphertext: "{}", readCursorHintV1: { lastViewedSessionSeq: 9 },
            authentication,
        });
        expect(result.ok).toBe(true);
        expect(await db.accountSessionReadState.findUnique({
            where: { accountId_sessionId: { accountId: owner.id, sessionId: session.id } },
        })).toMatchObject({ lastViewedSessionSeq: 9 });
        expect(await db.accountChange.count({ where: { accountId: collaborator.id } })).toBe(0);
    });

    it("updates tracked unread at the canonical hosted transcript insert without reading new content", async () => {
        const { owner, collaborator, session } = await createSharedSession({ seq: 5 });
        await db.accountSessionFollow.create({ data: { accountId: collaborator.id, sessionId: session.id, following: true, followPolicy: JSON.stringify({ preset: "custom", events: {} }) } });
        await inTx(tx => beginViewerReadTrackingOnFollowEntryInTx({ tx, accountId: collaborator.id, sessionId: session.id, wasTracked: false }));
        const at = new Date(42_000);
        const result = await inTx(tx => writeSessionTranscriptMessageInTx(tx, {
            sessionId: session.id, writeAuthority: "hosted", sessionEncryptionMode: "plain", storagePolicy: "optional",
            content: { t: "plain", v: { role: "user", content: { type: "text", text: "new material" } } },
            localId: crypto.randomUUID(), sidechainId: null, messageRole: "user", createdAt: at,
        }));
        expect(result.ok).toBe(true);
        const rows = await db.accountSessionReadState.findMany({ where: { sessionId: session.id } });
        expect(rows).toHaveLength(2);
        for (const row of rows) {
            expect(row.lastViewedSessionSeq).toBe(5);
            expect(row.unreadSince).toEqual(at);
        }
        expect(rows.map(row => row.accountId)).toEqual(expect.arrayContaining([owner.id, collaborator.id]));
    });
});

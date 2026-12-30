import { beforeEach, describe, expect, it } from "vitest";

import {
    buildUpdateSessionUpdate,
    buildNewMessageUpdate,
    buildMessageUpdatedUpdate,
    createSessionMessage,
    enqueuePendingMessage,
    emitUpdate,
    createSessionRouteTestBuilder,
    createSessionAccessProjectionRelations,
    resetSessionRouteMocks,
} from "./sessionRoutes.testkit";

// Route graph loading is suite setup, outside the request behavior's test budget.
await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");

describe("sessionRoutes v2 messages", () => {
    beforeEach(() => {
        resetSessionRouteMocks();
    });

    it("fetches a message by localId", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        const updatedAt = new Date("2020-01-01T00:00:01.000Z");
        const { txSessionMessageFindFirst } = await import("./sessionRoutes.testkit");
        txSessionMessageFindFirst.mockResolvedValueOnce({
            id: "m1",
            seq: 10,
            localId: "l1",
            sidechainId: "sc-1",
            content: { t: "encrypted", c: "cipher" },
            createdAt,
            updatedAt,
        });

        const route = await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");
        const { response: res } = await route.invoke({
            params: { sessionId: "s1", localId: "l1" },
            headers: {},
            query: {},
        });

        expect(txSessionMessageFindFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ sessionId: "s1", localId: "l1" }),
            select: expect.any(Object),
        }));

        expect(res).toEqual({
            message: {
                id: "m1",
                seq: 10,
                localId: "l1",
                sidechainId: "sc-1",
                content: { t: "encrypted", c: "cipher" },
                accountActor: null,
                createdAt: createdAt.getTime(),
                updatedAt: updatedAt.getTime(),
            },
        });
    });

    it("projects accepted Follow wake status from the same batch event without exposing source observations", async () => {
        const { txSessionMessageFindFirst } = await import("./sessionRoutes.testkit");
        const timestamp = new Date("2020-01-01T00:00:00.000Z");
        txSessionMessageFindFirst.mockResolvedValueOnce({
            id: "wake-message", seq: 11, localId: "session-follow-wake:batch-1",
            messageRole: "non_user", content: { t: "encrypted", c: "cipher" },
            acceptedTurnKind: "followUp", acceptedTurnId: "native-turn-1",
            turnStartWitnessId: "native-turn-1",
            followWakeObservations: [{ sourceSessionId: "private-source" }],
            autonomousExchangeRootSessionId: "private-root-source",
            autonomousExchangeRootLocalId: "private-root-local",
            createdAt: timestamp, updatedAt: timestamp,
        });

        const route = await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");
        const { response } = await route.invoke({
            params: { sessionId: "s1", localId: "session-follow-wake:batch-1" },
            headers: {}, query: {},
        });

        expect(response).toMatchObject({ message: {
            followDeliveryProjection: { status: "woke", reason: null },
        } });
        expect(JSON.stringify(response)).not.toContain("private-source");
        expect(JSON.stringify(response)).not.toContain("private-root-source");

        txSessionMessageFindFirst.mockResolvedValueOnce({
            id: "wake-message", seq: 11, localId: "session-follow-wake:batch-1",
            messageRole: "non_user", content: { t: "encrypted", c: "cipher" },
            acceptedTurnKind: "newTurn", acceptedTurnId: "native-turn-1",
            turnStartWitnessId: null,
            createdAt: timestamp, updatedAt: timestamp,
        });
        const withoutStart = await route.invoke({
            params: { sessionId: "s1", localId: "session-follow-wake:batch-1" },
            headers: {}, query: {},
        });
        expect(withoutStart.response).toMatchObject({ message: {
            followDeliveryProjection: { status: null, reason: null },
        } });

        txSessionMessageFindFirst.mockResolvedValueOnce({
            id: "wake-message", seq: 11, localId: "session-follow-wake:batch-1",
            messageRole: "non_user", content: { t: "encrypted", c: "cipher" },
            acceptedTurnKind: null, acceptedTurnId: null, turnStartWitnessId: null,
            createdAt: timestamp, updatedAt: timestamp,
        });
        const preEffectOrAckUnknown = await route.invoke({
            params: { sessionId: "s1", localId: "session-follow-wake:batch-1" },
            headers: {}, query: {},
        });
        expect(preEffectOrAckUnknown.response).toMatchObject({ message: {
            followDeliveryProjection: { status: null, reason: null },
        } });
    });

    it.each([
        { reason: "withdrawn", targetExecutionRunId: null },
        { reason: "resume_failed", targetExecutionRunId: "run-1" },
        { reason: "provider_accepted", targetExecutionRunId: null },
    ])("returns an owner's retained encrypted input only on exact opt-in ($reason)", async ({ reason, targetExecutionRunId }) => {
        const { txSessionMessageFindFirst, txSessionPendingMessageFindUnique } = await import("./sessionRoutes.testkit");
        const timestamp = new Date("2020-01-01T00:00:00.000Z");
        txSessionMessageFindFirst.mockResolvedValue(null);
        txSessionPendingMessageFindUnique.mockResolvedValue({
            id: "retained-row", localId: "original", status: "discarded", discardedReason: reason,
            targetExecutionRunId, requestedAction: null, deliveryState: null, deliveryBlockedReason: null,
            providerAction: null, replyProgress: null, messageRole: "user", authorAccountId: null,
            content: { t: "encrypted", c: "original-ciphertext" }, createdAt: timestamp, updatedAt: timestamp,
        });
        const route = await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");
        const request = { params: { sessionId: "s1", localId: "original" }, headers: {} };
        const ordinary = await route.invoke({ ...request, query: {} });
        expect(ordinary.reply.code).toHaveBeenCalledWith(404);
        const exactOriginal = await route.invoke({ ...request, query: { include: "retainedInput" } });
        expect(exactOriginal.response).toMatchObject({ message: {
            id: "retained-row", seq: 0, localId: "original", content: { t: "encrypted", c: "original-ciphertext" },
        } });
    });

    it.each([true, false])("includes retained input in a shared transcript read only for its author (author=%s)", async isAuthor => {
        const { txSessionFindUnique, txSessionMessageFindFirst, txSessionPendingMessageFindUnique } = await import("./sessionRoutes.testkit");
        const timestamp = new Date("2020-01-01T00:00:00.000Z");
        txSessionFindUnique.mockResolvedValue({
            ...createSessionAccessProjectionRelations(), id: "s1", accountId: "owner", currentStorageState: "hosted",
            grants: [{ id: "share-u1", principalKind: "account", accountId: "u1", account: { status: "active" },
                teamId: null, teamGroupId: null, effectiveAt: null, requiredByTeamPolicy: false, team: null, teamGroup: null,
                accessLevel: "view", canApprovePermissions: false }],
        });
        txSessionMessageFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
            id: "transcript-row", seq: 1, localId: "original", messageRole: "user", sidechainId: null,
            content: { t: "encrypted", c: "transcript-ciphertext" }, createdAt: timestamp, updatedAt: timestamp,
        });
        txSessionPendingMessageFindUnique.mockResolvedValue({
            id: "retained-row", localId: "original", status: "discarded", targetExecutionRunId: null, requestedAction: null,
            providerAction: null, messageRole: "user", authorAccountId: isAuthor ? "u1" : "another-account",
            content: { t: "encrypted", c: "pending-ciphertext" },
            createdAt: timestamp, updatedAt: timestamp,
        });
        const route = await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");
        const request = { params: { sessionId: "s1", localId: "original" }, headers: {}, query: { include: "retainedInput" } };
        const retained = await route.invoke(request);
        if (isAuthor) {
            expect(retained.response).toMatchObject({ message: {
                id: "retained-row", localId: "original", content: { t: "encrypted", c: "pending-ciphertext" },
            } });
        } else {
            expect(retained.reply.code).toHaveBeenCalledWith(404);
            expect(retained.response).toEqual({ error: "Message not found" });
        }
        expect((await route.invoke(request)).response).toMatchObject({ message: {
            id: "transcript-row", seq: 1, content: { t: "encrypted", c: "transcript-ciphertext" },
        } });
    });

    it("returns 404 when message localId is not found", async () => {
        const { txSessionMessageFindFirst } = await import("./sessionRoutes.testkit");
        txSessionMessageFindFirst.mockResolvedValueOnce(null);

        const route = await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");
        const { reply } = await route.invoke({
            params: { sessionId: "s1", localId: "missing" },
            headers: {},
            query: {},
        });

        expect(reply.code).toHaveBeenCalledWith(404);
        expect(reply.send).toHaveBeenCalledWith({ error: "Message not found" });
    });

    it("cannot fetch an unpublished imported row by local id", async () => {
        const {
            txSessionFindUnique,
            txSessionMessageFindFirst,
        } = await import("./sessionRoutes.testkit");
        txSessionFindUnique.mockResolvedValue({
            ...createSessionAccessProjectionRelations(),
            id: "s1",
            accountId: "u1",
            seq: 7,
            currentStorageState: "snapshot_complete",
            acceptedThroughServerSeq: null,
            materializationPublicationId: "publication-1",
            materializedThroughSourceAt: 1_700_000_000_000n,
            publishedThroughServerSeq: 7,
        });
        txSessionMessageFindFirst.mockResolvedValueOnce(null);

        const route = await createSessionRouteTestBuilder("GET", "/v2/sessions/:sessionId/messages/by-local-id/:localId");
        const { reply } = await route.invoke({
            params: { sessionId: "s1", localId: "private-row" },
            headers: {},
            query: {},
        });

        expect(txSessionMessageFindFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                sessionId: "s1",
                localId: "private-row",
                seq: { lte: 7 },
            }),
        }));
        expect(reply.code).toHaveBeenCalledWith(404);
    });

    it("creates a message via service and emits updates using returned cursors", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: { id: "m1", seq: 10, localId: "l1", content: { t: "encrypted", c: "c" }, createdAt, updatedAt: createdAt },
            recipientCursors: [
                { accountId: "u1", cursor: 111 },
                { accountId: "u2", cursor: 222 },
            ],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        const { response: res } = await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "l1" },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "l1",
            sidechainId: null,
        }));

        expect(buildNewMessageUpdate).toHaveBeenCalledTimes(2);
        expect(buildNewMessageUpdate).toHaveBeenCalledWith(expect.anything(), "s1", 111, expect.any(String));
        expect(buildNewMessageUpdate).toHaveBeenCalledWith(expect.anything(), "s1", 222, expect.any(String));
        expect(emitUpdate).toHaveBeenCalledTimes(2);

        expect(res).toEqual({
            didWrite: true,
            message: { id: "m1", seq: 10, localId: "l1", createdAt: createdAt.getTime() },
        });
    });

    it("does not let an authenticated public caller opt out of Account admission for a user-looking transcript row", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: { id: "m1", seq: 10, localId: "l1", content: { t: "encrypted", c: "c" }, createdAt, updatedAt: createdAt },
            recipientCursors: [],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "l1", messageRole: "user", transcriptOnly: true },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            messageRole: "user",
            inputAdmission: "authenticatedAccount",
            authentication: expect.any(Object),
        }));
    });

    it("emits trusted write-service attention impact with new-message updates", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        const attentionImpact = {
            affectsUnread: false,
            affectsMeaningfulActivity: false,
        };
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            attentionImpact,
            message: {
                id: "m1",
                seq: 10,
                localId: "agent-quota-wait:openai-codex:happier:reset_at_100",
                messageRole: "event",
                content: { t: "encrypted", c: "c" },
                createdAt,
                updatedAt: createdAt,
            },
            recipientCursors: [
                { accountId: "u1", cursor: 111 },
            ],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: {
                ciphertext: "cipher",
                localId: "agent-quota-wait:openai-codex:happier:reset_at_100",
                messageRole: "event",
            },
        });

        expect(buildNewMessageUpdate).toHaveBeenCalledWith(
            expect.anything(),
            "s1",
            111,
            expect.any(String),
            { attentionImpact },
        );
    });

    it("ignores public ready hints when creating a message", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: { id: "m-ready", seq: 10, localId: "ready-local", content: { t: "encrypted", c: "c" }, createdAt, updatedAt: createdAt },
            recipientCursors: [
                { accountId: "u1", cursor: 111 },
                { accountId: "u2", cursor: 222 },
            ],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "ready-local", messageRole: "event", sessionEventType: "ready" },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "ready-local",
            sidechainId: null,
            messageRole: "event",
            trustedSessionEventType: "ready",
        }));
        expect(buildNewMessageUpdate).toHaveBeenCalledTimes(2);
        expect(buildUpdateSessionUpdate).not.toHaveBeenCalled();
        expect(emitUpdate).toHaveBeenCalledTimes(2);
    });

    it("does not forward public unread suppression hints to the message write service", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: { id: "m1", seq: 10, localId: "l1", content: { t: "encrypted", c: "c" }, createdAt, updatedAt: createdAt },
            recipientCursors: [],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: {
                ciphertext: "cipher",
                localId: "l1",
                attentionImpact: {
                    affectsUnread: false,
                    affectsMeaningfulActivity: false,
                },
                affectsUnread: false,
            },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "l1",
            sidechainId: null,
        }));
    });

    it("forwards sidechainId to the message write service when provided", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: { id: "m1", seq: 10, localId: "l1", sidechainId: "sc-1", content: { t: "encrypted", c: "c" }, createdAt, updatedAt: createdAt },
            recipientCursors: [],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "l1", sidechainId: "sc-1" },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "l1",
            sidechainId: "sc-1",
        }));
    });

    it("keeps the public human HTTP send on authenticated Account admission", async () => {
        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "l1", messageRole: "user" },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "l1",
            messageRole: "user",
            inputAdmission: "authenticatedAccount",
        }));
        expect(enqueuePendingMessage).not.toHaveBeenCalled();
    });

    it("forwards unsupported messageRole metadata without rejecting the write", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: {
                id: "m1",
                seq: 10,
                localId: "l1",
                sidechainId: null,
                messageRole: null,
                content: { t: "encrypted", c: "c" },
                createdAt,
                updatedAt: createdAt,
            },
            recipientCursors: [],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        const { reply } = await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "l1", messageRole: "future-role" },
        });

        expect(reply.code).not.toHaveBeenCalledWith(400);
        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "l1",
            messageRole: "future-role",
        }));
    });

    it("emits message-updated when the service updates an existing message row", async () => {
        const createdAt = new Date("2020-01-01T00:00:00.000Z");
        const updatedAt = new Date("2020-01-01T00:00:01.000Z");

        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: false,
            didUpdate: true,
            message: {
                id: "m1",
                seq: 10,
                localId: "l1",
                sidechainId: null,
                content: { t: "encrypted", c: "c" },
                createdAt,
                updatedAt,
            },
            recipientCursors: [{ accountId: "u1", cursor: 111 }],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        const { response: res } = await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "l1" },
        });

        expect(buildNewMessageUpdate).not.toHaveBeenCalled();
        expect(buildMessageUpdatedUpdate).toHaveBeenCalledTimes(1);
        expect(buildMessageUpdatedUpdate).toHaveBeenCalledWith(expect.anything(), "s1", 111, expect.any(String));
        expect(emitUpdate).toHaveBeenCalledTimes(1);

        expect(res).toEqual({
            didWrite: false,
            didUpdate: true,
            message: { id: "m1", seq: 10, localId: "l1", createdAt: createdAt.getTime() },
        });
    });

    it("uses Idempotency-Key header as localId when body.localId is missing", async () => {
        const createdAt = new Date(1);
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: false,
            didUpdate: false,
            message: { id: "m1", seq: 10, localId: "idem-1", content: { t: "encrypted", c: "c" }, sidechainId: null, createdAt, updatedAt: createdAt },
            recipientCursors: [],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        const { reply } = await route.invoke({
            params: { sessionId: "s1" },
            headers: { "idempotency-key": "idem-1" },
            body: { ciphertext: "cipher" },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            ciphertext: "cipher",
            localId: "idem-1",
            sidechainId: null,
        }));
        expect(emitUpdate).not.toHaveBeenCalled();

        expect(reply.send).toHaveBeenCalledWith({
            didWrite: false,
            message: { id: "m1", seq: 10, localId: "idem-1", createdAt: createdAt.getTime() },
        });
    });

    it("accepts plain content writes and forwards them to the service", async () => {
        const createdAt = new Date(1);
        createSessionMessage.mockResolvedValue({
            ok: true,
            didWrite: true,
            didUpdate: false,
            message: { id: "m1", seq: 10, localId: null, sidechainId: null, content: { t: "plain", v: { type: "user", text: "hi" } }, createdAt, updatedAt: createdAt },
            recipientCursors: [{ accountId: "u1", cursor: 111 }],
        });

        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        const { response: res } = await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { content: { t: "plain", v: { type: "user", text: "hi" } } },
        });

        expect(createSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
            actorUserId: "u1",
            sessionId: "s1",
            content: { t: "plain", v: { type: "user", text: "hi" } },
            localId: null,
            sidechainId: null,
        }));

        expect(res).toEqual({
            didWrite: true,
            message: { id: "m1", seq: 10, localId: null, createdAt: createdAt.getTime() },
        });
    });

    it("rejects a reserved Agent-transition divider localId before reaching the message owner", async () => {
        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");

        const viaBody = await route.invoke({
            params: { sessionId: "s1" },
            headers: {},
            body: { ciphertext: "cipher", localId: "agent-transition:submitted-1" },
        });
        expect(viaBody.reply.code).toHaveBeenCalledWith(400);

        // The idempotency-key header is the other way a localId reaches the owner.
        const viaHeader = await route.invoke({
            params: { sessionId: "s1" },
            headers: { "idempotency-key": "agent-transition:submitted-2" },
            body: { ciphertext: "cipher" },
        });
        expect(viaHeader.reply.code).toHaveBeenCalledWith(400);

        expect(createSessionMessage).not.toHaveBeenCalled();
    });

    it("maps service errors to status codes", async () => {
        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");

        createSessionMessage.mockResolvedValueOnce({ ok: false, error: "invalid-params" });
        const r1 = await route.invoke({ params: { sessionId: "s1" }, headers: {}, body: { ciphertext: "" } });
        expect(r1.reply.code).toHaveBeenCalledWith(400);

        createSessionMessage.mockResolvedValueOnce({ ok: false, error: "forbidden" });
        const r2 = await route.invoke({ params: { sessionId: "s1" }, headers: {}, body: { ciphertext: "x" } });
        expect(r2.reply.code).toHaveBeenCalledWith(403);

        createSessionMessage.mockResolvedValueOnce({ ok: false, error: "session-not-found" });
        const r3 = await route.invoke({ params: { sessionId: "s1" }, headers: {}, body: { ciphertext: "x" } });
        expect(r3.reply.code).toHaveBeenCalledWith(404);
    });

    it("includes a stable error code when the service provides one for invalid-params", async () => {
        const route = await createSessionRouteTestBuilder("POST", "/v2/sessions/:sessionId/messages");
        createSessionMessage.mockResolvedValueOnce({
            ok: false,
            error: "invalid-params",
            code: "session_encryption_mode_mismatch",
        });

        const { reply } = await route.invoke({ params: { sessionId: "s1" }, headers: {}, body: { ciphertext: "x" } });

        expect(reply.code).toHaveBeenCalledWith(400);
        expect(reply.send).toHaveBeenCalledWith({
            error: "Invalid parameters",
            code: "session_encryption_mode_mismatch",
        });
    });
});

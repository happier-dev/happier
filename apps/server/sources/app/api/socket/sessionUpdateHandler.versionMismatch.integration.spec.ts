import { beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateMetadataAckResponseSchema, UpdateStateAckResponseSchema } from "@happier-dev/protocol/updates";
import { createAuthenticatedFakeSocket, getSocketHandler } from "../testkit/socketHarness";

const updateSessionMetadata = vi.fn();
const updateSessionAgentState = vi.fn();
vi.mock("@/app/session/sessionWriteService", () => ({
    createSessionMessage: vi.fn(),
    updateSessionMetadata: (...args: any[]) => updateSessionMetadata(...args),
    updateSessionAgentState: (...args: any[]) => updateSessionAgentState(...args),
}));

vi.mock("@/app/events/eventRouter", () => ({
    eventRouter: { emitUpdate: vi.fn() },
    buildUpdateSessionUpdate: vi.fn(),
    buildNewMessageUpdate: vi.fn(),
    buildSessionActivityEphemeral: vi.fn(),
}));

vi.mock("@/utils/keys/randomKeyNaked", () => ({ randomKeyNaked: vi.fn(() => "id") }));
vi.mock("@/utils/logging/log", () => ({ log: vi.fn() }));
vi.mock("@/app/monitoring/metrics/index", () => ({
    sessionAliveEventsCounter: { inc: vi.fn() },
    socketMessageAckCounter: { inc: vi.fn() },
    websocketEventsCounter: { inc: vi.fn() },
}));
vi.mock("@/app/presence/sessionCache", () => ({
    activityCache: { isSessionValid: vi.fn(async () => true), queueSessionUpdate: vi.fn() },
}));

describe("sessionUpdateHandler version-mismatch responses", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("returns current metadata (not the attempted value) on version-mismatch", async () => {
        updateSessionMetadata.mockResolvedValueOnce({
            ok: false,
            error: "version-mismatch",
            current: { version: 5, metadata: "mCurrent" },
        });

        const { sessionUpdateHandler } = await import("./sessionUpdateHandler");
        const socket = createAuthenticatedFakeSocket();
        sessionUpdateHandler("u1", socket as any, { connectionType: "session-scoped", socket: socket as any, userId: "u1", sessionId: "s1" } as any);

        const handler = getSocketHandler(socket, "update-metadata");
        const cb = vi.fn();
        await handler({ sid: "s1", metadata: "mAttempt", expectedVersion: 4 }, cb);

        expect(cb).toHaveBeenCalledWith({ result: "version-mismatch", version: 5, metadata: "mCurrent" });
        UpdateMetadataAckResponseSchema.parse(cb.mock.calls[0][0]);
    });

    it("returns current agentState (not the attempted value) on version-mismatch", async () => {
        updateSessionAgentState.mockResolvedValueOnce({
            ok: false,
            error: "version-mismatch",
            current: { version: 5, agentState: "aCurrent" },
        });

        const { sessionUpdateHandler } = await import("./sessionUpdateHandler");
        const socket = createAuthenticatedFakeSocket();
        sessionUpdateHandler("u1", socket as any, { connectionType: "session-scoped", socket: socket as any, userId: "u1", sessionId: "s1" } as any);

        const handler = getSocketHandler(socket, "update-state");
        const cb = vi.fn();
        await handler({ sid: "s1", agentState: "aAttempt", expectedVersion: 4 }, cb);

        expect(cb).toHaveBeenCalledWith({ result: "version-mismatch", version: 5, agentState: "aCurrent" });
        UpdateStateAckResponseSchema.parse(cb.mock.calls[0][0]);
    });

    it("returns error (not version-mismatch) when current state is missing", async () => {
        updateSessionMetadata.mockResolvedValueOnce({
            ok: false,
            error: "version-mismatch",
            current: null,
        });

        const { sessionUpdateHandler } = await import("./sessionUpdateHandler");
        const socket = createAuthenticatedFakeSocket();
        sessionUpdateHandler("u1", socket as any, { connectionType: "session-scoped", socket: socket as any, userId: "u1", sessionId: "s1" } as any);

        const handler = getSocketHandler(socket, "update-metadata");
        const cb = vi.fn();
        await handler({ sid: "s1", metadata: "mAttempt", expectedVersion: 4 }, cb);

        expect(cb).toHaveBeenCalledWith({ result: "error" });
    });

    it.each([
        {
            event: "update-metadata",
            payload: { sid: "s1", metadata: "legacy-whole-bag", expectedVersion: 4 },
            write: updateSessionMetadata,
        },
        {
            event: "update-state",
            payload: { sid: "s1", agentState: "legacy-owner-state", expectedVersion: 4 },
            write: updateSessionAgentState,
        },
    ])("returns the typed privacy-upgrade acknowledgement from $event", async ({ event, payload, write }) => {
        write.mockResolvedValueOnce({
            ok: false,
            error: "metadata_privacy_upgrade_required",
        });

        const { sessionUpdateHandler } = await import("./sessionUpdateHandler");
        const socket = createAuthenticatedFakeSocket();
        sessionUpdateHandler("u1", socket as any, { connectionType: "session-scoped", socket: socket as any, userId: "u1", sessionId: "s1" } as any);

        const handler = getSocketHandler(socket, event);
        const cb = vi.fn();
        await handler(payload, cb);

        expect(cb).toHaveBeenCalledWith({
            result: "metadata_privacy_upgrade_required",
        });
    });
});

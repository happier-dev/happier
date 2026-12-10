import type { Server, Socket } from "socket.io";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  presenceInFlight: 0,
  presencePeak: 0,
  emitInFlight: 0,
  emitPeak: 0,
}));

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

vi.mock("@/storage/prisma", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/storage/prisma")>()),
  getActivePrismaRuntime: () => ({ DbNull: Symbol("DbNull") }),
}));
vi.mock("@/storage/db", () => ({
  db: {
    account: {
      findMany: vi.fn(async () => {
        await delay(20);
        return Array.from({ length: 6 }, (_, i) => ({
          id: `u-${i}`,
          firstName: `U${i}`,
          lastName: null,
          username: `u${i}`,
          avatar: null,
        }));
      }),
    },
  },
  getActivePrismaRuntime: () => ({ DbNull: Symbol("DbNull") }),
}));
vi.mock("@/app/session/access/sessionAccess", () => ({
  SESSION_DELIVERY_ACCESS_ACCOUNT_BATCH_SIZE: 50,
  SESSION_ACCESS_SESSION_BATCH_SIZE: 50,
  readSessionDeliveryAccessInTx: vi.fn(async (_db: unknown, i: { recipientAccountIds: readonly string[] }) => {
    await delay(20);
    return new Map(i.recipientAccountIds.map((id) => [id, { sessionId: "s-1", accountId: id }]));
  }),
  isSessionDeliveryAccessBatchCurrentInTx: vi.fn(async () => true),
  resolveSessionAccessForOperation: vi.fn(async () => {
    state.presenceInFlight += 1;
    if (state.presenceInFlight > state.presencePeak) state.presencePeak = state.presenceInFlight;
    await delay(20);
    state.presenceInFlight -= 1;
    return { status: "allowed" as const, access: { capabilities: { readTranscript: true, submitAgentInput: true } } };
  }),
  resolveSessionAccessDecisionsForSessionsInTx: vi.fn(async () => new Map()),
}));
vi.mock("@/app/artifacts/artifactAccessService", () => ({
  readArtifactPresenceViewersInTx: vi.fn(async (_db: unknown, i: { accountIds: readonly string[] }) => {
    await delay(20);
    return new Set(i.accountIds);
  }),
}));
vi.mock("@/app/session/pending/publishPendingMutation", () => ({
  emitPendingChanged: vi.fn(async () => {
    state.emitInFlight += 1;
    if (state.emitInFlight > state.emitPeak) state.emitPeak = state.emitInFlight;
    await delay(20);
    state.emitInFlight -= 1;
  }),
}));
vi.mock("@/app/session/pending/applyPendingSessionStateChange", () => ({
  applyPendingSessionStateChange: vi.fn(async () => ({
    pendingCount: 0,
    pendingBlockedCount: 0,
    pendingVersion: 2,
    recipientCursors: [],
  })),
}));
vi.mock("@/app/session/changeTracking/markAccountChangesForSessionAccounts", () => ({
  resolveSessionAccountChangePublications: () => [],
}));
vi.mock("@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx", () => ({
  acquireSessionAccountCursorLocksInTx: vi.fn(async () => {}),
}));
vi.mock("@/app/session/messages/readAutonomousExchangeSourceRoot", () => ({
  isAutonomousExchangeRootReceiptForAccount: () => true,
}));
vi.mock("@/storage/inTx", () => ({
  inReadSnapshot: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  inTx: async <T,>(fn: (tx: unknown) => Promise<T>) => {
    const res = await fn({
      sessionMessage: {
        findUnique: async () => ({
          id: "root-msg",
          rowRevision: BigInt(1),
          autonomousExchangeState: { v: 1, observedStarts: 1, pauseAtStarts: 1, stopped: false, afterTurns: 1 },
          inputAdmissionReceipt: { v: 1 },
          autonomousExchangeRootSessionId: "s-root",
          autonomousExchangeRootLocalId: "loc-root",
          session: { accountId: "acc-1", archivedAt: null },
        }),
        updateMany: async () => ({ count: 1 }),
      },
      sessionPendingMessage: {
        findMany: async () =>
          Array.from({ length: 5 }, (_, i) => ({
            id: `pm-${i}`,
            sessionId: `s-dep-${i}`,
            localId: `l-${i}`,
            targetExecutionRunId: null,
            deliveryState: "blocked",
          })),
        updateMany: async () => ({ count: 5 }),
      },
    });
    return typeof res === "object" && res !== null && "__txResult" in res
      ? (res as { __txResult: () => T }).__txResult()
      : res;
  },
  transactionResult: <T,>(fn: () => T) => ({ __txResult: fn }),
  TransactionReplayRequiredError: class extends Error {},
}));

import { createSessionHumanPresenceService } from "./sessionHumanPresenceService";
import { sessionHumanPresenceLocationRoom } from "./sessionHumanPresenceRooms";
import { controlAutonomousExchange } from "../pending/autonomousExchangeControl";

describe("W80 Server Sessions pooled/post-tx concurrency cost contracts", () => {
  it("projects human presence viewers with concurrent pooled credential checks", async () => {
    state.presenceInFlight = 0;
    state.presencePeak = 0;
    const sessionRoom = sessionHumanPresenceLocationRoom({ sessionId: "s-1" });
    let emittedResolve!: () => void;
    const emittedDone = new Promise<void>((r) => {
      emittedResolve = r;
    });
    const socketsMap = new Map<string, Socket>();
    const roomSockets = Array.from({ length: 6 }, (_, i) => {
      const sock = {
        id: `sock-${i}`,
        connected: true,
        data: {
          clientType: "user-scoped",
          userId: `u-${i}`,
          authAuthority: "present_user",
          authTokenKind: "account",
          authenticationEvidence: [],
        },
        rooms: new Set([`sock-${i}`, sessionRoom]),
        emit: vi.fn(),
        leave: vi.fn(async () => {}),
        join: vi.fn(async () => {}),
      } as unknown as Socket;
      socketsMap.set(sock.id, sock);
      return sock;
    });
    const io = {
      sockets: {
        sockets: socketsMap,
        adapter: { rooms: new Map([[sessionRoom, new Set(roomSockets.map((s) => s.id))]]), on: vi.fn(), off: vi.fn() },
      },
      in: vi.fn(() => ({ fetchSockets: async () => roomSockets })),
      to: vi.fn(() => ({ emit: () => emittedResolve() })),
      on: vi.fn(),
      off: vi.fn(),
    } as unknown as Server;
    const svc = createSessionHumanPresenceService({ io });
    svc.schedule([{ sessionId: "s-1" }]);
    await emittedDone;
    svc.close();
    expect(state.presencePeak).toBe(6);
  });

  it("fans out post-tx emitPendingChanged publications concurrently in controlAutonomousExchange", async () => {
    state.emitInFlight = 0;
    state.emitPeak = 0;
    await controlAutonomousExchange({
      actorUserId: "acc-1",
      sessionId: "s-root",
      originInputLocalId: "loc-root",
      request: { control: "stop", observedRevision: "session-message-row-revision:v1:1" },
    });
    expect(state.emitPeak).toBe(5);
  });
});

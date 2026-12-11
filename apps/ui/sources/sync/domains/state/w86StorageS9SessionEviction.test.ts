import { beforeEach, describe, expect, it, vi } from "vitest";

const storeMap = vi.hoisted(() => new Map<string, string>());
const trimCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("react-native-mmkv", () => ({
  MMKV: class {
    getString(key: string) {
      return storeMap.get(key);
    }
    set(key: string, value: string) {
      storeMap.set(key, String(value));
    }
    delete(key: string) {
      storeMap.delete(key);
    }
    getAllKeys() {
      return [...storeMap.keys()];
    }
    clearAll() {
      storeMap.clear();
    }
    trim() {
      trimCalls.count += 1;
    }
  },
}));

import {
  clearPersistence,
  loadExternalSessionTailCursor,
  loadSessionDrafts,
  loadSessionLastViewed,
  loadSessionMaterializedMaxSeqById,
  loadSessionModelModes,
  loadSessionModelModeUpdatedAts,
  loadSessionPermissionModes,
  loadSessionPermissionModeUpdatedAts,
  loadSessionReviewCommentsDrafts,
  saveExternalSessionTailCursor,
  saveSessionDrafts,
  saveSessionLastViewed,
  saveSessionMaterializedMaxSeqById,
  saveSessionModelModes,
  saveSessionModelModeUpdatedAts,
  saveSessionPermissionModes,
  saveSessionPermissionModeUpdatedAts,
  saveSessionReviewCommentsDrafts,
} from "@/sync/domains/state/persistence";
import { loadRawSessionDraftValues, saveRawSessionDraftValues } from "@/sync/domains/state/sessionDraftValuesPersistence";
import { readPersistedSessionViewport, upsertPersistedSessionViewport } from "@/sync/domains/state/sessionViewportPersistence";
import { readPersistedSessionMessagePins, savePersistedSessionMessagePins } from "@/sync/domains/state/sessionMessagePinsPersistence";

async function createHarness() {
  const { storage } = await import("@/sync/domains/state/storage");
  return { domain: storage.getState() };
}
function _unused() {
  let state: any = {
    sessions: {},
    sessionListIndexByServerId: {},
    sessionListRowsByServerId: {},
    concurrentSessionListCacheByServerId: {},
    sessionScmStatus: {},
    sessionLastViewed: {},
    sessionRepositoryTreeExpandedPathsBySessionId: {},
    workspaceRepositoryTreeExpandedPathsByWorkspaceCacheKey: {},
    reviewCommentsDraftsBySessionId: {},
    reviewCommentsDraftsByWorkspaceCacheKey: {},
    isDataReady: false,
    machines: {},
    machineDisplayById: {},
    sessionMessages: {},
    sessionMessageToolVersion: 0,
    settings: {},
    deletedSessionIds: {},
  };
  const get = () => state;
  const set = (updater: any) => {
    const next = typeof updater === "function" ? updater(state) : updater;
    state = { ...state, ...next };
  };
  return { get, set };
}

describe("W86-P03-S9: UI deleted-session MMKV eviction + mmkv.trim()", () => {
  beforeEach(() => {
    storeMap.clear();
    trimCalls.count = 0;
    clearPersistence();
  });

  it("evicts all per-session persisted MMKV entries on deleteSession and invokes mmkv.trim() when bytes are freed", async () => {
    const scope = { serverId: "srv-w86", accountId: "acc-w86" } as const;
    const { domain } = await createHarness();
    domain.activateSessionLocalStateScope(scope);

    const drafts: Record<string, string> = {};
    const permModes: Record<string, any> = {};
    const permUpdated: Record<string, number> = {};
    const modelModes: Record<string, string> = {};
    const modelUpdated: Record<string, number> = {};
    const lastViewed: Record<string, number> = {};
    const maxSeq: Record<string, number> = {};
    const draftValues: Record<string, Record<string, { v: number; updatedAt: number; value: unknown }>> = {};
    const reviewDrafts: Record<string, any[]> = {};

    const deletedIds = Array.from({ length: 20 }, (_, i) => `sess-del-${i}`);
    const liveIds = ["sess-live-0", "sess-live-1"];
    for (const id of [...deletedIds, ...liveIds]) {
      drafts[id] = `unsent draft for ${id} `.repeat(20);
      permModes[id] = "yolo";
      permUpdated[id] = 1_000;
      modelModes[id] = "claude-sonnet";
      modelUpdated[id] = 1_000;
      lastViewed[id] = 2_000;
      maxSeq[id] = 42;
      draftValues[id] = { prompt: { v: 1, updatedAt: 1_000, value: "hello" } };
      reviewDrafts[id] = [{
        id: `rc-${id}`,
        filePath: "src/app.ts",
        source: "file",
        anchor: { kind: "fileLine", startLine: 1 },
        snapshot: { selectedLines: ["line 1"], beforeContext: [], afterContext: [] },
        body: "check this",
        createdAt: 1_000,
      }];
      upsertPersistedSessionViewport(id, {
        isPinned: false,
        anchor: null,
        offsetY: 120,
        lastUpdatedAt: 1_000,
      }, scope);
      savePersistedSessionMessagePins(id, [{
        version: 1,
        sessionId: id,
        seq: 10,
        transcriptBlockIndex: 0,
        routeMessageId: "server:m-1",
        role: "user",
        pinnedAtMs: 1_000,
        label: null,
      }], scope);
      saveExternalSessionTailCursor(id, "happier_external_cursor_v1:dGFpbC1i", {
        accountId: scope.accountId,
        serverScope: scope.serverId,
        instanceId: "inst-1",
      });
    }

    saveSessionDrafts(drafts, scope);
    saveSessionPermissionModes(permModes, scope);
    saveSessionPermissionModeUpdatedAts(permUpdated, scope);
    saveSessionModelModes(modelModes, scope);
    saveSessionModelModeUpdatedAts(modelUpdated, scope);
    saveSessionLastViewed(lastViewed, scope);
    saveSessionMaterializedMaxSeqById(maxSeq, scope);
    saveRawSessionDraftValues(draftValues, scope);
    saveSessionReviewCommentsDrafts(reviewDrafts, scope);

    const bytesBefore = [...storeMap.values()].reduce((acc, v) => acc + v.length, 0);
    trimCalls.count = 0;

    for (const id of deletedIds) {
      domain.deleteSession(id);
    }
    const trimsAfterDeletes = trimCalls.count;

    // Deleting an unknown session with no persisted entries must NOT call trim().
    trimCalls.count = 0;
    domain.deleteSession("sess-never-persisted");
    const trimsOnNoopDelete = trimCalls.count;

    const bytesAfter = [...storeMap.values()].reduce((acc, v) => acc + v.length, 0);

    const remainingDraftKeys = Object.keys(loadSessionDrafts(scope)).sort();
    const remainingMaxSeqKeys = Object.keys(loadSessionMaterializedMaxSeqById(scope)).sort();
    const remainingDraftValueKeys = Object.keys(loadRawSessionDraftValues(scope)).sort();
    const remainingPermKeys = Object.keys(loadSessionPermissionModes(scope)).sort();
    const remainingModelKeys = Object.keys(loadSessionModelModes(scope)).sort();
    const remainingLastViewedKeys = Object.keys(loadSessionLastViewed(scope)).sort();
    const remainingReviewDraftKeys = Object.keys(loadSessionReviewCommentsDrafts(scope)).sort();
    const deletedViewport = readPersistedSessionViewport("sess-del-0", scope);
    const liveViewport = readPersistedSessionViewport("sess-live-0", scope);
    const deletedPins = readPersistedSessionMessagePins("sess-del-0", scope);
    const livePins = readPersistedSessionMessagePins("sess-live-0", scope);
    const deletedTailCursor = loadExternalSessionTailCursor("sess-del-0", {
      accountId: scope.accountId,
      serverScope: scope.serverId,
      instanceId: "inst-1",
    });
    const liveTailCursor = loadExternalSessionTailCursor("sess-live-0", {
      accountId: scope.accountId,
      serverScope: scope.serverId,
      instanceId: "inst-1",
    });

    console.info("W86_S9_UI_SESSION_EVICTION", JSON.stringify({
      bytesBefore,
      bytesAfter,
      trimsAfterDeletes,
      trimsOnNoopDelete,
      remainingDraftCount: remainingDraftKeys.length,
      remainingMaxSeqCount: remainingMaxSeqKeys.length,
      remainingDraftValuesCount: remainingDraftValueKeys.length,
      deletedViewportPresent: deletedViewport !== null,
      deletedPinsCount: deletedPins.length,
      deletedTailCursorPresent: deletedTailCursor !== null,
    }));

    expect(remainingDraftKeys).toEqual(liveIds);
    expect(remainingMaxSeqKeys).toEqual(liveIds);
    expect(remainingDraftValueKeys).toEqual(liveIds);
    expect(remainingPermKeys).toEqual(liveIds);
    expect(remainingModelKeys).toEqual(liveIds);
    expect(remainingLastViewedKeys).toEqual(liveIds);
    expect(remainingReviewDraftKeys).toEqual(liveIds);
    expect(Object.keys(loadSessionPermissionModeUpdatedAts(scope)).sort()).toEqual(liveIds);
    expect(Object.keys(loadSessionModelModeUpdatedAts(scope)).sort()).toEqual(liveIds);
    expect(deletedViewport).toBeNull();
    expect(liveViewport).not.toBeNull();
    expect(deletedPins).toEqual([]);
    expect(livePins).toHaveLength(1);
    expect(deletedTailCursor).toBeNull();
    expect(liveTailCursor).toBe("happier_external_cursor_v1:dGFpbC1i");
    expect(trimsAfterDeletes).toBeGreaterThan(0);
    expect(trimsOnNoopDelete).toBe(0);
    expect(bytesAfter).toBeLessThan(bytesBefore * 0.25);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBDatabase, IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { scopedSessionLocalStateKey } from "./sessionLocalStateKeys";

const storeMap = vi.hoisted(() => new Map<string, string>());
const mmkvCounts = vi.hoisted(() => ({ sets: 0, deletes: 0, gets: 0 }));

vi.mock("react-native-mmkv", () => ({
  MMKV: class {
    getString(key: string) {
      mmkvCounts.gets += 1;
      return storeMap.get(key);
    }
    set(key: string, value: string) {
      mmkvCounts.sets += 1;
      storeMap.set(key, String(value));
    }
    delete(key: string) {
      mmkvCounts.deletes += 1;
      storeMap.delete(key);
    }
    getAllKeys() {
      return [...storeMap.keys()];
    }
    clearAll() {
      storeMap.clear();
    }
  },
}));

const scope = { serverId: "srv-w84", accountId: "acc-w84" } as const;

function makeMessage(localId: string) {
  return {
    sessionId: "sess-w84",
    localId,
    createdAt: 1,
    text: localId,
    rawRecord: {},
    request: {
      v: 1 as const,
      body: JSON.stringify({ localId, messageRole: "user", content: { t: "plain", v: {} } }),
    },
  };
}

describe("W84-STORAGE-BLOAT-100K-P2: UI IndexedDB & MMKV write-amplification efficiency", () => {
  let platform: typeof import("react-native").Platform;
  let originalPlatform: typeof platform.OS;

  beforeEach(async () => {
    storeMap.clear();
    mmkvCounts.sets = 0;
    mmkvCounts.deletes = 0;
    mmkvCounts.gets = 0;
    vi.resetModules();
    vi.stubGlobal("indexedDB", new IDBFactory());
    platform = (await import("react-native")).Platform;
    originalPlatform = platform.OS;
  });

  afterEach(() => {
    Object.defineProperty(platform, "OS", { configurable: true, value: originalPlatform });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. pendingOutboxPersistence Web avoids readwrite IDB transactions on loads and skips no-op writes/empty {} blobs", async () => {
    Object.defineProperty(platform, "OS", { configurable: true, value: "web" });
    const outbox = await import("./pendingOutboxPersistence");
    const records = await import("./browserRecordStorage");

    // Seed one real message
    await outbox.savePendingOutboxMessage(makeMessage("m1"), scope);

    let readwriteTxs = 0;
    let idbPuts = 0;
    let idbDeletes = 0;
    const origTx = IDBDatabase.prototype.transaction;
    const origPut = IDBObjectStore.prototype.put;
    const origDelete = IDBObjectStore.prototype.delete;

    vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, storeNames: any, mode?: any, options?: any) {
      if (mode === "readwrite") readwriteTxs += 1;
      return origTx.call(this, storeNames, mode, options);
    });
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: any[]) {
      idbPuts += 1;
      return (origPut as any).apply(this, args);
    });
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (this: IDBObjectStore, ...args: any[]) {
      idbDeletes += 1;
      return (origDelete as any).apply(this, args);
    });

    // 10 pure reads should issue 0 readwrite transactions and 0 puts/deletes
    for (let i = 0; i < 10; i += 1) {
      const rows = await outbox.loadPendingOutboxForSession("sess-w84", scope);
      expect(rows).toHaveLength(1);
    }
    const loadReadwriteTxs = readwriteTxs;
    const loadWrites = idbPuts + idbDeletes;

    // 3 no-op mutations: duplicate save, missing remove, cancel on missing message
    idbPuts = 0;
    idbDeletes = 0;
    await outbox.savePendingOutboxMessage(makeMessage("m1"), scope);
    await outbox.removePendingOutboxMessage("sess-w84", "missing-id", scope);
    await outbox.markPendingOutboxMessageCancelRequested("sess-w84", "missing-id", scope);
    const noopMutationWrites = idbPuts + idbDeletes;

    // Removing the last message should delete the key instead of storing "{}"
    await outbox.removePendingOutboxMessage("sess-w84", "m1", scope);
    const rawAfterDrain = await records.readBrowserRecord(scopedSessionLocalStateKey("session-pending-outbox-v1", scope));

    console.info("W84_UI_OUTBOX_IDB", JSON.stringify({ loadReadwriteTxs, loadWrites, noopMutationWrites, rawAfterDrain }));
    expect(loadReadwriteTxs).toBe(0);
    expect(loadWrites).toBe(0);
    expect(noopMutationWrites).toBe(0);
    expect(rawAfterDrain).toBeUndefined();
  });

  it("2. machineProjectionSectionStore avoids reading all N stored bodies and skips no-op retain transactions", async () => {
    const mod = await import("@/sync/ops/machineProjectionSectionStore");
    const store = mod.openDaemonProjectionSectionStore(scope, "machine-1")!;

    // Seed 20 x 4 KB bodies = 80 KB
    const digests = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(64, "0"));
    const fetched = new Map<string, readonly string[]>(
      digests.map((d) => [d, ["x".repeat(4096)]]),
    );
    await store.retain({ projectionDigest: "p".repeat(64), used: digests, fetched });

    let readwriteTxs = 0;
    let idbGets = 0;
    let idbPuts = 0;
    let idbReadBytes = 0;
    const origTx = IDBDatabase.prototype.transaction;
    const origGet = IDBObjectStore.prototype.get;
    const origPut = IDBObjectStore.prototype.put;

    vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase, storeNames: any, mode?: any, options?: any) {
      if (mode === "readwrite") readwriteTxs += 1;
      return origTx.call(this, storeNames, mode, options);
    });
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(function (this: IDBObjectStore, key: any) {
      idbGets += 1;
      const req = origGet.call(this, key);
      const origOnSuccess = req.onsuccess;
      req.addEventListener("success", () => {
        if (typeof req.result === "string") idbReadBytes += req.result.length;
      });
      if (origOnSuccess) req.onsuccess = origOnSuccess;
      return req;
    });
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: any[]) {
      idbPuts += 1;
      return (origPut as any).apply(this, args);
    });

    // 5 identical retain() calls with no new fetched bodies
    for (let i = 0; i < 5; i += 1) {
      await store.retain({ projectionDigest: "p".repeat(64), used: digests, fetched: new Map() });
    }
    const noopRetainReadwriteTxs = readwriteTxs;
    const noopRetainPuts = idbPuts;
    const noopRetainReadBytes = idbReadBytes;

    // Adding 1 new body must NOT read all 20 existing bodies inside the readwrite tx
    idbGets = 0;
    idbReadBytes = 0;
    const extraDigest = "f".repeat(64);
    await store.retain({
      projectionDigest: "p".repeat(64),
      used: [...digests, extraDigest],
      fetched: new Map([[extraDigest, ["y".repeat(4096)]]]),
    });
    const addOneGets = idbGets;
    const addOneReadBytes = idbReadBytes;

    // Forget must NOT read all 21 bodies just to delete them
    idbGets = 0;
    idbReadBytes = 0;
    await mod.forgetDaemonProjectionSectionStore(scope);
    const forgetGets = idbGets;
    const forgetReadBytes = idbReadBytes;

    // Verify all bodies were actually deleted
    const afterForget = await store.read([...digests, extraDigest]);
    expect(afterForget.size).toBe(0);

    console.info("W84_UI_PROJECTION_IDB", JSON.stringify({
      noopRetainReadwriteTxs,
      noopRetainPuts,
      noopRetainReadBytes,
      addOneGets,
      addOneReadBytes,
      forgetGets,
      forgetReadBytes,
    }));

    expect(noopRetainReadwriteTxs).toBe(0);
    expect(noopRetainPuts).toBe(0);
    expect(addOneGets).toBeLessThanOrEqual(2); // 1 readonly index check + 1 tx index read (0 body reads!)
    expect(addOneReadBytes).toBeLessThan(10_000); // Was >80,000 bytes!
    expect(forgetGets).toBeLessThanOrEqual(2); // 1 readonly index check + 1 tx index read (0 body reads!)
    expect(forgetReadBytes).toBeLessThan(10_000); // Was >84,000 bytes!
  });

});

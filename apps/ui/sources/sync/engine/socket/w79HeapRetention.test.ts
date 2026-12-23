import { beforeEach, describe, expect, it, vi } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { getActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import { actionSpecToActionDefinitionV1 } from "@happier-dev/protocol/actions/actionCatalog";

const { executeFrontDoorMock, executeUiAccountActionMock, detectCapabilitiesMock } = vi.hoisted(() => ({
  executeFrontDoorMock: vi.fn(),
  executeUiAccountActionMock: vi.fn(),
  detectCapabilitiesMock: vi.fn(),
}));
vi.mock("@/sync/ops/actions/frontDoorRuntimeActionExecutor", () => ({
  createFrontDoorActionExecute: () => executeFrontDoorMock,
}));
vi.mock("@/sync/ops/actions/accountActionDeps", () => ({
  createUiAccountAction: () => executeUiAccountActionMock,
}));
vi.mock("@/sync/ops/capabilities", () => ({
  machineCapabilitiesDetect: (...args: unknown[]) => detectCapabilitiesMock(...args),
}));

import { admitHomeCredential } from "@/sync/runtime/orchestration/homeAccountChange";
import type { ServerAccountScope, ServerAccountScopeLifetime } from "@/sync/domains/scope/serverAccountScope";
import {
  dispatchKvBatchUpdate,
  dispatchKvFeedChanges,
  subscribeKvPrefixChanges,
} from "./kvUpdateDispatcher";
import {
  getOrCreateScopedCacheTokenKey,
  resetScopedCacheTokenKeysForTests,
} from "@/sync/runtime/orchestration/serverScopedRpc/scopedCacheTokenKey";
import {
  resetScopedMachineTransportCacheForTests,
  resolveScopedMachineTransport,
} from "@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool";
import { readSessionMessageInputSchema } from "@/sync/ops/actions/sessionMessageInputSchema";
import {
  getLatestMachineCapabilityCacheState,
  getMachineCapabilitiesCacheState,
  prefetchMachineCapabilities,
  subscribeMachineCapabilitiesCacheState,
} from "@/hooks/server/useMachineCapabilitiesCache";
import { installOptionalNativeModuleForTests } from "@/dev/expoModulesCoreStub";

installOptionalNativeModuleForTests("ExpoUpdates", {
  addListener: () => ({ remove: () => {} }),
  removeListeners: () => {},
});
const { peekSkillsLibraryItems, readSkillsLibraryItems } = await import("@/sync/domains/skills/useSkillsLibrary");

function createTestAccountLifetime(scope: ServerAccountScope): ServerAccountScopeLifetime & { retire(): void } {
  let current = true;
  const listeners = new Set<() => void>();
  return {
    scope,
    isCurrent: () => current,
    onRetire(cb: () => void) {
      if (!current) {
        cb();
        return { dispose() {} };
      }
      listeners.add(cb);
      return { dispose: () => { listeners.delete(cb); } };
    },
    retire() {
      if (!current) return;
      current = false;
      for (const cb of [...listeners]) cb();
      listeners.clear();
    },
  };
}

describe("UI sync/hooks heap retention & lifecycle eviction contracts", () => {
  beforeEach(() => {
    resetScopedMachineTransportCacheForTests();
    resetScopedCacheTokenKeysForTests();
    executeFrontDoorMock.mockReset();
    executeUiAccountActionMock.mockReset();
    detectCapabilitiesMock.mockReset();
  });

  it("U1: kvUpdateDispatcher clears pushedCursorByTokenAndKey on accountLeft and token rotation", async () => {
    const credsA = { token: "u1-token-a", secret: "u1-secret-a" };
    admitHomeCredential("srv-u1", credsA);

    const delivered: unknown[] = [];
    const unsub = subscribeKvPrefixChanges(
      "workspace:",
      (changes) => delivered.push(changes),
      { credentials: credsA, shouldContinue: () => true },
    );

    await dispatchKvBatchUpdate({
      kvUpdate: { changes: [{ key: "workspace:tabs:v1", value: "v1", version: 1 }] },
      credentials: credsA,
      cursor: 50,
      shouldContinue: () => true,
      applyTodoSocketUpdates: async () => {},
      invalidateTodosSync: () => {},
      log: { log: () => {} },
    });
    expect(delivered).toHaveLength(1);
    delivered.length = 0;

    // While account is active, cursor 50 is already delivered via push -> suppressed on catch-up.
    dispatchKvFeedChanges({ credentials: credsA, keys: ["workspace:tabs:v1"], cursor: 50 });
    expect(delivered).toHaveLength(0);

    // Account departs -> pushedCursorByTokenAndKey must be cleared (no retained raw token or cursor).
    admitHomeCredential("srv-u1", { token: "u1-token-next", secret: "u1-secret-next" });
    dispatchKvFeedChanges({ credentials: credsA, keys: ["workspace:tabs:v1"], cursor: 50 });
    expect(delivered).toHaveLength(1);

    unsub();
  });

  it("U2: serverScopedRpcPool & scopedCacheTokenKey evict departed Home entries while preserving unrelated Homes", async () => {
    const credsA = { token: "u2-token-a", secret: "u2-secret-a" };
    const credsB = { token: "u2-token-b", secret: "u2-secret-b" };
    admitHomeCredential("srv-a", credsA);
    admitHomeCredential("srv-b", credsB);

    const observedRow = {
      id: "m1",
      seq: 1,
      active: true,
      activeAt: 1,
      createdAt: 1,
      updatedAt: 1,
      metadata: "",
      metadataVersion: 1,
      daemonState: null,
      daemonStateVersion: 0,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
    } as any;

    const resA = await resolveScopedMachineTransport({
      serverId: "srv-a",
      serverUrl: "https://a.test",
      token: credsA.token,
      machineId: "m1",
      accountId: "acct-1",
      expectedAccountMode: "plain",
      observedMachine: observedRow,
    });
    const resB = await resolveScopedMachineTransport({
      serverId: "srv-b",
      serverUrl: "https://b.test",
      token: credsB.token,
      machineId: "m1",
      accountId: "acct-2",
      expectedAccountMode: "plain",
      observedMachine: observedRow,
    });

    expect(resA?.context?.isCurrent()).toBe(true);
    expect(resB?.context?.isCurrent()).toBe(true);
    const keyABefore = getOrCreateScopedCacheTokenKey(credsA.token);
    const keyBBefore = getOrCreateScopedCacheTokenKey(credsB.token);

    // Depart srv-a only.
    admitHomeCredential("srv-a", { token: "u2-token-a-next", secret: "u2-secret-a-next" });

    // srv-a transport evidence must be evicted (no longer current) and token key evicted.
    expect(resA?.context?.isCurrent()).toBe(false);
    expect(getOrCreateScopedCacheTokenKey(credsA.token)).not.toBe(keyABefore);

    // Unrelated srv-b must keep its exact cache entry and opaque token identity.
    expect(resB?.context?.isCurrent()).toBe(true);
    expect(getOrCreateScopedCacheTokenKey(credsB.token)).toBe(keyBBefore);
  });

  it("U3: sessionMessageInputSchema evicts retained schema when accountLifetime retires", async () => {
    const baseSpec = actionSpecToActionDefinitionV1(getActionSpec("session.message.send"));
    let specReads = 0;
    executeUiAccountActionMock.mockImplementation(async () => {
      specReads += 1;
      return {
        actionSpec: {
          ...baseSpec,
          inputSchema: { type: "object", properties: { message: { type: "string" } }, additionalProperties: false },
        },
      };
    });

    const life1 = createTestAccountLifetime({ serverId: "srv-u3", accountId: "acct-u3" });
    const makeAccount = (lifetime: ServerAccountScopeLifetime) => ({
      serverId: "srv-u3",
      accountLifetime: lifetime,
      assertCurrent: () => {
        if (!lifetime.isCurrent()) throw new Error("retired");
      },
    }) as any;

    await readSessionMessageInputSchema({
      account: makeAccount(life1),
      sessionId: "sess-1",
      hostOccurrence: [1, 1, "m1"],
      machineId: "m1",
      context: { surface: "ui" } as any,
    });
    expect(specReads).toBe(1);

    // Retire life1 without bumping homeAccountDepartures.
    life1.retire();

    // A fresh lifetime for the same (serverId, accountId) must not observe life1 retained entry.
    const life2 = createTestAccountLifetime({ serverId: "srv-u3", accountId: "acct-u3" });
    await readSessionMessageInputSchema({
      account: makeAccount(life2),
      sessionId: "sess-1",
      hostOccurrence: [1, 1, "m1"],
      machineId: "m1",
      context: { surface: "ui" } as any,
    });
    expect(specReads).toBe(2);
    life2.retire();
  });

  it("U4a: useMachineCapabilitiesCache evicts unreferenced superseded cacheKeySalt and the entries of an Account that left its Home", async () => {
    detectCapabilitiesMock.mockImplementation(async () => ({
      supported: true,
      response: {
        protocolVersion: 1,
        results: {
          "cli.codex": { ok: true, checkedAt: 1000, data: { available: true } },
        },
      },
    }));

    admitHomeCredential("srv-u4a", { token: "u4a-token-a", secret: "u4a-secret-a" });
    admitHomeCredential("srv-u4a-other", { token: "u4a-token-other", secret: "u4a-secret-other" });
    const lifeA = createTestAccountLifetime({ serverId: "srv-u4a", accountId: "acct-a" });
    const lifeOther = createTestAccountLifetime({ serverId: "srv-u4a-other", accountId: "acct-a" });

    // Populate gen-1 with an active subscriber so it stays pinned while observed.
    const unsubGen1 = subscribeMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-1", () => {}, "acct-a");
    await prefetchMachineCapabilities({
      machineId: "m1",
      serverId: "srv-u4a",
      cacheKeySalt: "gen-1",
      request: { requests: [{ id: "cli.codex" }] },
      accountLifetime: lifeA,
    });
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-1", "acct-a")?.status).toBe("loaded");

    // Supersede gen-1 with gen-2. While gen-1 still has a subscriber, keep it.
    await prefetchMachineCapabilities({
      machineId: "m1",
      serverId: "srv-u4a",
      cacheKeySalt: "gen-2",
      request: { requests: [{ id: "cli.codex" }] },
      accountLifetime: lifeA,
    });
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-1", "acct-a")?.status).toBe("loaded");
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-2", "acct-a")?.status).toBe("loaded");

    // Once last subscriber to superseded gen-1 unsubscribes, gen-1 must be evicted immediately.
    unsubGen1();
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-1", "acct-a")).toBeNull();
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-2", "acct-a")?.status).toBe("loaded");

    // Unsubscribed gen-2 superseded directly by gen-3 must be evicted immediately on recordLatestAnswers.
    await prefetchMachineCapabilities({
      machineId: "m1",
      serverId: "srv-u4a",
      cacheKeySalt: "gen-3",
      request: { requests: [{ id: "cli.codex" }] },
      accountLifetime: lifeA,
    });
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-2", "acct-a")).toBeNull();
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-3", "acct-a")?.status).toBe("loaded");

    // One reader's ended lifetime keeps the answer other readers of the same Account still use.
    await prefetchMachineCapabilities({
      machineId: "m1",
      serverId: "srv-u4a-other",
      cacheKeySalt: "gen-1",
      request: { requests: [{ id: "cli.codex" }] },
      accountLifetime: lifeOther,
    });
    lifeA.retire();
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-3", "acct-a")?.status).toBe("loaded");

    // The Account leaves its Home: nothing it read stays, and another Home keeps its own answers.
    admitHomeCredential("srv-u4a", { token: "u4a-token-next", secret: "u4a-secret-next" });
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a", "gen-3", "acct-a")).toBeNull();
    expect(getLatestMachineCapabilityCacheState("m1", "srv-u4a", "cli.codex", "acct-a")).toBeNull();
    expect(getMachineCapabilitiesCacheState("m1", "srv-u4a-other", "gen-1", "acct-a")?.status).toBe("loaded");
    lifeOther.retire();
  });

  it("U4b: useSkillsLibrary evicts departed Home lastKnown cache on accountLeft while preserving other Homes", async () => {
    admitHomeCredential("srv-skills-1", { token: "t1", secret: "s1" });
    admitHomeCredential("srv-skills-2", { token: "t2", secret: "s2" });

    executeFrontDoorMock.mockResolvedValue({
      ok: true,
      result: {
        items: [],
        revision: "rev-1",
        unavailableItems: [],
        usageObservedSince: null,
      },
    });

    await readSkillsLibraryItems({ serverId: "srv-skills-1", accountId: "acct-1" });
    await readSkillsLibraryItems({ serverId: "srv-skills-2", accountId: "acct-2" });
    expect(peekSkillsLibraryItems({ serverId: "srv-skills-1", accountId: "acct-1" })).toEqual([]);
    expect(peekSkillsLibraryItems({ serverId: "srv-skills-2", accountId: "acct-2" })).toEqual([]);

    // Depart srv-skills-1 only.
    admitHomeCredential("srv-skills-1", { token: "t1-next", secret: "s1-next" });
    expect(peekSkillsLibraryItems({ serverId: "srv-skills-1", accountId: "acct-1" })).toBeNull();
    expect(peekSkillsLibraryItems({ serverId: "srv-skills-2", accountId: "acct-2" })).toEqual([]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

describe("w86-mobile-p18 Hermes RegExp compilation & Intl ctor-identity caching contracts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("projectMessageNicknameReferences and matchesCloudFieldPattern compile <= 1 RegExp across 100 repeated calls with equal key sets/patterns", async () => {
    const { projectMessageNicknameReferences } = await import(
      "@/components/sessions/transcript/references/messageNicknameReferences"
    );
    const { matchesCloudFieldPattern } = await import(
      "@/agents/registry/agentCloudDeclarationPresentation"
    );

    const OriginalRegExp = globalThis.RegExp;
    let regExpConstructions = 0;
    const SpyRegExp = function (this: unknown, pattern: string | RegExp, flags?: string) {
      regExpConstructions += 1;
      return new OriginalRegExp(pattern, flags);
    } as unknown as RegExpConstructor;
    Object.defineProperty(SpyRegExp, "prototype", { value: OriginalRegExp.prototype });
    Object.setPrototypeOf(SpyRegExp, OriginalRegExp);
    globalThis.RegExp = SpyRegExp;

    try {
      // 100 calls with fresh equal-key Map instances (what selectNicknameTargets produces)
      for (let i = 0; i < 100; i += 1) {
        const targets = new Map([
          ["alice", { kind: "session" as const, sessionId: "s-alice" }],
          ["bob", { kind: "session" as const, sessionId: "s-bob" }],
        ]);
        projectMessageNicknameReferences("Ping alice and bob about the deploy.", targets);
      }
      expect(regExpConstructions).toBeLessThanOrEqual(1);

      regExpConstructions = 0;
      for (let i = 0; i < 100; i += 1) {
        expect(matchesCloudFieldPattern("sess_1234567890", "^sess_[a-z0-9]+$", true)).toBe(true);
      }
      expect(regExpConstructions).toBeLessThanOrEqual(1);
    } finally {
      globalThis.RegExp = OriginalRegExp;
    }
  });

  it("readCachedDeviceTimeZone constructs 1 Intl.DateTimeFormat across 100 calls, invalidates on ctor swap, and survives Hermes Intl.DateTimeFormat === undefined", async () => {
    const mod = await import("@/utils/datetime/cachedIntlFormatters");
    expect(typeof (mod as any).readCachedDeviceTimeZone).toBe("function");

    const OriginalDTF = Intl.DateTimeFormat;
    let dtfCalls = 0;

    function makeMockDtf(tz: string) {
      const ctor = function (this: unknown) {
        dtfCalls += 1;
        return { resolvedOptions: () => ({ timeZone: tz }) };
      } as unknown as typeof Intl.DateTimeFormat;
      return ctor;
    }

    try {
      (Intl as any).DateTimeFormat = makeMockDtf("Europe/Zurich");
      for (let i = 0; i < 100; i += 1) {
        expect((mod as any).readCachedDeviceTimeZone()).toBe("Europe/Zurich");
      }
      expect(dtfCalls).toBe(1);

      // Swap constructor identity (Hermes / locale change / test spy) -> cache invalidates cleanly
      (Intl as any).DateTimeFormat = makeMockDtf("America/New_York");
      expect((mod as any).readCachedDeviceTimeZone()).toBe("America/New_York");
      expect(dtfCalls).toBe(2);

      // Hermes without Intl.DateTimeFormat -> returns null cleanly without throwing
      (Intl as any).DateTimeFormat = undefined;
      expect((mod as any).readCachedDeviceTimeZone()).toBeNull();
    } finally {
      (Intl as any).DateTimeFormat = OriginalDTF;
    }
  });

  it("sessionListViewData and organization projection Collator caches invalidate on Intl.Collator constructor swap and survive undefined", async () => {
    const { buildSessionOrganizationProjection } = await import(
      "@/sync/domains/session/organization/projection"
    );

    const OriginalCollator = Intl.Collator;
    let firstCtorCompareCalls = 0;
    let secondCtorCompareCalls = 0;

    const FirstCollator = function (this: unknown) {
      return {
        compare: (a: string, b: string) => {
          firstCtorCompareCalls += 1;
          return a < b ? -1 : a > b ? 1 : 0;
        },
      };
    } as unknown as typeof Intl.Collator;

    const SecondCollator = function (this: unknown) {
      return {
        compare: (a: string, b: string) => {
          secondCtorCompareCalls += 1;
          return b < a ? -1 : b > a ? 1 : 0;
        },
      };
    } as unknown as typeof Intl.Collator;

    const state = {
      pinsBySessionKey: {
        "[\"s1\",\"sess-b\"]": { serverId: "s1", sessionId: "sess-b", pinnedAt: 100, listPinned: true, railPinned: true },
        "[\"s1\",\"sess-a\"]": { serverId: "s1", sessionId: "sess-a", pinnedAt: 100, listPinned: true, railPinned: true },
      },
      foldersByFolderKey: {},
      folderAssignmentsBySessionKey: {},
      tagsByTagKey: {},
      tagAssignmentsBySessionKey: {},
      attentionStandingsBySessionKey: {},
      appearancesBySessionKey: {},
      sessionAppearancesBySessionKey: {},
      sessionAppearancesSupportedByServerId: {},
      orderEntriesByScopeKey: {},
      labelsByLabelKey: {},
      labelAssignmentsBySessionKey: {},
      viewConfigsByViewKey: {},
      schemaVersionByServerId: {},
      snapshotVersionByServerId: {},
      folderAssignmentsCompleteByServerId: {},
      tagAssignmentsCompleteByServerId: {},
      attentionStandingsCompleteByServerId: {},
      appearancesCompleteByServerId: {},
      orderEntriesCompleteByServerId: {},
      labelAssignmentsCompleteByServerId: {},
    } as any;

    try {
      (Intl as any).Collator = FirstCollator;
      const first = buildSessionOrganizationProjection(state, "s1");
      expect(firstCtorCompareCalls).toBeGreaterThanOrEqual(1);
      expect(first.orderedPinSessionIds).toEqual(["sess-a", "sess-b"]);

      // Swap Collator constructor -> must invalidate cached collator and pick up new constructor
      (Intl as any).Collator = SecondCollator;
      const second = buildSessionOrganizationProjection(state, "s1");
      expect(secondCtorCompareCalls).toBeGreaterThanOrEqual(1);
      expect(second.orderedPinSessionIds).toEqual(["sess-b", "sess-a"]);

      // Hermes undefined Collator -> must fall back cleanly to localeCompare without throwing
      (Intl as any).Collator = undefined;
      const fallback = buildSessionOrganizationProjection(state, "s1");
      expect(fallback.orderedPinSessionIds).toEqual(["sess-a", "sess-b"]);
    } finally {
      (Intl as any).Collator = OriginalCollator;
    }
  });
});

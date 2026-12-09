import * as React from "react";
import { act } from "react";
import renderer from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginUiHostApi, SessionStateV1 } from "@happier-dev/plugin-sdk/ui";

import { formatMinorAmount } from "./components/alwaysOn/alwaysOnOffer.js";
import { ManagedServerBillingBlock } from "./components/alwaysOn/ManagedServerBillingBlock.js";
import { PluginUiProvider } from "./components/PluginUiProvider.js";
import { PluginHostApiProvider } from "./hostApi/context.js";
import { createHostApiStub, createSurfaceContext } from "./surfaceFixture.testSupport.js";
import { useSessionState, type SessionStateReadV1 } from "./hostApi/sessionState.public.js";

const OriginalNumberFormat = Intl.NumberFormat;
const OriginalPluralRules = Intl.PluralRules;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(Intl, "NumberFormat", { value: OriginalNumberFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, "PluralRules", { value: OriginalPluralRules, configurable: true, writable: true });
});

describe("W60-PKGS-P4 plugin-ui cost contracts", () => {
  it("caches Intl.NumberFormat in formatMinorAmount with constructor-identity invalidation", () => {
    let count = 0;
    const CountingNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      count += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    Object.defineProperty(Intl, "NumberFormat", { value: CountingNF, configurable: true, writable: true });

    const expectedWhole = new OriginalNumberFormat("en-US", {
      style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 0,
    }).format(20);
    const expectedCents = new OriginalNumberFormat("en-US", {
      style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(19.99);

    for (let i = 0; i < 100; i += 1) {
      expect(formatMinorAmount(2000, "USD", "en-US")).toBe(expectedWhole);
      expect(formatMinorAmount(1999, "USD", "en-US")).toBe(expectedCents);
    }
    expect(count).toBe(2);

    let count2 = 0;
    const CountingNF2 = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      count2 += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    Object.defineProperty(Intl, "NumberFormat", { value: CountingNF2, configurable: true, writable: true });
    expect(formatMinorAmount(2000, "USD", "en-US")).toBe(expectedWhole);
    expect(count2).toBe(1);
    expect(formatMinorAmount(2000, "USD", "en-US")).toBe(expectedWhole);
    expect(count2).toBe(1);
  });

  it("caches Intl.PluralRules in ManagedServerBillingBlock ordinal formatting", () => {
    let count = 0;
    const CountingPR = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.PluralRulesOptions) {
      count += 1;
      return new OriginalPluralRules(locales, options);
    } as unknown as typeof Intl.PluralRules;
    Object.defineProperty(Intl, "PluralRules", { value: CountingPR, configurable: true, writable: true });

    const offer = {
      kind: "hosted" as const,
      homeName: "Happier Cloud",
      status: "active" as const,
      price: { amount: "$20", amountMinor: 2000, currency: "USD" },
      includedManagedServers: 2,
      includedServerMonitors: 5,
      managedServerCapacity: 2,
      planName: "Pro",
      planId: null,
      activeManagedServers: 2,
      extraServerPrice: { amount: "$10", amountMinor: 1000, currency: "USD" },
      managedServerAddOnUnits: 0,
      checkPack: null,
      activeServerMonitors: 0,
      serverMonitorCapacity: 5,
      serverMonitorAddOnUnits: 0,
      voiceMinutesPerMonth: null,
      machines: null,
      agentsAtOnce: null,
    };

    const ctx = createSurfaceContext();
    const hostApi = createHostApiStub(ctx);
    let tree!: renderer.ReactTestRenderer;
    try {
      act(() => {
        tree = renderer.create(
          <PluginUiProvider hostApi={hostApi} context={ctx}>
            <ManagedServerBillingBlock offer={offer} activeManagedServers={2} locale="en-US" />
          </PluginUiProvider>,
        );
      });
      for (let i = 3; i < 33; i += 1) {
        act(() => {
          tree.update(
            <PluginUiProvider hostApi={hostApi} context={ctx}>
              <ManagedServerBillingBlock offer={offer} activeManagedServers={i} locale="en-US" />
            </PluginUiProvider>,
          );
        });
      }
      expect(count).toBe(1);
    } finally {
      act(() => tree?.unmount());
    }
  });

  it("compares watched session state structurally without JSON.stringify on watch invalidations", async () => {
    let snapshot: SessionStateV1 = {
      sessionId: "s1",
      lifecycle: "active",
      runtime: "working",
      operational: "working",
      pendingPermissions: [],
      workStatus: { state: "thinking", bucket: "working", tone: "neutral", attentionType: null, word: "Working" },
      title: "Build",
    };
    let invalidate: Parameters<PluginUiHostApi["watchSession"]>[1] | undefined;
    const base = createHostApiStub();
    const hostApi = createHostApiStub(undefined, {
      version: () => ({ ...base.version(), methods: ["readSession", "watchSession"] }),
      readSession: async () => ({ ...snapshot, workStatus: { ...snapshot.workStatus } }),
      watchSession: async (_id, listener) => {
        invalidate = listener;
        return { dispose() {} };
      },
    });
    let current: SessionStateReadV1 | undefined;
    let renders = 0;
    function Probe() {
      renders += 1;
      current = useSessionState("s1");
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    try {
      await act(async () => {
        tree = renderer.create(
          <PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>,
        );
      });
      expect(current?.status).toBe("ready");
      const stringifySpy = vi.spyOn(JSON, "stringify");
      const rendersBefore = renders;

      // 30 identical watch invalidations -> 0 re-renders AND 0 JSON.stringify calls
      for (let i = 0; i < 30; i += 1) {
        await act(async () => {
          invalidate!({ version: 1, subscriptionId: "s1", kind: "invalidated", digest: `d-${i}` });
        });
      }
      expect(renders - rendersBefore).toBe(0);
      expect(stringifySpy).toHaveBeenCalledTimes(0);

      // Genuine change still publishes without JSON.stringify
      snapshot = { ...snapshot, title: "Build 2" };
      await act(async () => {
        invalidate!({ version: 1, subscriptionId: "s1", kind: "invalidated", digest: "changed" });
      });
      expect(current?.state?.title).toBe("Build 2");
      expect(renders - rendersBefore).toBe(1);
      // Note: sessionKey uses JSON.stringify(ids) on render (1 call per actual render), NOT on watch comparisons (0 calls on 30 no-op invalidations).
      // During the 1 render triggered by title change, sameSessionRead itself called JSON.stringify 0 times!
      expect(stringifySpy.mock.calls.every(([arg]) => Array.isArray(arg))).toBe(true);
    } finally {
      act(() => tree?.unmount());
    }
  });
});

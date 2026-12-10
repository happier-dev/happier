import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AttentionDeliveryChannelConfigSchema,
  AttentionDeliveryChannelIdSchema,
  AttentionDeliveryEventConfigSchema,
  AttentionDeliveryPolicyV1Schema,
  AttentionQuietHoursInputSchema,
} from "./account/settings/attentionDeliveryPolicy.js";
import {
  resolveAttentionDeliveryPolicyDecision,
  resolveAttentionDeliveryPreviewBehavior,
} from "./account/settings/attentionDeliveryPolicyDecision.js";
import {
  MaintenanceWindowTimeZoneV1Schema,
  evaluateMaintenanceWindowV1,
  type MaintenanceWindowV1,
} from "./machines/maintenanceWindowV1.js";
import {
  formatProviderAmount,
  managedSizeDimensions,
  presentManagedAcquireStep,
} from "./machines/managed/configurationPresentation.js";
import {
  narrowInputFieldOptions,
  readInputTypeOptions,
  type ResolvedInputTypeV1,
} from "./inputs/inputTypeRuntime.js";
import type { InputFieldHint, InputOption } from "./inputs/inputFields.js";
import { projectArtifactFolderChoicesV1 } from "./prompts/library/artifactFolderOptionsV1.js";
import { selectPluginUiRendererChainMemberV1 } from "./plugins/contributions/ui/surfaceRegistry.js";

const OriginalDateTimeFormat = Intl.DateTimeFormat;
const OriginalNumberFormat = Intl.NumberFormat;
const OriginalCollator = Intl.Collator;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(Intl, "DateTimeFormat", { value: OriginalDateTimeFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, "NumberFormat", { value: OriginalNumberFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, "Collator", { value: OriginalCollator, configurable: true, writable: true });
});

function spyDateTimeFormat() {
  let count = 0;
  const Ctor = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    count += 1;
    return new OriginalDateTimeFormat(locales, options);
  } as unknown as typeof Intl.DateTimeFormat;
  Object.defineProperty(Intl, "DateTimeFormat", { value: Ctor, configurable: true, writable: true });
  return { get count() { return count; }, reset() { count = 0; } };
}

function spyNumberFormat() {
  let count = 0;
  const Ctor = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
    count += 1;
    return new OriginalNumberFormat(locales, options);
  } as unknown as typeof Intl.NumberFormat;
  Object.defineProperty(Intl, "NumberFormat", { value: Ctor, configurable: true, writable: true });
  return { get count() { return count; }, reset() { count = 0; } };
}

describe("W60-PKGS-P4 protocol hot-path cost contracts", () => {
  it("reuses Intl.DateTimeFormat and avoids per-decision Zod parses in attention delivery decisions", () => {
    const policy = AttentionDeliveryPolicyV1Schema.parse({
      quietHours: {
        enabled: true,
        timezone: "America/New_York",
        windows: [{ startLocalTime: "22:00", endLocalTime: "07:00", days: ["mon", "tue", "wed", "thu", "fri"] }],
      },
    });
    const dtf = spyDateTimeFormat();
    const eventParse = vi.spyOn(AttentionDeliveryEventConfigSchema, "parse");
    const channelParse = vi.spyOn(AttentionDeliveryChannelConfigSchema, "parse");
    const channelIdSafeParse = vi.spyOn(AttentionDeliveryChannelIdSchema, "safeParse");
    const now = new Date("2026-12-08T04:30:00.000Z");

    const first = resolveAttentionDeliveryPolicyDecision({
      policy,
      event: "ready",
      channel: "expo_push",
      now,
      terminalFrontmost: false,
    });
    expect(first.channelMetadata.quietHoursActive).toBe(true);
    expect(first.reason).toBe("quiet_hours");

    for (let i = 0; i < 200; i += 1) {
      const res = resolveAttentionDeliveryPolicyDecision({
        policy,
        event: i % 2 === 0 ? "ready" : "permission_request",
        channel: "expo_push",
        now,
      });
      expect(res.channelMetadata.quietHoursActive).toBe(true);
      resolveAttentionDeliveryPreviewBehavior({ policy, event: "ready", channel: "expo_push" });
    }

    expect(dtf.count).toBe(1);
    expect(eventParse).toHaveBeenCalledTimes(0);
    expect(channelParse).toHaveBeenCalledTimes(0);
    expect(channelIdSafeParse).toHaveBeenCalledTimes(0);

    // Hermes-safe constructor identity invalidation
    const dtf2 = spyDateTimeFormat();
    expect(resolveAttentionDeliveryPolicyDecision({ policy, event: "ready", channel: "expo_push", now }).reason).toBe("quiet_hours");
    expect(dtf2.count).toBe(1);
    expect(resolveAttentionDeliveryPolicyDecision({ policy, event: "ready", channel: "expo_push", now }).reason).toBe("quiet_hours");
    expect(dtf2.count).toBe(1);

    // Quiet hours input schema timezone validation reuses Intl.DateTimeFormat
    dtf2.reset();
    for (let i = 0; i < 50; i += 1) {
      const parsed = AttentionQuietHoursInputSchema.safeParse({
        enabled: true,
        timezone: "Europe/Berlin",
        windows: [{ startLocalTime: "22:00", endLocalTime: "07:00" }],
      });
      expect(parsed.success).toBe(true);
    }
    expect(dtf2.count).toBe(1);
  });

  it("reuses Intl.DateTimeFormat in maintenanceWindowV1 evaluation and timezone schema validation", () => {
    const dtf = spyDateTimeFormat();
    const window: MaintenanceWindowV1 = {
      v: 1,
      schedule: { kind: "daily", startTime: "02:00", endTime: "04:00", timeZone: "America/Los_Angeles" },
    };
    const atMs = Date.parse("2026-12-09T11:15:00.000Z"); // 03:15 PST
    for (let i = 0; i < 200; i += 1) {
      const ev = evaluateMaintenanceWindowV1(window, atMs);
      expect(ev.inWindow).toBe(true);
      expect(MaintenanceWindowTimeZoneV1Schema.safeParse("America/Los_Angeles").success).toBe(true);
    }
    expect(dtf.count).toBe(1);

    // Constructor replacement invalidates cache
    const dtf2 = spyDateTimeFormat();
    expect(evaluateMaintenanceWindowV1(window, atMs).inWindow).toBe(true);
    expect(dtf2.count).toBe(1);
    expect(evaluateMaintenanceWindowV1(window, atMs).inWindow).toBe(true);
    expect(dtf2.count).toBe(1);
  });

  it("reuses Intl.NumberFormat in managed configurationPresentation formatters", () => {
    const nf = spyNumberFormat();
    const expectedPrice = formatProviderAmount({ amount: "0.025", currency: "USD" });
    const expectedSize = managedSizeDimensions({ cpuCores: 4, memoryBytes: 8 * 1024 ** 3, diskBytes: 100 * 1024 ** 3 });
    for (let i = 0; i < 100; i += 1) {
      expect(formatProviderAmount({ amount: "0.025", currency: "USD" })).toBe(expectedPrice);
      expect(managedSizeDimensions({ cpuCores: 4, memoryBytes: 8 * 1024 ** 3, diskBytes: 100 * 1024 ** 3 })).toEqual(expectedSize);
    }
    // 1 currency-digits probe + 1 formatted currency formatter + 1 GiB formatter = 3 total
    expect(nf.count).toBeLessThanOrEqual(3);
    expect(presentManagedAcquireStep("bootstrap")).toEqual({
      label: "Prepare Happier installation",
      labelKey: "managedMachines.approvalSteps.bootstrap",
    });
    expect(presentManagedAcquireStep("toString")).toBeNull();

    // Constructor replacement invalidates cache
    const nf2 = spyNumberFormat();
    expect(formatProviderAmount({ amount: "0.025", currency: "USD" })).toBe(expectedPrice);
    expect(nf2.count).toBeLessThanOrEqual(2);
    const afterFirst = nf2.count;
    expect(formatProviderAmount({ amount: "0.025", currency: "USD" })).toBe(expectedPrice);
    expect(nf2.count).toBe(afterFirst);
  });

  it("narrows input field options in O(N) instead of O(N^2) and avoids per-call z.array in readInputTypeOptions", () => {
    const N = 300;
    let optionReads = 0;
    const fieldOptions: InputOption[] = Array.from({ length: N }, (_, i) => {
      const opt: Record<string, unknown> = { label: `Option ${i}` };
      Object.defineProperty(opt, "value", {
        enumerable: true,
        get() {
          optionReads += 1;
          return `opt-${i}`;
        },
      });
      return opt as unknown as InputOption;
    });
    const candidates: InputOption[] = Array.from({ length: N }, (_, i) => ({
      value: i % 2 === 0 ? `opt-${i}` : `missing-${i}`,
      label: `Candidate ${i}`,
    }));
    const field: InputFieldHint = {
      path: "model",
      title: "Model",
      widget: "select",
      options: fieldOptions,
    };

    const narrowed = narrowInputFieldOptions({ field, candidates });
    expect(narrowed.length).toBe(N / 2);
    // O(N): each field option value is indexed once, never rescanned O(N^2) times (~45,000+ reads on HEAD)
    expect(optionReads).toBeLessThanOrEqual(N * 2);

    let valueSchemaReads = 0;
    const definition = {
      id: "item",
      title: "Item",
    } as ResolvedInputTypeV1["definition"];
    Object.defineProperty(definition, "valueSchema", {
      enumerable: true,
      get() {
        valueSchemaReads += 1;
        return { type: "string", minLength: 1 };
      },
    });
    const type: ResolvedInputTypeV1 = {
      identity: { pluginId: "acme.plugin", localId: "item" },
      occurrenceId: "occ-1",
      definition,
    };
    const payload = Array.from({ length: 100 }, (_, i) => ({ value: `v-${i}`, label: `V ${i}` }));
    expect(readInputTypeOptions(type, payload)?.length).toBe(100);
    // Compiled once per readInputTypeOptions call instead of once per option (100 reads on HEAD)
    expect(valueSchemaReads).toBe(1);
  });

  it("projects artifact folder choices with Intl.Collator instead of per-comparison localeCompare and hoists rendererChain schema", () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({
      id: `folder-${i}`,
      name: `Folder ${(200 - i).toString().padStart(3, "0")}`,
      parentId: i < 20 ? null : `folder-${i % 20}`,
      createdAt: i,
      updatedAt: i,
    }));
    const localeCompareSpy = vi.spyOn(String.prototype, "localeCompare");
    const choices = projectArtifactFolderChoicesV1(rows as never);
    expect(choices.length).toBe(200);
    expect(localeCompareSpy).toHaveBeenCalledTimes(0);

    const chain = [
      { pluginId: "acme.p", localId: "r1" },
      { pluginId: "acme.p", localId: "r2" },
    ];
    for (let i = 0; i < 30; i += 1) {
      expect(selectPluginUiRendererChainMemberV1(chain, ["r2"])?.localId).toBe("r2");
    }
    expect(selectPluginUiRendererChainMemberV1([], ["r2"])).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

describe("managed provisioners & presetOrigination W64 cold-import cost contracts", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.doUnmock("@happier-dev/protocol/machines/managed/actionsV1");
    vi.doUnmock("@happier-dev/protocol/machines/managed/managedMachineV1");
    vi.resetModules();
  }, 30_000);

  it("loads provisioners.ts without eagerly importing actionSpecs, actionsV1, or managedMachineV1", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("provisioners must not eagerly import @happier-dev/protocol/actions/actionSpecs");
    });
    vi.doMock("@happier-dev/protocol/machines/managed/actionsV1", () => {
      throw new Error("provisioners must not eagerly import @happier-dev/protocol/machines/managed/actionsV1");
    });
    vi.doMock("@happier-dev/protocol/machines/managed/managedMachineV1", () => {
      throw new Error("provisioners must not eagerly import @happier-dev/protocol/machines/managed/managedMachineV1");
    });

    const mod = await import("./provisioners.js");
    expect(mod.readMachineProvisionerHostAvailability({ host: "native" })).toEqual({
      available: false,
      code: "guest_cli_identity_unavailable",
      executionTarget: "account",
      requiresController: false,
    });
    expect(await mod.prepareManagedAcquireProvisionerAdmissionV1(
      { actionId: "machines.managed.inspect", input: {}, context: {} } as never,
      async () => null,
    )).toBeNull();
    expect(await mod.executeManagedProvisionerDiscovery({
      actionId: "machines.provisioners.list",
      value: { homeId: "home" } as never,
      entries: [],
    })).toEqual({ provisioners: [] });
  }, 30_000);

  it("loads presetOrigination.ts without eagerly importing actionSpecs", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("presetOrigination must not eagerly import @happier-dev/protocol/actions/actionSpecs");
    });

    const mod = await import("./presetOrigination.js");
    expect(typeof mod.bindManagedPresetAcquireOriginV1).toBe("function");
    expect(typeof mod.prepareManagedWorkflowPlacementV1).toBe("function");
  }, 30_000);
});

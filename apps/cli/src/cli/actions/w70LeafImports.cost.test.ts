import { afterEach, describe, expect, it, vi } from "vitest";

describe("W70 clean CLI/daemon leaf-import cost contracts", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/agents");
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.resetModules();
  }, 60_000);

  it("loads controlTypes, qualifiedPurposeAuthority, and projectSessionConnectedServiceAuthSwitchOptions without importing @happier-dev/agents root barrel", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/agents", () => {
      throw new Error("clean CLI leaf modules must not import @happier-dev/agents root barrel");
    });

    const controlTypes = await import("@/integrations/terminalHost/controlTypes");
    const qualifiedPurpose = await import("@/daemon/connectedServices/requestAuth/qualifiedPurposeAuthority");
    const authSwitch = await import("@/daemon/connectedServices/sessionAuthSwitch/projectSessionConnectedServiceAuthSwitchOptions");
    expect(controlTypes.TERMINAL_SPECIAL_KEYS).toContain("ShiftTab");
    expect(typeof qualifiedPurpose.ConnectedServiceQualifiedPurposeAuthorityError).toBe("function");
    expect(typeof authSwitch.projectSessionConnectedServiceAuthSwitchOptions).toBe("function");
  }, 90_000);

  it("loads approvalPrompt without importing monolithic @happier-dev/protocol/actions/actionSpecs", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("approvalPrompt must not eagerly import monolithic @happier-dev/protocol/actions/actionSpecs");
    });

    const approvalPrompt = await import("./approvalPrompt");
    expect(typeof approvalPrompt.presentCliActionApproval).toBe("function");
  }, 60_000);
});

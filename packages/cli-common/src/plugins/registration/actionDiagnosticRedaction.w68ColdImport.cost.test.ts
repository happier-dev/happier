import { afterEach, describe, expect, it, vi } from "vitest";

describe("actionDiagnosticRedaction & registration barrel W68 zero-actionSpecs cold-import cost contract", () => {
  afterEach(() => {
    vi.doUnmock("ajv");
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.doUnmock("@happier-dev/protocol/actions/actionApprovalPresentation");
    vi.resetModules();
  }, 30_000);

  it("imports actionDiagnosticRedaction without AJV, actionSpecs, or actionApprovalPresentation", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => {
      throw new Error("actionDiagnosticRedaction must not eagerly load ajv");
    });
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("actionDiagnosticRedaction must not eagerly load actionSpecs");
    });
    vi.doMock("@happier-dev/protocol/actions/actionApprovalPresentation", () => {
      throw new Error("actionDiagnosticRedaction must not import actionApprovalPresentation (use targetActionApprovalInputProjection)");
    });

    const mod = await import("./actionDiagnosticRedaction.js");
    const scrubbed: string[] = [];
    const conf = mod.registerTargetActionDiagnosticInput(
      { apiKey: "sk-secret-123", publicName: "ok" },
      ["apiKey"],
      (text) => scrubbed.push(text),
    );
    expect(conf.paths).toEqual(["apiKey"]);
    expect(scrubbed).toContain("sk-secret-123");
  }, 30_000);

  it("imports cli-common/plugins/registration barrel without actionSpecs or actionApprovalPresentation", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("cli-common/plugins/registration barrel must not eagerly load actionSpecs");
    });
    vi.doMock("@happier-dev/protocol/actions/actionApprovalPresentation", () => {
      throw new Error("cli-common/plugins/registration barrel must not eagerly load actionApprovalPresentation");
    });

    const barrel = await import("./index.js");
    expect(typeof barrel.registerTargetActionDiagnosticInput).toBe("function");
    expect(typeof barrel.createPluginRegistrationScope).toBe("function");
  }, 30_000);
});

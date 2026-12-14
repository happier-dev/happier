import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("W73 @happier-dev/plugin-sdk cold-import AJV & actionSpecs cut contracts", () => {
  afterEach(() => {
    vi.doUnmock("ajv");
    vi.doUnmock("@happier-dev/protocol/plugins/actions/invocation");
    vi.doUnmock("@happier-dev/protocol/actions/actionSpecs");
    vi.resetModules();
  });

  it("imports errors.ts with 0 AJV and 0 plugins/actions/invocation while preserving PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => { throw new Error("plugin-sdk/errors must not load ajv"); });
    vi.doMock("@happier-dev/protocol/plugins/actions/invocation", () => {
      throw new Error("plugin-sdk/errors must not import plugins/actions/invocation");
    });

    const mod = await import("./errors.js");
    expect(mod.PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE).toBe("plugin_action_current_intent_rejected");
    expect(typeof mod.PluginError).toBe("function");
  }, 30_000);

  it("decouples deploymentTargets.ts from static json-schema-validation and lazily validates hosted and non-hosted role inputs identically through ESM import", async () => {
    const src = readFileSync(resolve(HERE, "deploymentTargets.ts"), "utf8");
    expect(src).not.toMatch(/^\s*import\s+(?!type\b)[^;]*from\s+["\x27]@happier-dev\/protocol\/plugins\/actions\/json-schema-validation["\x27]/m);
    expect(src).not.toContain("createRequire");

    vi.resetModules();
    const { validateHostedDeploymentRoleInput } = await import("./deploymentTargets.js");
    const schema = {
      type: "object" as const,
      properties: {
        credentialRef: { type: "string" as const, minLength: 1 },
        projectId: { type: "string" as const, minLength: 1 },
      },
      required: ["credentialRef", "projectId"],
      additionalProperties: false,
    };
    expect(await validateHostedDeploymentRoleInput(schema, { credentialRef: "c1", projectId: "p1" })).toBe(true);
    expect(await validateHostedDeploymentRoleInput(schema, { projectId: "p1" })).toBe(false);
    expect(await validateHostedDeploymentRoleInput(schema, {
      projectId: "p1",
      credentialPrincipal: {
        kind: "account",
        accountId: "acc-1",
        purpose: { consumer: { pluginId: "happier.deploy.vercel", localId: "vercel" }, purpose: "deploy" },
        target: {
          kind: "hosted",
          hostedCredential: { kind: "hosted_provider", providerId: "vercel", accountId: "acc-1", environment: "production" },
        },
      },
    })).toBe(false);
  }, 30_000);

  it("imports sessions/status with 0 actionSpecs at module load", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/actions/actionSpecs", () => {
      throw new Error("sessions/status must not eagerly load actionSpecs");
    });
    const mod = await import("./sessions/status.js");
    expect(mod.SessionStatusActionResultV1Schema).toBeDefined();
    expect(mod.SessionAcceptedWorkspaceV1Schema).toBeDefined();
  }, 30_000);

  it("imports ActionOperationAddressV1ProtocolSchema in protocol/projectExecution.ts from addressV1 leaf", () => {
    const src = readFileSync(resolve(HERE, "protocol/projectExecution.ts"), "utf8");
    expect(src).toContain("@happier-dev/protocol/actions/operations/addressV1");
    expect(src).not.toContain("@happier-dev/protocol/actions/specs/actionOperations");
  });
});

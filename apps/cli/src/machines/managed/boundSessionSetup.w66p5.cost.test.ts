import { PassThrough } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import axios from "@/api/client/credentialAxios";
import { AccountSettingsSchema, sealSavedSecretResourceStoredContentV1 } from "@happier-dev/protocol";
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { resolveAccountSettingsScopeKeyForToken } from "@/settings/accountSettings/accountSettingsScopeKey";
import { ManagedMachineFullV1Schema } from "@happier-dev/protocol/machines/managed/managedMachineV1";
import { MachineRecipeV1Schema } from "@happier-dev/protocol/machines/setup/machineRecipeV1";
import { runMachineSetupEffectInternal } from "../setup/effectInternal";
import { runBoundSessionSetup } from "./boundSessionSetup";

describe("W66-P5 runBoundSessionSetup interpreter + secret prep overlap cost contract", () => {
  it("overlaps ensureRecipeInterpreter with prepareMachineSetupSecretEnvironment (peak concurrency === 2)", async () => {
    const home = await mkdtemp(join(tmpdir(), "w66p5-bound-setup-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));

    const machine = ManagedMachineFullV1Schema.parse({
      id: "bound-target", homeId: "home", custodianAccountId: "owner",
      controller: { machineId: "controller", installationId: "installation" },
      preset: { id: "preset", revision: 1, contentEncryptionMode: "plain" },
      launch: { provider: { pluginId: "acme.compute", localId: "vm" }, schemaVersion: 1, name: "Target", choices: {} },
      enrollmentIdentity: { kind: "existingUser", role: "adopted" }, acquisitionMode: "resource-bound",
      allocation: "bound", creationState: "active", desired: "start", desiredWhen: "now", intentRevision: 0,
      resource: { contributionRef: { pluginId: "acme.compute", localId: "vm" }, schemaVersion: 1, value: {} },
      retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
    });
    const recipe = MachineRecipeV1Schema.parse({
      id: "tool", revision: "1", title: "Guest tool",
      inputSchema: { type: "object", properties: { tool: { type: "string" } }, required: ["tool"], additionalProperties: false },
      steps: [{
        id: "install", kind: "command", executable: "guest-install", args: [{ kind: "input", path: "tool" }],
        check: { executable: "guest-check", args: [{ kind: "input", path: "tool" }], unsatisfiedExitCodes: [1] },
      }],
    });
    const token = "requester-account-token";
    const resourceId = "setup-secret";
    const ref = `happier:shared-secret:v1:${resourceId}`;
    const context = createInvocationSavedSecretOperationContextV1({
      credentials: { token, encryption: null },
      snapshot: {
        source: "network", settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
        settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(token),
      },
      serverHttpBaseUrl: "https://requester-home.example",
      isCurrent: async () => true,
    });
    onTestFinished(() => context.withdrawCatalog());

    const material = {
      resourceId, encryptionMode: "plain", recipientEnvelope: null,
      entry: {
        ref, source: "shared_resource", relationship: "recipient", name: "Script key", kind: "token",
        ownerAccountId: "requester", revision: 3, materialStatus: "ready",
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
      },
      storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId, mode: "plain", content: { v: 1, name: "Script key", kind: "token", value: "ephemeral-val" },
      }),
    };

    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

    const getSpy = vi.spyOn(axios, "get").mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      if (inFlight >= 2) releaseBoth();
      await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
      inFlight -= 1;
      return { status: 200, data: { resources: [material] } };
    });
    onTestFinished(() => getSpy.mockRestore());

    const signal = new AbortController().signal;
    await runBoundSessionSetup({
      machine,
      sessionId: "committed-session",
      requesterAccountId: "requester",
      binaryPath: "/guest/default/happier",
      ensureRecipeInterpreter: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        if (inFlight >= 2) releaseBoth();
        await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
        inFlight -= 1;
        return "/guest/prepared/happier";
      },
      platform: { os: "linux", arch: "x64", home },
      setup: {
        items: [{ kind: "setupRecipe", selection: { ref: { pluginId: "guest.tools", recipeId: "tool", revision: "1" }, inputs: { tool: "first" } } }],
        scripts: [{ body: "test -n \"$SETUP_KEY\"" }],
        secretRefs: { v: 1, bindings: { SETUP_KEY: { ref, revision: 3 } } },
      },
      recipes: [{ pluginId: "guest.tools", definition: recipe }],
      savedSecrets: { credentials: context.credentials, serverHttpBaseUrl: context.serverHttpBaseUrl, operationContext: context },
      operation: { actionRequestId: "session-op", signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
      signal,
      report: async () => {},
      transport: {
        putFile: async () => { throw new Error("unexpected"); },
        exec: async (request) => {
          if (!request.command.includes("/guest/prepared/happier")) return { status: 0, stdout: "", stderr: "" };
          const stdin = new PassThrough(), stdout = new PassThrough();
          let output = "";
          stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); request.onStdoutChunk?.(chunk.toString()); });
          stdin.end(request.input);
          const status = await runMachineSetupEffectInternal(["--operation-id=session-op"], {
            stdin, stdout, signal: request.signal, readUid: () => 0, platform: "linux",
            runNative: async () => ({ code: 0, stdout: "", stderr: "" }),
          });
          return { status, stdout: output, stderr: "" };
        },
      },
    });

    expect(peak).toBe(2);
  });
});

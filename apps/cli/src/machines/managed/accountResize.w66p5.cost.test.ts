import { afterEach, describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import { createActionExecutor } from "@happier-dev/protocol/actions";
import { computeActionInputApprovalDigestV1 } from "@happier-dev/protocol/actions/decisionAuthority";
import { ActionsSettingsV1Schema } from "@happier-dev/protocol/actions/actionSettings";
import { ManagedMachineActionInputSchemasV1 } from "@happier-dev/protocol/machines/managed/actionsV1";
import { ManagedOpaquePresetMachineV1Schema } from "@happier-dev/protocol/machines/managed/managedMachineV1";
import { ManagedMachinePresetContentV1Schema } from "@happier-dev/protocol/machines/managed/managedMachinePresetContentV1";
import { PluginAvailabilityActionHttpPathsV1 } from "@happier-dev/protocol/plugins/availability";
import { fixture } from "@/plugins/runtime/invocation/actions/managedCustody.testkit";
import { installAxiosFastifyAdapter } from "@/testkit/http/axiosAdapter";
import { executeCliManagedAccountResize } from "./accountResize";

const token = `header.${Buffer.from(JSON.stringify({ sub: "owner" })).toString("base64url")}.signature`;
const serverUrl = "http://opaque-resize-w66p5.test";
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); });

describe("W66-P5 executeCliManagedAccountResize overlap cost contract", () => {
  it("overlaps readCurrentAccountPluginExecutionSelection with hydrator.prepareResize on opaque presets (peak concurrency === 2)", async () => {
    const native = fixture();
    const manifest = native.manifest;
    const provisioner = manifest.contributes.machineProvisioners[0]!;
    const provider = { pluginId: manifest.id, localId: provisioner.id };
    const launch = { provider, schemaVersion: provisioner.schemaVersion, name: "private-machine", choices: {} };
    const resource = { contributionRef: provider, schemaVersion: provisioner.schemaVersion, value: { id: "private-native" } };
    const observation = { observedAt: 10, availability: "present" as const, power: "stopped" as const, storage: "retained" as const, size: { cpuCores: 4 } };

    let inFlight = 0;
    let peak = 0;
    let releaseBoth!: () => void;
    const bothEntered = new Promise<void>((resolve) => { releaseBoth = resolve; });

    const app = fastify();
    cleanup.push(() => app.close());
    app.post(PluginAvailabilityActionHttpPathsV1["account.plugins.availability.intent.read"], async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      if (inFlight >= 2) releaseBoth();
      await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
      inFlight -= 1;
      return {
        availabilityCursor: 1, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
        intent: { pluginId: provider.pluginId, desiredVersion: "1.0.0", enabled: true, offlineUiHosting: "enabled", writableCollections: [], revision: "intent-1" },
        release: {
          ref: { pluginId: provider.pluginId, version: "1.0.0" }, archiveDigestSha256: `sha256:${"a".repeat(64)}`,
          normalizedManifest: manifest, collectionContracts: [], uiSlots: [],
          packageAssetArchive: { archiveDigestSha256: `sha256:${"b".repeat(64)}`, resources: [] },
        },
        uiArtifacts: [], packageAssets: [],
      };
    });
    await app.ready();
    cleanup.push(installAxiosFastifyAdapter({ app, origin: serverUrl }));

    const presetHydration = await import("./presetHydration");
    const origCreate = presetHydration.createManagedPresetHydrator;
    vi.spyOn(presetHydration, "createManagedPresetHydrator").mockImplementation((args) => {
      const real = origCreate(args);
      return {
        ...real,
        prepareResize: async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          if (inFlight >= 2) releaseBoth();
          await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return { cpuCores: 4 };
        },
      };
    });

    const structural = ManagedOpaquePresetMachineV1Schema.parse({
      id: "managed", homeId: "home", custodianAccountId: "owner",
      preset: { id: "preset", revision: 1, contentEncryptionMode: "plain" },
      allocation: "bound", creationState: "active", desired: "stop", desiredWhen: "now",
      intentRevision: 1, retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
    });
    const baseContent = { t: "plain" as const, v: ManagedMachinePresetContentV1Schema.parse({ v: 1, name: "private-preset", launch, nativeResult: { kind: "bound", resource }, observation }) };

    const executor = createActionExecutor({
      managedMachineAction: async ({ context, input }) => executeCliManagedAccountResize({
        body: ManagedMachineActionInputSchemasV1["machines.managed.resize"].parse(input),
        context,
        credentials: { token, encryption: null },
        serverUrl,
        post: async (path, _body, schema) => {
          if (path === "admit-control") return schema.parse({ machine: structural, presetContent: { content: baseContent, recipients: [] }, replayed: false });
          if (path === "report-resize") return schema.parse({ machine: structural });
          throw new Error(`Unexpected path ${path}`);
        },
      }),
      routeHostChildAction: async ({ input }) => {
        const req = input as { action: { localId: string } };
        if (req.action.localId === provisioner.actions.resize) return { ok: true, result: { kind: "confirmed" } };
        if (req.action.localId === provisioner.actions.inspect) return { ok: true, result: observation };
        throw new Error(`Unexpected child ${req.action.localId}`);
      },
    });

    const requestId = "resize-w66p5";
    const actionId = "machines.managed.resize" as const;
    const actionInput = {
      homeId: "home", managedId: "managed",
      presetContentOverride: { content: baseContent },
    };
    const outcome = await executor.execute(actionId, actionInput, {
      surface: "cli", authority: "present_user", actionCaller: { kind: "host" },
      serverId: "home", runtimeAccountId: "owner", actionRequestId: requestId,
      externalActionTarget: { kind: "machine", machineId: "account-host" },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
      presentUserConfirmation: {
        actionId, inputDigest: computeActionInputApprovalDigestV1(actionId, actionInput), requestId,
        accountId: "owner", serverId: "home", target: { kind: "machine", machineId: "account-host" },
      },
    });

    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    expect(peak).toBe(2);
  });
});

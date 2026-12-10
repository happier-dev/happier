import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import { accountSettingsParse } from "@happier-dev/protocol";
import { readAgentConnectedAccountServiceKeysV1 } from "@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1";
import type { PluginProjectionV2 } from "@happier-dev/protocol/daemon/contributionRegistryProjection";
import * as bootstrapSettings from "@/settings/accountSettings/bootstrapAccountSettingsContext";
import { createPrepareSessionSpawnInput } from "./prepareSessionSpawnInput";

const CLI_DIR = resolve(process.cwd());

function probeLoadedModules(targetRelativePath: string): Readonly<{
  agentsRootCount: number;
  totalModules: number;
}> {
  const script = `
    import { registerHooks } from "node:module";
    const urls = new Set();
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const res = nextResolve(specifier, context);
        if (res.url) urls.add(res.url);
        return res;
      },
    });
    await import(process.argv[1]);
    const list = [...urls];
    console.log(JSON.stringify({
      agentsRootCount: list.filter((u) => u.endsWith("packages/agents/src/index.ts") || u.endsWith("packages/agents/dist/index.js")).length,
      totalModules: list.length,
    }));
  `;
  const raw = execFileSync(
    process.execPath,
    ["--conditions=happier-source", "--import", "tsx", "-e", script, targetRelativePath],
    {
      cwd: CLI_DIR,
      encoding: "utf8",
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1", HAPPIER_DISABLE_COMPILE_CACHE: "1" },
      timeout: 90_000,
    },
  );
  const lastLine = raw.trim().split("\n").at(-1) ?? "{}";
  return JSON.parse(lastLine);
}

afterEach(() => vi.restoreAllMocks());

describe("W79 CLI cold session creation & spawn overlap cost contracts", () => {
  it("importing agentNativeReturn loads zero @happier-dev/agents root barrel", () => {
    const counts = probeLoadedModules("./src/session/agentTransition/agentNativeReturn.ts");
    expect(counts.agentsRootCount).toBe(0);
  }, 120_000);

  it("createPrepareSessionSpawnInput overlaps connectedServices inventory with memberSnapshot bootstrap when multi-provider pool cannot apply", async () => {
    let resolveMemberSnapshot!: (value: any) => void;
    const memberSnapshotGate = new Promise<any>((res) => {
      resolveMemberSnapshot = res;
    });
    vi.spyOn(axios, "request").mockResolvedValue({ status: 200, data: { homeDefaults: null } });
    vi.spyOn(bootstrapSettings, "bootstrapAccountSettingsContext").mockImplementation(() => memberSnapshotGate);

    const connectedAccounts = [
      {
        purpose: "login" as const,
        service: { pluginId: "qa.w79-svc", localId: "svc" },
        materializationKinds: ["environment" as const],
      },
    ];
    const [expectedServiceKey] = readAgentConnectedAccountServiceKeysV1(connectedAccounts);

    let connectedServicesStartedBeforeMemberSnapshotSettled = false;
    let memberSnapshotSettled = false;
    const spawnConnectedServicesList = vi.fn(async () => {
      if (!memberSnapshotSettled) {
        connectedServicesStartedBeforeMemberSnapshotSettled = true;
      }
      return {
        items: [
          {
            serviceId: expectedServiceKey,
            profiles: [{ profileId: "prof-1" }],
          },
        ],
      };
    });

    const credentials = { token: "requester-token", encryption: null, credentialProvenance: "stored_session" as const };
    const agentTarget = { kind: "agent" as const, identity: { pluginId: "qa.w79-agent", localId: "runner" } };
    const prepare = createPrepareSessionSpawnInput(
      {
        credentials,
        token: credentials.token,
        mode: "plain",
        sessionId: "",
        ctx: null,
        serverId: "home",
        serverHttpBaseUrl: "https://home.test",
        explicitMachineId: "remote-machine",
      },
      { serverId: "home", serverHttpBaseUrl: "https://home.test" },
      {
        spawnConnectedServicesList,
        readMachineAgentProjection: async () => ({
          v: 2,
          generation: 1,
          familiesById: {},
          agentsById: {
            "qa.w79-agent/runner": {
              id: "qa.w79-agent/runner",
              identity: agentTarget.identity,
              connectedAccounts,
            },
          },
        } as unknown as PluginProjectionV2),
      },
    );

    const runPromise = prepare(
      {
        executionTarget: { serverId: "home", machineId: "remote-machine" },
        agentTarget,
        directory: { kind: "path", path: "/repo" },
        connectedServicesAuthIntent: { kind: "connected", serviceId: null, selection: null, id: "prof-1" },
      },
      { surface: "cli", authority: "present_user" },
    );

    await vi.waitFor(() => {
      expect(spawnConnectedServicesList).toHaveBeenCalledTimes(1);
    }, { timeout: 3000 });

    expect(connectedServicesStartedBeforeMemberSnapshotSettled).toBe(true);

    memberSnapshotSettled = true;
    resolveMemberSnapshot({
      settings: accountSettingsParse({}),
      settingsVersion: 0,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      source: "network",
      scopeKey: "test-scope",
    });

    const prepared = await runPromise;
    expect(prepared.input.executionTarget?.machineId).toBe("remote-machine");
    expect(prepared.input.connectedServices?.bindingsByServiceId?.[expectedServiceKey!]).toEqual({
      source: "connected",
      selection: "profile",
      profileId: "prof-1",
    });
  });
});

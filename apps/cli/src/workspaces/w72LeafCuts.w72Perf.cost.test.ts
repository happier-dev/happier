import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const cliRoot = resolve(import.meta.dirname, "../..");

function probeLoadedModules(entryRelativePaths: readonly string[]): readonly string[] {
  const child = `
    import { registerHooks } from "node:module";
    const urls = [];
    registerHooks({
      load(url, context, nextLoad) {
        urls.push(url);
        return nextLoad(url, context);
      },
    });
    for (const rel of JSON.parse(process.env.W72_ENTRIES)) {
      await import(rel);
    }
    console.log(JSON.stringify(urls));
  `;
  const stdout = execFileSync(
    process.execPath,
    ["--conditions=happier-source", "--import", "tsx", "-e", child],
    {
      cwd: cliRoot,
      env: {
        ...process.env,
        NODE_DISABLE_COMPILE_CACHE: "1",
        HAPPIER_DISABLE_COMPILE_CACHE: "1",
        W72_ENTRIES: JSON.stringify(entryRelativePaths),
      },
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  return JSON.parse(stdout.trim().split("\n").pop() ?? "[]") as string[];
}

describe("W72 protocol/agents leaf cuts and heavy-dep deferral cost contracts", () => {
  it("keeps clean workspace, SCM, plugin-authoring, action-dep, and CLI command modules off eager sync actionSpecs, tar, and smol-toml", () => {
    const noSyncActionSpecs = [
      "src/workspaces/prepareDeployment.ts",
      "src/scm/checkpoints/readRepositoryCheckpointTranscriptPage.ts",
      "src/cli/actions/adapters/sessionSecretRequest.ts",
      "src/plugins/scaffold/scaffold.ts",
      "src/plugins/authoring/publish.ts",
      "src/plugins/authoring/publishGithub.ts",
      "src/plugins/devLoop/actions.ts",
      "src/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge.ts",
      "src/session/actions/cliActionDeps/filesystem.ts",
      "src/scm/actions/sessionBoundAction.ts",
      "src/cli/commands/session/actions/execute.ts",
      "src/cli/commands/connect/connectedAccountDaemonClient.ts",
    ];
    for (const rel of noSyncActionSpecs) {
      const source = readFileSync(resolve(cliRoot, rel), "utf8");
      expect(source, `${rel} must not statically import @happier-dev/protocol/actions/actionSpecs`).not.toMatch(
        /^import\s+(?!type\b)[^;]*from\s+["\x27]@happier-dev\/protocol\/actions\/actionSpecs["\x27]/m,
      );
    }
    const publishSrc = readFileSync(resolve(cliRoot, "src/plugins/authoring/publish.ts"), "utf8");
    expect(publishSrc).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+["\x27]tar["\x27]/m);
    const stateSharingSrc = readFileSync(
      resolve(cliRoot, "src/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor.ts"),
      "utf8",
    );
    expect(stateSharingSrc).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+["\x27]smol-toml["\x27]/m);
  });

  it("cold-importing prepareDeployment, checkpointTranscriptPage, and sessionSecretRequest never loads monolithic actionSpecs.ts", () => {
    const loaded = probeLoadedModules([
      "./src/workspaces/prepareDeployment.ts",
      "./src/scm/checkpoints/readRepositoryCheckpointTranscriptPage.ts",
      "./src/cli/actions/adapters/sessionSecretRequest.ts",
    ]);
    expect(loaded.filter((u) => u.includes("actions/actionSpecs.ts"))).toEqual([]);
  }, 60_000);

  it("keeps all 9 clean CLI modules off @happier-dev/agents root barrel and never loads packages/agents/src/index.ts for light leaf owners", () => {
    const noAgentsRoot = [
      "src/daemon/guard/readGuardSessionTitle.ts",
      "src/daemon/connectedServices/accountUsage/hydration.ts",
      "src/session/fork/resolveForkInheritedOverridesFromMetadata.ts",
      "src/session/handoff/resolveSessionHandoffSourceAuthority.ts",
      "src/api/machine/sessionHandoff/start.ts",
      "src/session/services/getSessionStatus.ts",
      "src/capabilities/installJobs/agentInstallJobOwner.ts",
      "src/agent/runtime/permissions/bindModeQueue.ts",
      "src/agent/runtime/runPermissionModePromptLoop.ts",
    ];
    for (const rel of noAgentsRoot) {
      const source = readFileSync(resolve(cliRoot, rel), "utf8");
      expect(source, `${rel} must not statically import @happier-dev/agents root barrel`).not.toMatch(
        /^import\s+(?!type\b)[^;]*from\s+["\x27]@happier-dev\/agents["\x27]/m,
      );
    }
    const loaded = probeLoadedModules([
      "./src/daemon/guard/readGuardSessionTitle.ts",
      "./src/daemon/connectedServices/accountUsage/hydration.ts",
      "./src/session/fork/resolveForkInheritedOverridesFromMetadata.ts",
      "./src/session/handoff/resolveSessionHandoffSourceAuthority.ts",
      "./src/api/machine/sessionHandoff/start.ts",
    ]);
    expect(loaded.filter((u) => u.includes("packages/agents/src/index.ts"))).toEqual([]);
  }, 60_000);

  it("cold-importing session/actions/execute and connect/connectedAccountDaemonClient never loads monolithic actionSpecs.ts", () => {
    const loaded = probeLoadedModules([
      "./src/cli/commands/session/actions/execute.ts",
      "./src/cli/commands/connect/connectedAccountDaemonClient.ts",
    ]);
    expect(loaded.filter((u) => u.includes("actions/actionSpecs.ts"))).toEqual([]);
  }, 60_000);
});

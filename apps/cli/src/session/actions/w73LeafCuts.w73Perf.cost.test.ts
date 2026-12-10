import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const CLI_ROOT = resolve(__dirname, "../../..");

const ACTION_SPEC_LEAF_FILES = [
  "src/session/actions/createDaemonPluginActionExecutor.ts",
  "src/session/actions/readContributedActionExecutionPlacement.ts",
  "src/api/machine/capturedMachineAction.ts",
  "src/api/machine/machineGuard.ts",
  "src/rpc/handlers/daemonBrowserContext.ts",
  "src/rpc/handlers/sessionLifecycleActionExecutor.ts",
  "src/plugins/runtime/webhooks/pluginWebhookActionExecutor.ts",
] as const;

const AGENTS_LEAF_FILES = [
  "src/providers/spawn/currentDefinitiveRejection.ts",
  "src/session/fork/providerNativeForkDispatch.ts",
] as const;

const TAR_DEFER_FILES = [
  "src/deployments/targets/ownServer/restoreUpload.ts",
  "src/daemon/local/services/launch/nativeComposeImageIdentity.ts",
  "src/workspaces/sync/workspaceSyncNativeConfinedFileSystem.ts",
] as const;

function stripTypeOnlyImports(source: string): string {
  return source.replace(/^\s*import\s+type\b[\s\S]*?;\s*$/gm, "");
}

function probeColdImport(modulePaths: readonly string[]): Readonly<{
  actionSpecsLoaded: number;
  agentsRootLoaded: number;
  tarLoaded: number;
  wsLoaded: number;
}> {
  const script = [
    "import { registerHooks } from \"node:module\";",
    "import { resolve } from \"node:path\";",
    "import { pathToFileURL } from \"node:url\";",
    "const loaded = new Set();",
    "registerHooks({ load(url, ctx, next) { loaded.add(url); return next(url, ctx); } });",
    "const targets = JSON.parse(process.argv[1]);",
    "for (const rel of targets) { await import(pathToFileURL(resolve(rel)).href); }",
    "const urls = [...loaded];",
    "console.log(JSON.stringify({",
    "  actionSpecsLoaded: urls.filter((u) => u.endsWith(\"/actionSpecs.ts\") || u.endsWith(\"/actionSpecs.js\")).length,",
    "  agentsRootLoaded: urls.filter((u) => u.endsWith(\"/packages/agents/src/index.ts\") || u.endsWith(\"/packages/agents/dist/index.js\")).length,",
    "  tarLoaded: urls.filter((u) => u.includes(\"/tar/\")).length,",
    "  wsLoaded: urls.filter((u) => u.includes(\"/ws/\")).length,",
    "}));",
    "process.exit(0);",
  ].join("\n");
  const out = execFileSync(
    process.execPath,
    ["--conditions=happier-source", "--import", "tsx", "--input-type=module", "-e", script, JSON.stringify(modulePaths)],
    {
      cwd: CLI_ROOT,
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1", HAPPIER_DISABLE_COMPILE_CACHE: "1" },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  return JSON.parse(out.trim().split("\n").pop()!);
}

describe("W73 CLI leaf cuts & heavy-dependency deferrals", () => {
  it("keeps 7 clean CLI session/RPC/webhook modules off static actionSpecs", () => {
    const offenders: string[] = [];
    for (const rel of ACTION_SPEC_LEAF_FILES) {
      const body = stripTypeOnlyImports(readFileSync(resolve(CLI_ROOT, rel), "utf8"));
      if (/from\s+["\x27]@happier-dev\/protocol\/actions\/actionSpecs["\x27]/.test(body)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("loads zero monolithic actionSpecs on cold import of clean session/RPC/webhook modules", () => {
    const res = probeColdImport(ACTION_SPEC_LEAF_FILES);
    expect(res.actionSpecsLoaded).toBe(0);
  }, 60_000);

  it("keeps clean spawn/fork modules off @happier-dev/agents root barrel", () => {
    for (const rel of AGENTS_LEAF_FILES) {
      const body = stripTypeOnlyImports(readFileSync(resolve(CLI_ROOT, rel), "utf8"));
      expect(body).not.toMatch(/from\s+["\x27]@happier-dev\/agents["\x27]/);
    }
    const res = probeColdImport(AGENTS_LEAF_FILES);
    expect(res.agentsRootLoaded).toBe(0);
  }, 60_000);

  it("defers ws on serviceExportMachineForward and tar across archive/sync/deploy modules", () => {
    const wsBody = stripTypeOnlyImports(
      readFileSync(resolve(CLI_ROOT, "src/daemon/peer/iroh/serviceExportMachineForward.ts"), "utf8"),
    );
    expect(wsBody).not.toMatch(/from\s+["\x27]ws["\x27]/);
    for (const rel of TAR_DEFER_FILES) {
      const body = stripTypeOnlyImports(readFileSync(resolve(CLI_ROOT, rel), "utf8"));
      expect(body).not.toMatch(/from\s+["\x27]tar["\x27]/);
    }
    const res = probeColdImport([
      "src/daemon/peer/iroh/serviceExportMachineForward.ts",
      ...TAR_DEFER_FILES,
    ]);
    expect(res.wsLoaded).toBe(0);
    expect(res.tarLoaded).toBe(0);
  }, 60_000);
});

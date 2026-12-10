import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const CLI_ROOT = resolve(__dirname, "../../..");

const ACTION_SPEC_LEAF_FILES = [
  "src/daemon/browser/extensionBridge/extensionBridgeBrokerAdapter.ts",
] as const;

const AGENTS_LEAF_FILES = [
  "src/session/handoff/agentBundle/export.ts",
  "src/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter.ts",
] as const;

const TAR_YAUZL_WS_DEFER_FILES = [
  "../../packages/release-runtime/src/archiveExtraction.ts",
  "../../packages/cli-common/src/firstPartyRuntime/personalHome/archive.ts",
  "src/plugins/distribution/archive/extract.ts",
  "src/plugins/packaging/pack.ts",
  "src/plugins/runtime/fetch/webSocket.ts",
] as const;

function stripTypeOnlyImports(source: string): string {
  return source.replace(/^\s*import\s+type\b[\s\S]*?;\s*$/gm, "");
}

function probeColdImport(modulePaths: readonly string[]): Readonly<{
  actionSpecsLoaded: number;
  agentsRootLoaded: number;
  tarLoaded: number;
  yauzlLoaded: number;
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
    "  yauzlLoaded: urls.filter((u) => u.includes(\"/yauzl/\")).length,",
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
      timeout: 90_000,
    },
  );
  return JSON.parse(out.trim().split("\n").pop()!);
}

describe("W74 CLI & runtime leaf cuts & heavy-dependency deferrals", () => {
  it("keeps extensionBridgeBrokerAdapter off @happier-dev/protocol/actions barrel and loads zero actionSpecs", () => {
    for (const rel of ACTION_SPEC_LEAF_FILES) {
      const body = stripTypeOnlyImports(readFileSync(resolve(CLI_ROOT, rel), "utf8"));
      expect(body).not.toMatch(/from\s+["\x27]@happier-dev\/protocol\/actions(?:\/actionSpecs)?["\x27]/);
    }
    const res = probeColdImport(ACTION_SPEC_LEAF_FILES);
    expect(res.actionSpecsLoaded).toBe(0);
  }, 90_000);

  it("keeps clean session handoff & usage-limit modules off @happier-dev/agents root barrel", () => {
    for (const rel of AGENTS_LEAF_FILES) {
      const body = stripTypeOnlyImports(readFileSync(resolve(CLI_ROOT, rel), "utf8"));
      expect(body).not.toMatch(/from\s+["\x27]@happier-dev\/agents["\x27]/);
    }
    const res = probeColdImport(AGENTS_LEAF_FILES);
    expect(res.agentsRootLoaded).toBe(0);
  }, 90_000);

  it("defers tar, yauzl, and ws across release-runtime, cli-common archive, plugin archive/pack, and plugin webSocket modules", () => {
    for (const rel of TAR_YAUZL_WS_DEFER_FILES) {
      const body = stripTypeOnlyImports(readFileSync(resolve(CLI_ROOT, rel), "utf8"));
      expect(body).not.toMatch(/from\s+["\x27](?:tar|yauzl|ws)["\x27]/);
    }
    const res = probeColdImport(TAR_YAUZL_WS_DEFER_FILES);
    expect(res.tarLoaded).toBe(0);
    expect(res.yauzlLoaded).toBe(0);
    expect(res.wsLoaded).toBe(0);
  }, 90_000);
});

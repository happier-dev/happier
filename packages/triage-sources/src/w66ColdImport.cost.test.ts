import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fitActionResultSequenceV1 } from "./projection/actionResultSequence.js";
import { fitActionResultTextV1 } from "./projection/actionResultText.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

function probeColdImport(relPath: string) {
  const targetPath = resolve(import.meta.dirname, relPath);
  const registerPath = resolve(REPO_ROOT, "packages/cli-common/registerSourceRuntime.mjs");
  const probe = `
    import { registerHooks } from "node:module";
    const loaded = new Set();
    registerHooks({
      resolve(specifier, context, next) {
        const res = next(specifier, context);
        if (res?.url?.startsWith("file://")) loaded.add(res.url.slice(7));
        return res;
      }
    });
    await import(process.argv[1]);
    const files = [...loaded];
    console.log(JSON.stringify({
      fileCount: files.length,
      loadedActionSpecs: files.some((f) => f.includes("actionSpecs")),
      loadedPluginSdkRoot: files.some((f) => /plugin-sdk\\/(src|dist)\\/index\\./.test(f)),
      loadedPluginSdkActionsBarrel: files.some((f) => /plugin-sdk\\/(src|dist)\\/actions\\/index/.test(f)),
      ajvFileCount: files.filter((f) => f.includes("/ajv")).length,
    }));
  `;
  const raw = execFileSync(
    process.execPath,
    ["--conditions=happier-source", "--import", registerPath, "--input-type=module", "-e", probe, targetPath],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1", HAPPIER_DISABLE_COMPILE_CACHE: "1" },
      encoding: "utf8",
      timeout: 60000,
    },
  ).trim().split("\n").pop()!;
  return JSON.parse(raw) as {
    fileCount: number;
    loadedActionSpecs: boolean;
    loadedPluginSdkRoot: boolean;
    loadedPluginSdkActionsBarrel: boolean;
    ajvFileCount: number;
  };
}

describe("W66-WORKFLOWS-ORCH-P5 triage-sources cold-import cost contract", () => {
  it("imports projection/actionResultSequence and projection/actionResultText without plugin-sdk/actions barrel or actionSpecs", () => {
    for (const rel of ["projection/actionResultSequence.ts", "projection/actionResultText.ts"]) {
      const stats = probeColdImport(rel);
      expect(stats.loadedPluginSdkActionsBarrel, rel).toBe(false);
      expect(stats.loadedPluginSdkRoot, rel).toBe(false);
      expect(stats.loadedActionSpecs, rel).toBe(false);
      expect(stats.ajvFileCount, rel).toBe(0);
    }
    expect(fitActionResultSequenceV1(["a", "b"], (items) => ({ items })).includedCount).toBe(2);
    expect(fitActionResultTextV1("hello", (text, truncated) => ({ text, truncated }))).toEqual({ text: "hello", truncated: false });
  }, 30_000);

  it("imports observations/issueSource and observations/issueWatchOptions without plugin-sdk root or actions barrel", () => {
    for (const rel of ["observations/issueSource.ts", "observations/issueWatchOptions.ts"]) {
      const stats = probeColdImport(rel);
      expect(stats.loadedPluginSdkRoot, rel).toBe(false);
      expect(stats.loadedPluginSdkActionsBarrel, rel).toBe(false);
    }
  }, 60_000);
});

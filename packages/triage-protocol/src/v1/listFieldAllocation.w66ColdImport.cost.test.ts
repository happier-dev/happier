import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveTriageListFieldUtf8BytesV1 } from "./listFieldAllocation.js";
import { MAX_TRIAGE_TEXT_UTF8_BYTES_V1 } from "./bounds.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

describe("W66-WORKFLOWS-ORCH-P5 listFieldAllocation cold-import cost contract", () => {
  it("imports listFieldAllocation without loading @happier-dev/plugin-sdk/actions barrel or actionSpecs", () => {
    const targetPath = resolve(import.meta.dirname, "listFieldAllocation.ts");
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
    const stats = JSON.parse(raw);
    expect(stats.loadedPluginSdkActionsBarrel).toBe(false);
    expect(stats.loadedActionSpecs).toBe(false);
    expect(deriveTriageListFieldUtf8BytesV1()).toBe(MAX_TRIAGE_TEXT_UTF8_BYTES_V1);
  }, 30_000);
});

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectPath } from "@/projectPath";

const cliRoot = projectPath();
const { build } = createRequire(join(cliRoot, "package.json"))("esbuild") as typeof import("esbuild");

describe("W64 @happier-dev/agents leaf import contracts", () => {
  it("has zero static value imports from @happier-dev/agents root barrel in createHappierMcpServer, attach, and attachInteractiveSelection", async () => {
    const targets = [
      "src/mcp/createHappierMcpServer.ts",
      "src/cli/commands/attach.ts",
      "src/cli/commands/attachInteractiveSelection.ts",
    ];
    for (const rel of targets) {
      const src = await readFile(join(cliRoot, rel), "utf8");
      const rootImports = [...src.matchAll(/^\s*import\s+(?!type\b)[^;]*?\s+from\s+["']@happier-dev\/agents["'];?/gm)];
      expect(rootImports.map((m) => m[0]), `${rel} must not statically value-import @happier-dev/agents root barrel`).toEqual([]);
    }
  });

  it("keeps @happier-dev/agents root barrel out of attachInteractiveSelection eager static graph", async () => {
    const { metafile } = await build({
      absWorkingDir: cliRoot,
      entryPoints: ["src/cli/commands/attachInteractiveSelection.ts"],
      outdir: "unused-w64-attach",
      platform: "node",
      format: "esm",
      bundle: true,
      write: false,
      metafile: true,
      conditions: ["happier-source"],
      external: ["onnxruntime-node", "*.node"],
      logLevel: "silent",
    });
    const eager = new Set<string>();
    const stack = ["src/cli/commands/attachInteractiveSelection.ts"];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (eager.has(cur)) continue;
      eager.add(cur);
      for (const imp of metafile!.inputs[cur]?.imports ?? []) {
        if (!imp.external && imp.kind !== "dynamic-import") stack.push(imp.path);
      }
    }
    expect([...eager].filter((p) => p.replaceAll("\\", "/").endsWith("packages/agents/src/index.ts"))).toEqual([]);
  }, 60_000);
});

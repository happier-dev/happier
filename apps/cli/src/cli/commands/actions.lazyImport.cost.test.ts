import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectPath } from "@/projectPath";

async function readEagerStaticGraph(entryPoint: string): Promise<readonly string[]> {
  const cliRoot = projectPath();
  const { build } = createRequire(join(cliRoot, "package.json"))("esbuild") as typeof import("esbuild");
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [entryPoint],
    outdir: "unused-eager-graph",
    platform: "node",
    format: "esm",
    bundle: true,
    write: false,
    metafile: true,
    conditions: ["happier-source"],
    packages: "external",
    external: ["onnxruntime-node", "*.node"],
    logLevel: "silent",
  });
  const inputs = metafile!.inputs;
  const eager = new Set<string>();
  const pending = [entryPoint];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (eager.has(current)) continue;
    eager.add(current);
    for (const dependency of inputs[current]?.imports ?? []) {
      if (dependency.kind === "dynamic-import") continue;
      if (dependency.external) eager.add(dependency.path);
      else pending.push(dependency.path);
    }
  }
  return [...eager].map((p) => p.replaceAll("\\", "/"));
}

describe("actions command lazy-import cost contract", () => {
  it("keeps contributed-action JSON-schema validation (ajv), field compiler, expandHomeDirPath, and commandRegistry out of the eager static graph of actions.ts", async () => {
    const eager = await readEagerStaticGraph("src/cli/commands/actions.ts");
    const forbidden = [
      "@happier-dev/protocol/plugins/actions/json-schema-validation",
      "@happier-dev/protocol/plugins/actions/protocol-composable-schema",
      "src/cli/actions/fieldCompiler.ts",
      "src/utils/path/expandHomeDirPath.ts",
      "src/cli/commandRegistry.ts",
    ];
    const leaked = forbidden.filter((needle) => eager.some((item) => item === needle || item.endsWith(`/${needle}`)));
    expect(leaked).toEqual([]);
  }, 60_000);
});

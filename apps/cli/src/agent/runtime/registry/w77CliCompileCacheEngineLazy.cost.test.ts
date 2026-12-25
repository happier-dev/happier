import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { projectPath } from "@/projectPath";

const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, "../..");
const requireFromCli = createRequire(resolve(cliRoot, "package.json"));
const esbuild = requireFromCli("esbuild") as typeof import("esbuild");

async function collectStaticImports(entryRelativeToRepo: string): Promise<Readonly<{
  inputs: readonly string[];
  externals: readonly string[];
}>> {
  const result = await esbuild.build({
    absWorkingDir: repoRoot,
    entryPoints: [entryRelativeToRepo],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "node",
    tsconfig: resolve(cliRoot, "tsconfig.json"),
    conditions: ["happier-source"],
    packages: "external",
    plugins: [{
      name: "skip-dynamic-imports",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === "dynamic-import") return { path: args.path, external: true };
          return null;
        });
      },
    }],
  });
  const inputs = Object.keys(result.metafile.inputs).map((f) => f.replaceAll("\\", "/"));
  const externals = new Set<string>();
  for (const info of Object.values(result.metafile.inputs)) {
    for (const imp of info.imports) {
      if (imp.kind !== "dynamic-import" && imp.external) externals.add(imp.path);
    }
  }
  return { inputs, externals: [...externals] };
}

describe("W77 CLI engine adapter boundary lazy imports", () => {
  it("loads Team credential refusal handling without the launch planner during runner bootstrap", async () => {
    const graph = await collectStaticImports("apps/cli/src/agent/runtime/session/process/runnerAgentSessionRuntimeSource.ts");
    const services = graph.inputs.filter((file) => file.startsWith("apps/cli/src/session/services/"));
    expect(services.filter((file) => file.endsWith("/sessionTeamCredentialLaunchError.ts"))).toHaveLength(1);
    expect(services.filter((file) => file.endsWith("/sessionTeamCredentialLaunch.ts"))).toHaveLength(0);
  });

  it("keeps engineRegistry static graph free of intentRegistry, accountConfiguredAcp, backendEngineSurfaceBindings, externalSessions, and ws", async () => {
    const graph = await collectStaticImports("apps/cli/src/agent/runtime/registry/engineRegistry.ts");
    expect(graph.inputs.some((f) => f.endsWith("agent/executionRuns/profiles/intentRegistry.ts"))).toBe(false);
    expect(graph.inputs.some((f) => f.endsWith("engineRegistry/accountConfiguredAcp.ts"))).toBe(false);
    expect(graph.inputs.some((f) => f.endsWith("registry/backendEngineSurfaceBindings.ts"))).toBe(false);
    expect(graph.inputs.some((f) => f.endsWith("registry/agentExternalSessionsExecutionSurface.ts"))).toBe(false);
    expect(graph.externals).not.toContain("ws");
  }, 60_000);

  it("defers @modelcontextprotocol/ at the custom MCP pool and execution-run MCP bridge boundaries", async () => {
    const pool = await collectStaticImports("apps/cli/src/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool.ts");
    expect(pool.externals.some((e) => e.startsWith("@modelcontextprotocol/"))).toBe(false);

    const bridge = await collectStaticImports("apps/cli/src/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge.ts");
    expect(bridge.externals.some((e) => e.startsWith("@modelcontextprotocol/"))).toBe(false);
  }, 60_000);

  it("keeps the Run runtime static graph free of the MCP SDK", async () => {
    const runtime = await collectStaticImports("apps/cli/src/agent/runtime/bridges/executionRun/nativeAgentExecutionRun.ts");
    expect(runtime.externals.filter((entry) => entry.startsWith("@modelcontextprotocol/"))).toEqual([]);
  }, 60_000);
});

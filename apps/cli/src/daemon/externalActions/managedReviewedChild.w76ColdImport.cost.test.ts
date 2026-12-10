import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("W76 Daemon externalActions/managedReviewedChild.ts cold-import barrel cut", () => {
  it("importing managedReviewedChild.ts loads zero monolithic @happier-dev/protocol/actions/actionExecutor barrels", () => {
    const script = [
      "import module from \"node:module\";",
      "const hits = [];",
      "module.registerHooks({",
      "  resolve(specifier, context, nextResolve) {",
      "    const res = nextResolve(specifier, context);",
      "    if (res.url.includes(\"actions/actionExecutor.\")) hits.push(res.url);",
      "    return res;",
      "  },",
      "});",
      "await import(\"./src/daemon/externalActions/managedReviewedChild.ts\");",
      "console.log(JSON.stringify(hits));",
    ].join("\n");
    const out = execFileSync(
      process.execPath,
      ["--conditions=happier-source", "--import", "tsx", "-e", script],
      {
        cwd: cliRoot,
        encoding: "utf8",
        env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1", HAPPIER_DISABLE_COMPILE_CACHE: "1" },
      },
    ).trim();
    const hits = JSON.parse(out.split("\n").at(-1) ?? "[]") as string[];
    expect(hits).toEqual([]);
  });
});

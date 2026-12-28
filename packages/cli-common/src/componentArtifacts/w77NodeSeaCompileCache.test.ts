import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  buildNodeSingleExecutableMain,
  compileNodeSingleExecutable,
} from "./nodeSingleExecutable.js";
import { CLI_BINARY_TARGETS } from "./targets.js";

describe("W77 Node SEA compile cache contract", () => {
  let embeddedMain: string;
  beforeAll(async () => {
    embeddedMain = await buildNodeSingleExecutableMain();
  });

  const dirs: string[] = [];
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "happier-w77-sea-cache-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("enables SEA useCodeCache in sea-config.json for the host target", async () => {
    const dir = tempDir();
    const fakeNode = join(dir, "node");
    const outfile = join(dir, "happier");
    writeFileSync(fakeNode, "fake-node");
    const captured: { seaConfig: Record<string, unknown> | null } = { seaConfig: null };
    try {
      await compileNodeSingleExecutable({
        repoRoot: dir,
        target: CLI_BINARY_TARGETS.find((t) => t.os === "linux" && t.arch === "x64")!,
        outfile,
        ensureNodeBinary: async () => fakeNode,
        runCommand: async (_cmd, args) => {
          const configIndex = args.indexOf("--experimental-sea-config");
          if (configIndex >= 0 && args[configIndex + 1]) {
            captured.seaConfig = JSON.parse(readFileSync(args[configIndex + 1]!, "utf8")) as Record<string, unknown>;
            const output = String(captured.seaConfig?.output ?? "");
            if (output) writeFileSync(output, Buffer.from("fake-blob"));
          }
          // Abort before postject injection on our fake node binary.
          if (configIndex >= 0) throw new Error("STOP_AFTER_SEA_CONFIG");
        },
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "STOP_AFTER_SEA_CONFIG") throw error;
    }
    expect(captured.seaConfig).not.toBeNull();
    expect(captured.seaConfig?.useCodeCache).toBe(true);
  });

  it("enables V8 compile cache under Happier Home before running SEA child scripts and package-dist/index.mjs", () => {
    const dir = tempDir();
    const home = join(dir, "happier-home");
    const main = join(dir, "main.cjs");
    const childScript = join(dir, "child-worker.mjs");
    const packageRoot = join(dir, "payload");
    const indexEntry = join(packageRoot, "package-dist", "index.mjs");
    mkdirSync(join(packageRoot, "package-dist"), { recursive: true });
    writeFileSync(main, embeddedMain);
    const probeCode = [
      "import { getCompileCacheDir } from \"node:module\";",
      "process.stdout.write(JSON.stringify({ dir: getCompileCacheDir() ?? null, argv: process.argv.slice(1) }));",
    ].join("\n");
    writeFileSync(childScript, probeCode);
    writeFileSync(indexEntry, probeCode);

    const baseEnv: NodeJS.ProcessEnv = { ...process.env, HAPPIER_HOME_DIR: home };
    delete baseEnv.NODE_COMPILE_CACHE;
    delete baseEnv.NODE_DISABLE_COMPILE_CACHE;
    delete baseEnv.HAPPIER_STACK_QA_CLI_COMPILE_CACHE_DIR;

    const childOut = JSON.parse(
      execFileSync(process.execPath, [main, "--no-warnings", childScript, "arg1"], {
        encoding: "utf8",
        env: baseEnv,
      }),
    ) as { dir: string | null };
    expect(childOut.dir).toMatch(/happier-home[\\/]cache[\\/]node-compile-cache/);

    const cliOut = JSON.parse(
      execFileSync(process.execPath, [main, "session-host"], {
        encoding: "utf8",
        env: { ...baseEnv, HAPPIER_CLI_PACKAGE_ROOT: packageRoot },
      }),
    ) as { dir: string | null };
    expect(cliOut.dir).toMatch(/happier-home[\\/]cache[\\/]node-compile-cache/);

    const disabledOut = JSON.parse(
      execFileSync(process.execPath, [main, childScript], {
        encoding: "utf8",
        env: { ...baseEnv, NODE_DISABLE_COMPILE_CACHE: "1" },
      }),
    ) as { dir: string | null };
    expect(disabledOut.dir).toBeNull();

    const versionOut = JSON.parse(
      execFileSync(process.execPath, [main, "--version"], {
        encoding: "utf8",
        env: { ...baseEnv, HAPPIER_CLI_PACKAGE_ROOT: packageRoot },
      }),
    ) as { dir: string | null };
    expect(versionOut.dir).toBeNull();
  });

  it.each([
    ["0.3.0-alpha.7", ".happier-alpha", ".happier"],
    ["0.3.0", ".happier", ".happier-alpha"],
  ])("keeps the compile cache of program version %s in %s", (version, ownFolder, otherFolder) => {
    const home = tempDir();
    const packageRoot = tempDir();
    const main = join(packageRoot, "main.cjs");
    mkdirSync(join(packageRoot, "package-dist"));
    writeFileSync(main, embeddedMain);
    writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ version }));
    writeFileSync(
      join(packageRoot, "package-dist", "index.mjs"),
      "import { getCompileCacheDir } from \"node:module\"; process.stdout.write(getCompileCacheDir() ?? \"\");",
    );

    const directory = execFileSync(process.execPath, [main, "auth"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, HAPPIER_CLI_PACKAGE_ROOT: packageRoot },
    });

    expect(directory.startsWith(join(home, ownFolder, "cache", "node-compile-cache"))).toBe(true);
    expect(existsSync(join(home, otherFolder))).toBe(false);
  });
});

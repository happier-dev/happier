import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureConsoleLogAndMuteStdout } from "@/testkit/logger/captureOutput";

describe("familyHelp W64 plugin --help zero-Zod cold-start cost contract", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/sessions/replay-seed-budget");
    vi.doUnmock("@happier-dev/protocol/backends/targets/backendTargetRef");
    vi.doUnmock("@happier-dev/protocol/backends/targets/backendTargetRefV2");
    vi.doUnmock("@happier-dev/agents/cli/runtime");
    vi.doUnmock("@happier-dev/cli-common/agents/managedJavaScriptRuntime");
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("serves plugin --help without loading Zod, backendTargetRef, agents/cli/runtime, or managedJavaScriptRuntime", async () => {
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/sessions/replay-seed-budget", () => {
      throw new Error("plugin --help must not load replay-seed-budget / Zod");
    });
    vi.doMock("@happier-dev/protocol/backends/targets/backendTargetRef", () => {
      throw new Error("plugin --help must not load backendTargetRef / Zod");
    });
    vi.doMock("@happier-dev/protocol/backends/targets/backendTargetRefV2", () => {
      throw new Error("plugin --help must not load backendTargetRefV2 / Zod");
    });
    vi.doMock("@happier-dev/agents/cli/runtime", () => {
      throw new Error("plugin --help must not load @happier-dev/agents/cli/runtime / Zod");
    });
    vi.doMock("@happier-dev/cli-common/agents/managedJavaScriptRuntime", () => {
      throw new Error("plugin --help must not load managedJavaScriptRuntime / tar / yauzl");
    });

    const dir = await mkdtemp(join(tmpdir(), "happier-w64-plugin-help-"));
    const binDir = join(dir, "bin");
    const homeDir = join(dir, "home");
    const argsFile = join(dir, "claude-args.txt");
    await mkdir(binDir, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    const stubPath = join(binDir, "claude");
    await writeFile(stubPath, `#!/bin/sh\nprintf "%s" "$*" > "${argsFile}"\nprintf "STUB_CLAUDE_PLUGIN_HELP\\n"\n`, "utf8");
    await chmod(stubPath, 0o755);

    vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
    vi.stubEnv("HAPPIER_HOME_DIR", homeDir);
    try {
      const { tryPrintFamilyHelp } = await import("./familyHelp");
      const output = captureConsoleLogAndMuteStdout();
      try {
        expect(await tryPrintFamilyHelp(["plugin", "--help"])).toBe(true);
        const text = [...output.logs, ...output.stdoutChunks].join("\n");
        expect(text).toContain("Happier session options:");
        expect(text).toContain("happier claude [options]");
      } finally {
        output.restore();
      }
      expect(await readFile(argsFile, "utf8")).toBe("plugin --help");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

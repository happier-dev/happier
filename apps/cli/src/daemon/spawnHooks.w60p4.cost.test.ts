import { describe, expect, it, vi } from "vitest";
import * as redaction from "@happier-dev/protocol/bugs/reports/redaction";
import { createDaemonSpawnToolResolutionContext } from "./spawnHooks";

describe("W60-P4 spawnHooks runSystemTool output cap cost contract", () => {
  it("avoids O(chunks * maxBytes) trimBugReportTextHeadToMaxBytes scans after stdout reaches maxStdoutBytes", async () => {
    const trimSpy = vi.spyOn(redaction, "trimBugReportTextHeadToMaxBytes");
    const ctx = createDaemonSpawnToolResolutionContext({ processEnv: process.env });

    // Emit 120 chunks of 1024 bytes (~120 KiB total) with maxStdoutBytes = 4096
    const script = "const buf = Buffer.alloc(1024, 97); for (let i = 0; i < 120; i++) process.stdout.write(buf);";
    const result = await ctx.runSystemTool({
      toolId: "node", reason: "w60p4-output-cap-test",
      lookupNames: [process.execPath],
      args: ["-e", script],
      maxStdoutBytes: 4096,
      maxStderrBytes: 4096,
      timeoutMs: 10_000,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Buffer.byteLength(result.stdout, "utf8")).toBe(4096);
    }
    // BEFORE: called on every chunk + flush (many times); AFTER: at most 1 boundary trim!
    expect(trimSpy.mock.calls.length).toBeLessThanOrEqual(2);
    trimSpy.mockRestore();
  });
});

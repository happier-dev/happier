import { afterEach, describe, expect, it, vi } from "vitest";
import { runRoborevReview } from "./run.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("W68-PLUGINS-CHAN-P7 review-panels performance cost contracts", () => {
  it("runRoborevReview reuses module-level TextEncoder and TextDecoder across runs", async () => {
    const OrigEncoder = globalThis.TextEncoder;
    const OrigDecoder = globalThis.TextDecoder;
    const listOut = new OrigEncoder().encode(JSON.stringify([{ id: 7 }]));
    const showOut = new OrigEncoder().encode(JSON.stringify({
      job_id: 7,
      structured_output: {
        schema_version: 2,
        summary: "Looks good",
        verdict: "pass",
        findings: [],
      },
    }));
    let encoderCalls = 0;
    let decoderCalls = 0;
    vi.stubGlobal("TextEncoder", vi.fn(function (this: unknown) {
      encoderCalls += 1;
      return new OrigEncoder();
    }));
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    const services = {
      fs: {
        getPluginDataDirectory: async () => "/tmp/roborev-data",
        writeFile: async () => {},
      },
      exec: {
        run: async ({ args }: { args: readonly string[] }) => ({
          stdout: args[1] === "list" ? listOut : args[1] === "show" ? showOut : new Uint8Array(),
          stderr: new Uint8Array(),
          termination: { observed: { kind: "exit" as const, exitCode: 0 } },
        }),
      },
    } as unknown as Parameters<typeof runRoborevReview>[0];

    for (let i = 0; i < 4; i += 1) {
      const res = await runRoborevReview(services, {
        runId: `run-${i}`,
        cwd: "/repo",
        executable: { kind: "path", path: "/usr/bin/roborev" } as unknown as Parameters<typeof runRoborevReview>[1]["executable"],
        reviewArgs: ["--base", "main"],
        env: {},
        signal: new AbortController().signal,
        instructions: "Focus on perf",
      });
      expect(res.verdict).toBe("pass");
    }

    // On HEAD: constructs 4 TextEncoders and 8 TextDecoders.
    expect(encoderCalls).toBe(0);
    expect(decoderCalls).toBe(0);
  });
});

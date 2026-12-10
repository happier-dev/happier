import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { ensureManagedGuestSessionHolder, type VerifiedManagedGuestSessionHolder } from "./nativeBootstrap.js";

const execFileAsync = promisify(execFile);
async function runPosix(command: string, env: NodeJS.ProcessEnv) {
  try {
    const out = await execFileAsync("/bin/sh", ["-c", command], { env });
    return { status: 0, stdout: out.stdout, stderr: out.stderr };
  } catch (error: unknown) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return { status: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("W66-P5 ensureManagedGuestSessionHolder warm overlap & artifact reuse cost contracts", () => {
  const mkArtifact = (s: string) => ({
    bytes: new TextEncoder().encode(s),
    sha256: createHash("sha256").update(s).digest("hex"),
  });
  const artifacts = {
    holder: mkArtifact("#!/bin/sh\necho holder\n"),
    helper: mkArtifact("#!/bin/sh\necho helper\n"),
  };

  it("overlaps warm guest stamp verification with local resolveArtifacts (peak concurrency === 2)", async () => {
    const home = await mkdtemp(join(tmpdir(), "w66p5-holder-warm-"));
    try {
      const env = { ...process.env, HOME: home };
      const io = {
        putFile: async ({ path, bytes }: { path: string; bytes: Uint8Array }) => { await writeFile(path, bytes); },
        exec: async ({ command }: { command: string }) => {
          if (command.startsWith("uname")) return { status: 0, stdout: `Linux\nx86_64\n${home}\n`, stderr: "" };
          return await runPosix(command, env);
        },
      };
      let retained: VerifiedManagedGuestSessionHolder | undefined;
      await ensureManagedGuestSessionHolder({
        io,
        version: "0.3.0-w66p5",
        platform: { os: "linux", arch: "x64", home },
        resolveArtifacts: async () => artifacts,
        retainVerification: (verified) => { retained = verified; },
      });
      expect(retained).toBeDefined();

      let inFlight = 0;
      let peak = 0;
      let releaseBoth!: () => void;
      const bothEntered = new Promise<void>((r) => { releaseBoth = r; });

      await ensureManagedGuestSessionHolder({
        version: "0.3.0-w66p5",
        previous: retained,
        resolveArtifacts: async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          if (inFlight >= 2) releaseBoth();
          await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return artifacts;
        },
        io: {
          ...io,
          exec: async (req) => {
            if (req.command.includes("holder-placement-v1")) {
              inFlight += 1;
              peak = Math.max(peak, inFlight);
              if (inFlight >= 2) releaseBoth();
              await Promise.race([bothEntered, new Promise((r) => setTimeout(r, 40))]);
              inFlight -= 1;
            }
            return await io.exec(req);
          },
        },
      });
      expect(peak).toBe(2);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("reuses already-resolved artifacts on warm stamp miss for the same (os, arch) (resolveArtifacts calls: 2 -> 1)", async () => {
    const home = await mkdtemp(join(tmpdir(), "w66p5-holder-miss-"));
    try {
      const env = { ...process.env, HOME: home };
      const io = {
        putFile: async ({ path, bytes }: { path: string; bytes: Uint8Array }) => { await writeFile(path, bytes); },
        exec: async ({ command }: { command: string }) => {
          if (command.startsWith("uname")) return { status: 0, stdout: `Linux\nx86_64\n${home}\n`, stderr: "" };
          return await runPosix(command, env);
        },
      };
      let retained: VerifiedManagedGuestSessionHolder | undefined;
      const placed = await ensureManagedGuestSessionHolder({
        io,
        version: "0.3.0-w66p5",
        platform: { os: "linux", arch: "x64", home },
        resolveArtifacts: async () => artifacts,
        retainVerification: (verified) => { retained = verified; },
      });
      expect(retained).toBeDefined();

      // Tamper holder so warm stamp misses and triggers fallback repair on same (linux, x64)
      await runPosix(`printf "#!/bin/sh\\necho stale\\n" > "${placed.holderPath}" && chmod 755 "${placed.holderPath}"`, env);

      let resolveCalls = 0;
      await ensureManagedGuestSessionHolder({
        io,
        version: "0.3.0-w66p5",
        previous: retained,
        resolveArtifacts: async () => {
          resolveCalls += 1;
          return artifacts;
        },
      });
      expect(resolveCalls).toBe(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

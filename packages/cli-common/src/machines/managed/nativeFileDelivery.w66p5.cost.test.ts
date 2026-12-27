import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { MACHINE_PROVISIONER_PUT_FILE_BASE64_MAX_LENGTH_V1 } from "@happier-dev/protocol/plugins/contributions/machineProvisioners";
import { deliverManagedNativeArchive } from "./nativeFileDelivery.js";

const execFileAsync = promisify(execFile);

async function runPosix(command: string) {
  try {
    const out = await execFileAsync("/bin/sh", ["-c", command]);
    return { status: 0, stdout: out.stdout, stderr: out.stderr };
  } catch (error: unknown) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return { status: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

function makeResourceForChunkSize(guestPath: string, targetRawChunkBytes = 3000) {
  const overhead = Buffer.byteLength(JSON.stringify({ resource: { pad: "" }, guestPath: `${guestPath}.chunk.9`, bytesBase64: "" }));
  const targetBase64Budget = Math.ceil(targetRawChunkBytes / 3) * 4;
  const padLen = Math.max(0, MACHINE_PROVISIONER_PUT_FILE_BASE64_MAX_LENGTH_V1 - overhead - targetBase64Budget);
  return { pad: "p".repeat(padLen) };
}

describe("dedicated native archive staging cleanup", () => {
  it.each(["cancelled", "rejected", "nonzero"] as const)("preserves the delivery result when staging cleanup is %s", async outcome => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const controller = new AbortController();
      const cancellation = new Error("upload cancelled");
      const stagedPath = "/tmp/happier-bootstrap-transfer.test";
      const ok = { status: 0, stdout: "", stderr: "" };
      const bootstrapExec = vi.fn(async () => ({ ...ok, stdout: stagedPath }));
      const putFile = vi.fn(async () => {
        if (outcome === "cancelled") {
          controller.abort(cancellation);
          throw cancellation;
        }
      });
      const cleanupExec = vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
        if ((signal ?? controller.signal).aborted) throw new Error("cleanup inherited upload cancellation");
        if (outcome === "rejected") throw new Error("cleanup transport failure");
        return { ...ok, status: outcome === "nonzero" ? 1 : 0 };
      });
      const delivery = deliverManagedNativeArchive({
        chunks: (async function* () { yield Uint8Array.of(42); })(),
        guestPath: "/tmp/archive", resource: {}, totalBytes: 1, signal: controller.signal,
      }, { dedicatedIdentity: true, exec: async () => ok, bootstrapExec, putFile, cleanupExec });
      if (outcome === "cancelled") await expect(delivery).rejects.toBe(cancellation);
      else await expect(delivery).resolves.toBeUndefined();
      expect(cleanupExec).toHaveBeenCalledWith({ command: expect.stringContaining(stagedPath), signal: expect.any(AbortSignal) });
      expect(warning).toHaveBeenCalledTimes(outcome === "cancelled" ? 0 : 1);
      expect(bootstrapExec).toHaveBeenCalledTimes(outcome === "cancelled" ? 1 : 2);
    } finally {
      warning.mockRestore();
    }
  });
});

describe("W66-P5 deliverManagedNativeArchive fused exec RTT cost contracts", () => {
  it("delivers a 4-chunk single-wave archive in exactly 1 remote guest exec RTT (3 -> 1) with mode 0600 and exact bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "w66p5-native-4chunk-"));
    try {
      const guestPath = join(dir, "payload.tar.gz");
      const resource = makeResourceForChunkSize(guestPath, 3000);
      const payload = Buffer.alloc(11_000);
      for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 29 + 11) & 0xff;
      let execCount = 0;
      let putCount = 0;
      async function* chunks() {
        for (let off = 0; off < payload.length; off += 1_500) {
          yield payload.subarray(off, Math.min(payload.length, off + 1_500));
        }
      }
      await deliverManagedNativeArchive(
        { chunks: chunks(), guestPath, resource, totalBytes: payload.byteLength },
        {
          exec: async ({ command }) => { execCount += 1; return await runPosix(command); },
          putFile: async ({ path, bytes }) => { putCount += 1; await writeFile(path, bytes); },
        },
      );
      expect(putCount).toBe(4);
      expect(execCount).toBe(1);
      expect(await readFile(guestPath)).toEqual(payload);
      expect((await stat(guestPath)).mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(["payload.tar.gz"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("delivers a 12-chunk 2-wave archive in exactly 2 remote guest exec RTTs (4 -> 2) with sequential putFile and exact bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "w66p5-native-12chunk-"));
    try {
      const guestPath = join(dir, "payload.tar.gz");
      const resource = makeResourceForChunkSize(guestPath, 3000);
      const payload = Buffer.alloc(36_000);
      for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) & 0xff;
      let execCount = 0;
      let putCount = 0;
      let inFlightPuts = 0;
      let peakPut = 0;
      async function* chunks() {
        for (let off = 0; off < payload.length; off += 1_500) {
          yield payload.subarray(off, Math.min(payload.length, off + 1_500));
        }
      }
      await deliverManagedNativeArchive(
        { chunks: chunks(), guestPath, resource, totalBytes: payload.byteLength },
        {
          exec: async ({ command }) => { execCount += 1; return await runPosix(command); },
          putFile: async ({ path, bytes }) => {
            putCount += 1;
            inFlightPuts += 1;
            peakPut = Math.max(peakPut, inFlightPuts);
            try { await writeFile(path, bytes); } finally { inFlightPuts -= 1; }
          },
        },
      );
      expect(putCount).toBeGreaterThanOrEqual(10);
      expect(peakPut).toBe(1);
      expect(execCount).toBe(2);
      expect(await readFile(guestPath)).toEqual(payload);
      expect((await stat(guestPath)).mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(["payload.tar.gz"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("delivers a 0-byte empty archive in 1 remote guest exec RTT (2 -> 1) with mode 0600", async () => {
    const dir = await mkdtemp(join(tmpdir(), "w66p5-native-0byte-"));
    try {
      const guestPath = join(dir, "empty.tar.gz");
      let execCount = 0;
      async function* chunks() {}
      await deliverManagedNativeArchive(
        { chunks: chunks(), guestPath, resource: { id: "vm-1" }, totalBytes: 0 },
        {
          exec: async ({ command }) => { execCount += 1; return await runPosix(command); },
          putFile: async () => { throw new Error("must not upload"); },
        },
      );
      expect(execCount).toBe(1);
      expect((await readFile(guestPath)).byteLength).toBe(0);
      expect((await stat(guestPath)).mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(["empty.tar.gz"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

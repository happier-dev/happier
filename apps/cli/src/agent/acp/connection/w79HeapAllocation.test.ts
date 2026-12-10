import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
const { zodCounter } = vi.hoisted(() => ({ zodCounter: { strictObjectCalls: 0 } }));
vi.mock("zod/mini", async (importOriginal) => {
  const actual = await importOriginal<typeof import("zod/mini")>();
  return {
    ...actual,
    z: {
      ...actual.z,
      strictObject: ((...args: Parameters<typeof actual.z.strictObject>) => {
        zodCounter.strictObjectCalls += 1;
        return actual.z.strictObject(...args);
      }) as typeof actual.z.strictObject,
    },
  };
});

import { createAcpWorkspaceTerminal } from "@/agent/acp/connection/acpWorkspaceTerminal";
import {
  createFilesystemEffectChannel,
  createFilesystemEffectImportAdapter,
  openFilesystemEffectDownload,
} from "@/rpc/handlers/fileSystem/filesystemEffectChannel";

describe("CLI heap retention & allocation contracts", () => {
  it("C1: acpWorkspaceTerminal detaches stdout/stderr data listeners on close and preserves UTF-8 truncation", async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      stdin,
      terminateTree: async () => {},
    });

    const terminal = createAcpWorkspaceTerminal({
      source: {
        spawn: () => child as any,
        lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }) as any,
        realpath: async (p: string) => p,
      } as any,
      rootPath: "/workspace",
      permissionHandler: {
        handleToolCall: async () => ({ decision: "approved" }),
      } as any,
      beforeRequest: async () => undefined,
      onCleanupFailure: () => {},
    });

    const { terminalId } = await terminal.handlers.create(
      { sessionId: "s1", command: "echo", args: [], cwd: "/workspace", outputByteLimit: 5 },
      new AbortController().signal,
    );

    expect(stdout.listenerCount("data")).toBe(1);
    expect(stderr.listenerCount("data")).toBe(1);

    // Multi-byte UTF-8 boundary: "a" (1) + "€" (3) + "bcd" (3) = 7 bytes; last 5 bytes start mid-"€", must strip partial bytes -> "bcd".
    stdout.write("a€");
    stderr.write("bcd");
    expect(terminal.handlers.output({ sessionId: "s1", terminalId })).toEqual({
      output: "bcd",
      truncated: true,
    });

    // Appending 2 more bytes ("ef") fits within limit 5 -> "bcdef".
    stdout.write("ef");
    expect(terminal.handlers.output({ sessionId: "s1", terminalId })).toEqual({
      output: "bcdef",
      truncated: true,
    });

    // Oversized single chunk > limit keeps exact valid UTF-8 tail.
    stdout.write("😀xyz12");
    expect(terminal.handlers.output({ sessionId: "s1", terminalId })).toEqual({
      output: "xyz12",
      truncated: true,
    });

    child.emit("close", 0, null);
    await terminal.handlers.waitForExit({ sessionId: "s1", terminalId });

    expect(stdout.listenerCount("data")).toBe(0);
    expect(stderr.listenerCount("data")).toBe(0);
    expect(terminal.handlers.output({ sessionId: "s1", terminalId })).toEqual({
      output: "xyz12",
      truncated: true,
      exitStatus: { exitCode: 0, signal: null },
    });

    await terminal.dispose();
  });

  it("C3: filesystemEffectChannel does not reconstruct Zod schemas on every upload/download chunk", async () => {
    const toChild = new PassThrough();
    const fromChild = new PassThrough();
    let buf = "";
    toChild.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const req = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (req.kind === "upload.chunk") {
          fromChild.write(`${JSON.stringify({ ok: true, value: { response: { success: true }, expiresAt: 999 } })}\n`);
        } else if (req.kind === "download.open") {
          fromChild.write(`${JSON.stringify({ ok: true, value: { success: true, sourceId: "src-1", name: "a.bin", sizeBytes: 100, manifestHash: "mh" } })}\n`);
        } else if (req.kind === "download.read") {
          fromChild.write(`${JSON.stringify({ ok: true, value: { contentBase64: Buffer.from("hello").toString("base64") } })}\n`);
        } else if (req.kind === "download.close") {
          fromChild.write(`${JSON.stringify({ ok: true, value: { success: true } })}\n`);
        }
        nl = buf.indexOf("\n");
      }
    });

    const channel = createFilesystemEffectChannel({
      input: toChild,
      output: fromChild,
      dispose: async () => {},
    });
    const importer = createFilesystemEffectImportAdapter(channel);
    const downloader = await openFilesystemEffectDownload(channel, { path: "/a.bin", asZip: false });

    const beforeCalls = zodCounter.strictObjectCalls;
    try {
      for (let i = 0; i < 20; i += 1) {
        const res = await importer.writeImportTransferChunk({
          uploadId: "up-1",
          index: i,
          payloadBase64: "AAAA",
          encryptedDataKeyEnvelopeBase64: "BBBB",
        });
        expect(res.success).toBe(true);
        const bytes = await downloader.readChunk({ offset: i * 5, length: 5 });
        expect(bytes.toString("utf8")).toBe("hello");
      }
      expect(zodCounter.strictObjectCalls - beforeCalls).toBe(0);
    } finally {
      await downloader.dispose();
      await channel.dispose();
    }
  });
});

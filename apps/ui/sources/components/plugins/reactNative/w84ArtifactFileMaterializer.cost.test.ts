import { describe, expect, it } from "vitest";
import {
  computePluginUiArtifactFileSetSha256DigestV1,
  computePluginUiArtifactSha256DigestV1,
} from "@happier-dev/protocol/plugins/ui";
import { createReactNativePersistentArtifactStore } from "./artifactFileMaterializer";

function createDelayedFileSystem(delayMs: number) {
  const files = new Map<string, Uint8Array>();
  let inFlight = 0;
  let peakInFlight = 0;
  const uriFor = (parts: Array<string | { uri: string }>) =>
    parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/").replace(/([^:])\/+/gu, "$1/");

  class Directory {
    readonly uri: string;
    constructor(...parts: Array<string | { uri: string }>) { this.uri = uriFor(parts); }
    get exists() { return [...files.keys()].some((path) => path.startsWith(`${this.uri}/`)); }
    create() {}
    list() {
      const children = new Set(
        [...files.keys()].flatMap((path) => {
          if (!path.startsWith(`${this.uri}/`)) return [];
          const relative = path.slice(this.uri.length + 1);
          return relative.includes("/") ? [relative.split("/")[0]!] : [];
        }),
      );
      return [...children].map((child) => new Directory(this, child));
    }
    delete() {
      for (const path of files.keys()) if (path.startsWith(`${this.uri}/`)) files.delete(path);
    }
  }

  class File {
    readonly uri: string;
    constructor(...parts: Array<string | { uri: string }>) { this.uri = uriFor(parts); }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.byteLength ?? 0; }
    async bytes() {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        const bytes = files.get(this.uri);
        if (!bytes) throw new Error("File unavailable");
        return new Uint8Array(bytes);
      } finally {
        inFlight -= 1;
      }
    }
    writeSync(bytes: Uint8Array) { files.set(this.uri, new Uint8Array(bytes)); }
    delete() { files.delete(this.uri); }
  }

  return {
    fileSystem: { Directory, File, Paths: { cache: "file:///cache" } },
    resetPeak() { peakInFlight = 0; },
    getPeak() { return peakInFlight; },
  };
}

describe("W84-PLUGINS-P3 React Native persistent artifact store concurrency cost contracts", () => {
  it("T6a store.write scans retained artifact manifests concurrently instead of serially", async () => {
    const boundary = createDelayedFileSystem(6);
    const store = createReactNativePersistentArtifactStore({ fileSystem: boundary.fileSystem });

    // Seed 12 cached artifacts across 2 accounts
    for (let i = 0; i < 12; i += 1) {
      const bytes = new TextEncoder().encode(`// artifact-${i}`);
      const files = [{ relativePath: "entry.js", digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength, bytes }];
      await store.write({
        persistentIdentity: {
          accountScope: { serverId: "srv-1", accountId: i < 6 ? "acct-a" : "acct-b" },
          artifactDigest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: "entry.js", bytes }]),
        },
        entryRelativePath: "entry.js",
        bytes,
        files,
      });
    }

    boundary.resetPeak();
    const incoming = new TextEncoder().encode("// artifact-13");
    await store.write({
      persistentIdentity: {
        accountScope: { serverId: "srv-1", accountId: "acct-a" },
        artifactDigest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: "entry.js", bytes: incoming }]),
      },
      entryRelativePath: "entry.js",
      bytes: incoming,
      files: [{ relativePath: "entry.js", digest: computePluginUiArtifactSha256DigestV1(incoming), byteSize: incoming.byteLength, bytes: incoming }],
    });

    // BEFORE: peak === 1 (12 sequential manifestFile.bytes() awaits).
    expect(boundary.getPeak()).toBeGreaterThanOrEqual(6);
  });

  it("T6b store.read loads multi-file artifact chunks concurrently while preserving order", async () => {
    const boundary = createDelayedFileSystem(6);
    const store = createReactNativePersistentArtifactStore({ fileSystem: boundary.fileSystem });

    const files = Array.from({ length: 8 }, (_, i) => {
      const relativePath = i === 0 ? "entry.js" : `chunks/chunk-${i}.js`;
      const bytes = new TextEncoder().encode(`// file-${i}-payload`);
      return { relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength, bytes };
    });
    const persistentIdentity = {
      accountScope: { serverId: "srv-1", accountId: "acct-a" },
      artifactDigest: computePluginUiArtifactFileSetSha256DigestV1(files.map(({ relativePath, bytes }) => ({ relativePath, bytes }))),
    };
    await store.write({ persistentIdentity, entryRelativePath: "entry.js", bytes: files[0]!.bytes, files });

    boundary.resetPeak();
    const loaded = await store.read(persistentIdentity);
    expect(loaded).not.toBeNull();
    expect(loaded!.files.map((f) => f.relativePath)).toEqual(files.map((f) => f.relativePath));
    // BEFORE: peak === 1 (8 sequential file.bytes() awaits).
    expect(boundary.getPeak()).toBeGreaterThanOrEqual(4);
  });
});

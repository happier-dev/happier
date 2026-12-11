import { execFileSync } from "node:child_process";
import * as fsPromises from "node:fs/promises";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = resolve(THIS_DIR, "../../..");
const REPO_ROOT = resolve(CLI_ROOT, "../..");
const REGISTER_SOURCE_RUNTIME = resolve(REPO_ROOT, "packages/cli-common/registerSourceRuntime.mjs");

type ModuleImportCost = Readonly<{
  files: number;
  proto: number;
  manifestProto: number;
  zod: number;
  ajv: number;
}>;

function measureSubprocessModuleCost(moduleSpecifier: string, postImportCode = ""): ModuleImportCost {
  const script = `
    import { registerHooks } from "node:module";
    const loaded = new Set();
    registerHooks({
      load(url, ctx, next) {
        loaded.add(url);
        return next(url, ctx);
      },
    });
    const mod = await import(${JSON.stringify(moduleSpecifier)});
    ${postImportCode}
    const files = [...loaded];
    console.log(JSON.stringify({
      files: files.length,
      proto: files.filter((u) => u.includes("/packages/protocol/")).length,
      manifestProto: files.filter((u) => u.includes("/packages/protocol/src/plugins/manifest/")).length,
      zod: files.filter((u) => u.includes("/zod/")).length,
      ajv: files.filter((u) => u.includes("/ajv/")).length,
    }));
  `;
  const stdout = execFileSync(
    process.execPath,
    ["--input-type=module", "--conditions=happier-source", "--import", REGISTER_SOURCE_RUNTIME, "-e", script],
    { cwd: CLI_ROOT, encoding: "utf8" },
  ).trim();
  const lastLine = stdout.split("\n").at(-1) ?? "";
  return JSON.parse(lastLine) as ModuleImportCost;
}

describe("W87 Plugin Authoring & Build DX Pass #5 cost contracts", () => {
  it("DX-P5-1: expandHomeDirPath and pluginsCatalogCommands load 0 Zod and 0 Protocol files", () => {
    const pathCost = measureSubprocessModuleCost("./src/utils/path/expandHomeDirPath.ts");
    expect(pathCost.zod).toBe(0);
    expect(pathCost.manifestProto).toBe(0);
    expect(pathCost.proto).toBeLessThanOrEqual(1);
    expect(pathCost.files).toBeLessThan(20);

    const catalogCost = measureSubprocessModuleCost("./src/cli/commands/pluginsCatalogCommands.ts");
    expect(catalogCost.zod).toBe(0);
    expect(catalogCost.manifestProto).toBe(0);
    expect(catalogCost.proto).toBeLessThanOrEqual(1);
  }, 60_000);

  it("DX-P5-2: toolchain.ts cold import loads 0 Protocol manifest, 0 Zod, and 0 AJV files", () => {
    const cost = measureSubprocessModuleCost("./src/plugins/authoring/toolchain.ts");
    expect(cost.manifestProto).toBe(0);
    expect(cost.zod).toBe(0);
    expect(cost.ajv).toBe(0);
    expect(cost.files).toBeLessThan(80);
  }, 60_000);

  it("DX-P5-3: runPluginUiArtifactBuild skips spawning a child Node process for 0-UI plugins while emitting canonical ui-artifacts.json", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "w87-dx-p5-0ui-"));
    const prevDistOut = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
    process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR = tmp;
    try {
      const { ChildProcess } = await import("node:child_process");
      const spawnSpy = vi.spyOn(ChildProcess.prototype as unknown as { spawn: (...args: unknown[]) => unknown }, "spawn");
      try {
        const { runPluginUiArtifactBuild } = await import("./toolchain");
        const { ingestPluginManifestV2 } = await import("@happier-dev/protocol/plugins/manifest/ingest");
        const parsed = ingestPluginManifestV2({
          schemaVersion: 2,
          id: "acme.zero-ui-contract",
          version: "0.1.0",
          displayName: "Zero UI Contract",
          engines: { happier: ">=0.3.0-0" },
          entrypoints: { daemon: "./dist/index.js" },
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        const result = await runPluginUiArtifactBuild({
          projectRoot: resolve(REPO_ROOT, "packages/plugins/fx"),
          manifest: parsed.manifest,
        });
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.built).toBe(true);
        const uiBuilderSpawns = spawnSpy.mock.calls.filter(([opts]) => {
          const text = JSON.stringify(opts ?? {});
          return text.includes("buildUniversalPluginUiArtifacts") || text.includes("happier-plugin-build-ui");
        });
        expect(uiBuilderSpawns).toHaveLength(0);

        const inventory = JSON.parse(
          readFileSync(join(tmp, "happier-plugin-ui", "ui-artifacts.json"), "utf8"),
        );
        expect(inventory).toEqual({ version: 2, entries: [] });
      } finally {
        spawnSpy.mockRestore();
      }
    } finally {
      if (prevDistOut === undefined) delete process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
      else process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR = prevDistOut;
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);

  it("DX-P5-4: sourceObserver code-root inspection and doctor missing-locator fast-fail load 0 Protocol, 0 Zod, and 0 AJV", () => {
    const fxRoot = resolve(REPO_ROOT, "packages/plugins/fx");
    const observerCost = measureSubprocessModuleCost(
      "./src/plugins/authoring/sourceObserver.ts",
      `const obs = await mod.inspectPluginDevelopmentSource({ projectRoot: ${JSON.stringify(fxRoot)} });
       if (!obs.ok || obs.authoringKind !== "code") throw new Error("expected ok code observation");`,
    );
    expect(observerCost.manifestProto).toBe(0);
    expect(observerCost.proto).toBeLessThanOrEqual(1);
    expect(observerCost.zod).toBe(0);
    expect(observerCost.ajv).toBe(0);

    const doctorCost = measureSubprocessModuleCost(
      "./src/plugins/authoring/doctor.ts",
      `const res = await mod.runPluginAuthorDoctor({ locator: "/tmp/w87-nonexistent-plugin-dx-p5" });
       if (res.ok) throw new Error("expected missing locator failure");`,
    );
    expect(doctorCost.manifestProto).toBe(0);
    expect(doctorCost.proto).toBeLessThanOrEqual(1);
    expect(doctorCost.zod).toBe(0);
    expect(doctorCost.ajv).toBe(0);
  }, 60_000);

  it("DX-P5-5: extractPortableTarGzipArchive deduplicates mkdir per directory and preserves exact SHA-256 inventory and file bytes", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "w87-dx-p5-extract-"));
    try {
      const tar = await import("tar");
      const pkgDir = join(tmp, "src");
      mkdirSync(join(pkgDir, ".happier-plugin"), { recursive: true });
      for (let d = 0; d < 5; d += 1) {
        const sub = join(pkgDir, "dist", `group-${d}`);
        mkdirSync(sub, { recursive: true });
        for (let f = 0; f < 12; f += 1) {
          writeFileSync(join(sub, `item-${f}.txt`), `group=${d},item=${f}\n`.repeat(20), "utf8");
        }
      }
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "happier-plugin-x", version: "1.0.0" }), "utf8");
      const tgzPath = join(tmp, "pkg.tgz");
      await tar.create({ gzip: true, file: tgzPath, cwd: pkgDir, prefix: "package", portable: true }, ["."]);

      const { readPluginArchiveIntegrity } = await import("../distribution/integrity");
      const { extractPortableTarGzipArchive, cleanupExtractedPortableArchive } = await import("../distribution/archive/extract");
      const integrity = await readPluginArchiveIntegrity(tgzPath);

      const mkdirSpy = vi.spyOn(fsPromises, "mkdir");
      let extracted;
      try {
        extracted = await extractPortableTarGzipArchive({
          archivePath: tgzPath,
          expectedArchiveBytes: integrity.byteLength,
          expectedIntegrity: integrity.integrity,
          stagingParentPath: tmp,
          stripRootDirectory: "package",
        });
      } finally {
        const mkdirCalls = mkdirSpy.mock.calls.length;
        mkdirSpy.mockRestore();
        // 61 files across 7 unique nested directories + stagingParent + extractedRoot:
        // deduplicating directory creation keeps mkdir calls proportional to unique dirs, not file count.
        expect(mkdirCalls).toBeLessThanOrEqual(15);
      }

      try {
        expect(extracted.inventory.length).toBe(61);
        const sample = readFileSync(join(extracted.rootPath, "dist", "group-3", "item-7.txt"), "utf8");
        expect(sample).toBe("group=3,item=7\n".repeat(20));
        expect(extracted.inventory.every((entry) => /^sha256:[0-9a-f]{64}$/u.test(entry.digest))).toBe(true);
      } finally {
        await cleanupExtractedPortableArchive(extracted);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);

  it("DX-P5-6: store/install/source.ts avoids protocol manifest on import and reads plugin.json only once per archive inspect", async () => {
    const importCost = measureSubprocessModuleCost("./src/plugins/store/install/source.ts");
    expect(importCost.manifestProto).toBe(0);
    expect(importCost.ajv).toBe(0);

    const tmp = mkdtempSync(join(tmpdir(), "w87-dx-p5-inspect-"));
    try {
      const tar = await import("tar");
      const pkgDir = join(tmp, "src");
      mkdirSync(join(pkgDir, ".happier-plugin"), { recursive: true });
      mkdirSync(join(pkgDir, "dist"), { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
        name: "happier-plugin-inspect-once",
        version: "1.0.0",
        type: "module",
        keywords: ["happier-plugin"],
        happier: { manifest: ".happier-plugin/plugin.json" },
        files: [".happier-plugin", "dist"],
      }), "utf8");
      writeFileSync(join(pkgDir, ".happier-plugin", "plugin.json"), JSON.stringify({
        schemaVersion: 2,
        id: "acme.inspect.once",
        version: "1.0.0",
        displayName: "Inspect Once",
        engines: { happier: ">=0.3.0-0" },
        entrypoints: { daemon: "./dist/index.mjs" },
      }), "utf8");
      writeFileSync(join(pkgDir, "dist", "index.mjs"), "export async function activate() { return () => {}; }\n", "utf8");
      const tgzPath = join(tmp, "inspect.tgz");
      await tar.create({ gzip: true, file: tgzPath, cwd: pkgDir, prefix: "package", portable: true }, ["."]);

      const homeDir = join(tmp, "home");
      mkdirSync(homeDir, { recursive: true });

      const readFileSpy = vi.spyOn(fsPromises, "readFile");
      try {
        const { inspectPluginSource } = await import("../store/install/source");
        const inspected = await inspectPluginSource({ happyHomeDir: homeDir, locator: tgzPath });
        expect(inspected.ok).toBe(true);
        if (inspected.ok) {
          expect(inspected.pluginId).toBe("acme.inspect.once");
          expect(inspected.manifestVersion).toBe("1.0.0");
          expect(inspected.source.kind).toBe("archive");
        }
        const manifestReads = readFileSpy.mock.calls.filter(([filePath]) => (
          typeof filePath === "string" && filePath.replaceAll("\\", "/").endsWith("/.happier-plugin/plugin.json")
        ));
        expect(manifestReads.length).toBe(1);
      } finally {
        readFileSpy.mockRestore();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});

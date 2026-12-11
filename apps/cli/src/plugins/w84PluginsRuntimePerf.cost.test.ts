import { describe, expect, it, vi, beforeEach } from "vitest";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fsMetrics = vi.hoisted(() => ({
  lstatCalls: 0,
  cpInFlight: 0,
  cpPeakInFlight: 0,
  cpDelayMs: 0,
  unlinkInFlight: 0,
  unlinkPeakInFlight: 0,
  unlinkDelayMs: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      fsMetrics.lstatCalls += 1;
      return await actual.lstat(...args);
    }) as typeof actual.lstat,
    cp: (async (...args: Parameters<typeof actual.cp>) => {
      fsMetrics.cpInFlight += 1;
      fsMetrics.cpPeakInFlight = Math.max(fsMetrics.cpPeakInFlight, fsMetrics.cpInFlight);
      try {
        if (fsMetrics.cpDelayMs > 0) await new Promise((r) => setTimeout(r, fsMetrics.cpDelayMs));
        return await actual.cp(...args);
      } finally {
        fsMetrics.cpInFlight -= 1;
      }
    }) as typeof actual.cp,
    unlink: (async (...args: Parameters<typeof actual.unlink>) => {
      fsMetrics.unlinkInFlight += 1;
      fsMetrics.unlinkPeakInFlight = Math.max(fsMetrics.unlinkPeakInFlight, fsMetrics.unlinkInFlight);
      try {
        if (fsMetrics.unlinkDelayMs > 0) await new Promise((r) => setTimeout(r, fsMetrics.unlinkDelayMs));
        return await actual.unlink(...args);
      } finally {
        fsMetrics.unlinkInFlight -= 1;
      }
    }) as typeof actual.unlink,
  };
});

import { packLocalPlugin } from "./packaging/pack";
import {
  cleanupPluginDaemonOutputManifest,
  writePluginDaemonOutputManifest,
} from "./authoring/daemonOutputManifest";
import { observePluginConfigurationActivation } from "./runtime/lifecycle/activation/configuration";
import type { ActivationTarget } from "./runtime/lifecycle/activation/targets";

describe("W84-PLUGINS-P3 CLI runtime & authoring cost contracts", () => {
  beforeEach(() => {
    fsMetrics.lstatCalls = 0;
    fsMetrics.cpInFlight = 0;
    fsMetrics.cpPeakInFlight = 0;
    fsMetrics.cpDelayMs = 0;
    fsMetrics.unlinkInFlight = 0;
    fsMetrics.unlinkPeakInFlight = 0;
    fsMetrics.unlinkDelayMs = 0;
  });

  it("T1 packLocalPlugin avoids O(files * depth) lstat syscalls and copies staged files concurrently while rejecting symlinks", async () => {
    const root = await mkdtemp(join(tmpdir(), "w84-pack-cost-"));
    try {
      const pluginDir = join(root, "plugin");
      const outPath = join(root, "out.tgz");
      await mkdir(join(pluginDir, ".happier-plugin"), { recursive: true });
      await writeFile(
        join(pluginDir, "package.json"),
        JSON.stringify({
          name: "@acme/w84-pack-cost",
          version: "1.0.0",
          keywords: ["happier-plugin"],
          files: [".happier-plugin/plugin.json", "assets"],
          happier: { manifest: ".happier-plugin/plugin.json" },
        }),
      );
      await writeFile(
        join(pluginDir, ".happier-plugin", "plugin.json"),
        JSON.stringify({
          schemaVersion: 2,
          id: "acme.w84.packcost",
          version: "1.0.0",
          displayName: "W84 Pack Cost",
          engines: { happier: ">=0.3.0" },
          runtime: { apiVersion: 1 },
          hostAccess: { required: [], optional: [] },
          contributes: {},
        }),
      );
      // 48 nested files across 8 directories at depth 4 (assets/gX/sub/leaf/fY.txt)
      for (let g = 0; g < 8; g += 1) {
        const leafDir = join(pluginDir, "assets", `g${g}`, "sub", "leaf");
        await mkdir(leafDir, { recursive: true });
        for (let f = 0; f < 6; f += 1) {
          await writeFile(join(leafDir, `f${f}.txt`), `payload-${g}-${f}\n`);
        }
      }

      fsMetrics.lstatCalls = 0;
      fsMetrics.cpInFlight = 0;
      fsMetrics.cpPeakInFlight = 0;
      fsMetrics.cpDelayMs = 4;

      const result = await packLocalPlugin({ locator: pluginDir, outPath });
      expect(result.ok).toBe(true);
      // BEFORE: ~300+ lstat calls (48*5 in collectSelectedFiles + ~80 in collectStagedArchiveEntries) and cpPeakInFlight=1.
      // AFTER: selector ancestors checked once + Dirent recursion + concurrent file staging.
      expect(fsMetrics.lstatCalls).toBeLessThanOrEqual(120);
      expect(fsMetrics.cpPeakInFlight).toBeGreaterThanOrEqual(4);

      // Symlink rejection contract MUST remain fail-closed
      const symTarget = join(root, "outside.txt");
      await writeFile(symTarget, "secret");
      await symlink(symTarget, join(pluginDir, "assets", "g0", "sub", "leaf", "evil-link.txt"));
      const symResult = await packLocalPlugin({ locator: pluginDir, outPath: join(root, "out-sym.tgz") });
      expect(symResult.ok).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("T2 cleanupPluginDaemonOutputManifest caches verified ancestor dirs and unlinks outputs concurrently", async () => {
    const root = await mkdtemp(join(tmpdir(), "w84-manifest-cost-"));
    try {
      const outputs: string[] = [];
      for (let g = 0; g < 4; g += 1) {
        const dir = join(root, ".happier-plugin-build", "chunks", `group-${g}`);
        await mkdir(dir, { recursive: true });
        for (let f = 0; f < 6; f += 1) {
          const rel = `.happier-plugin-build/chunks/group-${g}/chunk-${f}.js`;
          await writeFile(join(root, rel), `export const x = ${g * 10 + f};`);
          outputs.push(rel);
        }
      }
      await writePluginDaemonOutputManifest({ projectRoot: root, outputRelativePaths: outputs });

      fsMetrics.lstatCalls = 0;
      fsMetrics.unlinkInFlight = 0;
      fsMetrics.unlinkPeakInFlight = 0;
      fsMetrics.unlinkDelayMs = 4;

      await cleanupPluginDaemonOutputManifest(root);

      // BEFORE: 24 * 5 = ~120+ lstat calls and unlinkPeakInFlight=1.
      // AFTER: unique ancestors checked once + concurrent unlink.
      expect(fsMetrics.lstatCalls).toBeLessThanOrEqual(65);
      expect(fsMetrics.unlinkPeakInFlight).toBeGreaterThanOrEqual(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("T3 observePluginConfigurationActivation overlaps independent demand probes concurrently without extra probes", async () => {
    const controller = new AbortController();
    let inFlight = 0;
    let peakInFlight = 0;
    const probedAutomationIds: string[] = [];

    const makeTarget = (pluginId: string, config: Record<string, unknown>): ActivationTarget => ({
      provenance: "first_party",
      source: { kind: "bundled" },
      pluginId,
      manifestPath: `/virtual/${pluginId}/plugin.json`,
      daemonEntryPath: `/virtual/${pluginId}/daemon.js`,
      sourceSpec: { kind: "package", locator: pluginId, trustPolicy: "local_trusted", installPolicy: "copy" },
      activationEvents: [],
      registrationRights: [{ family: "events", localId: "ev" }],
      manifest: { id: pluginId, activation: { events: [], configuration: config } },
    } as unknown as ActivationTarget);

    const targets: ActivationTarget[] = [
      makeTarget("p.col.present", { accountCollections: [{ pluginId: "p.col.present", collectionId: "c1" }], automationEventSources: true }),
      makeTarget("p.col.absent", { accountCollections: [{ pluginId: "p.col.absent", collectionId: "c2" }], automationEventSources: true }),
      ...Array.from({ length: 6 }, (_, i) => makeTarget(`p.auto.${i}`, { automationEventSources: true })),
      ...Array.from({ length: 2 }, (_, i) => makeTarget(`p.art.${i}`, { artifactKinds: [`kind.${i}`] })),
    ];

    const activate = vi.fn(async () => undefined);
    const observer = await observePluginConfigurationActivation({
      targets,
      accountStorage: {
        readCollectionPresence: vi.fn(async () => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight -= 1;
          return {
            accountScopeKey: "scope-1",
            changeCursor: 1,
            collections: [
              { pluginId: "p.col.present", collectionId: "c1", present: true },
              { pluginId: "p.col.absent", collectionId: "c2", present: false },
            ],
          };
        }),
      } as never,
      readAutomationEventSourceDemand: vi.fn(async (pluginId: string) => {
        probedAutomationIds.push(pluginId);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return pluginId === "p.auto.0";
      }),
      readArtifactKindDemand: vi.fn(async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return false;
      }),
      subscribeArtifactKinds: () => () => {},
      subscribeAutomationEventSources: () => () => {},
      activate,
      isActivated: () => false,
      isTargetCurrent: () => true,
      readOccurrenceId: () => "occ-1",
      isCurrent: () => true,
      signal: controller.signal,
    });
    observer.dispose();

    // BEFORE: peakInFlight === 1 (strictly sequential).
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    // Target satisfied by collection presence MUST NOT issue an extra automation demand probe.
    expect(probedAutomationIds).not.toContain("p.col.present");
    expect(probedAutomationIds).toContain("p.col.absent");
    expect(activate).toHaveBeenCalledTimes(1);
  });
});

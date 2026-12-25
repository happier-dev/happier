import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  computePluginUiArtifactFileSetSha256DigestV1,
  computePluginUiArtifactSha256DigestV1,
} from "@happier-dev/protocol/plugins/ui/artifactIntegrity";

const probe = vi.hoisted(() => ({
  postInFlight: 0,
  maxPostInFlight: 0,
  postedContributions: [] as string[],
  readsOverride: null as Map<string, unknown> | null,
}));

vi.mock("./accountReads", () => ({
  readNamedAccountPluginIntentReads: vi.fn(async () => probe.readsOverride ?? new Map([
    ["org.example.widget", {
      hostingCapability: { enabled: true },
      intent: { enabled: true, offlineUiHosting: "enabled" },
      release: { ref: { pluginId: "org.example.widget", version: "1.0.0" }, archiveDigestSha256: "a".repeat(64) },
      uiArtifacts: [],
    }],
  ])),
  postAvailability: vi.fn(async (_binding: unknown, _path: string, body: {
    slot: { contributionId: string; artifactId: string; tier: string; platform: string; artifactDigest: string; hostUiApiRange: string };
    accountArtifactId: string;
    release: { pluginId: string; version: string };
  }) => {
    probe.postInFlight += 1;
    if (probe.postInFlight > probe.maxPostInFlight) probe.maxPostInFlight = probe.postInFlight;
    await new Promise((r) => setTimeout(r, 25));
    probe.postInFlight -= 1;
    probe.postedContributions.push(body.slot.contributionId);
    return {
      outcome: "created",
      link: {
        release: body.release,
        contributionId: body.slot.contributionId,
        artifactId: body.slot.artifactId,
        tier: body.slot.tier,
        platform: body.slot.platform,
        accountArtifactId: body.accountArtifactId,
        artifactDigest: body.slot.artifactDigest,
        hostUiApiRange: body.slot.hostUiApiRange,
      },
    };
  }),
}));

vi.mock("@/api/artifacts/accountArtifactStore", () => ({
  createCredentialedAccountArtifactStore: () => ({
    prepareStoredEnvelope: async () => ({
      header: Buffer.from("hdr").toString("base64"),
      body: Buffer.from("bdy").toString("base64"),
      dataEncryptionKey: Buffer.from("dek").toString("base64"),
    }),
  }),
}));

import { publishInstalledAccountExecutables } from "./accountExecutablePublication";

describe("W76 Plugin availability account executable publication concurrency cost contract", () => {
  it("publishes missing release slots concurrently via Promise.all", async () => {
    const root = await mkdtemp(join(tmpdir(), "w76-acct-exec-"));
    try {
      const relPath = "hosted-web/hosted/index.html";
      const fullPath = join(root, "dist", "happier-plugin-ui", relPath);
      await mkdir(join(root, "dist", "happier-plugin-ui", "hosted-web", "hosted"), { recursive: true });
      const content = new TextEncoder().encode("<html>ok</html>");
      await writeFile(fullPath, content);
      const fileDigest = computePluginUiArtifactSha256DigestV1(content);
      const setDigest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: relPath, bytes: content }]);

      probe.postInFlight = 0;
      probe.maxPostInFlight = 0;
      probe.postedContributions = [];

      const graph = {
        artifactId: "hosted",
        tier: "hostedWeb" as const,
        entry: relPath,
        files: [{ relativePath: relPath, digest: fileDigest, byteSize: content.byteLength }],
        digest: setDigest,
        builtWith: { staging: "staticDirectory" as const },
        hostUiApiRange: "^1.0.0",
      };

      const slots = ["surface-1", "surface-2", "surface-3", "surface-4"].map((contributionId) => ({
        contributionId,
        artifactId: "hosted",
        tier: "hostedWeb" as const,
        platform: "web" as const,
        artifactDigest: setDigest,
        hostUiApiRange: "^1.0.0",
      }));

      await publishInstalledAccountExecutables(
        {
          credentials: { token: "t", encryption: { type: "legacy", secret: new Uint8Array(32) } } as never,
          serverUrl: "https://server.example.test",
          signal: new AbortController().signal,
        },
        [{
          installedRoot: root,
          release: {
            ref: { pluginId: "org.example.widget", version: "1.0.0" },
            archiveDigestSha256: "a".repeat(64),
          },
          artifacts: [{ graph, slots }],
        }] as never,
      );

      expect(probe.postedContributions.sort()).toEqual(["surface-1", "surface-2", "surface-3", "surface-4"]);
      expect(probe.maxPostInFlight).toBe(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("W21: overlaps publication across multiple installed plugins and artifact graphs while isolating failures", async () => {
    const root = await mkdtemp(join(tmpdir(), "w21-acct-exec-multi-"));
    try {
      const makeArtifact = async (pluginId: string, artifactId: string, html: string) => {
        const pluginRoot = join(root, pluginId);
        const relPath = `hosted-web/${artifactId}/index.html`;
        await mkdir(join(pluginRoot, "dist", "happier-plugin-ui", "hosted-web", artifactId), { recursive: true });
        const content = new TextEncoder().encode(html);
        await writeFile(join(pluginRoot, "dist", "happier-plugin-ui", relPath), content);
        const fileDigest = computePluginUiArtifactSha256DigestV1(content);
        const setDigest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: relPath, bytes: content }]);
        return {
          pluginRoot,
          artifact: {
            graph: {
              artifactId,
              tier: "hostedWeb" as const,
              entry: relPath,
              files: [{ relativePath: relPath, digest: fileDigest, byteSize: content.byteLength }],
              digest: setDigest,
              builtWith: { staging: "staticDirectory" as const },
              hostUiApiRange: "^1.0.0",
            },
            slots: [{
              contributionId: `${pluginId.replace(/\./g, "-")}-${artifactId}`,
              artifactId,
              tier: "hostedWeb" as const,
              platform: "web" as const,
              artifactDigest: setDigest,
              hostUiApiRange: "^1.0.0",
            }],
          },
        };
      };

      const p1a = await makeArtifact("org.example.one", "art-a", "<html>1a</html>");
      const p1b = await makeArtifact("org.example.one", "art-b", "<html>1b</html>");
      const p2a = await makeArtifact("org.example.two", "art-a", "<html>2a</html>");
      const p3a = await makeArtifact("org.example.three", "art-a", "<html>3a</html>");
      const brokenRoot = join(root, "org.example.broken");
      await mkdir(brokenRoot, { recursive: true });

      const digest = `sha256:${"b".repeat(64)}` as const;
      probe.readsOverride = new Map([
        "org.example.one",
        "org.example.two",
        "org.example.three",
        "org.example.broken",
      ].map((pluginId) => [pluginId, {
        hostingCapability: { enabled: true },
        intent: { enabled: true, offlineUiHosting: "enabled" },
        release: { ref: { pluginId, version: "1.0.0" }, archiveDigestSha256: digest },
        uiArtifacts: [],
      }]));
      probe.postInFlight = 0;
      probe.maxPostInFlight = 0;
      probe.postedContributions = [];

      await publishInstalledAccountExecutables(
        {
          credentials: { token: "t", encryption: { type: "legacy", secret: new Uint8Array(32) } },
          serverUrl: "https://home.example.test",
          signal: new AbortController().signal,
        },
        [
          {
            installedRoot: brokenRoot,
            release: { ref: { pluginId: "org.example.broken", version: "1.0.0" }, archiveDigestSha256: digest },
            artifacts: [{
              graph: {
                ...p1a.artifact.graph,
                artifactId: "missing-file",
                files: [{ relativePath: "does-not-exist/index.html", digest: `sha256:${"c".repeat(64)}`, byteSize: 10 }],
              },
              slots: [{ ...p1a.artifact.slots[0]!, contributionId: "org-example-broken-missing-file", artifactId: "missing-file" }],
            }],
          },
          {
            installedRoot: p1a.pluginRoot,
            release: { ref: { pluginId: "org.example.one", version: "1.0.0" }, archiveDigestSha256: digest },
            artifacts: [p1a.artifact, p1b.artifact],
          },
          {
            installedRoot: p2a.pluginRoot,
            release: { ref: { pluginId: "org.example.two", version: "1.0.0" }, archiveDigestSha256: digest },
            artifacts: [p2a.artifact],
          },
          {
            installedRoot: p3a.pluginRoot,
            release: { ref: { pluginId: "org.example.three", version: "1.0.0" }, archiveDigestSha256: digest },
            artifacts: [p3a.artifact],
          },
        ],
      );

      expect(probe.postedContributions).toHaveLength(4);
      expect(probe.postedContributions).toEqual(expect.arrayContaining([
        "org-example-one-art-a",
        "org-example-one-art-b",
        "org-example-two-art-a",
        "org-example-three-art-a",
      ]));
      // RED: outer for-of loops over sources & source.artifacts ran 1 artifact at a time (maxPostInFlight === 1).
      // GREEN: all 4 eligible (plugin, artifact) publications overlap concurrently.
      expect(probe.maxPostInFlight).toBeGreaterThanOrEqual(4);
    } finally {
      probe.readsOverride = null;
      await rm(root, { recursive: true, force: true });
    }
  });
});

import { describe, expect, it, vi } from "vitest";

import type { PluginSelectedArtifactIdentity, PluginSelectedArtifactLease } from "./artifactLease";
import {
    createBundledPluginUiAppExactArtifactSourceFromInventory,
    type BundledPluginUiAppArtifactInventory,
} from "./bundledAppExactArtifactSource";
import { persistVerifiedPluginArtifactLease } from "./persistVerifiedArtifact";

const ARTIFACT: PluginSelectedArtifactIdentity = Object.freeze({
    pluginId: "happier.inspector",
    contributionId: "inspector-ui",
    artifactId: "inspector-ui",
    tier: "reactNative",
    platform: "web",
    digest: "sha256:0d237046c8ce1b23a69c539ee9823e07bdbc015a32b4bd909628a595bf1a2c29",
    hostUiApiRange: "^1.0.0",
    releaseVersion: "0.0.0",
});

function yieldAsync(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 15));
}

describe("w83 serial->parallel UI cost contracts", () => {
    it("T11: bundledAppExactArtifactSource reads multi-file bundled artifact assets concurrently while preserving order", async () => {
        const files = Array.from({ length: 6 }, (_, i) => Object.freeze({
            relativePath: `chunk-${i}.js`,
            asset: `asset-${i}` as unknown as BundledPluginUiAppArtifactInventory[number]["files"][number]["asset"],
        }));
        const inventory: BundledPluginUiAppArtifactInventory = Object.freeze([Object.freeze({
            pluginId: ARTIFACT.pluginId,
            artifactId: ARTIFACT.artifactId,
            tier: "reactNative" as const,
            digest: ARTIFACT.digest,
            releaseVersion: ARTIFACT.releaseVersion,
            files: Object.freeze(files),
        })]);

        let inFlight = 0;
        let maxInFlight = 0;
        const source = createBundledPluginUiAppExactArtifactSourceFromInventory({
            inventory,
            readBundledAssetBytes: async (asset) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
                inFlight -= 1;
                return new Uint8Array([Number(String(asset).split("-")[1])]);
            },
        });

        const result = await source.fetch({ artifact: ARTIFACT });
        expect(result).not.toBeNull();
        expect(result instanceof Map).toBe(true);
        expect([...(result as ReadonlyMap<string, Uint8Array>).keys()]).toEqual(["chunk-0.js", "chunk-1.js", "chunk-2.js", "chunk-3.js", "chunk-4.js", "chunk-5.js"]);
        expect(maxInFlight).toBe(6);
    });

    it("T12: persistVerifiedPluginArtifactLease reads all declared lease files concurrently before persistence write", async () => {
        const declaredFiles = Array.from({ length: 6 }, (_, i) => Object.freeze({
            relativePath: i === 0 ? "entry.js" : `chunk-${i}.js`,
            digest: `sha256:${String(i).repeat(64)}`,
            byteSize: 4,
        }));

        let inFlight = 0;
        let maxInFlight = 0;
        const lease = {
            artifact: ARTIFACT,
            artifactGraph: { entry: "entry.js", files: declaredFiles } as never,
            files: declaredFiles as never,
            isCurrent: () => true,
            onRevoke: () => ({ dispose: () => {} }),
            dispose: () => {},
            readFile: async (relativePath: string) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
                inFlight -= 1;
                const file = declaredFiles.find((f) => f.relativePath === relativePath)!;
                return { kind: "available", file: file as never, bytes: new Uint8Array([1, 2, 3, 4]) };
            },
        } as unknown as PluginSelectedArtifactLease;

        const writeMock = vi.fn(async () => {});
        await persistVerifiedPluginArtifactLease({
            lease,
            persistent: {
                scope: { serverId: "srv-1", accountId: "acc-1" },
                isCurrent: () => true,
                store: { write: writeMock } as unknown as Parameters<typeof persistVerifiedPluginArtifactLease>[0]["persistent"]["store"],
                removePersistentArtifact: async () => {},
            },
        });

        expect(writeMock).toHaveBeenCalledTimes(1);
        const written = (writeMock.mock.calls[0] as unknown as [{ files: readonly { relativePath: string }[] }])[0];
        expect(written.files.map((f) => f.relativePath)).toEqual([
            "entry.js", "chunk-1.js", "chunk-2.js", "chunk-3.js", "chunk-4.js", "chunk-5.js",
        ]);
        expect(maxInFlight).toBe(6);
    });
});

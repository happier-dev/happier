import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createStablePluginStorageService } from "./storage";
import { createProviderRuntimeStateStore } from "@/providers/runtimeState/store";
import { createRecoveryIntentFileStore } from "@/daemon/connectedServices/recoveryScheduler/recoveryIntentFileStore";
import { createSshTunnelRegistry } from "@/daemon/ssh/tunnels/registry";
import type { SshTunnelRegistryEntry } from "@/daemon/ssh/tunnels/types";

describe("W74-NETWORK-WIRE-STORAGE-P3: CLI/Daemon & Plugin storage write-amplification cost contracts", () => {
    const tempDirs: string[] = [];
    const makeTempDir = (prefix: string) => {
        const dir = mkdtempSync(join(tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        vi.restoreAllMocks();
        for (const dir of tempDirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("skips disk rewrites in plugin file storage on identical set, missing-key delete, and read-only transactions", async () => {
        const root = makeTempDir("w74-plugin-storage-");
        const abort = new AbortController();
        const owner = createStablePluginStorageService({
            paths: { storageDir: root } as Parameters<typeof createStablePluginStorageService>[0]["paths"],
            pluginId: "demo.plugin",
            occurrenceId: "occ-1",
            signal: abort.signal,
            isOccurrenceCurrent: () => true,
        });

        await owner.daemon.set("cursor", { seq: 42, tags: ["a", "b"] });
        const storagePath = join(root, "demo.plugin", "daemon.v1.json");
        const initialIno = statSync(storagePath, { bigint: true }).ino;

        for (let i = 0; i < 8; i += 1) {
            await owner.daemon.set("cursor", { seq: 42, tags: ["a", "b"] });
            await owner.daemon.delete("nonexistent-key");
            await owner.daemon.transaction(async (tx) => {
                const current = await tx.get<{ seq: number }>("cursor");
                expect(current?.seq).toBe(42);
                return current;
            });
        }
        expect(statSync(storagePath, { bigint: true }).ino).toBe(initialIno);

        // Real change still writes and updates disk state
        await owner.daemon.set("cursor", { seq: 43, tags: ["a", "b"] });
        expect(statSync(storagePath, { bigint: true }).ino).not.toBe(initialIno);
        expect(await owner.daemon.get("cursor")).toEqual({ seq: 43, tags: ["a", "b"] });
    });

    it("skips writeJsonAtomic in createProviderRuntimeStateStore when durable state is unchanged", async () => {
        const home = makeTempDir("w74-provider-state-");
        const writeSpy = vi.fn(async (filePath: string, value: unknown) => {
            const { writeJsonAtomic } = await import("@/utils/fs/writeJsonAtomic");
            await writeJsonAtomic(filePath, value);
        });
        const store = createProviderRuntimeStateStore({
            happyHomeDir: home,
            machineId: "machine-1",
            writeJsonAtomic: writeSpy,
        });

        await store.update((state) => state);
        expect(writeSpy).toHaveBeenCalledTimes(1);
        writeSpy.mockClear();

        for (let i = 0; i < 8; i += 1) {
            await store.update((state) => state);
        }
        expect(writeSpy).toHaveBeenCalledTimes(0);
    });

    it("skips disk rewrites in createRecoveryIntentFileStore on identical write, missing remove, and no-op transact", async () => {
        const dir = makeTempDir("w74-recovery-intent-");
        const filePath = join(dir, "intents.json");
        const store = createRecoveryIntentFileStore<{ reason: string; attempt: number }>(filePath);

        await store.write("sess-1", { reason: "token_expired", attempt: 1 });
        const initialMtimeNs = statSync(filePath, { bigint: true }).mtimeNs;
        await new Promise((r) => setTimeout(r, 15));

        for (let i = 0; i < 8; i += 1) {
            await store.write("sess-1", { reason: "token_expired", attempt: 1 });
            await store.remove!("sess-missing");
            await store.transact!("sess-1", (current) => ({
                intent: current.intent,
                effectClaimToken: current.effectClaimToken,
                result: "noop",
            }));
        }
        expect(statSync(filePath, { bigint: true }).mtimeNs).toBe(initialMtimeNs);

        // Real change still writes and persists
        await new Promise((r) => setTimeout(r, 15));
        await store.write("sess-1", { reason: "token_expired", attempt: 2 });
        expect(statSync(filePath, { bigint: true }).mtimeNs).not.toBe(initialMtimeNs);
        expect(store.readAuthoritative!("sess-1")).toEqual({ reason: "token_expired", attempt: 2 });
    });

    it("skips redundant writeFile in createSshTunnelRegistry when serialized entries are unchanged", async () => {
        const dir = makeTempDir("w74-ssh-tunnels-");
        const registryPath = join(dir, "registry.json");
        const registry = createSshTunnelRegistry({ registryPath });
        const entries: readonly SshTunnelRegistryEntry[] = [{
            tunnelKey: "k1",
            controlPath: "/tmp/ctl",
            localPort: 2222,
            remoteHost: "127.0.0.1",
            remotePort: 3000,
            ownerPid: 1234,
            createdAt: "2026-12-10T00:00:00.000Z",
            lastProbeAt: "2026-12-10T00:00:00.000Z",
            purpose: "remote-host-access",
            httpBaseUrl: "http://127.0.0.1:2222",
        }];

        await registry.write(entries);
        const beforeMtimeNs = statSync(registryPath, { bigint: true }).mtimeNs;
        await new Promise((r) => setTimeout(r, 15));
        for (let i = 0; i < 6; i += 1) {
            await registry.write(entries);
        }
        expect(statSync(registryPath, { bigint: true }).mtimeNs).toBe(beforeMtimeNs);

        // Real change updates the file
        const updated: readonly SshTunnelRegistryEntry[] = [{ ...entries[0]!, localPort: 2223 }];
        await new Promise((r) => setTimeout(r, 15));
        await registry.write(updated);
        expect(await registry.read()).toEqual(updated);
    });
});

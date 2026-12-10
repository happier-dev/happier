import { mkdtemp, readdir, readFile, stat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { readAccountSettingsCache, writeAccountSettingsCacheAtomic } from "@/settings/accountSettings/accountSettingsCache";
import { readRuntimeInstallableLastCheckAtMs, writeRuntimeInstallableLastCheckAtMs } from "@/packagedRuntime/installables/updateState";
import { createInferenceInstallBookkeeping } from "@/daemon/inference/inferenceInstallBookkeeping";
import { createSshTunnelRegistry } from "@/daemon/ssh/tunnels/registry";

describe("W79-STORAGE-PG-SQLITE-MMKV-EFFICIENCY-P2: CLI local disk storage efficiency", () => {
    it("1. accountSettingsCache writes compact JSON without pretty-print whitespace bloat", async () => {
        const dir = await mkdtemp(join(tmpdir(), "w79-cli-settings-cache-"));
        const file = join(dir, "account.settings.cache.json");
        const cache = {
            version: 2 as const,
            cachedAt: 1_700_000_000_000,
            settingsContent: { t: "encrypted" as const, c: "A".repeat(256) },
            settingsVersion: 12,
        };
        await writeAccountSettingsCacheAtomic(file, cache);
        const raw = await readFile(file, "utf8");
        console.log(`[W79_METRIC] cli_account_settings_cache_bytes=${Buffer.byteLength(raw, "utf8")}`);
        expect(raw).not.toContain("\n  ");
        expect(await readAccountSettingsCache(file)).toEqual(cache);
    });

    it("2. runtime installables updateState skips unchanged rewrites, uses compact JSON, and cleans temp on rename failure", async () => {
        const home = await mkdtemp(join(tmpdir(), "w79-cli-update-state-"));
        const prevHome = process.env.HAPPIER_HOME_DIR;
        process.env.HAPPIER_HOME_DIR = home;
        const { configuration } = await import("@/configuration");
        const prevCfgHome = configuration.happyHomeDir;
        Object.assign(configuration as unknown as { happyHomeDir: string }, { happyHomeDir: home });
        try {
            await writeRuntimeInstallableLastCheckAtMs("codex", 1_700_000_001_000);
            const statePath = join(home, "installables", "runtime-auto-update-state.json");
            const raw = await readFile(statePath, "utf8");
            const beforeStat = await stat(statePath, { bigint: true });
            console.log(`[W79_METRIC] cli_update_state_bytes=${Buffer.byteLength(raw, "utf8")}`);
            expect(raw).not.toContain("\n  ");

            // Repeating the exact same timestamp must skip rewriting the file (inode unchanged).
            await writeRuntimeInstallableLastCheckAtMs("codex", 1_700_000_001_000);
            const afterStat = await stat(statePath, { bigint: true });
            expect(afterStat.ino).toBe(beforeStat.ino);
            expect(afterStat.mtimeNs).toBe(beforeStat.mtimeNs);
            expect(await readRuntimeInstallableLastCheckAtMs("codex")).toBe(1_700_000_001_000);

            // Force rename failure by replacing target with a directory; temp file must be cleaned up.
            const failHome = await mkdtemp(join(tmpdir(), "w79-cli-update-state-fail-"));
            Object.assign(configuration as unknown as { happyHomeDir: string }, { happyHomeDir: failHome });
            const dirCollision = join(failHome, "installables", "runtime-auto-update-state.json");
            await mkdir(dirCollision, { recursive: true });
            await expect(writeRuntimeInstallableLastCheckAtMs("codex", 1_700_000_002_000)).rejects.toBeTruthy();
            const entries = await readdir(join(failHome, "installables"));
            const leakedTemps = entries.filter((name) => name.includes(".tmp-"));
            console.log(`[W79_METRIC] cli_update_state_leaked_temps=${leakedTemps.length}`);
            expect(leakedTemps).toHaveLength(0);
        } finally {
            Object.assign(configuration as unknown as { happyHomeDir: string }, { happyHomeDir: prevCfgHome });
            if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
            else process.env.HAPPIER_HOME_DIR = prevHome;
        }
    });

    it("3. inferenceInstallBookkeeping writes compact JSON and skips identical rewrites", async () => {
        const writes: string[] = [];
        const bookkeeping = createInferenceInstallBookkeeping({
            stateFilePath: "/virtual/w79-installs.json",
            readStateFile: async () => { throw new Error("not_found"); },
            ensureParentDir: async () => {},
            writeStateFile: async (_p, contents) => { writes.push(contents); },
            now: () => 500,
        });
        await bookkeeping.install({
            modelId: "kokoro-82m",
            version: "1",
            manifestHash: "a".repeat(64),
            performInstall: async (reportProgress) => {
                await reportProgress({ phase: "downloading", progress: 0.5 });
                await reportProgress({ phase: "downloading", progress: 0.5 });
                await reportProgress({ phase: "downloading", progress: 0.5 });
            },
        });
        console.log(`[W79_METRIC] cli_inference_writes=${writes.length} last_bytes=${Buffer.byteLength(writes.at(-1)!, "utf8")}`);
        expect(writes.at(-1)!).not.toContain("\n  ");
        // queued + 1x downloading(0.5) + complete = 3 writes (not 5!).
        expect(writes).toHaveLength(3);
    });

    it("4. sshTunnelRegistry writes compact JSON while preserving zero-write dedup", async () => {
        const dir = await mkdtemp(join(tmpdir(), "w79-cli-ssh-registry-"));
        const registryPath = join(dir, "registry.json");
        const registry = createSshTunnelRegistry({ registryPath });
        const entries = Array.from({ length: 5 }, (_, i) => ({
            tunnelKey: `ssh-tunnel:${i}`,
            controlPath: `/tmp/happier-ssh-control/tunnel-${i}.sock`,
            localPort: 49152 + i,
            remoteHost: "127.0.0.1",
            remotePort: 8787 + i,
            ownerPid: 1234 + i,
            createdAt: "2026-05-06T00:00:00.000Z",
            lastProbeAt: "2026-05-06T00:00:01.000Z",
            purpose: "remote-host-access" as const,
            remoteHostId: `remote-${i}`,
            httpBaseUrl: `http://127.0.0.1:${49152 + i}`,
            wsBaseUrl: `ws://127.0.0.1:${49152 + i}`,
        }));
        await registry.write(entries);
        const raw = await readFile(registryPath, "utf8");
        console.log(`[W79_METRIC] cli_ssh_registry_5entries_bytes=${Buffer.byteLength(raw, "utf8")}`);
        expect(raw).not.toContain("\n  ");
        expect(await registry.read()).toEqual(entries);
    });
});

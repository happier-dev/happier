import { chmod, lstat, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { writeBytesAtomic, writeJsonAtomic } from "./writeJsonAtomic";
import { writeJsonAtomicSync } from "./writeJsonAtomicSync";
import { createLocalServiceInventoryAnnotationsFileStore } from "@/daemon/local/services/inventory/annotationsFile";
import { writeAppliedMachineRoles } from "@/daemon/roles/machineRolesRuntime";
import { writeProfileExtension } from "@/daemon/browser/profiles/extensions";
import { configuration } from "@/configuration";

describe("W75-NETWORK-WIRE-STORAGE-P4: CLI/daemon atomic persistence write-amplification cost contracts", () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        for (const dir of tempDirs.splice(0)) {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it("writeJsonAtomic & writeBytesAtomic skip identical private files while repairing 0666 mode and replacing symlinks", async () => {
        const dir = await mkdtemp(join(tmpdir(), "w75-atomic-async-"));
        tempDirs.push(dir);
        const jsonPath = join(dir, "state.json");
        const bytesPath = join(dir, "state.bin");

        await writeJsonAtomic(jsonPath, { version: 1, items: ["a", "b"] });
        const beforeJson = await stat(jsonPath);
        await writeJsonAtomic(jsonPath, { version: 1, items: ["a", "b"] });
        const afterSameJson = await stat(jsonPath);
        expect(afterSameJson.ino).toBe(beforeJson.ino);
        expect(afterSameJson.mtimeMs).toBe(beforeJson.mtimeMs);

        await writeJsonAtomic(jsonPath, { version: 2, items: ["a", "b"] });
        const afterDiffJson = await stat(jsonPath);
        expect(JSON.parse(await readFile(jsonPath, "utf8"))).toEqual({ version: 2, items: ["a", "b"] });
        expect(afterDiffJson.ino).not.toBe(beforeJson.ino);

        if (process.platform !== "win32") {
            await chmod(jsonPath, 0o666);
            await writeJsonAtomic(jsonPath, { version: 2, items: ["a", "b"] });
            const repaired = await lstat(jsonPath);
            expect(repaired.mode & 0o077).toBe(0);
        }

        const targetPath = join(dir, "symlink-target.json");
        const linkPath = join(dir, "linked.json");
        await writeFile(targetPath, JSON.stringify({ ok: true }, null, 2), { mode: 0o600 });
        await symlink(targetPath, linkPath);
        await writeJsonAtomic(linkPath, { ok: true });
        expect((await lstat(linkPath)).isSymbolicLink()).toBe(false);

        const bytes = new Uint8Array([1, 2, 3, 4, 5]);
        await writeBytesAtomic(bytesPath, bytes);
        const beforeBytes = await stat(bytesPath);
        await writeBytesAtomic(bytesPath, new Uint8Array([1, 2, 3, 4, 5]));
        const afterSameBytes = await stat(bytesPath);
        expect(afterSameBytes.ino).toBe(beforeBytes.ino);
        expect(afterSameBytes.mtimeMs).toBe(beforeBytes.mtimeMs);
    });

    it("writeJsonAtomicSync skips identical private files across annotationsFile & machineRolesRuntime while repairing 0644 and replacing symlinks", async () => {
        const dir = await mkdtemp(join(tmpdir(), "w75-atomic-sync-"));
        tempDirs.push(dir);
        const path = join(dir, "annotations.json");
        const store = createLocalServiceInventoryAnnotationsFileStore({ path });
        const payload = {
            v: 1 as const,
            labelsByFallbackKey: [["svc-1", [{ id: "lbl-1", text: "API", source: "user" as const, updatedAt: 1000 }]]] as [string, { id: string; text: string; source: "user"; updatedAt: number }[]][],
            forgottenFallbackKeys: [] as [],
        };
        store.write(payload);
        const first = await stat(path);
        for (let i = 0; i < 5; i += 1) store.write(payload);
        const afterSame = await stat(path);
        expect(afterSame.ino).toBe(first.ino);
        expect(afterSame.mtimeMs).toBe(first.mtimeMs);

        if (process.platform !== "win32") {
            await chmod(path, 0o644);
            store.write(payload);
            expect((await lstat(path)).mode & 0o077).toBe(0);
        }

        const target = join(dir, "sync-target.json");
        const link = join(dir, "sync-link.json");
        await writeFile(target, JSON.stringify({ sync: 1 }, null, 2), { mode: 0o600 });
        await symlink(target, link);
        writeJsonAtomicSync(link, { sync: 1 });
        expect((await lstat(link)).isSymbolicLink()).toBe(false);

        const prevServersDir = configuration.serversDir;
        (configuration as { serversDir: string }).serversDir = dir;
        try {
            await writeAppliedMachineRoles("cloud", "machine-w75", ["coder"]);
            const rolesDir = join(dir, "cloud", "machine-roles");
            const roleFile = join(rolesDir, readdirSync(rolesDir)[0]!);
            const roleBefore = await stat(roleFile);
            await writeAppliedMachineRoles("cloud", "machine-w75", ["coder"]);
            const roleAfter = await stat(roleFile);
            expect(roleAfter.ino).toBe(roleBefore.ino);
            expect(roleAfter.mtimeMs).toBe(roleBefore.mtimeMs);
        } finally {
            (configuration as { serversDir: string }).serversDir = prevServersDir;
        }
    });

    it("downstream async consumers (browser profile extensions) inherit zero-write skip through canonical writeJsonAtomic", async () => {
        const dir = await mkdtemp(join(tmpdir(), "w75-ext-store-"));
        tempDirs.push(dir);
        const ext = {
            v: 1 as const, id: "ext-w75", name: "W75 Ext", version: "1.0.0", enabled: true,
            source: { kind: "unpacked" as const, path: "/tmp/ext" }, installedAt: 1000, updatedAt: 1000,
        };
        await writeProfileExtension(dir, ext as never);
        const recordPath = join(dir, "extensions", "records", "ext-w75.json");
        const before = await stat(recordPath);
        for (let i = 0; i < 5; i += 1) await writeProfileExtension(dir, ext as never);
        const after = await stat(recordPath);
        expect(after.ino).toBe(before.ino);
        expect(after.mtimeMs).toBe(before.mtimeMs);
    });
});

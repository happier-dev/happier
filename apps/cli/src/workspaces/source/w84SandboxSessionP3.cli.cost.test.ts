import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedServiceStateSharingDescriptor } from "@/agent/catalog/types";

const fsSpy = vi.hoisted(() => ({
    realpathCalls: 0,
    inFlightSymlink: 0,
    maxInFlightSymlink: 0,
    delaySymlinkMs: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        realpath: (async (...args: Parameters<typeof actual.realpath>) => {
            fsSpy.realpathCalls += 1;
            return await actual.realpath(...args);
        }) as typeof actual.realpath,
        symlink: (async (...args: Parameters<typeof actual.symlink>) => {
            fsSpy.inFlightSymlink += 1;
            fsSpy.maxInFlightSymlink = Math.max(fsSpy.maxInFlightSymlink, fsSpy.inFlightSymlink);
            try {
                if (fsSpy.delaySymlinkMs > 0) await new Promise((r) => setTimeout(r, fsSpy.delaySymlinkMs));
                return await actual.symlink(...args);
            } finally {
                fsSpy.inFlightSymlink -= 1;
            }
        }) as typeof actual.symlink,
    };
});

import { copyWorkspaceTree } from "./copyWorkspaceTree";
import { runWithWorkspaceSource, type WorkspaceDirent, type WorkspaceSource } from "./workspaceSource";
import { createProjectDotenvPreparation } from "@/workspaces/projectSetup/projectDotenv";
import { inspectProjectDefinitionFiles, NATIVE_PROJECT_DEFINITION_FILES } from "@/workspaces/projectSetup/nativeDefinitionInspection";
import { readProjectEffectiveDefinition } from "@/workspaces/projectSetup/projectEffectiveDefinition";
import * as projectManifestFile from "@/workspaces/projectSetup/projectManifestFile";
import * as projectAcceptedSetup from "@/workspaces/projectSetup/projectAcceptedSetup";
import { applyConnectedServiceStateSharingDescriptor } from "@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor";

function delay(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("W84-P3 CLI local sandbox workspace & connected-service spawn cost contracts", () => {
    beforeEach(() => {
        fsSpy.realpathCalls = 0;
        fsSpy.inFlightSymlink = 0;
        fsSpy.maxInFlightSymlink = 0;
        fsSpy.delaySymlinkMs = 0;
    });

    it("C1: copyWorkspaceTree skips redundant child mkdir/lstat and overlaps directory entries", async () => {
        const dirs = 6;
        const filesPerDir = 8;
        const rootFrom = "/virtual/from";
        const rootTo = "/virtual/to";
        const tree = new Map<string, WorkspaceDirent[]>();
        const topEntries: WorkspaceDirent[] = [];
        for (let d = 0; d < dirs; d++) {
            const dirName = `dir_${d}`;
            topEntries.push({ name: dirName, isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false });
            const children: WorkspaceDirent[] = [];
            for (let f = 0; f < filesPerDir; f++) {
                children.push({ name: `file_${f}.txt`, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, stats: { size: 12, mtime: new Date(), mode: 0o100644 } });
            }
            tree.set(join(rootFrom, dirName), children);
        }
        tree.set(rootFrom, topEntries);

        let lstatCount = 0;
        let mkdirCount = 0;
        let inFlightReads = 0;
        let maxInFlightReads = 0;

        const mockFrom = {
            kind: "target" as const,
            async lstat(p: string) {
                lstatCount++;
                const isDir = tree.has(p);
                return { isFile: () => !isDir, isDirectory: () => isDir, isSymbolicLink: () => false, size: isDir ? 0 : 12 } as any;
            },
            async readdir(p: string) { return tree.get(p) ?? []; },
            async readFile(_p: string) {
                inFlightReads++;
                maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
                await delay(6);
                inFlightReads--;
                return Buffer.from("hello-world!");
            },
        } as unknown as WorkspaceSource;

        const mockTo = {
            kind: "target" as const,
            async mkdir(_p: string) { mkdirCount++; },
            async writeFile(_p: string, _b: Buffer) {},
        } as unknown as WorkspaceSource;

        await copyWorkspaceTree({
            from: { source: mockFrom, path: rootFrom },
            to: { source: mockTo, path: rootTo },
        });

        expect(mkdirCount).toBe(dirs + 1);
        expect(lstatCount).toBe(1);
        expect(maxInFlightReads).toBeGreaterThan(1);
    });

    it("C2: projectDotenv & inspectProjectDefinitionFiles resolve realpath(root) once and overlap dotenv reads", async () => {
        const root = "/virtual/proj";
        let rootRealpathCalls = 0;
        let inFlightReads = 0;
        let maxInFlightReads = 0;
        const files = new Map<string, string>([
            [join(root, ".env"), "A=1\nB=1\n"],
            [join(root, ".env.development"), "B=2\n"],
            [join(root, ".env.local"), "C=3\n"],
            [join(root, ".env.development.local"), "D=4\n"],
        ]);
        const mockSource = {
            kind: "target" as const,
            async realpath(p: string) {
                if (p === root) rootRealpathCalls++;
                if (p === root || files.has(p)) return p;
                throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
            },
            async readFile(p: string) {
                inFlightReads++;
                maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
                await delay(10);
                inFlightReads--;
                const content = files.get(p);
                if (content === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
                return Buffer.from(content, "utf8");
            },
        } as unknown as WorkspaceSource;

        const dotenvRes = await runWithWorkspaceSource(mockSource, () =>
            createProjectDotenvPreparation(root).read(["A", "B", "C", "D"]),
        );
        expect(dotenvRes.kind).toBe("ready");
        if (dotenvRes.kind === "ready") {
            expect(dotenvRes.environment).toEqual({ A: "1", B: "2", C: "3", D: "4" });
        }
        expect(maxInFlightReads).toBeGreaterThanOrEqual(4);
        expect(rootRealpathCalls).toBe(1);

        rootRealpathCalls = 0;
        await runWithWorkspaceSource(mockSource, () =>
            inspectProjectDefinitionFiles(root, NATIVE_PROJECT_DEFINITION_FILES.map((file) => ({ file }))),
        );
        expect(rootRealpathCalls).toBe(1);
    });

    it("C3: readProjectEffectiveDefinition overlaps readProjectManifest and readAcceptedProjectSetupForProject", async () => {
        let manifestInFlight = false;
        let setupInFlight = false;
        let overlapped = false;
        const mSpy = vi.spyOn(projectManifestFile, "readProjectManifest").mockImplementation(async () => {
            manifestInFlight = true;
            if (setupInFlight) overlapped = true;
            await delay(15);
            if (setupInFlight) overlapped = true;
            manifestInFlight = false;
            return { document: null, path: "/tmp/p/.happier/project.json" } as any;
        });
        const sSpy = vi.spyOn(projectAcceptedSetup, "readAcceptedProjectSetupForProject").mockImplementation(async () => {
            setupInFlight = true;
            if (manifestInFlight) overlapped = true;
            await delay(15);
            if (manifestInFlight) overlapped = true;
            setupInFlight = false;
            return { kind: "accepted", acceptedSetup: null, projectSetup: null, setupHash: null } as any;
        });
        try {
            await readProjectEffectiveDefinition({
                root: "/tmp/p",
                account: {} as any,
                serverHttpBaseUrl: "http://127.0.0.1:1",
                project: { serverId: "s1", projectId: "p1" },
            });
            expect(overlapped).toBe(true);
        } finally {
            mSpy.mockRestore();
            sSpy.mockRestore();
        }
    });

    it("C4: applyConnectedServiceStateSharingDescriptor overlaps config/state entries and cuts warm realpath calls >= 2x", async () => {
        const base = await mkdtemp(join(tmpdir(), "w84-stateshare-"));
        const sourceRoot = join(base, "source");
        const targetRoot = join(base, "target");
        try {
            await mkdir(sourceRoot, { recursive: true });
            await mkdir(targetRoot, { recursive: true });
            const configNames = ["cfg1.json", "cfg2.json", "cfg3.json", "cfg4.json"];
            const stateNames = ["st1", "st2", "st3", "st4"];
            for (const c of configNames) await writeFile(join(sourceRoot, c), `{"k":"${c}"}`);
            for (const s of stateNames) await mkdir(join(sourceRoot, s), { recursive: true });

            const descriptor: ConnectedServiceStateSharingDescriptor = {
                providerId: "claude",
                providerSupportStatus: "supported",
                config: {
                    supported: true,
                    modes: ["linked", "copied", "isolated"],
                    entries: configNames.map((path) => ({ path, mode: "linked" as const })),
                },
                state: {
                    supported: true,
                    modes: ["shared", "isolated"],
                    entries: stateNames.map((path) => ({ path, mode: "linked" as const })),
                    symlinkUnavailableDegradePolicy: "block_continuity",
                },
                authIsolation: { mode: "materialized_home", secretEntries: [] },
            };

            // Cold run: preflight + config/state symlinks must overlap (peak > 1)
            fsSpy.delaySymlinkMs = 8;
            fsSpy.maxInFlightSymlink = 0;
            const cold = await applyConnectedServiceStateSharingDescriptor({
                descriptor,
                nativeSourceContext: { sourceRoot, sourceEnv: {} },
                target: { targetMaterializedRoot: targetRoot, targetMaterializedEnv: {} },
                configMode: "linked",
                requestedStateMode: "shared",
                effectiveStateMode: "shared",
                cwd: base,
            });
            expect(cold.manifest.configEntries).toEqual(configNames);
            expect(cold.manifest.stateEntries).toEqual(stateNames);
            expect(cold.linkedStateEntries.map((e) => e.entryPath)).toEqual(stateNames);
            expect(fsSpy.maxInFlightSymlink).toBeGreaterThan(1);

            // Warm run: 4 linked config + 4 linked state = 8 entries -> at most 1 realpath pair per entry (16 total; was 8 + 24 = 32+)
            fsSpy.delaySymlinkMs = 0;
            fsSpy.realpathCalls = 0;
            const warm = await applyConnectedServiceStateSharingDescriptor({
                descriptor,
                nativeSourceContext: { sourceRoot, sourceEnv: {} },
                target: { targetMaterializedRoot: targetRoot, targetMaterializedEnv: {} },
                configMode: "linked",
                requestedStateMode: "shared",
                effectiveStateMode: "shared",
                cwd: base,
            });
            expect(warm.manifest.configEntries).toEqual(configNames);
            expect(warm.manifest.stateEntries).toEqual(stateNames);
            expect(warm.linkedStateEntries.map((e) => e.entryPath)).toEqual(stateNames);
            // Was 32+ realpath calls (2 per config + 6 per state); after fix <= 16 (2 per config + 2 per state)
            expect(fsSpy.realpathCalls).toBeLessThanOrEqual(16);
        } finally {
            await rm(base, { recursive: true, force: true });
        }
    });
});

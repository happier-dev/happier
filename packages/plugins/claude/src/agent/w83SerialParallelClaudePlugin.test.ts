import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { readFileAsyncMock, statAsyncMock, realpathAsyncMock } = vi.hoisted(() => ({
    readFileAsyncMock: vi.fn(),
    statAsyncMock: vi.fn(),
    realpathAsyncMock: vi.fn(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    readFileAsyncMock.mockImplementation((...args: Parameters<typeof actual.readFile>) => actual.readFile(...args));
    statAsyncMock.mockImplementation((...args: Parameters<typeof actual.stat>) => actual.stat(...args));
    realpathAsyncMock.mockImplementation((...args: Parameters<typeof actual.realpath>) => actual.realpath(...args));
    return {
        ...actual,
        readFile: readFileAsyncMock,
        stat: statAsyncMock,
        realpath: realpathAsyncMock,
    };
});

import { createClaudeSessionSkillCatalog } from "./runtime/skillCatalog.js";
import { resolveClaudeNativePluginSkillRoots } from "./preflight/pluginSkillRoots.js";

function yieldAsync(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 15));
}

describe("w83 serial->parallel claude plugin cost contracts", () => {
    const cleanups: string[] = [];

    afterEach(async () => {
        const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        readFileAsyncMock.mockImplementation((...args: Parameters<typeof actual.readFile>) => actual.readFile(...args));
        statAsyncMock.mockImplementation((...args: Parameters<typeof actual.stat>) => actual.stat(...args));
        realpathAsyncMock.mockImplementation((...args: Parameters<typeof actual.realpath>) => actual.realpath(...args));
        await Promise.all(cleanups.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it("T13: createClaudeSessionSkillCatalog scans skill directories and SKILL.md files concurrently", async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "happier-w83-claude-skills-")));
        cleanups.push(root);
        const home = join(root, "home");
        const cwd = join(root, "workspace");
        await mkdir(join(home, ".claude", "skills"), { recursive: true });
        await mkdir(join(cwd, ".claude", "skills"), { recursive: true });

        const skillNames: string[] = [];
        for (let i = 0; i < 8; i += 1) {
            const name = `skill-${i}`;
            skillNames.push(name);
            const dir = join(i < 4 ? join(home, ".claude", "skills") : join(cwd, ".claude", "skills"), name);
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: test ${name}\n---\nbody\n`);
        }

        const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        let inFlight = 0;
        let maxInFlight = 0;
        readFileAsyncMock.mockImplementation(async (...args: Parameters<typeof actual.readFile>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.startsWith(root) && pathStr.endsWith("SKILL.md");
            if (tracked) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
            }
            try {
                return await actual.readFile(...args);
            } finally {
                if (tracked) inFlight -= 1;
            }
        });

        const catalog = createClaudeSessionSkillCatalog();
        const binding = catalog.bind({
            sessionId: "sess-w83",
            cwd,
            launchEnvironment: { values: { HOME: home, USERPROFILE: home }, unset: [] },
        } as never);
        try {
            const initPayload = JSON.stringify({
                type: "control_response",
                response: {
                    request_id: "happier-preflight-catalogs",
                    subtype: "success",
                    response: {
                        commands: skillNames.map((name) => ({ name })),
                    },
                },
            });
            const res = await catalog.control.list(
                { kind: "skills" } as never,
                {
                    session: { id: "sess-w83" },
                    services: {
                        settings: { forScope: () => ({ snapshot: async () => ({ values: {} }) }) },
                        exec: {
                            readEnvironment: () => ({ HOME: home, USERPROFILE: home }),
                            systemTools: { resolve: async () => ({ executable: "/bin/claude" }) },
                            run: async () => ({
                                termination: { observed: { kind: "exit", exitCode: 0 } },
                                stdout: new TextEncoder().encode(`${initPayload}\n`),
                                stderr: new Uint8Array(),
                            }),
                        },
                    },
                } as never,
            );
            expect(res.status).toBe("ok");
            if (res.status === "ok" && res.kind === "skills") {
                expect(res.items).toHaveLength(8);
                expect(res.items.every((item) => typeof item.path === "string" && item.path.endsWith("SKILL.md"))).toBe(true);
            }
            expect(maxInFlight).toBeGreaterThanOrEqual(6);
        } finally {
            binding.dispose();
        }
    });

    it("T14: resolveClaudeNativePluginSkillRoots reads enabled plugin installs and declared skill roots concurrently", async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), "happier-w83-claude-plugin-roots-")));
        cleanups.push(root);
        const home = join(root, "home");
        const claudeDir = join(home, ".claude");
        const pluginsDir = join(claudeDir, "plugins");
        await mkdir(pluginsDir, { recursive: true });

        const pluginsRecord: Record<string, unknown[]> = {};
        const enabledPlugins: Record<string, boolean> = {};
        for (let i = 0; i < 6; i += 1) {
            const pluginId = `plug${i}@market`;
            enabledPlugins[pluginId] = true;
            const installPath = join(root, `install-${i}`);
            await mkdir(join(installPath, ".claude-plugin"), { recursive: true });
            await mkdir(join(installPath, "skills"), { recursive: true });
            await writeFile(join(installPath, ".claude-plugin", "plugin.json"), JSON.stringify({ skills: ["skills"] }));
            pluginsRecord[pluginId] = [{ scope: "user", installPath }];
        }
        await writeFile(join(pluginsDir, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: pluginsRecord }));
        await writeFile(join(claudeDir, "settings.json"), JSON.stringify({ enabledPlugins }));

        const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        let inFlight = 0;
        let maxInFlight = 0;
        readFileAsyncMock.mockImplementation(async (...args: Parameters<typeof actual.readFile>) => {
            const pathStr = String(args[0]);
            const tracked = pathStr.endsWith("plugin.json");
            if (tracked) {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await yieldAsync();
            }
            try {
                return await actual.readFile(...args);
            } finally {
                if (tracked) inFlight -= 1;
            }
        });

        const roots = await resolveClaudeNativePluginSkillRoots({ homeDirectory: home }, { HOME: home });
        expect(roots).toHaveLength(6);
        expect(roots.map((r) => r.pluginName)).toEqual(["plug0", "plug1", "plug2", "plug3", "plug4", "plug5"]);
        expect(maxInFlight).toBeGreaterThanOrEqual(6);
    });
});

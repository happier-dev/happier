import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
    buildPrismaCliEnv,
    classifyPrismaCliEntrypointSource,
    ensurePrismaCliReady,
    resolvePrismaCliRepairInstallInvocation,
    runPrismaCli,
} from "./prismaCli";

describe("classifyPrismaCliEntrypointSource", () => {
    it("detects recursive shell wrappers that exec the same prisma entrypoint", () => {
        const entryPath = "/repo/node_modules/prisma/build/index.js";
        const source = [
            "#!/bin/sh",
            `exec "/usr/local/bin/node" "${entryPath}" "$@"`,
            "",
        ].join("\n");

        expect(classifyPrismaCliEntrypointSource({ entryPath, source })).toBe("recursive_shell_wrapper");
    });

    it("treats node-backed prisma entrypoints as healthy", () => {
        const entryPath = "/repo/node_modules/prisma/build/index.js";
        const source = [
            "#!/usr/bin/env node",
            "console.log('prisma');",
            "",
        ].join("\n");

        expect(classifyPrismaCliEntrypointSource({ entryPath, source })).toBe("healthy");
    });
});

describe("ensurePrismaCliReady", () => {
    it("repairs a recursive prisma wrapper before returning the CLI entrypoint", async () => {
        const serverRoot = "/repo/apps/server";
        const entryPath = "/repo/node_modules/prisma/build/index.js";
        let currentSource = [
            "#!/bin/sh",
            `exec "/usr/local/bin/node" "${entryPath}" "$@"`,
            "",
        ].join("\n");

        const res = await ensurePrismaCliReady({
            serverRoot,
            entryPath,
            quiet: true,
            readText: async (path) => {
                expect(path).toBe(entryPath);
                return currentSource;
            },
            fileExists: async (path) => path === entryPath,
            installFn: async ({ repoRoot }) => {
                expect(repoRoot).toBe("/repo");
                currentSource = [
                    "#!/usr/bin/env node",
                    "console.log('healthy prisma cli');",
                    "",
                ].join("\n");
            },
        });

        expect(res.entryPath).toBe(entryPath);
        expect(res.repaired).toBe(true);
    });
});

describe("resolvePrismaCliRepairInstallInvocation", () => {
    it("wraps Windows pnpm repair installs through cmd.exe", () => {
        const invocation = resolvePrismaCliRepairInstallInvocation(
            {
                npm_execpath: "C:\\npm\\node_modules\\npm\\bin\\npm-cli.js",
                COMSPEC: "C:\\Windows\\System32\\cmd.exe",
            },
            {
                platform: "win32",
                processExecPath: "C:\\node\\node.exe",
                comspec: "C:\\Windows\\System32\\cmd.exe",
            },
        );

        expect(invocation.command).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(invocation.windowsVerbatimArguments).toBe(true);
        expect(invocation.args.join(" ")).toContain("pnpm.cmd");
        expect(invocation.args.join(" ")).toContain("install");
        expect(invocation.args.join(" ")).toContain("--prod=false");
        expect(invocation.args.join(" ")).not.toContain("--production=false");
        expect(invocation.args.join(" ")).not.toContain("npm-cli.js");
    });
});

describe("buildPrismaCliEnv", () => {
    it("prepends the server and repo node_modules bin directories", () => {
        const env = buildPrismaCliEnv({
            serverRoot: "/repo/apps/server",
            env: { PATH: "/usr/bin:/bin" },
        });

        expect(env.PATH?.split(":").slice(0, 4)).toEqual([
            "/repo/apps/server/node_modules/.bin",
            "/repo/node_modules/.bin",
            "/usr/bin",
            "/bin",
        ]);
    });
});

describe("runPrismaCli", () => {
    // Quiet callers (disposable dbcontract databases) still need Prisma's own refusal, never its connection data.
    it("rejects a quiet failure with Prisma's error and no URL credentials", async () => {
        const dir = await mkdtemp(join(tmpdir(), "prisma-cli-quiet-"));
        try {
            const entryPath = join(dir, "index.js");
            await writeFile(entryPath, [
                "#!/usr/bin/env node",
                "process.stdout.write('Applying migration 20261101000000_example\\n');",
                "process.stderr.write('Error: P3018\\nA migration failed to apply.\\nDatabase error: mysql://qa:s3cret-pw@127.0.0.1:3306/legacy refused DDL\\n');",
                "process.exit(1);",
                "",
            ].join("\n"));
            const failure = runPrismaCli({ serverRoot: dir, entryPath, args: ["migrate", "deploy"], quiet: true, env: { PATH: process.env.PATH } });
            await expect(failure).rejects.toThrow(/P3018[\s\S]*A migration failed to apply/u);
            await expect(failure).rejects.not.toThrow(/s3cret-pw/u);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

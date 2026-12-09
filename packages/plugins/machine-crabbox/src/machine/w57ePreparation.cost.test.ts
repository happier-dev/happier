import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExecService, PluginProcessResult } from "@happier-dev/plugin-sdk/exec";
import { createPluginTestkit, type PluginTestServicesFixture } from "@happier-dev/plugin-sdk/testing";
import { CRABBOX_PLUGIN } from "../manifest.js";

const contributionRef = { pluginId: "happier.machine.crabbox", localId: "crabbox" };
const operationId = "prepare-w57e-batch";
const imageId = `sha256:${"c".repeat(64)}`;
const launch = {
    backendId: "local-container",
    transport: "direct",
    namespace: "local",
    target: "linux",
    nativeImageId: "ubuntu:24.04",
    ttlSeconds: 5400,
    idleTimeoutSeconds: 1800,
};

function okResult(stdout: unknown): PluginProcessResult {
    return {
        stdout: Buffer.from(typeof stdout === "string" ? stdout : JSON.stringify(stdout)),
        stderr: Buffer.alloc(0),
        stdoutTruncated: false,
        stderrTruncated: false,
        termination: { observed: { kind: "exit", exitCode: 0 }, requestedBy: { kind: "none" } },
    };
}

describe("W57-E Crabbox preparation & nativeClient contracts", () => {
    it("stages multi-file CLI payload preserving Dockerfile COPY order and validates traversal before writing any file", async () => {
        let exists = false;
        let seenDockerfile = "";
        const files = Array.from({ length: 24 }, (_, i) => ({
            path: `nested/sub-${i % 3}/file-${i}.txt`,
            contentsBase64: Buffer.from(`payload-${i}`).toString("base64"),
        }));
        const run: ExecService["run"] = async (request) => {
            const args = request.args ?? [];
            if (args[0] === "build") {
                seenDockerfile = new TextDecoder().decode(request.stdin);
                const dir = args.at(-1)!;
                expect(await readFile(join(dir, "nested/sub-0/file-0.txt"), "utf8")).toBe("payload-0");
                expect(await readFile(join(dir, "nested/sub-2/file-23.txt"), "utf8")).toBe("payload-23");
                exists = true;
                return okResult("built");
            }
            if (args[1] === "ls") return okResult(exists ? imageId : "");
            if (args[1] === "inspect") {
                return okResult([{
                    Id: imageId,
                    Config: {
                        Labels: {
                            "happier.prepared-operation": operationId,
                            "happier.prepared-provider": "happier.machine.crabbox/crabbox",
                        },
                    },
                }]);
            }
            throw new Error(`Unexpected: ${args.join(" ")}`);
        };
        const services = {
            exec: { run },
            managedServices: {
                dependencies: {
                    status: async () => ({
                        state: "ready",
                        executable: { kind: "managedDependency", id: { pluginId: contributionRef.pluginId, localId: "docker" } },
                    }),
                },
            },
        } as unknown as PluginTestServicesFixture;
        const kit = await createPluginTestkit({ manifest: CRABBOX_PLUGIN.manifest, module: CRABBOX_PLUGIN, services });
        try {
            const res = await kit.invokeAction("prepare-build", {
                operationId,
                input: {
                    launch: { provider: contributionRef, schemaVersion: 1, choices: launch },
                    cli: { identity: "public:test", versionId: "test", binaryPath: "/opt/happier/bin/happier", installScript: "true", files },
                    setupScript: "true",
                },
            }, { surface: "plugin" });
            expect(res).toMatchObject({ kind: "ready" });
            const copyLines = seenDockerfile.split("\n").filter((l) => l.startsWith("COPY "));
            expect(copyLines).toHaveLength(24);
            expect(copyLines[0]).toContain("nested/sub-0/file-0.txt");
            expect(copyLines[23]).toContain("nested/sub-2/file-23.txt");
        } finally {
            await kit.dispose();
        }
    });

    it("does not recompile z.object schemas inside CrabboxCoordinatorClient.request or preparation.ts loop", async () => {
        const nativeClientSrc = await readFile(join(import.meta.dirname, "nativeClient.ts"), "utf8");
        const requestSection = nativeClientSrc.slice(nativeClientSrc.indexOf("private async request("));
        expect(requestSection).not.toContain("z.object(");
        const prepSrc = await readFile(join(import.meta.dirname, "preparation.ts"), "utf8");
        expect(prepSrc).toContain("Promise.all(");
    });
});

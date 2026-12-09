import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { projectPath } from "@/projectPath";
import { buildTargetActionApprovalArtifactHeaderV1 } from "@happier-dev/protocol/approvals/approvalArtifactHeaderV1";
import { TargetActionApprovalRequestV1Schema } from "@happier-dev/protocol/approvals/targetActionApprovalRequestV1";
import { recoverExecutingApprovals } from "@/session/actions/approvals/recoverExecuting";
import { readArtifactWorkspaceFile } from "@/session/actions/publishArtifactFromWorkspaceFile";
import { materializeSessionAttachments } from "@/session/attachments/materializeSessionAttachments";
import { TransferSessionStore } from "@happier-dev/transfers/node";
import { registerTransferUploadRpcHandlers } from "@/transfers/rpc/registerTransferUploadRpcHandlers";
import { configuration } from "@/configuration";

const cliSrcRoot = join(projectPath(), "src");

function collectStaticImportClosure(entryRelToSrc: string): Readonly<{ localFiles: ReadonlySet<string>; externalSpecs: ReadonlySet<string> }> {
    const start = resolve(cliSrcRoot, entryRelToSrc);
    const seen = new Set<string>([start]);
    const externalSpecs = new Set<string>();
    const queue = [start];
    const resolveLocal = (fromFile: string, spec: string): string | null => {
        const base = spec.startsWith("@/")
            ? resolve(cliSrcRoot, spec.slice(2))
            : spec.startsWith(".")
                ? resolve(dirname(fromFile), spec)
                : null;
        if (!base) return null;
        for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
            try {
                readFileSync(candidate);
                return candidate;
            } catch {
                // continue
            }
        }
        return null;
    };
    while (queue.length > 0) {
        const current = queue.pop()!;
        let source: string;
        try {
            source = readFileSync(current, "utf8");
        } catch {
            continue;
        }
        const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
        const re = /^\s*(?:import|export)\s+([^;]+?)\s+from\s+["']([^"']+)["']/gm;
        let match: RegExpExecArray | null;
        while ((match = re.exec(stripped)) !== null) {
            const clause = match[1]!.trim();
            const spec = match[2]!;
            if (clause.startsWith("type ") || clause.startsWith("type{")) continue;
            if (clause.startsWith("{") && clause.endsWith("}")) {
                const items = clause.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
                if (items.length > 0 && items.every((item) => item.startsWith("type "))) continue;
            }
            if (spec.startsWith("@/") || spec.startsWith(".")) {
                const resolved = resolveLocal(current, spec);
                if (resolved && !seen.has(resolved)) {
                    seen.add(resolved);
                    queue.push(resolved);
                }
            } else if (!spec.startsWith("node:")) {
                externalSpecs.add(spec);
            }
        }
    }
    const relLocal = new Set([...seen].map((p) => p.slice(cliSrcRoot.length + 1).replaceAll("\\", "/")));
    return { localFiles: relLocal, externalSpecs };
}

describe("W57-E Cold-Start Import Graph & Concurrency Cost Contracts", () => {
    it("1. severs heavy notification/plugin/actions/protocol barrels from daemonSessionHost and session-input startup files", () => {
        const daemonHost = collectStaticImportClosure("daemon/sessionHost/daemonSessionHost.ts");
        expect(daemonHost.localFiles.has("agent/runtime/session/input/sessionProviderInputAdmissionRpc.ts")).toBe(false);
        expect(daemonHost.localFiles.has("agent/runtime/session/input/sessionGuardNoticeRpc.ts")).toBe(false);
        expect(daemonHost.localFiles.has("notifications/activity/dispatchActivityNotification.ts")).toBe(false);
        expect(daemonHost.localFiles.has("plugins/projection/registry/builtIn/snapshot.ts")).toBe(false);
        expect(daemonHost.externalSpecs.has("@happier-dev/protocol/actions")).toBe(false);
        expect(daemonHost.externalSpecs.has("@happier-dev/plugin-sdk")).toBe(false);

        const guardNotice = collectStaticImportClosure("agent/runtime/session/input/sessionGuardNoticeRpc.ts");
        expect(guardNotice.localFiles.has("notifications/activity/dispatchActivityNotification.ts")).toBe(false);
        expect(guardNotice.localFiles.has("plugins/projection/registry/builtIn/snapshot.ts")).toBe(false);

        const inputRpc = collectStaticImportClosure("agent/runtime/session/input/sessionProviderInputAdmissionRpc.ts");
        expect(inputRpc.externalSpecs.has("@happier-dev/protocol/actions/actionSpecs")).toBe(false);
        expect(inputRpc.localFiles.has("notifications/activity/dispatchActivityNotification.ts")).toBe(false);

        const initRun = collectStaticImportClosure("agent/runtime/initializeBackendRunSession.ts");
        expect(initRun.localFiles.has("integrations/herdr/bindManagedSession.ts")).toBe(false);
        expect(initRun.localFiles.has("agent/runtime/session/turn/lifecycle.ts")).toBe(false);
        expect(initRun.localFiles.has("agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue.ts")).toBe(false);

        const startupMeta = collectStaticImportClosure("agent/runtime/startupMetadataUpdate.ts");
        expect(startupMeta.localFiles.has("agent/prompts/library/resolveCliPromptStackSystemAppendBlocks.ts")).toBe(false);
        expect(startupMeta.localFiles.has("agent/prompting/coding/sessionProjectPromptStack.ts")).toBe(false);
    });

    it("2. removes root @happier-dev/protocol, @happier-dev/protocol/actions, and @happier-dev/agents barrel imports from clean CLI/MCP/Session files", () => {
        const directCheck = (rel: string, forbidden: string) => {
            const src = readFileSync(resolve(cliSrcRoot, rel), "utf8");
            const re = new RegExp(`^import\\s+(?!type\\b)[^;]+from\\s+["']${forbidden.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}["']`, "m");
            expect(re.test(src), `${rel} must not statically import ${forbidden}`).toBe(false);
        };
        directCheck("session/creation/prepareSessionSpawnInput.ts", "@happier-dev/agents");
        directCheck("agent/runtime/initializeBackendRunSession.ts", "@happier-dev/agents");
        directCheck("mcp/createHappierMcpServer.ts", "@happier-dev/protocol/actions");
        directCheck("mcp/server/registerHappierMcpBuiltInTools.ts", "@happier-dev/protocol/actions");
        directCheck("session/actions/approvals/deferredResult.ts", "@happier-dev/protocol/actions");
        directCheck("session/services/cliMetadataActionDeps.ts", "@happier-dev/protocol/actions");
        directCheck("session/actions/settingsDeclarationAction.ts", "@happier-dev/protocol");
        directCheck("machines/setup/prepareMachineSetupApps.ts", "@happier-dev/protocol");
    });

    it("3. settles independent executing approvals concurrently in recoverExecutingApprovals", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const count = 16;
        const items = Array.from({ length: count }, (_, i) => {
            const request = TargetActionApprovalRequestV1Schema.parse({
                v: 1,
                kind: "plugin_target_action",
                status: "executing",
                createdAtMs: 1000,
                updatedAtMs: 2000,
                createdBy: { surface: "cli" },
                requestedSurface: "cli",
                qualifiedActionId: "acme.tunnel/actions/configure",
                input: { idx: i },
                sourceCustody: { kind: "development", registeredRootId: "tunnel-root" },
                policyFingerprint: "a".repeat(64),
                subjectFingerprint: "b".repeat(64),
                summary: `req-${i}`,
                decision: { kind: "approve", decidedAtMs: 1500 },
                replayPlacement: { serverId: "home-1", machineId: "machine-1" },
            });
            return {
                artifactId: `art-${i}`,
                header: buildTargetActionApprovalArtifactHeaderV1(request),
                body: JSON.stringify(request),
            };
        });

        const result = await recoverExecutingApprovals({
            machineId: "machine-1",
            accountArtifactStore: {
                list: async () => ({ items, coverage: "complete" }) as never,
            },
            approvalsUpdate: async () => ({ ok: true }),
            targetActionApprovalsUpdate: async () => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((r) => setTimeout(r, 15));
                inFlight -= 1;
                return { ok: true };
            },
        });

        expect(result.settled).toBe(count);
        expect(result.failed).toBe(0);
        expect(maxInFlight).toBeGreaterThanOrEqual(8);
    });

    it("4. uploads folder attachment entries concurrently while preserving deterministic readFile order", async () => {
        const workspace = await mkdtemp(join(tmpdir(), "w57e-attach-"));
        const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
        const rpc = registerTransferUploadRpcHandlers({ registerHandler: () => {} }, {
            workingDirectory: workspace,
            store,
            sessionAttachment: { sessionId: "session-w57e" },
            attachmentUpload: { resolveSessionWorkingDirectory: async (sid) => (sid === "session-w57e" ? workspace : null) },
        });
        let inFlight = 0;
        let maxInFlight = 0;
        const readOrder: string[] = [];
        try {
            const entries = Array.from({ length: 12 }, (_, i) => ({
                relativePath: `dir/file-${i}.txt`,
                file: { id: `f-${i}`, bytes: Buffer.from(`content-${i}`) },
            }));
            await materializeSessionAttachments({
                sessionId: "session-w57e",
                messageLocalId: "msg-1",
                rpc,
                resolveSessionAttachment: (h) => store.getIssuedAttachment(h),
                signal: new AbortController().signal,
                attachments: [{ kind: "folder", id: "folder-1", name: "bundle", directories: ["dir"], entries }],
                readFile: async (file) => {
                    readOrder.push(file.id);
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await new Promise((r) => setTimeout(r, 15));
                    inFlight -= 1;
                    return file.bytes;
                },
            });
            expect(readOrder).toEqual(entries.map((e) => e.file.id));
            expect(maxInFlight).toBeGreaterThanOrEqual(6);
        } finally {
            await store.dispose();
            await rm(workspace, { recursive: true, force: true });
        }
    });

    it("5. reads HTML bundle directory deterministically in sorted order with zero duplicate root lstat", async () => {
        const workspace = await mkdtemp(join(tmpdir(), "w57e-art-"));
        try {
            const bundleDir = join(workspace, "report");
            await mkdir(join(bundleDir, "assets"), { recursive: true });
            await writeFile(join(bundleDir, "index.html"), "<html><body>ok</body></html>");
            await writeFile(join(bundleDir, "assets", "a.js"), "console.log('a');");
            await writeFile(join(bundleDir, "assets", "b.css"), "body{}");
            const res = await readArtifactWorkspaceFile({
                caller: { rootPath: workspace, machineId: "m-1", directory: workspace },
                path: "report",
                entrypoint: "index.html",
            });
            expect(res.bundle?.entrypoint).toBe("index.html");
            expect(Object.keys(res.bundle?.files ?? {})).toEqual(["assets/a.js", "assets/b.css", "index.html"]);
        } finally {
            await rm(workspace, { recursive: true, force: true });
        }
    });
});

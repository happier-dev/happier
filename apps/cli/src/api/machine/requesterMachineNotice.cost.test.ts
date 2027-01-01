import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requesterMachineNoticeEnglish, requesterMachineNoticeKey } from "@happier-dev/protocol/machines/managed/requesterMachineNotice";

import { reportRequesterMachineUse } from "./requesterMachineNotice";

function encodePlainKv(value: unknown): string {
    return Buffer.from(JSON.stringify({ t: "plain", v: value }), "utf8").toString("base64");
}

describe("reportRequesterMachineUse HTTP & 409 storm cost contract", () => {
    let server: http.Server;
    let baseUrl = "";
    let currentnessGets = 0;
    let kvPosts = 0;
    let kvConflicts = 0;
    let failNextKvPosts = 0;
    let postDelayMs = 0;
    const kvStore = new Map<string, { value: string; version: number }>();

    beforeAll(async () => {
        server = http.createServer(async (req, res) => {
            const authHeader = req.headers.authorization ?? "";
            const url = new URL(req.url ?? "/", "http://127.0.0.1");
            if (req.method === "GET" && url.pathname === "/v1/account/encryption/currentness") {
                currentnessGets += 1;
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({
                    mode: "plain",
                    version: 1,
                    settingsVersion: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                }));
                return;
            }
            if (req.method === "POST" && url.pathname === "/v1/kv") {
                kvPosts += 1;
                const chunks: Buffer[] = [];
                for await (const chunk of req) chunks.push(Buffer.from(chunk));
                if (postDelayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, postDelayMs));
                }
                if (failNextKvPosts > 0) {
                    failNextKvPosts -= 1;
                    res.writeHead(500, { "content-type": "application/json" });
                    res.end(JSON.stringify({ error: "transient_error" }));
                    return;
                }
                const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                    mutations: Array<{ key: string; value: string; version: number }>;
                };
                const mutation = body.mutations[0]!;
                const scopedKey = `${authHeader}::${mutation.key}`;
                const existing = kvStore.get(scopedKey);
                const currentVersion = existing?.version ?? -1;
                if (mutation.version !== currentVersion) {
                    kvConflicts += 1;
                    res.writeHead(409, { "content-type": "application/json" });
                    res.end(JSON.stringify({
                        success: false,
                        errors: [{
                            key: mutation.key,
                            error: "version-mismatch",
                            version: currentVersion,
                            value: existing?.value ?? null,
                        }],
                    }));
                    return;
                }
                const nextVersion = currentVersion + 1;
                kvStore.set(scopedKey, { value: mutation.value, version: nextVersion });
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({
                    success: true,
                    results: [{ key: mutation.key, version: nextVersion }],
                }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
        currentnessGets = 0;
        kvPosts = 0;
        kvConflicts = 0;
        failNextKvPosts = 0;
        postDelayMs = 0;
        kvStore.clear();
        vi.restoreAllMocks();
    });

    it("stops issuing fresh currentness reads and HTTP 409 storms across 25 repeated agent RPCs to a foreign machine", async () => {
        const token = "acct-agent-storm-token";
        const machineId = "foreign-machine-storm-1";
        // Pre-populate already-claimed notice on server (the steady-state 99.9% case).
        kvStore.set(`Bearer ${token}::${requesterMachineNoticeKey(machineId)}`, {
            value: encodePlainKv(true),
            version: 0,
        });

        // First call observes the existing row once.
        reportRequesterMachineUse({
            credentials: { token, encryption: null },
            serverBaseUrl: baseUrl,
            machineId,
            surface: "agent",
        });
        await vi.waitFor(() => expect(kvPosts).toBe(1));
        await new Promise((resolve) => setTimeout(resolve, 25));

        // Next 24 repeated RPCs must issue ZERO fresh currentness reads and ZERO 409 conflicts.
        for (let i = 0; i < 24; i += 1) {
            reportRequesterMachineUse({
                credentials: { token, encryption: null },
                serverBaseUrl: baseUrl,
                machineId,
                surface: "agent",
            });
        }
        await new Promise((resolve) => setTimeout(resolve, 50));

        expect(kvPosts).toBe(1);
        expect(kvConflicts).toBe(1);
        expect(currentnessGets).toBe(1);
    });

    it("coalesces a concurrent burst of 10 agent calls into a single KV write with 0 duplicate conflicts", async () => {
        const token = "acct-burst-token";
        const machineId = "foreign-machine-burst-1";
        postDelayMs = 20;

        for (let i = 0; i < 10; i += 1) {
            reportRequesterMachineUse({
                credentials: { token, encryption: null },
                serverBaseUrl: baseUrl,
                machineId,
                surface: "agent",
            });
        }

        await vi.waitFor(() => expect(kvPosts).toBe(1));
        await new Promise((resolve) => setTimeout(resolve, 60));

        expect(kvPosts).toBe(1);
        expect(kvConflicts).toBe(0);
        expect(currentnessGets).toBe(1);
    });

    it("preserves agent->cli notice claim once, suppresses repeats, isolates accounts, and retries after transient errors", async () => {
        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const tokenA = "acct-progress-a";
        const tokenB = "acct-progress-b";
        const machineId = "foreign-machine-progress-1";

        // Transient 500 failure must NOT poison settled state.
        failNextKvPosts = 1;
        reportRequesterMachineUse({
            credentials: { token: tokenA, encryption: null },
            serverBaseUrl: baseUrl,
            machineId,
            surface: "agent",
        });
        await vi.waitFor(() => expect(kvPosts).toBe(1));
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(kvStore.size).toBe(0);

        // Retry succeeds and writes pending {}.
        reportRequesterMachineUse({
            credentials: { token: tokenA, encryption: null },
            serverBaseUrl: baseUrl,
            machineId,
            surface: "agent",
        });
        await vi.waitFor(() => expect(kvStore.size).toBe(1));
        expect(kvPosts).toBe(2);
        expect(stderrSpy).not.toHaveBeenCalled();

        // Repeated agent call is suppressed.
        reportRequesterMachineUse({
            credentials: { token: tokenA, encryption: null },
            serverBaseUrl: baseUrl,
            machineId,
            surface: "agent",
        });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(kvPosts).toBe(2);

        // CLI surface on the SAME account MUST still claim pending {} -> true and print once!
        reportRequesterMachineUse({
            credentials: { token: tokenA, encryption: null },
            serverBaseUrl: baseUrl,
            machineId,
            readMachineName: async () => "build-box",
            owner: "Alice",
            surface: "cli",
        });
        await vi.waitFor(() => expect(stderrSpy).toHaveBeenCalledTimes(1));
        expect(String(stderrSpy.mock.calls[0]?.[0] ?? "")).toContain("Alice");

        const postsAfterClaim = kvPosts;
        // Further CLI and agent calls on Account A issue 0 HTTP requests and 0 prints.
        for (let i = 0; i < 5; i += 1) {
            reportRequesterMachineUse({
                credentials: { token: tokenA, encryption: null },
                serverBaseUrl: baseUrl,
                machineId,
                surface: i % 2 === 0 ? "cli" : "agent",
            });
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(kvPosts).toBe(postsAfterClaim);
        expect(stderrSpy).toHaveBeenCalledTimes(1);

        // Account B on the SAME server + machine is isolated and still claims + prints once.
        reportRequesterMachineUse({
            credentials: { token: tokenB, encryption: null },
            serverBaseUrl: baseUrl,
            machineId,
            readMachineName: async () => "build-box",
            owner: "Alice",
            surface: "cli",
        });
        await vi.waitFor(() => expect(stderrSpy).toHaveBeenCalledTimes(2));
        expect(kvPosts).toBe(postsAfterClaim + 1);
    });

    // The first line says no sign-in goes there. A later use that brings one is news, from an Agent too.
    it("tells about the sign-in although a start without one was told before", async () => {
        const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const machineId = "foreign-machine-scoped-first";
        const token = "acct-scoped-first";
        const use = (surface: "cli" | "agent", startsScoped: boolean) => reportRequesterMachineUse({
            credentials: { token, encryption: null }, serverBaseUrl: baseUrl, machineId, readMachineName: async () => "build-box", owner: "Alice", surface, startsScoped });
        const lines = () => stderrSpy.mock.calls.map(([line]) => String(line));
        const row = () => kvStore.get(`Bearer ${token}::${requesterMachineNoticeKey(machineId)}`);
        use("cli", true);
        await vi.waitFor(() => expect(lines()).toEqual([expect.stringContaining(requesterMachineNoticeEnglish.scopedStart)]));
        expect(row()?.value).toBe(encodePlainKv("without_sign_in"));
        use("cli", true);
        use("agent", false);
        await vi.waitFor(() => expect(kvConflicts).toBe(1));
        expect(row()?.value).toBe(encodePlainKv("without_sign_in"));
        use("cli", false);
        await vi.waitFor(() => expect(lines()).toHaveLength(2));
        expect(lines()[1]).toContain(requesterMachineNoticeEnglish.toldOnce);
        await vi.waitFor(() => expect(row()?.value).toBe(encodePlainKv(true)));
        use("cli", true);
        use("cli", false);
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(lines()).toHaveLength(2);
    });
});

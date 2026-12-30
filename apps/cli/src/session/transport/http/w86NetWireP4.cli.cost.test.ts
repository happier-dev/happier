import { afterEach, describe, expect, it, vi } from "vitest";
import { readIndexTranscriptPage } from "@/daemon/memory/transcript/readIndexTranscriptPage";
import axios from "@/api/client/credentialAxios";
import { fetchAccountProfile, resetAccountProfileHttpCacheForTests } from "@/api/accountProfile";
import { readMachineOperationProtocolCapabilitiesV1 } from "@/api/machine/machineOperationProtocolCapabilities";
import {
    fetchEncryptedTranscriptMessagesPage,
    resetEncryptedTranscriptMessagesHttpCacheForTests,
} from "@/session/replay/fetchEncryptedTranscriptMessages";
import { resolveSessionCommandResumeDelegation } from "@/cli/sessionCommandResumeDelegation";
import { resolveAutomationTemplateRetainedSession } from "@/daemon/automation/automationRetainedSession";
import {
    fetchSessionStatusById,
    resetSessionStatusHttpCacheForTests,
} from "@/session/transport/http/sessionStatusHttp";

describe("W86 Net Wire Right-Sizing P4 (CLI cost contracts)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        resetAccountProfileHttpCacheForTests();
        resetEncryptedTranscriptMessagesHttpCacheForTests();
        resetSessionStatusHttpCacheForTests();
    });

    it("fetchSessionStatusById requests ?projection=status, caches ETag/304 (0 B repeat), and falls back cleanly on 400", async () => {
        const calls: Array<{ url: string; headers?: Record<string, unknown> }> = [];
        const getSpy = vi.spyOn(axios, "get").mockImplementation(async (url: string, config?: any) => {
            calls.push({ url, headers: config?.headers });
            if (calls.length === 1) {
                return {
                    status: 200,
                    headers: { etag: "\"status-etag-1\"" },
                    data: {
                        session: {
                            id: "sess_1",
                            seq: 12,
                            createdAt: 1000,
                            updatedAt: 2000,
                            active: true,
                            activeAt: 2000,
                            archivedAt: null,
                            thinking: false,
                            thinkingAt: 0,
                            encryptionMode: "plain",
                            dataEncryptionKey: null,
                            metadataVersion: 2,
                            agentStateVersion: 1,
                            latestTurnId: null,
                            latestTurnStatus: null,
                            pendingCount: 0,
                            pendingBlockedCount: 0,
                            pendingVersion: 0,
                        },
                    },
                } as any;
            }
            if (config?.headers?.["If-None-Match"] === "\"status-etag-1\"") {
                return { status: 304, headers: { etag: "\"status-etag-1\"" }, data: "" } as any;
            }
            return { status: 500, headers: {}, data: null } as any;
        });

        const first = await fetchSessionStatusById({ token: "tok-status-1", sessionId: "sess_1" });
        const second = await fetchSessionStatusById({ token: "tok-status-1", sessionId: "sess_1" });
        expect(first?.id).toBe("sess_1");
        expect(first?.active).toBe(true);
        expect(second?.id).toBe("sess_1");
        expect(calls[0]!.url).toContain("/v2/sessions/sess_1?projection=status");
        expect(calls[1]!.headers?.["If-None-Match"]).toBe("\"status-etag-1\"");
        expect(getSpy).toHaveBeenCalledTimes(2);
    });

    it("readMachineOperationProtocolCapabilitiesV1 uses POST /v1/machines/read-batch with action-bootstrap omitBodies projection", async () => {
        const postSpy = vi.spyOn(axios, "post").mockResolvedValue({
            status: 200,
            headers: {},
            data: {
                results: [
                    {
                        machineId: "mach_1",
                        status: "found",
                        machine: {
                            id: "mach_1",
                            revokedAt: null,
                            replacedByMachineId: null,
                            metadata: null,
                            daemonState: null,
                            operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
                            operationProtocolCapabilitiesRevision: 4,
                        },
                    },
                ],
            },
        } as any);
        const getSpy = vi.spyOn(axios, "get");

        const result = await readMachineOperationProtocolCapabilitiesV1({
            credentials: { token: "tok-mach-1" },
            machineId: "mach_1",
        });

        expect(result?.revision).toBe(4);
        expect(postSpy).toHaveBeenCalledTimes(1);
        expect(String(postSpy.mock.calls[0]![0])).toContain("/v1/machines/read-batch");
        expect((postSpy.mock.calls[0]![2] as any)?.headers?.Accept).toContain("action-bootstrap");
        expect(getSpy).not.toHaveBeenCalled();
    });

    it("fetchAccountProfile supports connected-accounts projection, ETag/304 reuse, and in-flight coalescing", async () => {
        const calls: Array<{ headers?: Record<string, unknown> }> = [];
        const getSpy = vi.spyOn(axios, "get").mockImplementation(async (_url: string, config?: any) => {
            calls.push({ headers: config?.headers });
            if (calls.length === 1) {
                await new Promise((r) => setTimeout(r, 15));
                return {
                    status: 200,
                    headers: { etag: "\"prof-etag-1\"" },
                    data: {
                        id: "acc_1",
                        timestamp: 123456,
                        connectedAccountsV4: [],
                        connectedAccountGroupsV4: [],
                    },
                } as any;
            }
            if (config?.headers?.["If-None-Match"] === "\"prof-etag-1\"") {
                return { status: 304, headers: { etag: "\"prof-etag-1\"" }, data: "" } as any;
            }
            throw new Error("expected 304");
        });

        // 4 concurrent calls coalesce to 1 HTTP request
        const [a, b, c, d] = await Promise.all([
            fetchAccountProfile({ token: "tok-prof-1", projection: "connected-accounts" }),
            fetchAccountProfile({ token: "tok-prof-1", projection: "connected-accounts" }),
            fetchAccountProfile({ token: "tok-prof-1", projection: "connected-accounts" }),
            fetchAccountProfile({ token: "tok-prof-1", projection: "connected-accounts" }),
        ]);
        expect(a.id).toBe("acc_1");
        expect(b.id).toBe("acc_1");
        expect(c.id).toBe("acc_1");
        expect(d.id).toBe("acc_1");
        expect(getSpy).toHaveBeenCalledTimes(1);
        expect(calls[0]!.headers?.Accept).toBe("application/json;happier-account-profile-projection=connected-accounts-v1");

        // Next call sends If-None-Match and consumes 304 (0 B body)
        const cached = await fetchAccountProfile({ token: "tok-prof-1", projection: "connected-accounts" });
        expect(cached.id).toBe("acc_1");
        expect(getSpy).toHaveBeenCalledTimes(2);
        expect(calls[1]!.headers?.["If-None-Match"]).toBe("\"prof-etag-1\"");
    });

    it("releases forward transcript pages and reuses the latest page on 304", async () => {
        const getSpy = vi.spyOn(axios, "get").mockImplementation(async (url: string, config?: { headers?: Record<string, unknown> }) => {
            const cursor = new URL(url).searchParams.get("afterSeq");
            const seq = cursor === null ? 5 : Number(cursor) + 1;
            const etag = `"message-${seq}"`;
            if (config?.headers?.["If-None-Match"] === etag) {
                return { status: 304, headers: { etag }, data: "" };
            }
            return {
                status: 200,
                headers: { etag },
                data: {
                    messages: [
                        { id: `m${seq}`, seq, localId: null, createdAt: 1000, updatedAt: 1000, content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" } } } },
                    ],
                    hasMore: false,
                    nextBeforeSeq: null,
                    nextAfterSeq: null,
                },
            };
        });

        const request = { token: "tok-msg", sessionId: "sess_messages", limit: 1 };
        for (let afterSeq = 0; afterSeq < 4; afterSeq += 1) {
            const page = await readIndexTranscriptPage({ ...request, afterSeq, roles: ["user"], crypto: { mode: "plain", ctx: null } });
            expect(page.rows.map(row => row.seq)).toEqual([afterSeq + 1]);
        }
        const first = await fetchEncryptedTranscriptMessagesPage(request);
        const second = await fetchEncryptedTranscriptMessagesPage(request);
        expect(first.messages.map(row => row.seq)).toEqual([5]);
        expect(second).toEqual(first);
        expect(getSpy.mock.calls.at(-1)?.[1]?.headers?.["If-None-Match"]).toBe('"message-5"');
        expect(resetEncryptedTranscriptMessagesHttpCacheForTests()).toBe(1);
    });

    it("resolveSessionCommandResumeDelegation and resolveAutomationTemplateRetainedSession use ?projection=status instead of full session GET", async () => {
        const urls: string[] = [];
        vi.spyOn(axios, "get").mockImplementation(async (url: string) => {
            urls.push(url);
            return {
                status: 200,
                headers: {},
                data: {
                    session: {
                        id: "sess_slim_1",
                        seq: 1,
                        createdAt: 1000,
                        updatedAt: 1000,
                        active: false,
                        activeAt: 1000,
                        archivedAt: null,
                        thinking: false,
                        thinkingAt: 0,
                        encryptionMode: "plain",
                        dataEncryptionKey: null,
                        metadataVersion: 1,
                        agentStateVersion: 1,
                        latestTurnId: null,
                        latestTurnStatus: null,
                        pendingCount: 0,
                        pendingBlockedCount: 0,
                        pendingVersion: 0,
                    },
                },
            } as any;
        });

        const delegation = await resolveSessionCommandResumeDelegation({
            args: ["--resume", "sess_slim_1"],
            explicitProviderSubcommand: false,
            resumeFlags: ["--resume"],
            readCredentialsFn: async () => ({ token: "tok-slim-1", encryption: null } as any),
        });
        expect(delegation).toEqual({ kind: "delegate", sessionId: "sess_slim_1" });

        const retained = await resolveAutomationTemplateRetainedSession({
            credentials: { token: "tok-slim-2", encryption: null } as any,
            sessionId: "sess_slim_1",
        });
        expect(retained).toEqual({ sessionId: "sess_slim_1", encryptionMode: "plain" });
        expect(urls.every((u) => u.includes("/v2/sessions/sess_slim_1?projection=status"))).toBe(true);
        expect(urls).toHaveLength(2);
    });
});

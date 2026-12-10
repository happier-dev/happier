import { afterEach, describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import { installAxiosFastifyAdapter } from "@/testkit/http/axiosAdapter";
import { fetchAccountMachineReplacements } from "./machine/fetchAccountMachineReplacements";
import { createLoopbackReadinessProbe } from "./connection/createLoopbackReadinessProbe";
import {
    fetchServerFeaturesSnapshot,
    refreshServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from "@/features/serverFeaturesClient";
import { resetAccountSettingsV2EtagCacheForTests, updateAccountSettingsV2WithRetry } from "@/settings/accountSettings/updateAccountSettingsV2WithRetry";
import { resolveServerHttpBaseUrl } from "@/api/client/serverHttpBaseUrl";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("W79 Network Wire & Semantic Over-Fetch (CLI)", () => {
    afterEach(() => {
        resetServerFeaturesClientForTests();
        resetAccountSettingsV2EtagCacheForTests();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("F4: fetchAccountMachineReplacements requests host-facts projection to avoid downloading encrypted metadata/daemonState/keys", async () => {
        const origin = "https://w79-replacements.example.test";
        const app = fastify();
        let observedAccept: string | undefined;
        let fullBytes = 0;
        let sentBytes = 0;
        const fullRows = Array.from({ length: 10 }, (_, idx) => ({
            id: idx === 0 ? "old-m" : `m-${idx}`,
            replacedByMachineId: idx === 0 ? "m-1" : null,
            revokedAt: idx === 0 ? 1 : null,
            metadata: "M".repeat(4000),
            daemonState: "D".repeat(2000),
            dataEncryptionKey: "K".repeat(256),
            operationProtocolCapabilities: { v: 1, large: "C".repeat(1000) },
        }));
        const hostFactRows = fullRows.map(({ id, replacedByMachineId, revokedAt }) => ({
            id, replacedByMachineId, revokedAt, kind: "persistent", active: true, activeAt: 1, presenceProtocolVersion: 1,
        }));
        fullBytes = Buffer.byteLength(JSON.stringify(fullRows), "utf8");

        app.get("/v1/machines", async (request) => {
            observedAccept = request.headers.accept;
            const body = observedAccept === "application/json;happier-machine-projection=host-facts" ? hostFactRows : fullRows;
            sentBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
            return body;
        });

        const restore = installAxiosFastifyAdapter({ app, origin });
        try {
            const records = await fetchAccountMachineReplacements({
                credentials: { token: "tok" },
                serverUrl: origin,
            });
            console.log(`[W79-METRIC] F4 machineReplacements(10 machines): full=${fullBytes}B sent=${sentBytes}B accept=${observedAccept}`);
            expect(observedAccept).toBe("application/json;happier-machine-projection=host-facts");
            expect(sentBytes).toBeLessThan(fullBytes * 0.05);
            expect(records?.[0]).toEqual({ id: "old-m", replacedByMachineId: "m-1" });
        } finally {
            restore();
            await app.close();
        }
    });

    it("F5: createLoopbackReadinessProbe requests host-facts projection for restricted machine probes", async () => {
        const origin = "http://127.0.0.1:48129";
        const homeId = "srv_w79_probe";
        const machineId = "mach_restricted_w79";
        const payload = {
            sub: "account",
            sid: "sign-in",
            restrictedMachine: { v: 1, homeId, machineId, installationId: "inst-1" },
            provenance: { v: 1, kind: "restricted_machine", authority: "account_automation" },
        };
        const token = `hdr.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
        const app = fastify();
        let observedAccept: string | undefined;
        let sentBytes = 0;
        const fullMachine = {
            machine: {
                id: machineId,
                metadata: "M".repeat(5000),
                daemonState: "D".repeat(3000),
                dataEncryptionKey: "K".repeat(256),
            },
        };
        const fullBytes = Buffer.byteLength(JSON.stringify(fullMachine), "utf8");
        const hostFactsMachine = { machine: { id: machineId, kind: "persistent", active: true, activeAt: 1, presenceProtocolVersion: 1 } };

        app.get(`/v1/machines/${machineId}`, async (request) => {
            observedAccept = request.headers.accept;
            const body = observedAccept === "application/json;happier-machine-projection=host-facts" ? hostFactsMachine : fullMachine;
            sentBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
            return body;
        });

        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
            features: {},
            capabilities: { serverIdentity: { serverIdentityId: homeId } },
        }), { status: 200, headers: { "content-type": "application/json" } })));

        const restore = installAxiosFastifyAdapter({ app, origin });
        try {
            const probe = createLoopbackReadinessProbe({ serverUrl: origin, token, expectedServerIdentityId: homeId });
            await expect(probe()).resolves.toEqual({ status: "ready" });
            console.log(`[W79-METRIC] F5 restrictedReadinessProbe: full=${fullBytes}B sent=${sentBytes}B accept=${observedAccept}`);
            expect(observedAccept).toBe("application/json;happier-machine-projection=host-facts");
            expect(sentBytes).toBeLessThan(fullBytes * 0.05);
        } finally {
            restore();
            await app.close();
        }
    });

    it("F9: CLI serverFeaturesClient sends If-None-Match and reuses validated snapshot on 304 (0 body bytes)", async () => {
        const origin = "https://w79-features.example.test";
        const body = JSON.stringify({
            features: { voice: { enabled: true } },
            capabilities: { serverIdentity: { serverIdentityId: "srv_w79_feat" } },
        });
        const etag = "\"w79-features-etag-v1\"";
        const seenIfNoneMatch: Array<string | null> = [];
        let responseBytesTotal = 0;

        vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
            const inm = new Headers(init?.headers).get("if-none-match");
            seenIfNoneMatch.push(inm);
            if (inm === etag) {
                return new Response(null, { status: 304, headers: { etag } });
            }
            responseBytesTotal += Buffer.byteLength(body, "utf8");
            return new Response(body, { status: 200, headers: { "content-type": "application/json", etag } });
        }));

        const first = await fetchServerFeaturesSnapshot({ serverUrl: origin });
        expect(first.status).toBe("ready");
        const bytesAfterFirst = responseBytesTotal;

        const refreshed = await refreshServerFeaturesSnapshot({ serverUrl: origin });
        console.log(`[W79-METRIC] F9 CLI features refresh: first=${bytesAfterFirst}B second=${responseBytesTotal - bytesAfterFirst}B inm=${JSON.stringify(seenIfNoneMatch)}`);
        expect(refreshed.status).toBe("ready");
        expect(seenIfNoneMatch).toEqual([null, etag]);
        expect(responseBytesTotal).toBe(bytesAfterFirst);
    });

    it("F11: CLI updateAccountSettingsV2WithRetry sends If-None-Match on subsequent GET /v2/account/settings and reuses content on 304", async () => {
        const origin = resolveServerHttpBaseUrl();
        const tempDir = mkdtempSync(join(tmpdir(), "w79-settings-"));
        const app = fastify();
        const etag = "\"w79-settings-etag-v5\"";
        const largeSettings = { t: "plain" as const, v: { schemaVersion: 2, theme: "dark", blob: "S".repeat(8192) } };
        const seenInm: Array<string | undefined> = [];
        const sentBytes: number[] = [];

        app.get("/v1/account/encryption", async () => ({ mode: "plain", updatedAt: 1 }));
        app.get("/v2/account/settings", async (request, reply) => {
            const inm = request.headers["if-none-match"];
            seenInm.push(typeof inm === "string" ? inm : undefined);
            reply.header("etag", etag);
            if (inm === etag) {
                sentBytes.push(0);
                return reply.code(304).send();
            }
            const payload = { content: largeSettings, version: 5 };
            sentBytes.push(Buffer.byteLength(JSON.stringify(payload), "utf8"));
            return payload;
        });

        const restore = installAxiosFastifyAdapter({ app, origin });
        const prevUrl = process.env.HAPPIER_SERVER_URL;
        process.env.HAPPIER_SERVER_URL = origin;
        try {
            const credentials = { token: "w79-cli-settings-token", encryption: null };
            const deps = {
                resolveCachePath: () => join(tempDir, "cache.json"),
                resolveAccountEncryptionMode: async () => "plain" as const,
            };
            const r1 = await updateAccountSettingsV2WithRetry({
                credentials,
                deps,
                prepareMutation: () => null,
            });
            expect(r1.status).toBe("unchanged");
            if (r1.status === "unchanged") expect(r1.version).toBe(5);
            const r2 = await updateAccountSettingsV2WithRetry({
                credentials,
                deps,
                prepareMutation: () => null,
            });
            console.log(`[W79-METRIC] F11 CLI settingsV2: bytes=${JSON.stringify(sentBytes)} inm=${JSON.stringify(seenInm)}`);
            expect(r2.status).toBe("unchanged");
            if (r2.status === "unchanged") expect(r2.version).toBe(5);
            expect(seenInm).toEqual([undefined, etag]);
            expect(sentBytes[1]).toBe(0);
        } finally {
            if (prevUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
            else process.env.HAPPIER_SERVER_URL = prevUrl;
            restore();
            await app.close();
            rmSync(tempDir, { recursive: true, force: true });
        }
    });
});

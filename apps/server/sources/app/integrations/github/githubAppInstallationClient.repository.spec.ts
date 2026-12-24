import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { vendorIdentityEndpointNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import { createPurposeNarrowedGitHubInstallationOctokit } from "./githubAppInstallationClient";

const transport = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>(), close: vi.fn(async () => {}) }));
vi.mock("@/app/net/outboundIdentityFetch", () => ({ createOutboundIdentityFetch: () => transport }));

const privateKey = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
}).privateKey;
const request = {
    githubHost: "https://github.com",
    githubAppId: 44n,
    githubInstallationId: 301n,
    privateKey,
    networkPolicy: { ...vendorIdentityEndpointNetworkPolicy(false), timeoutMs: 30_000 },
    signal: new AbortController().signal,
    repositoryId: 456n,
    purpose: "channels" as const,
};

afterEach(() => vi.clearAllMocks());

describe("repository GitHub App installation credentials", () => {
    it("mints a clone token for only the selected repository with contents read", async () => {
        transport.fetch.mockResolvedValueOnce(Response.json({
            token: "test-clone-token", expires_at: new Date(Date.now() + 3_590_000).toISOString(),
        }, { status: 201 }));
        const lease = await createPurposeNarrowedGitHubInstallationOctokit({ ...request, purpose: "clone" });
        try {
            const [, init] = transport.fetch.mock.calls[0]!;
            expect(JSON.parse(String(init?.body))).toEqual({
                repository_ids: [456], permissions: { contents: "read", metadata: "read" },
            });
            expect(lease).toMatchObject({ token: "test-clone-token" });
        } finally {
            await lease?.close();
        }
    });
    it("asks GitHub to authorize one immutable repository with the Channels permissions", async () => {
        const expiresAt = new Date(Date.now() + 3_590_000).toISOString();
        transport.fetch.mockResolvedValueOnce(Response.json({
            token: "test-repository-token", expires_at: expiresAt,
        }, { status: 201 }));

        const lease = await createPurposeNarrowedGitHubInstallationOctokit(request);
        try {
            const [url, init] = transport.fetch.mock.calls[0]!;
            expect(String(url)).toBe("https://api.github.com/app/installations/301/access_tokens");
            expect(init?.method).toBe("POST");
            expect(JSON.parse(String(init?.body))).toEqual({
                repository_ids: [456],
                permissions: { issues: "write", pull_requests: "write", metadata: "read" },
            });
            expect(lease).toMatchObject({ token: "test-repository-token", expiresAtMs: Date.parse(expiresAt) });
        } finally {
            await lease?.close();
        }
    });

    it("closes the client when GitHub returns a credential valid for more than an hour", async () => {
        transport.fetch.mockResolvedValueOnce(Response.json({
            token: "test-overlong-token",
            expires_at: new Date(Date.now() + 7_200_000).toISOString(),
        }, { status: 201 }));

        const lease = await createPurposeNarrowedGitHubInstallationOctokit(request);
        try {
            expect(lease === null).toBe(true);
            expect(transport.close).toHaveBeenCalledOnce();
        } finally {
            await lease?.close();
        }
    });
});

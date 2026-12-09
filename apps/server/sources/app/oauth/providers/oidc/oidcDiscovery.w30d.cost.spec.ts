import { once } from "node:events";
import { createServer } from "node:http";
import { refreshTokenGrant } from "openid-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OidcAuthProviderInstanceConfig } from "@/app/auth/providers/oidc/oidcProviderConfig";
import {
    deploymentConfiguredOidcNetworkPolicy,
    discoverOidcConfiguration,
} from "./oidcDiscovery";

function createInstance(
    id: string,
    origin: string,
    overrides: Partial<OidcAuthProviderInstanceConfig> = {},
): OidcAuthProviderInstanceConfig {
    return {
        id,
        type: "oidc",
        displayName: `OIDC ${id}`,
        issuer: origin,
        clientId: "client-w30d",
        clientSecret: "secret-v1",
        clientAuthenticationMethod: "client_secret_post",
        redirectUrl: "https://app.invalid/callback",
        scopes: "openid",
        httpTimeoutSeconds: 5,
        claims: { login: "preferred_username", email: "email", groups: "groups" },
        allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
        fetchUserInfo: false,
        storeRefreshToken: false,
        ui: { buttonColor: null, iconHint: null },
        ...overrides,
    };
}

describe("OIDC discovery single-flight & leak-free cache cost contract (W30-D)", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("coalesces 20 concurrent cold-start discoveries for the same runtime into 1 well-known HTTP fetch while isolating distinct credentials", async () => {
        let discoveryHits = 0;
        let releaseDiscoveryGate!: () => void;
        const discoveryGate = new Promise<void>((resolve) => {
            releaseDiscoveryGate = resolve;
        });
        const tokenSecrets: Array<string | null> = [];
        let origin = "";
        const server = createServer(async (req, res) => {
            res.setHeader("content-type", "application/json");
            if (req.url === "/.well-known/openid-configuration") {
                discoveryHits += 1;
                await discoveryGate;
                res.end(JSON.stringify({
                    issuer: origin,
                    authorization_endpoint: `${origin}/authorize`,
                    token_endpoint: `${origin}/token`,
                    jwks_uri: `${origin}/jwks`,
                    response_types_supported: ["code"],
                    code_challenge_methods_supported: ["S256"],
                    subject_types_supported: ["public"],
                    id_token_signing_alg_values_supported: ["RS256"],
                }));
                return;
            }
            if (req.url === "/token") {
                const chunks: Buffer[] = [];
                for await (const chunk of req) chunks.push(Buffer.from(chunk));
                tokenSecrets.push(new URLSearchParams(Buffer.concat(chunks).toString()).get("client_secret"));
                res.end(JSON.stringify({ access_token: "access", token_type: "Bearer" }));
                return;
            }
            res.writeHead(404).end();
        });
        try {
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Missing listener");
            origin = `http://127.0.0.1:${address.port}`;

            const instance = createInstance("w30d-singleflight", origin);
            const fingerprint = "managed-oidc:v1:1:home:net";
            const policy = deploymentConfiguredOidcNetworkPolicy(instance);

            const inFlight = Array.from({ length: 20 }, () =>
                discoverOidcConfiguration(instance, fingerprint, policy),
            );
            // Allow all 20 callers to enter discovery before releasing the upstream response.
            await new Promise((resolve) => setTimeout(resolve, 25));
            releaseDiscoveryGate();

            const configs = await Promise.all(inFlight);
            expect(discoveryHits).toBe(1);
            for (const config of configs) {
                expect(config).toBe(configs[0]);
            }

            // Security boundary: a different credential secret must never reuse the prior config.
            const rotated = createInstance("w30d-singleflight", origin, { clientSecret: "secret-v2" });
            const rotatedConfig = await discoverOidcConfiguration(rotated, fingerprint, policy);
            expect(rotatedConfig).not.toBe(configs[0]);
            expect(discoveryHits).toBe(2);

            await refreshTokenGrant(rotatedConfig, "refresh-token");
            expect(tokenSecrets).toEqual(["secret-v2"]);
        } finally {
            releaseDiscoveryGate?.();
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    it("does not cache a failed single-flight discovery so the next attempt recovers cleanly", async () => {
        let discoveryHits = 0;
        let shouldFail = true;
        let origin = "";
        const server = createServer((req, res) => {
            res.setHeader("content-type", "application/json");
            if (req.url === "/.well-known/openid-configuration") {
                discoveryHits += 1;
                if (shouldFail) {
                    res.writeHead(503).end(JSON.stringify({ error: "unavailable" }));
                    return;
                }
                res.end(JSON.stringify({
                    issuer: origin,
                    authorization_endpoint: `${origin}/authorize`,
                    token_endpoint: `${origin}/token`,
                    jwks_uri: `${origin}/jwks`,
                    response_types_supported: ["code"],
                    code_challenge_methods_supported: ["S256"],
                    subject_types_supported: ["public"],
                    id_token_signing_alg_values_supported: ["RS256"],
                }));
                return;
            }
            res.writeHead(404).end();
        });
        try {
            server.listen(0, "127.0.0.1");
            await once(server, "listening");
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Missing listener");
            origin = `http://127.0.0.1:${address.port}`;

            const instance = createInstance("w30d-failure-recovery", origin);
            const settled = await Promise.allSettled(
                Array.from({ length: 5 }, () => discoverOidcConfiguration(instance, "fp-fail")),
            );
            expect(settled.every((item) => item.status === "rejected")).toBe(true);
            expect(discoveryHits).toBe(1);

            shouldFail = false;
            const recovered = await discoverOidcConfiguration(instance, "fp-fail");
            expect(recovered.serverMetadata().issuer).toBe(origin);
            expect(discoveryHits).toBe(2);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

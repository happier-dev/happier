import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { createHash, randomBytes } from "node:crypto";
import { getEventListeners } from "node:events";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Fastify as AppFastify } from "@/app/api/types";
import { createExternalProviderBrokerDispatcher } from "./externalProviderBrokerDispatcher";
import { registerRemoteMcpOAuthRoutes } from "@/app/api/routes/mcp/registerRemoteMcpOAuthRoutes";

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("w87 Server lifecycle memory leak closure pass #5", () => {
    it("S1: externalProviderBrokerDispatcher cleans up timer, abort listener, subscription, and transport when send throws", async () => {
        vi.useFakeTimers();
        const CYCLES = 50;
        let activeSubscriptions = 0;
        let closedTransports = 0;

        const dispatch = createExternalProviderBrokerDispatcher({
            enabled: () => true,
            env: {
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "test-key",
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.alloc(32, 7).toString("base64url"),
            },
            createRelayTransport: () => ({
                relaySocketId: "relay-socket-1",
                subscribe() {
                    activeSubscriptions += 1;
                    let active = true;
                    return () => {
                        if (!active) return;
                        active = false;
                        activeSubscriptions -= 1;
                    };
                },
                close() {
                    closedTransports += 1;
                },
                send() {
                    throw new Error("simulated_transport_send_failure");
                },
            }),
        });

        const sharedController = new AbortController();
        const baselineAbortListeners = getEventListeners(sharedController.signal, "abort").length;

        for (let i = 0; i < CYCLES; i += 1) {
            await expect(
                dispatch({
                    target: {
                        custodianAccountId: "custodian-account-1",
                        brokerMachineId: "broker-machine-1",
                        operationId: null,
                        brokerPlacementFingerprint: "a".repeat(64),
                    },
                    signal: sharedController.signal,
                    request: {
                        v: 1,
                        requestId: `req-${i}`,
                        teamId: "team-1",
                        resourceId: "resource-1",
                        caller: {
                            kind: "external_api_key",
                            keyId: "550e8400-e29b-41d4-a716-446655440000",
                            assignedAccountId: "account-1",
                            assignedTeamMembershipId: "membership-1",
                        },
                        route: "models",
                        method: "GET",
                        pathAndQuery: "/v1/models",
                        bodyBase64: null,
                    },
                }),
            ).rejects.toThrow("simulated_transport_send_failure");
        }

        const danglingTimers = vi.getTimerCount();
        const leakedAbortListeners = getEventListeners(sharedController.signal, "abort").length - baselineAbortListeners;
        console.log(
            `[METRIC][S1] cycles=${CYCLES} danglingTimers=${danglingTimers} leakedAbortListeners=${leakedAbortListeners} activeSubscriptions=${activeSubscriptions} closedTransports=${closedTransports}`,
        );

        expect(danglingTimers).toBe(0);
        expect(leakedAbortListeners).toBe(0);
        expect(activeSubscriptions).toBe(0);
        expect(closedTransports).toBe(CYCLES);
        sharedController.abort();
    });

    it("S2: registerRemoteMcpOAuthRoutes prunes expired pendingCodes during POST /oauth/mcp/token", async () => {
        let nowMs = Date.parse("2026-12-11T00:00:00.000Z");
        vi.spyOn(Date, "now").mockImplementation(() => nowMs);

        const VALID_CLIENT_ID = "https://claude.ai/oauth/mcp/client-metadata.json";
        const VALID_REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

        const rawApp = Fastify({ logger: false });
        rawApp.setValidatorCompiler(validatorCompiler);
        rawApp.setSerializerCompiler(serializerCompiler);
        const app = rawApp.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        (app as unknown as { authenticate: (req: Record<string, unknown>) => Promise<void> }).authenticate = async (req) => {
            req.userId = "acct-oauth-leak";
            req.authTokenKind = "account";
            req.authAuthority = "present_user";
            req.authTokenLegacy = false;
            req.authMachineId = null;
            req.authTokenEpoch = 1;
            req.authSignInId = "signin-1";
        };

        registerRemoteMcpOAuthRoutes(app, {
            resolvePublicBaseUrl: async () => "https://home.happier.example",
            fetchClientMetadata: async () => ({
                client_id: VALID_CLIENT_ID,
                client_name: "Claude.ai",
                redirect_uris: [VALID_REDIRECT_URI],
                grant_types: ["authorization_code"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
            }),
        });
        await app.ready();

        try {
            let capturedPendingCodes: Map<string, unknown> | null = null;
            const origMapSet = Map.prototype.set;
            const mapSetSpy = vi.spyOn(Map.prototype, "set").mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
                if (
                    capturedPendingCodes === null
                    && typeof k === "string"
                    && v !== null
                    && typeof v === "object"
                    && "codeChallenge" in v
                    && "clientName" in v
                ) {
                    capturedPendingCodes = this as Map<string, unknown>;
                }
                return origMapSet.call(this, k, v);
            });

            const EXPIRED_COUNT = 100;
            const expiredCodes: string[] = [];
            const verifiers: string[] = [];

            for (let i = 0; i < EXPIRED_COUNT; i += 1) {
                const codeVerifier = randomBytes(32).toString("base64url");
                const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
                verifiers.push(codeVerifier);
                const res = await app.inject({
                    method: "POST",
                    url: "/oauth/mcp/authorize",
                    headers: {
                        authorization: "Bearer dummy",
                        accept: "application/json",
                    },
                    payload: {
                        decision: "approve",
                        response_type: "code",
                        client_id: VALID_CLIENT_ID,
                        redirect_uri: VALID_REDIRECT_URI,
                        code_challenge: codeChallenge,
                        code_challenge_method: "S256",
                        grant: API_TOKEN_FULL_GRANT_V1,
                    },
                });
                expect(res.statusCode).toBe(200);
                expiredCodes.push((res.json() as { code: string }).code);
            }
            mapSetSpy.mockRestore();

            expect(capturedPendingCodes).not.toBeNull();
            expect(capturedPendingCodes!.size).toBe(EXPIRED_COUNT);

            // Advance past the 10-minute authorization code TTL.
            nowMs += 11 * 60 * 1000;

            // Issue one fresh live code at the later timestamp, then expire-sweep via POST /oauth/mcp/token.
            // Wait: issuing a code via POST /authorize itself calls pruneExpiredCodes, so do NOT call POST /authorize yet!
            // First hit POST /oauth/mcp/token with one expired code while 99 other expired codes are still in pendingCodes.
            const tokenRes = await app.inject({
                method: "POST",
                url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: expiredCodes[0]!,
                    redirect_uri: VALID_REDIRECT_URI,
                    client_id: VALID_CLIENT_ID,
                    code_verifier: verifiers[0]!,
                }).toString(),
            });
            expect(tokenRes.statusCode).toBe(400);

            const retainedExpiredCodes = capturedPendingCodes!.size;
            console.log(`[METRIC][S2] expiredCodes=${EXPIRED_COUNT} retainedExpiredCodes=${retainedExpiredCodes}`);
            expect(retainedExpiredCodes).toBe(0);
        } finally {
            await app.close();
        }
    });
});

import { getEventListeners } from "node:events";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createExternalProviderBrokerDispatcher } from "./externalProviderBrokerDispatcher";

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
});

import { describe, expect, it } from "vitest";

import { LocalServicePublicPolicyV1Schema } from "@happier-dev/protocol/local/services/public/v1";

import { resolveLocalServicePublicExposureDecision } from "./policy";

describe("local service public exposure policy", () => {
    it("requires authorized session access", () => {
        const authDecision = resolveLocalServicePublicExposureDecision({
            policy: LocalServicePublicPolicyV1Schema.parse({ enabled: true, allowedModes: ["secret_link"], dnsTlsRequired: false }),
            requestedMode: "secret_link",
            requestedTtlMs: 60_000,
            nowMs: 1_000,
            sessionAuthorized: false,
            dnsTlsValid: true,
            rateLimitProfileId: "default",
        });
        expect(authDecision).toEqual({ ok: false, reasonCode: "session_not_authorized" });
    });

    it("rejects modes not allowed by server policy and validates DNS/TLS readiness", () => {
        const modeDecision = resolveLocalServicePublicExposureDecision({
            policy: LocalServicePublicPolicyV1Schema.parse({ enabled: true, allowedModes: ["people"], dnsTlsRequired: false }),
            requestedMode: "secret_link",
            requestedTtlMs: 60_000,
            nowMs: 1_000,
            sessionAuthorized: true,
            dnsTlsValid: true,
            rateLimitProfileId: "default",
        });
        expect(modeDecision).toEqual({ ok: false, reasonCode: "mode_not_allowed" });

        // The Home serves only its own modes: a tailnet share is the sharing Machine's route, never admitted here.
        const tailnetDecision = resolveLocalServicePublicExposureDecision({
            policy: LocalServicePublicPolicyV1Schema.parse({ enabled: true, allowedModes: ["people", "secret_link"], dnsTlsRequired: false }),
            requestedMode: "tailnet",
            requestedTtlMs: 60_000,
            nowMs: 1_000,
            sessionAuthorized: true,
            dnsTlsValid: true,
            rateLimitProfileId: "default",
        });
        expect(tailnetDecision).toEqual({ ok: false, reasonCode: "mode_not_allowed" });

        const dnsDecision = resolveLocalServicePublicExposureDecision({
            policy: LocalServicePublicPolicyV1Schema.parse({ enabled: true, allowedModes: ["secret_link"], dnsTlsRequired: true }),
            requestedMode: "secret_link",
            requestedTtlMs: 60_000,
            nowMs: 1_000,
            sessionAuthorized: true,
            dnsTlsValid: false,
            rateLimitProfileId: "default",
        });
        expect(dnsDecision).toEqual({ ok: false, reasonCode: "dns_tls_unavailable" });
    });

    it("clamps TTL to server maximum for accepted exposures", () => {
        const decision = resolveLocalServicePublicExposureDecision({
            policy: LocalServicePublicPolicyV1Schema.parse({
                enabled: true,
                allowedModes: ["secret_link"],
                maxTtlMs: 30_000,
                dnsTlsRequired: false,
                rateLimitProfileIds: ["default"],
            }),
            requestedMode: "secret_link",
            requestedTtlMs: 120_000,
            nowMs: 1_000,
            sessionAuthorized: true,
            dnsTlsValid: true,
            rateLimitProfileId: "default",
        });

        expect(decision).toEqual({
            ok: true,
            mode: "secret_link",
            ttlMs: 30_000,
            expiresAt: 31_000,
            rateLimitProfileId: "default",
        });
    });

    it("rejects enabled public exposure policy without a maximum TTL", () => {
        const decision = resolveLocalServicePublicExposureDecision({
            policy: LocalServicePublicPolicyV1Schema.parse({
                enabled: true,
                allowedModes: ["secret_link"],
                dnsTlsRequired: false,
                rateLimitProfileIds: ["default"],
            }),
            requestedMode: "secret_link",
            requestedTtlMs: 60_000,
            nowMs: 1_000,
            sessionAuthorized: true,
            dnsTlsValid: true,
            rateLimitProfileId: "default",
        });

        expect(decision).toEqual({ ok: false, reasonCode: "invalid_policy" });
    });
});

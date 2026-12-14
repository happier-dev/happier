import { describe, expect, it } from "vitest";
import type { Event } from "@sentry/node";

import { redactSentryEvent, redactSentryLog, redactSentryLogAttributes } from "./sentryLogRedaction";

describe("app/monitoring/sentryLogRedaction", () => {
    it("redacts common secret keys recursively", () => {
        const input = {
            authorization: "Bearer abc",
            cookie: "a=b",
            nested: {
                token: "t1",
                password: "p1",
                ok: "keep",
            },
            arr: [{ secret: "s1" }, { value: 1 }],
        };

        expect(redactSentryLogAttributes(input)).toEqual({
            authorization: "[redacted]",
            cookie: "[redacted]",
            nested: {
                token: "[redacted]",
                password: "[redacted]",
                ok: "keep",
            },
            arr: [{ secret: "[redacted]" }, { value: 1 }],
        });
    });

    it("leaves non-objects unchanged", () => {
        expect(redactSentryLogAttributes(undefined)).toBeUndefined();
        expect(redactSentryLogAttributes({})).toEqual({});
    });

    it("templates public-share capabilities in log messages and attribute values", () => {
        const capability = "SENTINEL_PUBLIC_SHARE_CAPABILITY";
        const redacted = redactSentryLog({
            level: "error",
            message: `failed /v1/public-share/${capability}/messages`,
            attributes: {
                "http.url": `https://api.example.test/v1/public-share/${capability}`,
                nested: {
                    detail: `at /v1/public-share/${capability}/messages`,
                },
            },
        });

        expect(JSON.stringify(redacted)).not.toContain(capability);
        expect(redacted.message).toContain("/v1/public-share/:token/messages");
    });

    it("templates public-share capabilities across error and transaction event fields", () => {
        const capability = "SENTINEL_PUBLIC_SHARE_CAPABILITY";
        const redacted = redactSentryEvent({
            transaction: `GET /v1/public-share/${capability}`,
            request: {
                url: `https://api.example.test/v1/public-share/${capability}/messages`,
            },
            breadcrumbs: [{
                message: `fetch /v1/public-share/${capability}`,
            }],
            exception: {
                values: [{
                    value: `failed /v1/public-share/${capability}`,
                    stacktrace: {
                        frames: [{
                            filename: `/v1/public-share/${capability}/messages`,
                        }],
                    },
                }],
            },
        });

        expect(JSON.stringify(redacted)).not.toContain(capability);
        expect(redacted.request.url).toContain("/v1/public-share/:token/messages");
    });

    it("templates browser Artifact capabilities and drops their correlation query across Sentry event fields", () => {
        const capability = "SENTINEL_BROWSER_ARTIFACT_CAPABILITY";
        const correlation = "SENTINEL_BROWSER_ARTIFACT_CORRELATION";
        const redacted = redactSentryEvent({
            transaction: `GET /v1/plugins/availability/ui-artifacts/browser/${capability}/assets/app.js?correlation=${correlation}`,
            request: {
                url: `https://artifacts.example.test/v1/plugins/availability/ui-artifacts/browser/${capability}/assets/app.js?correlation=${correlation}`,
            },
            breadcrumbs: [{
                message: `fetch /v1/plugins/availability/ui-artifacts/browser/${capability}/assets/app.js?correlation=${correlation}`,
            }],
        });

        expect(JSON.stringify(redacted)).not.toContain(capability);
        expect(JSON.stringify(redacted)).not.toContain(correlation);
        expect(redacted.request.url).toBe(
            "https://artifacts.example.test/v1/plugins/availability/ui-artifacts/browser/:token/assets/app.js",
        );
    });

    it("keeps OAuth code and state query material out of Sentry URL projections", () => {
        const code = "SENTINEL_OAUTH_CODE";
        const state = "SENTINEL_OAUTH_STATE";
        const redacted = redactSentryEvent({
            request: {
                url: `https://server.example.test/v1/auth/external/github/callback?code=${code}&state=${state}`,
            },
            breadcrumbs: [{
                message: "oauth callback",
                data: { url: `/v1/auth/external/github/callback?code=${code}&state=${state}` },
            }],
        });

        expect(JSON.stringify(redacted)).not.toContain(code);
        expect(JSON.stringify(redacted)).not.toContain(state);
        expect((redacted.request as { url: string }).url).toBe("https://server.example.test/v1/auth/external/github/callback");
    });

    it("removes thrown input from a tagged HTTP failure without SDK request metadata", () => {
        const input = "SENTINEL_THROWN_INPUT";
        const originalException = Object.assign(new TypeError(`invalid request: ${input}`), { code: "EINVAL" });
        const stacktrace = { frames: [{ filename: "route.ts", lineno: 12 }] };
        const event = {
            tags: { "http.method": "POST" },
            exception: { values: [{ type: "TypeError", value: originalException.message, stacktrace }] },
            extra: { __serialized__: { input }, correlation: "safe-id" },
        } satisfies Event;

        const redacted = redactSentryEvent(event, { originalException });

        expect(JSON.stringify(redacted)).not.toContain(input);
        expect(redacted.exception.values).toEqual([{ type: "TypeError", value: "TypeError (EINVAL)", stacktrace }]);
        expect(redacted.extra).toEqual({ correlation: "safe-id" });
    });

    it("redacts the public-share messages grant header from Sentry request events", () => {
        const grant = "SENTINEL_PUBLIC_SHARE_MESSAGES_GRANT";
        const event = {
            request: {
                headers: {
                    "x-public-share-messages-access-token": grant,
                    "user-agent": "Happier test client",
                },
            },
        } satisfies Event;

        const redacted = redactSentryEvent(event);

        expect(redacted.request?.headers).toEqual({
            "x-public-share-messages-access-token": "[redacted]",
            "user-agent": "Happier test client",
        });
    });
});

import { describe, expect, it } from "vitest";

import { resolveVoiceMintRouteRateLimit } from "./voiceMintRateLimit";

describe("voiceMintRateLimit", () => {
    describe("resolveVoiceMintRouteRateLimit", () => {
        it("returns the request budget without a separate rate-limit group", () => {
            const config = resolveVoiceMintRouteRateLimit({});
            expect(config).not.toBe(false);
            if (config === false) throw new Error("expected a config");
            expect(config.max).toBe(10);
            expect(config).not.toHaveProperty("groupId");
        });

        it("is false when rate limiting is disabled", () => {
            expect(resolveVoiceMintRouteRateLimit({ HAPPIER_API_RATE_LIMITS_ENABLED: "false" })).toBe(false);
        });
    });
});

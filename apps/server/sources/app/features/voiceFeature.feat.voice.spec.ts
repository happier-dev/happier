import { describe, expect, it } from "vitest";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceBridgeTestEnv } from "@/app/api/routes/voice/hostedVoiceBridge.testkit";
import { resolveVoiceFeature } from "./voiceFeature";

describe("features/voiceFeature", () => {
    it("advertises hosted Voice on a configured server", () => {
        const result = resolveVoiceFeature({ NODE_ENV: "production", ...hostedVoiceBridgeTestEnv });
        expect(result.features?.voice?.happierVoice?.enabled).toBe(true);
        expect(result.capabilities?.voice).toMatchObject({ configured: true, provider: hostedRealtimeBridgeProviderId });
    });

    it.each(Object.keys(hostedVoiceBridgeTestEnv))("requires %s for hosted Voice while keeping local Voice available", key => {
        const result = resolveVoiceFeature({
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            ...hostedVoiceBridgeTestEnv,
            [key]: undefined,
        });
        expect(result.features?.voice?.enabled).toBe(true);
        expect(result.features?.voice?.happierVoice?.enabled).toBe(false);
        expect(result.capabilities?.voice).toMatchObject({ configured: false, provider: null });
    });
});

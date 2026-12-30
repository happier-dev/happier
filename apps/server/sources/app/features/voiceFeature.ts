import type { FeaturesPayloadDelta } from "./types";
import { createHostedRealtimeBridge, hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { readVoiceFeatureEnv } from "./catalog/readFeatureEnv";

export function resolveVoiceFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const featureConfig = readVoiceFeatureEnv(env);
    const voiceEnabledByEnv = featureConfig.enabled;
    const configured = createHostedRealtimeBridge(env) !== null;

    return {
        features: {
            voice: { enabled: voiceEnabledByEnv, happierVoice: { enabled: configured } },
        },
        capabilities: {
            voice: {
                configured,
                provider: configured ? hostedRealtimeBridgeProviderId : null,
                requested: voiceEnabledByEnv,
            },
        },
    };
}

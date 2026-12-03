import type { FeaturesPayloadDelta } from "./types";
import { createHostedRealtimeBridge, hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { readVoiceFeatureEnv } from "./catalog/readFeatureEnv";

export function resolveVoiceFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const featureConfig = readVoiceFeatureEnv(env);
    const voiceEnabledByEnv = featureConfig.enabled;
    const configured = createHostedRealtimeBridge(env) !== null;
    const enabled = voiceEnabledByEnv;
    const happierVoiceEnabled = voiceEnabledByEnv && configured;

    return {
        features: {
            voice: { enabled, happierVoice: { enabled: happierVoiceEnabled } },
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

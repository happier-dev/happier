import type { FeaturesPayloadDelta } from "./types";
import { resolveLiveActivityRemoteTransportConfig } from "@/app/activity/liveActivities/resolveLiveActivityRemoteTransport";

export function resolveLiveActivityRemoteUpdatesFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const config = resolveLiveActivityRemoteTransportConfig(env);
    const { mode } = config.modeResolution;
    const { capabilities } = config.capabilityDiagnostics;
    return {
        capabilities: {
            liveActivities: {
                remoteUpdates: {
                    ...config.capabilityDiagnostics,
                    capabilities: {
                        ...capabilities,
                        perActivityUpdate: {
                            ...capabilities.perActivityUpdate,
                            availableModes: mode === "local_only" || mode === "disabled" ? [] : [mode],
                        },
                    },
                },
            },
        },
    };
}

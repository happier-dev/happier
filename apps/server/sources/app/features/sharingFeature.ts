import type { FeaturesPayloadDelta } from "./types";
import { readMissingStoredContentPublicLinkPrerequisites } from "@/app/share/storedContentPublicShareOrigin";

export function resolveSharingFeature(
    env: NodeJS.ProcessEnv = {},
): FeaturesPayloadDelta {
    return {
        features: {
            sharing: {
                session: { enabled: true },
                sessionMinimumView: { enabled: true },
                public: { enabled: true },
                contentKeys: { enabled: true },
                pendingQueueV2: { enabled: true },
                pendingDeliveryState: { enabled: true },
            },
        },
        capabilities: {
            sharing: {
                publicLinksReady: readMissingStoredContentPublicLinkPrerequisites(env).length === 0,
                pendingQueueV2: {
                    deliveryState: true,
                    deliveryBlockedReason: true,
                },
            },
        },
    };
}

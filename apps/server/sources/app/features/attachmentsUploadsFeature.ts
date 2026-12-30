import type { FeaturesPayloadDelta } from "./types";
import { readAttachmentsUploadsFeatureEnv } from "./catalog/readFeatureEnv";

export function resolveAttachmentsUploadsFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const config = readAttachmentsUploadsFeatureEnv(env);

    return {
        features: {
            attachments: {
                uploads: { enabled: config.enabled },
                // Current Homes advertise private picture staging under the existing uploads policy.
                homeSessionPictures: { enabled: config.enabled },
            },
        },
    };
}


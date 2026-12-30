import type { FeaturesPayloadDelta } from './types';
import { readWorkflowsFeatureEnv } from './catalog/readFeatureEnv';
import { hasServerStorageKeyring } from '@/modules/serverKeyring';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';

export function resolveWorkflowsFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const enabled = readWorkflowsFeatureEnv(env).enabled;
    return {
        features: {
            workflows: {
                enabled,
                reviewOriginRun: { enabled: true },
                // Holding a Workflow for an Account seals it with this Home's storage keyring. Happier Cloud holds none it could read.
                hostedEscrow: { enabled: hasServerStorageKeyring(env) && !isHappierCloudCredentialDeployment(env) },
            },
        },
    };
}

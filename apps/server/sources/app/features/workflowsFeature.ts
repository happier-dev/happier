import type { FeaturesPayloadDelta } from './types';
import { readWorkflowsFeatureEnv } from './catalog/readFeatureEnv';
import { hasServerStorageKeyring } from '@/modules/serverKeyring';

export function resolveWorkflowsFeature(env: NodeJS.ProcessEnv): FeaturesPayloadDelta {
    const enabled = readWorkflowsFeatureEnv(env).enabled;
    return {
        features: {
            workflows: {
                enabled,
                // Holding a Workflow for an Account seals it with this Home's storage keyring.
                hostedEscrow: { enabled: enabled && hasServerStorageKeyring(env) },
            },
        },
    };
}

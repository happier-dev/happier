import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';

import { resolveCliGlobalOnlyFeatureDecision } from '@/features/featureDecisionGlobalOnly';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';

const PET_COMPANION_FEATURE_ID = 'pets.companion';

export function isPetCompanionFeatureEnabled(
  snapshot: CliServerFeaturesSnapshot | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Companion is a client-represented feature with an additional Home gate for daemon RPCs.
  return snapshot?.status === 'ready'
    && readServerEnabledBit(snapshot.features, PET_COMPANION_FEATURE_ID) === true
    && resolveCliGlobalOnlyFeatureDecision({ featureId: PET_COMPANION_FEATURE_ID, env }).state === 'enabled';
}

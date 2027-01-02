import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { canChangeAccountEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';

import { useFeatureDetails } from '@/hooks/server/useFeatureDetails';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';

const selectStoragePolicy = (features: FeaturesResponse) => features.capabilities.encryption.storagePolicy;
const runtimeScope = { scopeKind: 'runtime' } as const;

/**
 * The Home's opt-out and the resulting decision for an Account in this mode; null while the mode is unknown.
 * `canTurnOn` says it for an unencrypted Account, and stays undefined until both the mode and the Home's answer are known.
 */
export function useCanChangeAccountEncryptionMode(mode: 'e2ee' | 'plain' | null): Readonly<{
    canChange: boolean;
    accountOptOut: boolean;
    canTurnOn: boolean | undefined;
}> {
    const accountOptOut = useFeatureEnabled('encryption.accountOptOut', runtimeScope);
    const storagePolicy = useFeatureDetails({
        featureId: 'encryption.plaintextStorage',
        scope: runtimeScope,
        fallback: null,
        select: selectStoragePolicy,
    });
    const canChange = canChangeAccountEncryptionMode({ storagePolicy, accountOptOut, mode });
    return { canChange, accountOptOut, canTurnOn: mode === 'plain' && storagePolicy !== null ? canChange : undefined };
}

import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { useFeatureDecision } from './useFeatureDecision';
import { useFeatureDetails } from './useFeatureDetails';

export type HostedVoiceUnavailableCause = 'hosted_voice_unconfigured';

const featureId = 'voice.happierVoice';
const hostedVoiceDetails = {
    featureId,
    fallback: undefined,
    select: (features: FeaturesResponse): HostedVoiceUnavailableCause | undefined => {
        const voice = features.capabilities?.voice;
        if (voice?.requested === true && voice.configured === false && !voice.disabledByBuildPolicy) {
            return 'hosted_voice_unconfigured';
        }
        return undefined;
    },
} as const;
const available = { supported: true } as const;
const unavailable = { supported: false } as const;
const unconfigured = { supported: false, unavailableCause: 'hosted_voice_unconfigured' } as const;

export function useHappierVoiceReadiness(): Readonly<{
    supported: boolean;
    unavailableCause?: HostedVoiceUnavailableCause;
}> {
    const decision = useFeatureDecision(featureId);
    const unavailableCause = useFeatureDetails(hostedVoiceDetails);
    if (decision?.state === 'enabled') return available;
    return decision?.blockedBy === 'server' && unavailableCause ? unconfigured : unavailable;
}

/**
 * Returns `true` when the server reports Happier Voice is available; otherwise `false`.
 *
 * This fails closed: if the decision cannot be resolved (network error / not fetched yet),
 * treat the feature as disabled so UI does not assume support.
 */
export function useHappierVoiceSupport(): boolean {
    return useFeatureDecision(featureId)?.state === 'enabled';
}

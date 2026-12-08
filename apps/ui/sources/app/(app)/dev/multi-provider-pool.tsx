import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { MultiProviderPoolFrames } from '@/components/dev/connectedServices/multiProviderPoolFrames';

/** Dev-only: the multi-provider pool editor at fixture props. `?frame=editor|index`. */
export default function MultiProviderPoolDevScreen() {
    const params = useLocalSearchParams<{ frame?: string }>();
    return <MultiProviderPoolFrames frame={params.frame ?? null} />;
}

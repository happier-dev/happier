import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { RefinementsSessionSpecimen } from '@/components/dev/refinements/RefinementsSessionSpecimen';

/** Dev-only: Session refinement surfaces at fixture props. `?frame=failover|reconnect|recovery|guard|mcp` (all by default). */
export default function RefinementsSessionDevScreen() {
    const params = useLocalSearchParams<{ frame?: string }>();
    return <RefinementsSessionSpecimen frame={params.frame ?? null} />;
}

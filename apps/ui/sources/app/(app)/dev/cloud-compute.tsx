import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { CloudComputeSpecimen } from '@/components/dev/compute/CloudComputeSpecimen';

/** Dev-only: the Home's and a Team's Cloud computers pages. `?scene=providers&state=normal`, see the specimen. */
export default function CloudComputeDevScreen() {
    const params = useLocalSearchParams<{ scene?: string; state?: string }>();
    return <CloudComputeSpecimen scene={params.scene ?? 'providers'} state={params.state ?? 'normal'} />;
}

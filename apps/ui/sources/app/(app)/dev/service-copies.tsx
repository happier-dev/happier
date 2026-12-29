import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ServiceCopiesSpecimen } from '@/components/dev/deployments/ServiceCopiesSpecimen';

/** Dev-only: the Copies control over fixture data. `?view=environment|service`, `?mode=automatic|fixed` (the service view). */
export default function ServiceCopiesDevScreen() {
    const params = useLocalSearchParams<{ view?: string; mode?: string }>();
    return <ServiceCopiesSpecimen view={params.view === 'service' ? 'service' : 'environment'}
        mode={params.mode === 'fixed' ? 'fixed' : 'automatic'} />;
}

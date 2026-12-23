import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { CrewsSpecimen } from '@/components/dev/crews/CrewsSpecimen';

/** Dev-only: Crew editor on the final lab's `crewPage` content. `?frame=a|shared`. */
export default function CrewsDevScreen() {
    const params = useLocalSearchParams<{ frame?: string }>();
    return <CrewsSpecimen frame={typeof params.frame === 'string' ? params.frame : null} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ALL_RESULTS_SPECIMEN_STATES, AllResultsSpecimen } from '@/components/dev/results/AllResultsSpecimen';

/** Dev-only: All results. `?state=` one of the specimen's states. */
export default function AllResultsDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    const state = ALL_RESULTS_SPECIMEN_STATES.find(candidate => candidate === params.state) ?? 'rows';
    return <AllResultsSpecimen key={state} state={state} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { PLANS_SPECIMEN_STATES, PlansSpecimen } from '@/components/dev/plans/PlansSpecimen';

/** Dev-only: Settings › Plans over fixture plan reads. `?state=` plus (default), free, selfhosted, lowering-one or lowering-several, and the yearly and full offers. */
export default function PlansDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    const state = PLANS_SPECIMEN_STATES.find((candidate) => candidate === params.state) ?? 'plus';
    return <PlansSpecimen key={state} state={state} />;
}

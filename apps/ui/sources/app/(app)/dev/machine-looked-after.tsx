import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { MACHINE_LOOKED_AFTER_STATES, MachineLookedAfterSpecimen } from '@/components/dev/machines/MachineLookedAfterSpecimen';

/** Dev-only: how the Home's watch over a Machine reads. `?state=watching|offline|down|down-long|down-not-told|older-home`. */
export default function MachineLookedAfterDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    return <MachineLookedAfterSpecimen state={MACHINE_LOOKED_AFTER_STATES.find(state => state === params.state) ?? 'watching'} />;
}

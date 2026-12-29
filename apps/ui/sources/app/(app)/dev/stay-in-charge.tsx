import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { StayInChargeSpecimen } from '@/components/dev/stayInCharge/StayInChargeSpecimen';

export default function StayInChargeDevScreen() {
    const params = useLocalSearchParams<{ only?: string }>();
    return <StayInChargeSpecimen only={typeof params.only === 'string' ? params.only : null} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { TelemetryExceptionDetailSpecimen } from '@/components/dev/pluginUi/TelemetryExceptionDetailSpecimen';

/** Dev-only: the Happier exception detail (lab `p7Issues` issue/occurrence). `?panel=overview|stack-trace|occurrences`. */
export default function TelemetryExceptionDevScreen() {
    const params = useLocalSearchParams<{ panel?: string }>();
    return <TelemetryExceptionDetailSpecimen panel={typeof params.panel === 'string' ? params.panel : null} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { TelemetryWidgetsSpecimen } from '@/components/dev/widgets/TelemetryWidgetsSpecimen';

/** Dev-only: the Telemetry widgets on Home (lab `p7Surfaces` home/homep). `?phone=1`; `?state=quiet|unavailable`. */
export default function TelemetryWidgetsDevScreen() {
  const params = useLocalSearchParams<{ phone?: string; state?: string }>();
  return (
    <TelemetryWidgetsSpecimen
      phone={params.phone === '1'}
      state={typeof params.state === 'string' ? params.state : null}
    />
  );
}

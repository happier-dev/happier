import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
  ProductAnalyticsSpecimen,
  type ProductAnalyticsSpecimenState,
} from '@/components/dev/deployments/ProductAnalyticsSpecimen';

const STATES: readonly ProductAnalyticsSpecimenState[] = [
  'overview',
  'filter',
  'deploy',
  'onboarding',
  'offline',
  'empty',
  'unattributed',
  'first-deploy',
  'deploy-just-out',
  'funnels',
];

/** Dev-only: Telemetry → Product over fixture data (lab `native-analytics-1202`). `?state=<one of STATES>`, `?phone=1`. */
export default function ProductAnalyticsDevScreen() {
  const params = useLocalSearchParams<{ state?: string; phone?: string }>();
  const state =
    STATES.find((candidate) => candidate === params.state) ?? 'overview';
  return (
    <ProductAnalyticsSpecimen state={state} phone={params.phone === '1'} />
  );
}

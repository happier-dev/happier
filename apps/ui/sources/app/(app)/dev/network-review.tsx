import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
  MachineNetworkReviewSpecimen,
  type MachineNetworkReviewSpecimenState,
} from '@/components/dev/machines/MachineNetworkReviewSpecimen';

const STATES: readonly MachineNetworkReviewSpecimenState[] = [
  'never',
  'review',
  'applying',
  'saved',
  'failed',
  'guest',
  'firewallOff',
  'firewallOffReview',
];

/** Dev-only: Security → Network before its first review. `?state=never|review|applying|saved|failed|guest|firewallOff|firewallOffReview`. */
export default function NetworkReviewDevScreen() {
  const params = useLocalSearchParams<{ state?: string }>();
  const state =
    STATES.find((candidate) => candidate === params.state) ?? 'never';
  return <MachineNetworkReviewSpecimen state={state} />;
}

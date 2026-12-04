import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { TeamInviteSpecimen } from '@/components/dev/teams/TeamInviteSpecimen';

/** Dev-only: the Team invitation flow sheet through its real views. `?frame=draft|link|ready|readyEmail`. */
export default function TeamInviteDevScreen() {
  const params = useLocalSearchParams<{ frame?: string }>();
  return <TeamInviteSpecimen frame={typeof params.frame === 'string' ? params.frame : undefined} />;
}

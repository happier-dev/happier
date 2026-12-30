import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';

import { TranscriptRhythmSpecimen } from '@/components/dev/transcriptRhythm/TranscriptRhythmSpecimen';
import { SessionMenuDensitySpecimen } from '@/components/dev/transcriptRhythm/SessionMenuDensitySpecimen';

/** Dev-only: the real chat transcript with thinking, a Tool calls group, a lone tool call and prose next to each other. */
export default function TranscriptRhythmDevScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ plan?: string; density?: string; run?: string; menu?: string; grow?: string }>();
  if (params.menu === '1') return <SessionMenuDensitySpecimen />;
  const plan = params.plan === 'live' || params.plan === 'done' ? params.plan : undefined;
  const density = params.density === 'compact' || params.density === 'full' || params.density === 'auto' ? params.density : undefined;
  const run = params.run === 'live' || params.run === 'failed' ? params.run : undefined;
  const grow = params.grow === '1';
  return <TranscriptRhythmSpecimen key={[plan, density, run, grow].join(':')} plan={plan} density={density} run={run} grow={grow} />;
}

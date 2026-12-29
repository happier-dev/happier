import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { AnswerTogetherSpecimen } from '@/components/dev/answerTogether/AnswerTogetherSpecimen';

/** Dev-only: `?scene=one|arrived|typed|check|sending|outcomes|done` opens the window in that state. */
export default function AnswerTogetherDevScreen() {
  const { scene } = useLocalSearchParams<{ scene?: string }>();
  return <AnswerTogetherSpecimen scene={scene} />;
}

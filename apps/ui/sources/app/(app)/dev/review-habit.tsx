import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';

import { isReviewHabitSpecimenState, ReviewHabitSpecimen } from '@/components/dev/reviewHabit/ReviewHabitSpecimen';

/** Dev-only: Session Info's "Review my changes" with "Also try UI changes" under it. */
export default function ReviewHabitDevScreen(): React.ReactElement {
  const { state } = useLocalSearchParams<{ state?: string }>();
  return <ReviewHabitSpecimen key={state} state={isReviewHabitSpecimenState(state) ? state : 'on'} />;
}

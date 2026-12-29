import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ReviewTestSheetSpecimen } from '@/components/dev/reviews/ReviewTestSheetSpecimen';

/** Dev-only: "Save as test". `?scene=one|many|failed|undecided|withheld|secret|account|no-pictures|taken|no-edit|unreachable|saving|loading|read-failed|nothing`. */
export default function ReviewTestDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    return <ReviewTestSheetSpecimen scene={typeof params.scene === 'string' ? params.scene : 'one'} />;
}

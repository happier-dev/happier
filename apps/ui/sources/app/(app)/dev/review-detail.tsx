import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ReviewDetailSpecimen } from '@/components/dev/reviews/ReviewDetailSpecimen';
import { ReviewTryItSpecimen } from '@/components/dev/reviews/ReviewTryItSpecimen';

/** Dev-only: the Review page. `?scene=head-undecided|head-decided|head-empty|head-running|head-document|findings|submit|request|request-findings|request-sending|request-unconfirmed|request-reopened|request-refused|request-offline|request-locked|request-nobody|request-other-task|newround|newround-saved|round2|nomachine|runs|loading|failed|quality-lowest|quality-median|quality-partial|one|one-send|one-arrived|one-nofolder|comments|qa-failed|qa-failed-accepted|qa-passed|qa-saved|qa-saved-failed|qa-told|qa-told-failed|qa-blocked|qa-norec|qa-partial|qa-targets|qa-testers|qa-testers2`. */
export default function ReviewDetailDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    if (typeof params.scene === 'string' && params.scene.startsWith('qa-')) return <ReviewTryItSpecimen scene={params.scene} />;
    return <ReviewDetailSpecimen scene={typeof params.scene === 'string' ? params.scene : null} />;
}

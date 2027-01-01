import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { DOCUMENT_REVIEW_SCENES, DocumentReviewSpecimen } from '@/components/dev/artifacts/DocumentReviewSpecimen';
import { ReviewStartSpecimen } from '@/components/dev/reviews/ReviewStartSpecimen';

/** Dev-only and without an account: a saved Document that was reviewed. `?scene=newer|read|…`; `start` opens its start sheet. */
export default function DocumentReviewDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    if (!isDevRouteEnabled()) return null;
    if (params.scene === 'start') return <ReviewStartSpecimen scene="document" />;
    const scene = DOCUMENT_REVIEW_SCENES.find(candidate => candidate === params.scene) ?? 'newer';
    return <DocumentReviewSpecimen key={scene} scene={scene} />;
}

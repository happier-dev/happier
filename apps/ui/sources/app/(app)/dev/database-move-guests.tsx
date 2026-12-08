import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { DatabaseMoveGuestsSpecimen } from '@/components/dev/deployments/DatabaseMoveGuestsSpecimen';

/** Dev-only: the database Move's Guest section and re-share outcome. `?variant=review|review-failed|result|unfinished|wait`. */
export default function DatabaseMoveGuestsDevScreen() {
    const params = useLocalSearchParams<{ variant?: string }>();
    return <DatabaseMoveGuestsSpecimen variant={params.variant ?? 'review'} />;
}

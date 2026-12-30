import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { PLAN_CARD_SCENES, PlanCardSpecimen } from '@/components/dev/plans/PlanCardSpecimen';

/** Dev-only and without an account: the plan card. `?scene=waiting|askMe|oneText|…` shows one state, without it all of them. */
export default function PlanCardDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    if (!isDevRouteEnabled()) return null;
    return <PlanCardSpecimen scene={PLAN_CARD_SCENES.find(name => name === params.scene) ?? null} />;
}

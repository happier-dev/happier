import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { PLAN_TASK_SAVE_SCENES, PlanTaskSaveSpecimen } from '@/components/dev/plans/PlanTaskSaveSpecimen';

/** Dev-only and without an account: saving a plan's Tasks, in every state. `?scene=` picks one. */
export default function PlanTaskSaveDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    if (!isDevRouteEnabled()) return null;
    return <PlanTaskSaveSpecimen scene={PLAN_TASK_SAVE_SCENES.find(scene => scene === params.scene) ?? null} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { WORK_TASKS_SCENES, WorkTasksSavedSpecimen } from '@/components/dev/plans/WorkTasksSavedSpecimen';

/** Dev-only and without an account: what Work says after Save as tasks, in every state. `?scene=` picks one. */
export default function WorkTasksDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    if (!isDevRouteEnabled()) return null;
    return <WorkTasksSavedSpecimen scene={WORK_TASKS_SCENES.find(scene => scene === params.scene) ?? null} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { TaskPersonSpecimen } from '@/components/dev/taskPerson/TaskPersonSpecimen';

/** Dev-only: the top of a Task given to a person. `?scene=asked|askedHand|waiting|onIt|mine|gaveBack|returned|done`. */
export default function TaskPersonDevScreen() {
    const { scene } = useLocalSearchParams<{ scene?: string }>();
    return <TaskPersonSpecimen scene={scene} />;
}

import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { TaskPersonSpecimen } from '@/components/dev/taskPerson/TaskPersonSpecimen';

/** Dev-only: the top of a Task given to a person. `?scene=asked|askedHand|waiting|onIt|mine|gaveBack|working|follows|returned|done`; a working one shows the Session `&serverId=…&sessionId=…`. */
export default function TaskPersonDevScreen() {
    const { scene, serverId, sessionId } = useLocalSearchParams<{ scene?: string; serverId?: string; sessionId?: string }>();
    return <TaskPersonSpecimen scene={scene} session={serverId && sessionId ? { serverId, sessionId } : undefined} />;
}

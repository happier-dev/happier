import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { NEW_CHANGE_STATES, NewChangeSpecimen } from '@/components/dev/deployments/NewChangeSpecimen';
import { ProjectPageFrameSpecimen } from '@/components/dev/deployments/ProjectPageFrameSpecimen';

/** Dev-only: New test and New flag over fixture data. `?state=<one of NEW_CHANGE_STATES>`. */
export default function VisitorChangesDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    return <ProjectPageFrameSpecimen><NewChangeSpecimen state={NEW_CHANGE_STATES.find((candidate) => candidate === params.state) ?? 'test'} /></ProjectPageFrameSpecimen>;
}

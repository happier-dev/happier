import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ProjectPageFrameSpecimen } from '@/components/dev/deployments/ProjectPageFrameSpecimen';
import { VISITOR_VERSIONS_STATES, VisitorVersionsSpecimen } from '@/components/dev/deployments/VisitorVersionsSpecimen';

/** Dev-only: tests and flags of Insights over fixture data. `?state=<one of VISITOR_VERSIONS_STATES>`. */
export default function VisitorVersionsDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    return <ProjectPageFrameSpecimen><VisitorVersionsSpecimen state={VISITOR_VERSIONS_STATES.find((candidate) => candidate === params.state) ?? 'test'} /></ProjectPageFrameSpecimen>;
}

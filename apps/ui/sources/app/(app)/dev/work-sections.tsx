import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { GoalStatesSpecimen } from '@/components/dev/workSections/GoalStatesSpecimen';
import { WorkSectionsSpecimen } from '@/components/dev/workSections/WorkSectionsSpecimen';
import { WorkStatesSpecimen } from '@/components/dev/workSections/WorkStatesSpecimen';
import { WorkViewsSpecimen } from '@/components/dev/workSections/WorkViewsSpecimen';

/**
 * Dev-only: the Work tab's configuration sections (lab `convo-W9` / `P9`) through the real section frame;
 * `?scene=states` draws a coordinator's Work rows, Map and digest Recap states (lab V3 P1-C) from real owners;
 * `?scene=views` draws the views of a Session's work, narrow and wide,
 * and `?scene=pieces` those of a job with Tasks.
 */
export default function WorkSectionsDevScreen() {
    const params = useLocalSearchParams<{ scene?: string }>();
    if (params.scene === 'views') return <WorkViewsSpecimen />;
    if (params.scene === 'pieces') return <WorkViewsSpecimen pieces />;
    if (params.scene === 'job') return <WorkViewsSpecimen job />;
    if (params.scene === 'map') return <WorkViewsSpecimen map />;
    if (params.scene === 'timeline') return <WorkViewsSpecimen timeline />;
    if (params.scene === 'goal') return <GoalStatesSpecimen />;
    return params.scene === 'states' ? <WorkStatesSpecimen /> : <WorkSectionsSpecimen />;
}

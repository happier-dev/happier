import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { GoalStatesSpecimen } from '@/components/dev/workSections/GoalStatesSpecimen';
import { WideWorkSpecimen, WorkFlowSpecimen } from '@/components/dev/workSections/WorkFlowSpecimen';
import { WorkPieceVerbsSpecimen } from '@/components/dev/workSections/WorkPieceVerbsSpecimen';
import { WorkSectionsSpecimen } from '@/components/dev/workSections/WorkSectionsSpecimen';
import { WorkStatesSpecimen } from '@/components/dev/workSections/WorkStatesSpecimen';
import { WorkflowCardsSpecimen } from '@/components/dev/workSections/WorkflowCardsSpecimen';
import { WorkViewsSpecimen } from '@/components/dev/workSections/WorkViewsSpecimen';

/**
 * Dev-only: the Work tab's configuration sections (lab `convo-W9` / `P9`) through the real section frame;
 * `?scene=states` draws a coordinator's Work rows, Map and digest Recap states (lab V3 P1-C) from real owners;
 * `?scene=views` draws the views of a Session's work, narrow and wide,
 * `?scene=pieces` those of a job with Tasks, `?scene=waits` many that wait for one thing, `?scene=steps` pieces that count their steps and a job whose time to go is known, `?scene=cards` the small Workflow maps inside a Session, `?scene=wide` a job over the whole width, and `?scene=verbs` what can be done with several of its pieces.
 */
export default function WorkSectionsDevScreen() {
    const params = useLocalSearchParams<{ scene?: string; choice?: string; job?: string }>();
    if (params.scene === 'views') return <WorkViewsSpecimen />;
    if (params.scene === 'pieces') return <WorkViewsSpecimen pieces />;
    if (params.scene === 'job') return <WorkViewsSpecimen job />;
    if (params.scene === 'steps') return <WorkViewsSpecimen steps />;
    if (params.scene === 'waits') return <WorkViewsSpecimen waits />;
    if (params.scene === 'map') return <WorkViewsSpecimen map />;
    if (params.scene === 'flow') return <WorkFlowSpecimen job={params.job} />;
    if (params.scene === 'wide') return <WideWorkSpecimen />;
    if (params.scene === 'timeline') return <WorkViewsSpecimen timeline />;
    if (params.scene === 'verbs') return <WorkPieceVerbsSpecimen choice={params.choice} />;
    if (params.scene === 'cards') return <WorkflowCardsSpecimen />;
    if (params.scene === 'goal') return <GoalStatesSpecimen />;
    return params.scene === 'states' ? <WorkStatesSpecimen /> : <WorkSectionsSpecimen />;
}

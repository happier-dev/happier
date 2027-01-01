import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ExperimentPageSpecimen } from '@/components/dev/experiments/ExperimentPageSpecimen';
import { ExperimentsPageSpecimen } from '@/components/dev/experiments/ExperimentsPageSpecimen';
import { ExperimentVisitorsSpecimen } from '@/components/dev/experiments/ExperimentVisitorsSpecimen';
import { ExperimentProposalSpecimen, ExperimentStartSpecimen } from '@/components/dev/experiments/ExperimentStartSpecimen';

/** Dev-only: the page of one experiment and the window that starts one (agents-at-work lab, story 8). See the specimens for their scenes. */
export default function ExperimentDevScreen() {
    const params = useLocalSearchParams<{ scene?: string; view?: string; open?: string; paused?: string; window?: string; options?: string; page?: string; visitors?: string }>();
    return params.visitors ? <ExperimentVisitorsSpecimen part={params.visitors} option={params.options} /> : params.window === 'proposal' ? <ExperimentProposalSpecimen measured={params.options === '1'} /> : params.window ? <ExperimentStartSpecimen window={params.window} options={params.options === '1'} />
        : params.page ? <ExperimentsPageSpecimen page={params.page} />
        : <ExperimentPageSpecimen scene={params.scene} view={params.view} open={params.open} paused={params.paused === '1'} />;
}

import * as React from 'react';
import { ScrollView } from 'react-native';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { ExperimentQuestion } from './ExperimentQuestion';
import { ExperimentVisitorQuestion } from './ExperimentVisitorQuestion';
import { useExperimentAnswer } from './useExperimentAnswer';
import { useExperimentRunView } from './useExperimentRunView';
import { useExperimentVisitorAnswer } from './useExperimentVisitorAnswer';

/** What an experiment asks, where the Run lists its steps: the same question as on the experiment's page, with the same answers. */
export function ExperimentQuestionStep(props: Readonly<{
    run: WorkflowRunSummaryV1;
    accountLifetime: ServerAccountScopeLifetime;
    title: string;
    definition: WorkflowDefinitionV1 | null;
    canAnswer: boolean;
    /** The ordinary review of the step, for a Run whose question can't be read. */
    fallback: React.ReactElement;
}>) {
    const { run, accountLifetime, title, definition, canAnswer, fallback } = props;
    const { view, experiment, failure } = useExperimentRunView({ run, accountLifetime, title, maxTries: null, definition });
    const answering = useExperimentAnswer({ experiment, accountLifetime, canAnswer });
    const visitorAnswering = useExperimentVisitorAnswer({ experiment, accountLifetime, canAnswer });
    const item = view?.tries.find((candidate) => candidate.id === view.asksAfterId);
    const now = view?.visitors?.now;
    if (!item && now?.kind !== 'question' && (view !== null || failure !== null)) return fallback;
    return (
        <ScrollView testID="experiment-question-step">
            {view && item ? <ExperimentQuestion {...answering} view={view} item={item} />
                : now?.kind === 'question' ? <ExperimentVisitorQuestion {...visitorAnswering} question={now} beside={false} /> : <PageLoadingRows testID="experiment-question-loading" />}
        </ScrollView>
    );
}

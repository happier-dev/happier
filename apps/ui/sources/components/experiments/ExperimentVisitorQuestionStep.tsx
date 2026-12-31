import * as React from 'react';
import { ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { ExperimentVisitorQuestion } from './ExperimentVisitorQuestion';
import { useExperimentRunView } from './useExperimentRunView';
import { useExperimentVisitorAnswer } from './useExperimentVisitorAnswer';

/** The question of a round where the Run lists its steps: the same one as on the experiment's page, with its pictures and answers. */
export function ExperimentVisitorQuestionStep(props: Readonly<{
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
    const answering = useExperimentVisitorAnswer({ experiment, accountLifetime, canAnswer });
    const now = view?.visitors?.now;
    if (now?.kind !== 'question' && (view !== null || failure !== null)) return fallback;
    return (
        <ScrollView testID="experiment-visitor-question-step" contentContainerStyle={styles.body}>
            {now?.kind === 'question' ? <ExperimentVisitorQuestion {...answering} question={now} beside={false} /> : <PageLoadingRows testID="experiment-visitor-question-loading" />}
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: { padding: theme.space.s16 },
}));

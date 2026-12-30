import * as React from 'react';
import { View } from 'react-native';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { StyleSheet } from 'react-native-unistyles';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { ExperimentNow } from './ExperimentNow';
import { ExperimentPath } from './ExperimentPath';
import { useExperimentRunView } from './useExperimentRunView';

const PATH_HEIGHT_PX = 200;

/**
 * An experiment inside the conversation it came from: its path, and what happens now. Until it can be read, `fallback`
 * stands. The notice of its end leaves the path out (no `onOpen`): the card of the start draws it a few lines above.
 */
export const ExperimentRunSummary = React.memo(function ExperimentRunSummary(props: Readonly<{
    run: WorkflowRunSummaryV1;
    accountLifetime: ServerAccountScopeLifetime;
    title: string;
    fallback: React.ReactNode;
    /** Opens the experiment at one of its tries. */
    onOpen?: (tryId: string) => void;
}>) {
    const { view } = useExperimentRunView({ run: props.run, accountLifetime: props.accountLifetime, title: props.title, maxTries: null });
    if (view === null) return <>{props.fallback}</>;
    return (
        <View testID="experiment-summary" style={styles.root}>
            {view.before.value === null || props.onOpen === undefined ? null : <View style={styles.path}><ExperimentPath small view={view} openId={null} onOpen={props.onOpen} /></View>}
            <ExperimentNow view={view} />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s16, paddingTop: theme.space.s4 },
    path: { height: PATH_HEIGHT_PX },
}));

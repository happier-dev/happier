import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useAsyncCommand } from '@/hooks/ui/useAsyncCommand';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { t } from '@/text';

import { useSessionWorkSources } from './sessionWorkSources';
import type { WorkWorkflowCapacityRetry } from './workProjection';

export function WorkflowCapacityRetryLine({ retry }: Readonly<{ retry: WorkWorkflowCapacityRetry }>) {
    const lifetime = useSessionWorkSources()?.operationBinding;
    const sameScope = areServerAccountScopesEqual(lifetime?.scope, retry);
    const mounted = useMountedRef();
    const [error, setError] = React.useState<string | null>(null);
    const [loading, submit] = useAsyncCommand(async () => {
        if (!sameScope || !lifetime?.isCurrent()) return;
        try {
            await createWorkflowRunDetailActions({ accountLifetime: lifetime }).editRunCapacity({
                runId: retry.runId, workCapacityShare: retry.requested,
            });
            if (mounted.current && lifetime.isCurrent()) setError(null);
        } catch (failure) {
            if (failure instanceof WorkflowActionError && isActionApprovalDeclinedErrorCode(failure.rawCode)) return;
            if (mounted.current && lifetime.isCurrent()) setError(resolveWorkflowProblemPresentation(failure, 'run').message);
        }
    });
    return <View style={styles.line}>
        <Text variant="meta" style={styles.text}>{retry.requested === null
            ? t('sessionWork.workflowCapacity.pendingLift', { confirmed: retry.confirmed })
            : t('sessionWork.workflowCapacity.pending', { requested: retry.requested, confirmed: retry.confirmed })}</Text>
        {sameScope ? <RoundButton testID={`session-work-capacity-retry:${retry.runId}`} size="small" display="secondary"
            title={t('sessionWork.workflowCapacity.retry')} loading={loading} onPress={submit} /> : null}
        {error ? <Text variant="meta" style={styles.error} accessibilityRole="alert">{error}</Text> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    line: {
        alignItems: 'flex-start', gap: theme.space.s8, paddingBottom: theme.space.s10,
        paddingLeft: HAPPIER_WORK_PANE_METRICS.rowTitleInsetPx, paddingRight: HAPPIER_WORK_PANE_METRICS.rowInsetPx,
    },
    text: { color: theme.colors.text.secondary },
    error: { color: theme.colors.state.danger.foreground },
}));

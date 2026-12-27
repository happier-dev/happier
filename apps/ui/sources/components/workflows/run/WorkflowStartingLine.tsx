import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { Text } from '@/components/ui/text/Text';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { t } from '@/text';
import type { WorkflowPendingRunApproval, WorkflowPendingRunStop } from './useWorkflowRunNowController';
import type { WorkflowRunPendingComputer } from './resolveWorkflowRunPresetMachine';
import { useWorkflowRunComputerStart } from '../presentation/useWorkflowRunComputerStart';

/**
 * The start panel's line while a sent start waits. A computer that is made or woken for it speaks in the same words
 * the Run itself uses later. Unless the Home makes it,
 * the Run reaches it from this page only, and the line says so.
 */
export function WorkflowStartingLine(props: Readonly<{
    serverId: string | null;
    computer: WorkflowRunPendingComputer | null;
    /** The computer the start was sent to, once it is known. */
    machineId: string | null;
    testID: string;
    style: StyleProp<TextStyle>;
    stop?: WorkflowPendingRunStop | null;
}>): React.ReactElement {
    const computerStart = useWorkflowRunComputerStart(props.serverId,
        props.computer === null && props.machineId === null ? null : { id: props.computer?.requestId ?? '', state: 'queued', machineId: props.machineId }, true);
    const keepOpen = props.computer?.keepOpenFor === undefined ? null : t('managedMachines.creation.keepOpen', { name: props.computer.keepOpenFor });
    const line = (
        <Text testID={props.testID} accessibilityLiveRegion="polite" style={props.style}>
            {[computerStart ?? t('workflows.start.starting'), keepOpen].filter(Boolean).join('\n')}
        </Text>
    );
    return props.stop ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            {line}
            <WorkflowPendingRunStopButton {...props.stop} kind="request" />
        </View>
    ) : line;
}

export function WorkflowPendingRunStopButton(props: WorkflowPendingRunStop & Readonly<{ kind: 'request' | 'run' }>): React.ReactElement {
    const title = props.kind === 'request' ? t('approvals.cancelRequest') : t('workflows.run.stop');
    return <SectionActionButton
        testID={`workflow-runs:now:starting-computer:${props.runId}:stop`}
        title={title}
        accessibilityLabel={title}
        loading={props.cancelling}
        onPress={props.cancel}
    />;
}

export function WorkflowPendingRunApprovalNotice(props: Readonly<{
    approval: WorkflowPendingRunApproval | null | undefined;
    testID: string;
}>): React.ReactElement | null {
    const { approval, testID } = props;
    if (!approval?.waiting) return null;
    return (
        <View style={styles.approval}>
            <ActionApprovalPendingNotice
                testID={testID}
                presentation="line"
                message={t('approvals.waitingForYou')}
                onOpenApproval={approval.reopen}
            />
            <SectionActionButton
                testID={`${testID}-cancel`}
                title={t('approvals.cancelRequest')}
                loading={approval.cancelling}
                onPress={approval.cancel}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    approval: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
}));

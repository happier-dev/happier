import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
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
}>): React.ReactElement {
    const computerStart = useWorkflowRunComputerStart(props.serverId,
        props.computer === null && props.machineId === null ? null : { id: props.computer?.requestId ?? '', state: 'queued', machineId: props.machineId }, true);
    const keepOpen = props.computer?.keepOpenFor === undefined ? null : t('managedMachines.creation.keepOpen', { name: props.computer.keepOpenFor });
    return (
        <Text testID={props.testID} accessibilityLiveRegion="polite" style={props.style}>
            {[computerStart ?? t('workflows.start.starting'), keepOpen].filter(Boolean).join('\n')}
        </Text>
    );
}

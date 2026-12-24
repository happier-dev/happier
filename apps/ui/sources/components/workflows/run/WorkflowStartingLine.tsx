import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useWorkflowRunComputerStart } from '../presentation/useWorkflowRunComputerStart';

/**
 * The start panel's line while a sent start waits. A computer that is made or woken for it speaks in the same words
 * the Run itself uses later.
 */
export function WorkflowStartingLine(props: Readonly<{
    serverId: string | null;
    computerRequestId: string | null;
    /** The computer the start was sent to, once it is known. */
    machineId: string | null;
    testID: string;
    style: StyleProp<TextStyle>;
}>): React.ReactElement {
    const computerStart = useWorkflowRunComputerStart(props.serverId,
        props.computerRequestId === null && props.machineId === null ? null : { id: props.computerRequestId ?? '', state: 'queued', machineId: props.machineId }, true);
    return (
        <Text testID={props.testID} accessibilityLiveRegion="polite" style={props.style}>
            {computerStart ?? t('workflows.start.starting')}
        </Text>
    );
}

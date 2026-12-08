import * as React from 'react';
import { View, useWindowDimensions } from 'react-native';
import type { WorkflowRunStartRequestV1, WorkflowRunStartResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { WorkflowProjectTargetControl } from '../editor/WorkflowProjectTargetControl';
import { WorkflowStartDetailsBody } from './WorkflowStartDetails';
import { WorkflowStartPicker, type WorkflowStartReference } from './WorkflowStartPicker';

type Props = Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    subject: NonNullable<WorkflowRunStartRequestV1['subject']>;
    onClose: () => void;
    onStarted: (result: WorkflowRunStartResultV1, serverId: string) => void;
}>;

/** Reuse the standard picker, placement and review for the admitted Triage row. */
export function WorkflowSubjectStart({ accountLifetime, subject, onClose, onStarted }: Props) {
    const [target, setTarget] = React.useState<WorkflowAuthoringTarget | null>(null);
    const [selection, setSelection] = React.useState<WorkflowStartReference | null>(null);
    const selected = React.useRef(false);
    const { height } = useWindowDimensions();
    const project = target && isWorkflowProjectTarget(target) && target.directory ? target : null;
    const select = React.useCallback((next: WorkflowStartReference) => {
        selected.current = true;
        setSelection(next);
    }, []);
    const closePicker = React.useCallback(() => {
        // The picker closes when it hands off a reference. Keep the dialog for that reference's review.
        if (!selected.current) onClose();
    }, [onClose]);
    const placement = <WorkflowProjectTargetControl target={target} machineEditable
        accountLifetime={accountLifetime} machineName={null} onChange={setTarget}
        presentation="chip" testIDPrefix="workflow-subject-start:project" />;

    return selection ? <View style={{ minHeight: height * 0.6 }}>
        <WorkflowStartDetailsBody source={selection.source} subject={subject}
            project={selection.repositoryProject ?? project} accountLifetime={accountLifetime}
            intentKey={JSON.stringify([subject.entryRef, subject.sourceInstanceId])} onStarted={onStarted}>
            {selection.repositoryProject ? null : placement}
        </WorkflowStartDetailsBody>
    </View> : <View>
        {placement}
        <WorkflowStartPicker accountLifetime={accountLifetime} repositoryProject={project} maxHeight={height * 0.6}
            onSelectReference={select} onRequestClose={closePicker} />
    </View>;
}

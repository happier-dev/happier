import * as React from 'react';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WorkflowStartPlacementPicker } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import type { PopoverAnchor } from '@/components/ui/popover';
import { SELECTION_LIST_MODAL_MAX_HEIGHT } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';
import { projectAcceptedWorkflowRunTarget } from '@/sync/domains/workflows/projectAcceptedWorkflowRunTarget';

function WorkflowRunPlacementSelection(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    settle(project: WorkflowProjectTargetV1): void;
}>) {
    const [target, setTarget] = React.useState<WorkflowAuthoringTarget | null>(null);
    const latestTarget = React.useRef(target);
    const picker = target === null ? 'machine' : 'folder';
    return <WorkflowStartPlacementPicker
        key={picker}
        picker={picker}
        accountLifetime={props.lifetime}
        target={target}
        machineEditable
        machineName={null}
        machineHomeDir={null}
        testIDPrefix="workflow-run-placement"
        onChange={choice => {
            latestTarget.current = choice;
            setTarget(choice);
        }}
        args={{ maxHeight: SELECTION_LIST_MODAL_MAX_HEIGHT, presentation: 'sheet', inline: true,
            requestClose: () => {
                const choice = latestTarget.current;
                // Machine selection can await requester directories. Its onChange advances the picker.
                if (picker === 'folder' && choice && isWorkflowProjectTarget(choice)) {
                    props.settle(projectAcceptedWorkflowRunTarget(choice));
                }
            },
        }}
    />;
}

/** Presents the Run composer's placement choices without starting or admitting a Run. */
export function presentWorkflowRunPlacementSelection(
    lifetime: ServerAccountScopeLifetime,
    anchor?: PopoverAnchor,
) {
    const deferred = createDeferredOnce<WorkflowProjectTargetV1 | null>();
    let modalId = '';
    let closed = false;
    const settle = (choice: WorkflowProjectTargetV1 | null) => {
        if (closed) return;
        closed = true;
        deferred.resolve(choice);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle(null);
    modalId = Modal.show({
        component: WorkflowRunPlacementSelection,
        props: { lifetime, settle },
        chrome: createAnchoredPickerChrome({ title: t('newSession.selectWorkingDirectoryTitle'), anchor }),
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}

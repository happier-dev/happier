import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { setWorkflowDefaultField } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import type { WorkflowBlockEditActionContext } from '../editor/workflowBlockEditActions';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { WorkflowProjectTargetControl, type WorkflowProjectTargetControlHandle, type WorkflowWhereWorkspace } from '../editor/WorkflowProjectTargetControl';
import { WorkflowMachinePresetReviewProvider } from '../editor/WorkflowRunEndEffectField';
import { WorkflowSuiteSizes } from './WorkflowSuiteSizes';

const readWorkspace = (draft: WorkflowEditorDraft) => draft.defaults.workspace;
const readConversation = (draft: WorkflowEditorDraft) => draft.defaults.conversation;

/** What the suite runs on, as chips on the page: its browser sizes, and the place, through the workflow's one Where owner, its Workspace choice included. */
export function WorkflowSuitePlace(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: WorkflowBlockEditActionContext['onChange'];
    editable: boolean;
    whereRef: React.RefObject<WorkflowProjectTargetControlHandle | null>;
    target: Pick<React.ComponentProps<typeof WorkflowProjectTargetControl>, 'accountLifetime' | 'target' | 'machineName' | 'machines' | 'machineHomeDir' | 'onChange'>;
    project: React.ComponentProps<typeof WorkflowSuiteSizes>['project'];
    testIDPrefix: string;
}>): React.ReactElement {
    const { draftStore, editable, onChange } = props;
    const value = useWorkflowEditorSelector(draftStore, readWorkspace);
    const conversation = useWorkflowEditorSelector(draftStore, readConversation);
    const workspace = React.useMemo((): WorkflowWhereWorkspace => ({
        value, ...(editable ? { onChange: (next) => onChange(setWorkflowDefaultField(draftStore.get(), 'workspace', next)) } : {}),
    }), [draftStore, editable, onChange, value]);
    return (
        <WorkflowMachinePresetReviewProvider draftStore={draftStore}>
            <View style={styles.row}>
                <WorkflowSuiteSizes draftStore={draftStore} onChange={onChange} editable={editable} accountLifetime={props.target.accountLifetime} project={props.project} testIDPrefix={props.testIDPrefix} />
                <WorkflowProjectTargetControl {...props.target} conversation={conversation} purpose="workflow" presentation="chip" ref={props.whereRef} workspace={workspace} testIDPrefix={props.testIDPrefix} />
            </View>
        </WorkflowMachinePresetReviewProvider>
    );
}

// A place nobody can change here is one chip, which keeps its own width.
const styles = StyleSheet.create((theme) => ({ row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 } }));

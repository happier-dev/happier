import * as React from 'react';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextAgentEdit, CurrentUiContextAgentEditOutcome } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { workflowSideChatRecord } from '../authoring/useWorkflowAgentAuthoring';
import type { WorkflowEditorView } from './WorkflowEditorBody';

const readName = (draft: WorkflowEditorDraft) => draft.name;
const readUntitled = (draft: WorkflowEditorDraft) => draft.purpose === 'suite' ? 'workflowSuites.page.newSuite' as const : 'workflows.page.untitled' as const;
const readDraftId = (draft: WorkflowEditorDraft) => draft.draftId;

/** The last edit a Session's agent made in this draft. Its Undo and Redo are the editor's own history. */
export type WorkflowEditorAgentEdit = Readonly<{
    sourceGeneration: number;
    draftId: string;
    sessionId: string;
    state: CurrentUiContextAgentEdit['state'];
    /** The revision the agent's edit made. It names that edit through its Undo and Redo. */
    editRevision: number;
    /** The draft revision it left. Any later edit is newer, and the offer ends. */
    revision: number;
    changedBlockIds: readonly string[];
}>;

/** The mounted editor lends its address; reads and edits retain the existing draft Action owner. */
export function WorkflowEditorCurrentContext(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    scope: EntityDragScopeV1 | null;
    workflowId?: string;
    view: WorkflowEditorView;
    selectedBlockId: string | null;
    agentEdit: WorkflowEditorAgentEdit | null;
    settleAgentEdit: (edit: WorkflowEditorAgentEdit, direction: 'undo' | 'redo') => Promise<CurrentUiContextAgentEditOutcome>;
}>): null {
    const name = useWorkflowEditorSelector(props.draftStore, readName);
    const draftId = useWorkflowEditorSelector(props.draftStore, readDraftId);
    const untitled = useWorkflowEditorSelector(props.draftStore, readUntitled);
    const serverId = props.scope?.serverId;
    const accountId = props.scope?.accountId;
    const { workflowId, view, selectedBlockId, agentEdit, settleAgentEdit } = props;
    const enrichment = React.useMemo(() => serverId && accountId ? {
        ...(workflowId === undefined ? {} : { recordRef: workflowSideChatRecord(workflowId) }),
        recordScope: { serverId, accountId },
        entity: {
            kind: 'workflow',
            label: name.trim() || t(untitled),
            reference: { scope: { serverId, accountId }, draftId, view, selectedBlockId,
                ...(workflowId === undefined ? {} : { workflowId }) },
        },
        ...(agentEdit === null ? {} : { agentEdit: {
            sessionId: agentEdit.sessionId,
            state: agentEdit.state,
            icon: 'tree-structure' as const,
            title: agentEdit.changedBlockIds.length > 0
                ? t('sideChat.agentEdit.stepsChanged', { count: agentEdit.changedBlockIds.length }) : t('workflows.editor.history.agent'),
            detail: t('sideChat.agentEdit.inYourDraft'),
            undo: () => settleAgentEdit(agentEdit, 'undo'),
            redo: () => settleAgentEdit(agentEdit, 'redo'),
        } }),
    } : null, [serverId, accountId, draftId, name, untitled, workflowId, view, selectedBlockId, agentEdit, settleAgentEdit]);
    usePublishCurrentUiContext(enrichment);
    return null;
}

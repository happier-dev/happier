import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
    findWorkflowBlock,
    findWorkflowBlockListRef,
    updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { workflowIssuesForBlock, type WorkflowDraftValidation } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
    isWorkflowSandboxSessionPlacement,
    isWorkflowTriggerProject,
    type WorkflowAuthoringTarget,
} from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';

import { WorkflowActionBlockEditor } from '../WorkflowActionBlockEditor';
import type { WorkflowBlockAction } from '../WorkflowBlockActionsMenu';
import { type WorkflowEditorDraftStore, useWorkflowEditorSelector } from '../workflowEditorDraftStore';
import { collectWorkflowFieldIssueTexts, formatWorkflowIssueText } from '../workflowIssueText';
import { WorkflowNestedWorkflowBlockEditor } from '../WorkflowNestedWorkflowBlockEditor';
import { WorkflowWaitBlockEditor } from '../WorkflowWaitBlockEditor';

import { WorkflowStepIoCodeTab } from './WorkflowStepIoCodeTab';
import { WorkflowStepIoStepTab } from './WorkflowStepIoStepTab';

const readDraft = (draft: WorkflowEditorDraft) => draft;
const NO_ACTIONS: readonly WorkflowBlockAction[] = Object.freeze([]);

/** The blocks written on a Step tab; the others (a lane, a condition, a Finish) are all settings. */
export function workflowBlockHasStepTab(kind: WorkflowBlock['kind'] | null | undefined): boolean {
    return kind === 'step' || kind === 'code' || kind === 'action' || kind === 'workflow' || kind === 'wait';
}

type WorkflowStepIoEditorTabProps = Omit<React.ComponentProps<typeof WorkflowStepIoStepTab>, 'inspector'> & Readonly<{
    readInspector: () => React.ComponentProps<typeof WorkflowStepIoStepTab>['inspector'];
    projectTarget?: WorkflowAuthoringTarget | null | undefined;
    machineLabel?: string | null | undefined;
    resolveActionFieldOptions?: ResolveSessionActionFieldOptions;
}>;

/** Both authoring surfaces offer the same editor for the same block kind. */
export function workflowStepIoEditorTab(
    kind: WorkflowBlock['kind'] | null,
    props: WorkflowStepIoEditorTabProps,
): (() => React.ReactElement) | null {
    if (!workflowBlockHasStepTab(kind)) return null;
    if (kind === 'step') return () => <WorkflowStepIoStepTab {...props} inspector={props.readInspector()} />;
    if (kind === 'code') {
        const { projectTarget, machineLabel, draftStore, blockId, onChange, editable, testIDPrefix } = props;
        const sandbox = projectTarget != null && isWorkflowTriggerProject(projectTarget)
            && isWorkflowSandboxSessionPlacement(projectTarget.sessionPlacement);
        return () => <WorkflowStepIoCodeTab
            draftStore={draftStore}
            blockId={blockId}
            onChange={onChange}
            editable={editable}
            placement={sandbox ? 'sandbox' : 'machine'}
            machineLabel={machineLabel ?? null}
            testIDPrefix={testIDPrefix}
        />;
    }
    return () => <WorkflowStepIoBlockTab {...props} />;
}

/**
 * The Step I/O overlay's centre tab for an Action, a Run a workflow step and a Wait (lab wcv2 `io-blocks-action`,
 * `io-blocks-workflow`, `io-blocks-wait`): what the List writes in the block's row, through the same editors. The
 * overlay's head names the block, so no heading, number or menu repeats here.
 */
function WorkflowStepIoBlockTab(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    onChange: (next: WorkflowEditorDraft) => void;
    readValidation: (draft: WorkflowEditorDraft) => WorkflowDraftValidation;
    revealIssues: boolean;
    composerCustody: WorkflowAuthoringComposerCustody;
    composerScope: AuthoringComposerScope;
    resolveActionFieldOptions?: ResolveSessionActionFieldOptions;
    editable: boolean;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const { draftStore, blockId, onChange, editable, testIDPrefix } = props;
    const draft = useWorkflowEditorSelector(draftStore, readDraft);
    const block = findWorkflowBlock(draft, blockId);
    const write = React.useCallback((next: WorkflowBlock) => onChange(
        updateWorkflowBlock(draftStore.get(), blockId, (current) => current.kind === next.kind ? next : current),
    ), [blockId, draftStore, onChange]);
    if (block === null) return null;

    const issues = props.revealIssues && editable ? workflowIssuesForBlock(props.readValidation(draft), blockId, draft) : [];
    const page = {
        heading: false, ordinal: 0, total: 0, actions: NO_ACTIONS,
        // The open step is the one being written: its fields are their controls, not their summaries.
        selected: editable, editable, onSelect: noop, testIDPrefix,
    } as const;
    const body = block.kind === 'action' ? (
        <WorkflowActionBlockEditor {...page} block={block} draft={draft} onChangeBlock={write} composerScope={props.composerScope}
            fieldIssues={collectWorkflowFieldIssueTexts(issues, draft)}
            {...(props.resolveActionFieldOptions === undefined ? {} : { resolveFieldOptions: props.resolveActionFieldOptions })} />
    ) : block.kind === 'workflow' ? (
        <WorkflowNestedWorkflowBlockEditor {...page} block={block} draft={draft} onChangeBlock={write} composerScope={props.composerScope}
            fieldIssues={collectWorkflowFieldIssueTexts(issues, draft)} />
    ) : block.kind === 'wait' ? (
        <View style={styles.prompt}>
            <Text style={styles.label}>{t(block.dateOnly === true ? 'workflows.page.descriptionLabel' : 'workflows.run.stepIo.prompt')}</Text>
            <WorkflowWaitBlockEditor {...page} block={block} onChangeBlock={write}
                composerScope={props.composerScope} composerCustody={props.composerCustody}
                inLane={findWorkflowBlockListRef(draft, blockId)?.kind !== 'root'}
                issue={issues[0] === undefined ? null : formatWorkflowIssueText(issues[0], draft)} />
        </View>
    ) : null;
    return body === null ? null : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.root} keyboardShouldPersistTaps="handled" testID={`${testIDPrefix}-step`}>
            {body}
        </ScrollView>
    );
}

function noop(): void {}

const styles = StyleSheet.create((theme) => ({
    scroll: { flex: 1, minHeight: 0 },
    root: { paddingBottom: theme.space.s24 },
    prompt: { padding: theme.space.s16, gap: theme.space.s8 },
    label: { ...Typography.variant('body', 'medium'), color: theme.colors.text.secondary },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { findWorkflowBlock, setWorkflowStepTimeout } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { WorkflowBlockListEditor } from '@/components/workflows/editor/WorkflowBlockListEditor';
import { createWorkflowEditorReadable, useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '@/components/workflows/editor/workflowEditorDraftStore';
import { WorkflowDocumentGridContext } from '@/components/workflows/editor/workflowEditorStyles';
import { useWorkflowEditorComposerCustody } from '@/components/workflows/editor/useWorkflowEditorComposerCustody';
import { useWorkflowCardModal } from '@/components/workflows/run/useWorkflowCardModal';
import { useWorkflowPromptFocus } from '@/components/workflows/editor/useWorkflowPromptFocus';
import { WORKFLOW_STACKED_LABEL_TRACK, WorkflowKindCardLabelTrack } from '@/components/workflows/editor/WorkflowStepDataEditor';
import { WorkflowStepFailureOptions } from '@/components/workflows/editor/WorkflowStepFailureOptions';
import { WorkflowStepTimeoutField } from '@/components/workflows/editor/WorkflowStepInspector';
import { validateWorkflowEditorPage } from '@/components/workflows/screens/WorkflowEditorBody';
import { useWorkflowAuthoringHost } from '@/components/workflows/screens/useWorkflowAuthoringHost';
import type { CustomModalInjectedProps } from '@/modal/types';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { AT_ONCE, buildViewCheckWrite, splitCheckLookStep, type CheckLookStep, type ViewCheckSource, type ViewCheckValue } from './viewCheck';

const TEST_ID = 'view-check-look';
const nothing = () => {};
const wholeDraft = (draft: WorkflowEditorDraft) => draft;

/** The one step of a Home check's Workflow that an Agent works on; a saved prompt keeps its place in it. */
function readAgentBlocks(investigation: ViewCheckValue['investigation']): CheckLookStep[] {
    if (!investigation) return [];
    if ('step' in investigation) return [investigation.step];
    const saved = 'savedResponse' in investigation ? investigation.savedResponse : null;
    return saved?.kind === 'prompt' ? [{ ...saved.step, promptArtifactId: saved.promptArtifactId }] : [];
}

/**
 * The Agent that looks into a crossing, as the card any Agent step has: who it is, what it is told and what it may do.
 * It stands in the check as it would be saved, so the number the check read can be put into the words.
 */
export function CheckLookAgent(props: Readonly<{
    source: ViewCheckSource;
    /** The Home looks at the number, so this step stands in a Workflow of its own. */
    home: boolean;
    value: ViewCheckValue;
    /** The Agent's own block in the check; one that was saved keeps the id it had. */
    stepId: string;
    machineId: string;
    lifetime: ServerAccountScopeLifetime | null;
    onChange: (step: CheckLookStep) => void;
}>) {
    const { stepId, machineId, lifetime, onChange } = props;
    const [store] = React.useState(() => {
        // A limit that isn't typed yet changes nothing about what the Agent is told.
        const check = props.home ? null : buildViewCheckWrite(props.source, { ...props.value, limit: props.value.limit ?? 0, care: AT_ONCE }, machineId);
        return createWorkflowEditorReadable(buildWorkflowEditorDraftFromDefinition({ draftId: randomUUID(), name: '',
            definition: check?.ready ? check.write.target.definition : { version: 1, inputs: [], defaults: {}, blocks: readAgentBlocks(props.value.investigation) } }));
    });
    const change = React.useCallback((next: WorkflowEditorDraft) => {
        store.set(next);
        const block = findWorkflowBlock(next, stepId);
        if (block?.kind !== 'step') return;
        onChange(splitCheckLookStep(block).step);
    }, [store, stepId, onChange]);
    const serverId = lifetime?.scope.serverId ?? null;
    const project = React.useMemo(() => ({ machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 }), [machineId]);
    const host = useWorkflowAuthoringHost({ projectTarget: project, serverId });
    const draft = useWorkflowEditorSelector(store, wholeDraft);
    const blockIds = React.useMemo(() => [stepId], [stepId]);
    const { registerPromptRef, requestPromptFocus } = useWorkflowPromptFocus();
    const custody = useWorkflowEditorComposerCustody({ readDraft: store.get, draftId: draft.draftId, blockIds, scope: host.composerScope,
        editable: true, onChange: change, onSelect: nothing, focusPrompt: requestPromptFocus });
    const validation = validateWorkflowEditorPage(draft, { stagedAttachments: custody.readStagedAttachments(), authoringFacts: host.authoringFacts });
    // Who would look is the Agent the person usually works with, once this computer says which it has.
    const usual = host.authoringFacts.contextualDefaultAgentTarget;
    const step = findWorkflowBlock(draft, stepId);
    const unchosen = step?.kind === 'step' && step.execution?.agentTarget === undefined && step.execution?.participant === undefined;
    React.useEffect(() => {
        if (!unchosen || usual == null) return;
        const current = store.get();
        change({ ...current, blocks: current.blocks.map(block => block.kind === 'step' && block.id === stepId
            ? { ...block, execution: { ...block.execution, agentTarget: usual } } : block) });
    }, [unchosen, usual, store, stepId, change]);
    const [options, setOptions] = React.useState(false);
    const optionsRef = React.useRef<View | null>(null);
    const optionProps = React.useMemo(() => ({ store, stepId, onChange: change }), [store, stepId, change]);
    useWorkflowCardModal({ open: options, component: CheckLookOptions, title: t('viewChecks.lookInto'), testID: `${TEST_ID}-options`,
        props: optionProps, phonePresentation: 'sheet', focusReturnRef: optionsRef, onRequestClose: () => setOptions(false) });
    return <View testID={TEST_ID}>
        <WorkflowDocumentGridContext.Provider value="compact">
            <WorkflowBlockListEditor draft={draft} readDraft={store.get} list={ROOT} blocks={draft.blocks} depth={0} selectedBlockId={stepId} onlyBlockId={stepId} onlyBlockHeading={false}
                validation={validation} revealIssues={false} composerScope={host.composerScope} composerCustody={custody} onChange={change} onSelect={nothing}
                onCustomize={(_id, anchorRef) => { optionsRef.current = anchorRef.current; setOptions(true); }} editingBlockId={options ? null : undefined}
                registerPromptRef={registerPromptRef} authoringFacts={host.authoringFacts} testIDPrefix={TEST_ID} />
        </WorkflowDocumentGridContext.Provider>
    </View>;
}

/** What else can be said about a step nothing follows: how often it tries again, and how long it may take. */
function CheckLookOptions(props: CustomModalInjectedProps & Readonly<{ store: WorkflowEditorDraftStore; stepId: string; onChange: (next: WorkflowEditorDraft) => void }>) {
    const { store, stepId, onChange } = props;
    const draft = useWorkflowEditorSelector(store, wholeDraft);
    const step = findWorkflowBlock(draft, stepId);
    if (step?.kind !== 'step') return null;
    return <WorkflowKindCardLabelTrack.Provider value={WORKFLOW_STACKED_LABEL_TRACK}>
        <View style={styles.options}>
            <WorkflowStepFailureOptions draft={draft} block={step} onChange={onChange} retryOnly testIDPrefix={`${TEST_ID}-options`} />
            <WorkflowStepTimeoutField timeoutMs={step.timeoutMs} onChange={timeoutMs => onChange(setWorkflowStepTimeout(draft, stepId, timeoutMs))} testIDPrefix={`${TEST_ID}-options`} />
        </View>
    </WorkflowKindCardLabelTrack.Provider>;
}

const ROOT = { kind: 'root' } as const;

const styles = StyleSheet.create(theme => ({
    options: { gap: theme.space.s16, paddingHorizontal: theme.space.s20, paddingTop: theme.space.s12, paddingBottom: theme.space.s20 },
}));

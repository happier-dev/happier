import * as React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { computeExistingSessionComposerInputMaxHeight } from '@/components/sessions/agentInput/inputMaxHeight';
import { resolveSessionAuthoringAgentId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { useSessionAuthoringEngineSummary } from '@/components/sessions/authoring/controls/SessionAuthoringControls';

import { Text } from '@/components/ui/text/Text';
import {
    ScopedAuthoringComposer,
    type AuthoringComposerScope,
    type ScopedAuthoringComposerHandle,
    type ScopedAuthoringDocument,
} from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type {
    AuthoringComposerCustodyEntry,
    WorkflowAuthoringComposerCustody,
} from '@/components/sessions/authoring/authoringComposerCustody';
import { t } from '@/text';

import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { WorkflowStep, WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowAuthoringEngineChoice } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { resolveWorkflowUnnamedHeading, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { readAuthoredSessionModelRef } from '@/sync/domains/teams/teamCredentialProviderModelSelection';

import {
    readWorkflowStepRunsIn,
    resolveEffectiveWorkflowStepExecution,
    type WorkflowDraftValidation,
    workflowIssuesForBlock,
    workflowStepWritesIntoExistingSession,
} from '@/sync/domains/workflows/workflowAuthoring';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockHeading, type WorkflowBlockNameEditor } from './WorkflowBlockHeading';
import { WorkflowKindCard } from './WorkflowKindCard';
import { WorkflowInsertButton } from './workflowInsertChip';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowStepDataEditor } from './WorkflowStepDataEditor';
import { formatWorkflowIssueText } from './workflowIssueText';
import { WorkflowStepEngineChip, WorkflowStepOptionChips } from './WorkflowStepCardChips';
import { formatWorkflowWorkspaceLabel } from './WorkflowContinuityControls';
import { useWorkflowStepOptionsSummary } from './useWorkflowStepOptionsSummary';
import type { WorkflowStepRowPresentation } from './workflowActionRowPresentation';
import { WorkflowStepSessionDropZone, type WorkflowSessionDrop } from './WorkflowStepSessionDropZone';
import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { createWorkflowPromptSuggestions, resolveWorkflowPromptReferenceStates } from './workflowPromptSuggestions';
import { WorkflowEventValueContext } from './WorkflowEventValueContext';

/**
 * One repeatable authored step (07 S7, 04 §4.3; round 1116b step options A): a stable ordinal, a
 * prompt-derived label, and the editor's one card. Its header is the engine chip (quiet while the
 * step inherits it) with Insert at the top right; its body is the prompt in the real composer; its
 * foot holds only what the step changes, as bordered chips, and "…" for the rest.
 */

/** What somebody who didn't start the Run may name in a new step of theirs, beside its inputs: the rest is fetched with the starter's sign-in. */
const HELD_STEP_REFERENCE_KINDS = ['file', 'session'] as const;

type WorkflowStepPromptFieldProps = Readonly<{
    heldReferencesOnly?: boolean;
    custody: AuthoringComposerCustodyEntry;
    /** Where this document's references, files and attachments are addressed from. */
    composerScope: AuthoringComposerScope;
    testID: string;
    document: WorkflowStep['document'];
    additionalSuggestions: React.ComponentProps<typeof ScopedAuthoringComposer>['additionalSuggestions'];
    referenceStates?: React.ComponentProps<typeof ScopedAuthoringComposer>['referenceStates'];
    accessibilityLabel: string;
    editable: boolean;
    onChangeDocument: (document: ScopedAuthoringDocument) => void;
    onCommitDocument?: () => void;
    onFocusPrompt: () => void;
    agentInputContext?: React.ComponentProps<typeof ScopedAuthoringComposer>['agentInputContext'];
    /** `false` shows the prompt's static picture until the author activates it (the host's editing demand). */
    editing: boolean;
    onRequestEdit?: () => void;
}>;

/**
 * The prompt field, isolated at the row boundary.
 *
 * Every keystroke necessarily produces a new whole draft, so the recursive list
 * and each step's chrome re-render — that is cheap. The composer is not: it
 * mounts the text engine, dictation binding and presentation registration.
 * Isolating it here means typing in one step executes exactly one composer,
 * which is what the 100-step target actually requires. Its props are the row's
 * own facts and stable handlers, so an unrelated draft change cannot invalidate
 * it.
 *
 * There is exactly one composer here, not a reduced one for neutral workflows.
 * A step authored without a captured Session still runs on an exact Machine and
 * project folder, and that scope is all the canonical composer owners need to
 * offer the same mentions, references and plugin attachments a Session-origin
 * step gets.
 */
const WorkflowStepPromptField = React.memo(React.forwardRef<
    ScopedAuthoringComposerHandle,
    WorkflowStepPromptFieldProps
>(function WorkflowStepPromptField(props, ref): React.ReactElement {
    // A long prompt is clipped like a Session's: the same collapsed and expanded heights and the
    // composer's own expand toggle, so it never drowns the document (owner 2026-11-06).
    const viewportHeight = useWindowDimensions().height;
    const [expanded, setExpanded] = React.useState(false);
    const collapsedMaxHeight = computeExistingSessionComposerInputMaxHeight({ viewportHeight, expanded: false });
    const expandedMaxHeight = computeExistingSessionComposerInputMaxHeight({ viewportHeight, expanded: true });
    const inputExpansion = React.useMemo(() => ({
        expanded,
        ...(collapsedMaxHeight === undefined ? {} : { collapsedMaxHeight }),
        onToggle: () => setExpanded((current) => !current),
    }), [expanded, collapsedMaxHeight]);
    const inputMaxHeight = expanded ? expandedMaxHeight : collapsedMaxHeight;
    return (
        // The canonical composer owns its own field chrome, so this wrapper only
        // carries the row's stable test identity. The step-named label goes to
        // the composer's real text input, which is what assistive technology
        // focuses; a label on this view would never be read.
        <View testID={props.testID}>
            <ScopedAuthoringComposer
                inputAccessibilityLabel={props.accessibilityLabel}
                // The step's card is the edge (owner 2026-11-15: one card anatomy, no grey composer fill).
                panelPresentation="embedded"
                // A step card is narrower than its window: its chips wrap rather than clip on a rail (M5).
                hostActionBarLayout="wrap"
                inputExpansion={inputExpansion}
                {...(inputMaxHeight === undefined ? {} : { inputMaxHeight })}
                ref={ref}
                custody={props.custody}
                scope={props.composerScope}
                document={props.document}
                additionalSuggestions={props.additionalSuggestions}
                referenceStates={props.referenceStates}
                onChangeDocument={props.editable ? props.onChangeDocument : undefined}
                onBlur={props.editable ? props.onCommitDocument : undefined}
                attachmentsEnabled={props.heldReferencesOnly !== true}
                {...(props.heldReferencesOnly === true ? { suggestionKinds: HELD_STEP_REFERENCE_KINDS } : {})}
                placeholder={t('workflows.editor.promptPlaceholder')}
                editable={props.editable}
                voiceAffordance="dictation"
                onFocus={props.onFocusPrompt}
                agentInputContext={props.agentInputContext}
                editing={props.editing}
                {...(props.onRequestEdit === undefined ? {} : { onRequestEdit: props.onRequestEdit })}
            />
        </View>
    );
}));

/**
 * A step's prompt with its document bindings: the '@' list's workflow values, the composer's portable document
 * rebuilt through the canonical value schema, and focus/edit requests. The step's card and the Step I/O overlay's
 * Step tab both edit the prompt through here, on the same custody entry, one of them live at a time.
 */
export const WorkflowStepPrompt = React.forwardRef<ScopedAuthoringComposerHandle, Readonly<{
    step: WorkflowStep;
    draft?: WorkflowEditorDraft | null;
    readDraft?: () => WorkflowEditorDraft;
    custody: AuthoringComposerCustodyEntry;
    composerScope: AuthoringComposerScope;
    testID: string;
    referenceStates?: WorkflowStepPromptFieldProps['referenceStates'];
    accessibilityLabel: string;
    editable: boolean;
    editing: boolean;
    onChangeDocument: (document: WorkflowStep['document']) => void;
    onChangeInput: (input: readonly WorkflowValueReference[]) => void;
    onCommitDocument?: () => void;
    onFocusPrompt: () => void;
    onRequestEdit?: () => void;
    agentInputContext?: WorkflowStepPromptFieldProps['agentInputContext'];
    /** A new step in somebody else's Run names only what that Run can read. */
    heldReferencesOnly?: boolean;
}>>(function WorkflowStepPrompt(props, ref) {
    // The prompt's handlers close over the current document through a ref, so
    // they stay referentially stable while the whole draft changes underneath.
    const latestRef = React.useRef(props);
    latestRef.current = props;
    const valueContext = React.useContext(WorkflowEventValueContext);
    const additionalSuggestions = React.useCallback((query: string) => {
        const draft = latestRef.current.readDraft?.() ?? latestRef.current.draft;
        return draft == null ? [] : createWorkflowPromptSuggestions({
            draft,
            step: latestRef.current.step,
            query,
            onChangeInput: latestRef.current.onChangeInput,
            valueContext,
        });
    }, [valueContext]);
    // The composer publishes its portable document through the protocol's
    // read-only projection of the same values the saved definition owns, so the
    // authored document is rebuilt here through the canonical value schema.
    const handleChangeDocument = React.useCallback((document: ScopedAuthoringDocument) => {
        latestRef.current.onChangeDocument({
            text: document.text,
            references: [...document.references],
            attachments: document.attachments.map((attachment) => ({
                ...attachment,
                value: PluginJsonValueV2Schema.parse(attachment.value),
            })),
        });
    }, []);
    const handleFocusPrompt = React.useCallback(() => latestRef.current.onFocusPrompt(), []);
    const handleRequestEdit = React.useCallback(() => latestRef.current.onRequestEdit?.(), []);
    return (
        <WorkflowStepPromptField
            ref={ref}
            custody={props.custody}
            composerScope={props.composerScope}
            testID={props.testID}
            document={props.step.document}
            additionalSuggestions={additionalSuggestions}
            referenceStates={props.referenceStates}
            accessibilityLabel={props.accessibilityLabel}
            editable={props.editable}
            onChangeDocument={handleChangeDocument}
            onCommitDocument={props.onCommitDocument}
            onFocusPrompt={handleFocusPrompt}
            agentInputContext={props.agentInputContext}
            heldReferencesOnly={props.heldReferencesOnly}
            editing={props.editing}
            {...(props.onRequestEdit === undefined ? {} : { onRequestEdit: handleRequestEdit })}
        />
    );
});

export const WorkflowStepEditor = React.memo(function WorkflowStepEditor(props: Readonly<{
    step: WorkflowStep;
    draft?: WorkflowEditorDraft | null;
    readDraft?: () => WorkflowEditorDraft;
    stepPresentation?: WorkflowStepRowPresentation;
    ordinal: number;
    /** The block's visible number (`workflowBlockOrdinalV1`); `null` for a container. */
    visibleOrdinal?: string | null;
    /** Whether this step is the selected block: its ordinal fills. */
    selected?: boolean;
    nameEditor?: WorkflowBlockNameEditor;
    /** `false` where the card is all there is to show: its place already says what the step is for. */
    heading?: false;
    total: number;
    /** Where this step's references, files and attachments are addressed from. */
    composerScope: AuthoringComposerScope;
    /**
     * The host's custody of every step document in this draft.
     *
     * Placement is recursive, so a move re-parents this row and React remounts
     * it. The live document, its exact mention ranges, staged attachment bytes
     * and caret therefore belong to the host, keyed by the block, not to a
     * mount-lifetime identity minted here.
     */
    composerCustody: WorkflowAuthoringComposerCustody;
    validation?: WorkflowDraftValidation | null;
    actions: readonly WorkflowBlockAction[];
    onSelect: () => void;
    onChangeDocument: (document: WorkflowStep['document']) => void;
    onCommitDocument?: () => void;
    /** Opens Step options, anchored beside this step's Customize control. */
    onCustomize: (anchorRef: React.RefObject<View | null>) => void;
    onChangeInput: (input: readonly WorkflowValueReference[]) => void;
    onRemoveInput?: (index: number) => void;
    /**
     * Writes one of the step's own engine fields through the draft owner; `undefined` deletes it
     * so the step inherits the workflow default again (04 §5.2).
     */
    onChangeExecutionField?: <TField extends keyof WorkflowStepExecutionSelection>(
        field: TField,
        value: WorkflowStepExecutionSelection[TField] | undefined,
    ) => void;
    onChangeExecutionFields?: (fields: Partial<WorkflowStepExecutionSelection>) => void;
    onChangeEngine?: (engine: WorkflowAuthoringEngineChoice) => void;
    /** Returns the step to the workflow's engine (role, Agent, model, mode and effort together). */
    onResetEngine?: () => void;
    /** The host's Agent and model catalogs for the in-composer engine chip. */
    authoringFacts?: SessionAuthoringControlFacts;
    /** Registers the prompt input so Add can focus it once layout is ready. */
    registerPromptRef?: (blockId: string, focus: (() => void) | null) => void;
    /**
     * Whether this prompt is the one being edited. `false` shows its static picture; focusing the
     * prompt (Add, Edit step, the keyboard, a press) asks the host through `onRequestEdit`.
     */
    editing?: boolean;
    onRequestEdit?: () => void;
    /** `false`: the reading presentation (04 §4.11) — nothing here edits. */
    editable?: boolean;
    /** A reader's per-step facts, each in its fixed place (04 §4.11). */
    slots?: WorkflowDocumentStepSlots | null;
    /** The web Session drop target's resolver and binder; absent where no drag source exists. */
    sessionDrop?: WorkflowSessionDrop;
    /** `false` keeps this step's issue text silent until a refused Run/Save reveals it. */
    revealIssues?: boolean;
    testIDPrefix: string;
}>): React.ReactElement {
    const {
        step, ordinal, total, validation, actions,
        onSelect, onChangeDocument, onCustomize, registerPromptRef, testIDPrefix,
    } = props;

    const editable = props.editable !== false;
    const promptEditable = editable || props.slots?.openFields?.has('instructions') === true;
    const engineEditable = editable || props.slots?.openFields?.has('engine') === true;
    const inputRef = React.useRef<ScopedAuthoringComposerHandle>(null);
    const custody = props.composerCustody.entryFor(step.id);

    React.useEffect(() => {
        registerPromptRef?.(step.id, () => inputRef.current?.focus());
        return () => registerPromptRef?.(step.id, null);
    }, [registerPromptRef, step.id]);

    const latestCustomizeRef = React.useRef(onCustomize);
    latestCustomizeRef.current = onCustomize;
    const openOptions = React.useCallback((anchorRef: React.RefObject<View | null>) => latestCustomizeRef.current(anchorRef), []);
    const defaults = props.draft?.defaults ?? props.stepPresentation?.defaults ?? {};
    const roles = props.draft?.roles ?? props.stepPresentation?.roles;
    const optionsSummary = useWorkflowStepOptionsSummary(props.draft, step, props.stepPresentation);
    const effective = resolveEffectiveWorkflowStepExecution({ defaults }, step);
    const agentId = resolveSessionAuthoringAgentId({ agentTarget: effective.agentTarget, facts: props.authoringFacts });
    const participant = step.execution?.participant;
    const engineChoice = React.useMemo(() => readWorkflowEngineChoiceV1(defaults, step.execution),
        [defaults, step.execution]);
    const engineSummary = useSessionAuthoringEngineSummary({ values: effective, engine: participant ?? engineChoice,
        workflowRoles: roles, workflowInputs: props.draft?.inputs, facts: props.authoringFacts });
    const permissionMode = isPermissionMode(effective.permissionMode) ? effective.permissionMode : undefined;
    const modelMode = readAuthoredSessionModelRef(effective)?.modelId;
    // The composer is the prompt alone: who runs the step is the card header's engine chip (round 1116b).
    const agentInputContext = React.useMemo(() => ({
        agentType: agentId ?? undefined,
        modelMode,
        permissionMode,
        showStatusPermissionMode: false,
        // A reader's frozen engine facts (the Run's admitted Agent and model), never the authoring choice.
        ...(!editable ? props.slots?.enginePresentation : undefined),
    }), [agentId, modelMode, permissionMode, editable, props.slots?.enginePresentation]);
    const readerEngine = !editable ? props.slots?.enginePresentation?.engineLabel : undefined;
    const promptFrameRef = React.useRef<View>(null);
    const rawIssues = props.draft != null && validation != null ? workflowIssuesForBlock(validation, step.id, props.draft) : null;
    const renderedIssues = React.useMemo(
        () => rawIssues !== null && props.draft != null
            ? rawIssues.map((issue) => ({ key: `${issue.code}:${issue.path}`, text: formatWorkflowIssueText(issue, props.draft!) }))
            : (props.stepPresentation?.issues ?? []),
        [props.draft, props.stepPresentation?.issues, rawIssues],
    );
    const referenceStates = React.useMemo(() => {
        if (rawIssues !== null) return resolveWorkflowPromptReferenceStates(step, rawIssues);
        const entries = props.stepPresentation?.referenceStates;
        return entries !== undefined && entries.length > 0 ? new Map(entries) : undefined;
    }, [props.stepPresentation?.referenceStates, rawIssues, step]);
    const displayName = workflowBlockReferenceLabel(step);
    const accessibilityLabel = t('workflows.a11y.stepContext', {
        block: displayName,
        position: ordinal,
        total,
    });

    return (
        <View
            testID={`${testIDPrefix}-step-${step.id}`}
            style={workflowEditorStyles.blockBody}
        >
            <View style={workflowEditorStyles.blockHead}>
            {props.heading === false ? null : <WorkflowBlockHeading
                nameEditor={props.nameEditor}
                ordinal={ordinal}
                selected={props.selected}
                unnamed={resolveWorkflowUnnamedHeading(step)}
                visibleOrdinal={props.visibleOrdinal ?? null}
                displayName={displayName}
                accessibilityLabel={accessibilityLabel}
                issue={renderedIssues[0]?.text ?? null}
                actions={actions}
                accessory={props.slots?.state}
                onSelect={onSelect}
                testID={`${testIDPrefix}-step-${step.id}-label`}
                actionsTestID={`${testIDPrefix}-step-${step.id}-actions`}
            />}
            {props.slots?.occurrenceSelector ?? null}

            {/* A Session carried onto the step binds its conversation. The
                zone always wraps the prompt so enabling it never remounts the composer. */}
            {/* The card places itself on the grid (`blockCard`), as an Action's does. */}
            <View>
            <WorkflowStepSessionDropZone
                stepId={step.id}
                label={displayName}
                {...(props.sessionDrop === undefined ? {} : { sessionDrop: props.sessionDrop })}
                testID={`${testIDPrefix}-step-${step.id}-session-drop`}
            >
                {/* The editor's one card (round 1116b): the engine chip and Insert in its header, the prompt in its
                    body, what the step changes and "…" at its foot; at rest the same card reads (WorkflowBlockSummary). */}
                <WorkflowKindCard
                    testID={`${testIDPrefix}-step-${step.id}-card`}
                    title={readerEngine ?? engineSummary}
                    {...(readerEngine !== undefined || (participant !== undefined && !engineEditable) ? {} : {
                        titleControl: (
                            <WorkflowStepEngineChip
                                draft={props.draft}
                                workflowRoles={roles}
                                step={step}
                                effective={effective}
                                engine={engineChoice}
                                engines={props.slots?.openEngines}
                                agentAndModelOnly={!editable}
                                editable={engineEditable}
                                onChangeExecutionFields={props.onChangeExecutionFields}
                                onChangeEngine={props.onChangeEngine}
                                onResetEngine={props.onResetEngine}
                                authoringFacts={props.authoringFacts}
                                testIDPrefix={`${testIDPrefix}-step-${step.id}-engine`}
                            />
                        ),
                    })}
                    {...(editable && step.promptArtifactId === undefined ? {
                        headerAction: (
                            <WorkflowInsertButton
                                testID={`${testIDPrefix}-step-${step.id}-insert`}
                                onPress={() => inputRef.current?.control('insertMention')}
                            />
                        ),
                    } : {})}
                    // A reader keeps "…" too: the step's options stay readable (04 §4.11).
                    footAccessory={(
                            <WorkflowStepOptionChips
                                editable={editable}
                                step={step}
                                effective={effective}
                                workflowSettings={defaults.settings}
                                workflowProfileId={defaults.profileId}
                                writesIntoExistingSession={props.draft ? workflowStepWritesIntoExistingSession(props.draft, step) : props.stepPresentation?.writesIntoExistingSession}
                                runsIn={props.draft ? readWorkflowStepRunsIn(props.draft, step) : props.stepPresentation?.runsIn ?? null}
                                changes={optionsSummary.changes}
                                onChangeExecutionField={props.onChangeExecutionField}
                                onOpenOptions={openOptions}
                                authoringFacts={props.authoringFacts}
                                inheritedWorkspaceLabel={formatWorkflowWorkspaceLabel(props.draft, undefined)}
                                draft={props.draft}
                                readDraft={props.readDraft}
                                blockLabel={displayName}
                                testIDPrefix={`${testIDPrefix}-step-${step.id}`}
                            />
                    )}
                >
                <View ref={promptFrameRef} collapsable={false} style={workflowEditorStyles.promptFrame}>
                    {/* A saved prompt is what the Agent is told, so there is nothing to write here. */}
                    {step.promptArtifactId !== undefined ? <Text testID={`${testIDPrefix}-step-${step.id}-saved-prompt`} style={workflowEditorStyles.savedPrompt}>{t('viewChecks.promptThen')}</Text> : <WorkflowStepPrompt
                        ref={inputRef}
                        step={step}
                        draft={props.draft}
                        readDraft={props.readDraft}
                        custody={custody}
                        composerScope={props.composerScope}
                        testID={`${testIDPrefix}-step-${step.id}-prompt`}
                        referenceStates={referenceStates}
                        accessibilityLabel={accessibilityLabel}
                        editable={promptEditable}
                        onChangeDocument={onChangeDocument}
                        onChangeInput={props.onChangeInput}
                        onCommitDocument={props.onCommitDocument}
                        onFocusPrompt={onSelect}
                        agentInputContext={agentInputContext}
                        heldReferencesOnly={props.slots?.ownNew === 'openFields'}
                        editing={props.editing !== false}
                        {...(props.onRequestEdit === undefined ? {} : { onRequestEdit: props.onRequestEdit })}
                    />}
                </View>
                </WorkflowKindCard>
            </WorkflowStepSessionDropZone>
            </View>
            </View>

            {props.slots?.reviewedCard ?? null}

            {!editable && props.slots?.engineChip ? (
                <View style={workflowEditorStyles.metaRow}>
                    {props.slots.engineChip}
                </View>
            ) : null}

            {/* A supplied footer fact shares the trailing values' line: a reader's "Open conversation" (run-A_steps), and an
                editable document's Test Run output, duration and Open details. */}
            <WorkflowStepDataEditor
                draft={props.draft}
                readDraft={props.readDraft}
                trailingReferenceLabels={props.stepPresentation?.trailingReferenceLabels}
                step={step}
                editable={editable}
                editing={props.selected === true}
                onEdit={onSelect}
                {...(props.slots?.footer ? { footerAccessory: props.slots.footer } : {})}
                onChangeInput={props.onChangeInput}
                onRemoveInput={props.onRemoveInput}
                testIDPrefix={testIDPrefix}
            />

            {!(promptEditable || engineEditable) || props.revealIssues === false || renderedIssues.length === 0 ? null : (
                <View style={workflowEditorStyles.stepIssues}>
                    {renderedIssues.map((issue) => (
                        <Text
                            key={issue.key}
                            testID={`${testIDPrefix}-step-${step.id}-issue`}
                            style={workflowEditorStyles.issueText}
                        >
                            {issue.text}
                        </Text>
                    ))}
                </View>
            )}
        </View>
    );
});

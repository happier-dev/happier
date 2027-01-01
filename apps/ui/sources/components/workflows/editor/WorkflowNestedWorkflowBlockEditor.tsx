import * as React from 'react';
import { View } from 'react-native';

import type { EffectiveActionInputField } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { WorkflowNestedLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { workflowInputToFieldHint, type WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowRunInputFields } from '@/sync/domains/workflows/workflowAuthoring';
import { useWorkflowReferenceDefinition } from '@/components/workflows/presentation/useWorkflowReferenceDefinition';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';

import { Text, TextInput } from '@/components/ui/text/Text';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WORKFLOW_BROWSER_SIZE_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { readWorkflowSuiteBrowserSizes } from '@/sync/domains/workflows/workflowSuiteDraft';
import { formatWorkflowInputValue, parseWorkflowInputTextDraft } from '@/sync/domains/workflows/workflowInputText';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { resolveWorkflowUnnamedHeading, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockHeading, type WorkflowBlockNameEditor } from './WorkflowBlockHeading';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { isWorkflowBrowserSizeInput, isWorkflowChoiceInput, isWorkflowPersonInput, resolveWorkflowInputCopy } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';
import { useWorkflowActionCatalogScope } from '@/components/workflows/presentation/useWorkflowActionCatalog';
import { WorkflowBrowserSizeField } from '@/components/workflows/run/WorkflowBrowserSizeField';
import { isReviewerChoiceInput, useReviewerInputOptions } from '@/components/workflows/run/reviewerInputOptions';
import { ActionInputFields, formatActionInputFieldChoice } from '@/components/sessions/actions/ActionInputFields';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { WorkflowKindCard } from './WorkflowKindCard';
import { WorkflowStepOptionsMore } from './WorkflowStepOptionsChip';
import {
    listBuiltinWorkflowReferenceOptions,
    useWorkflowReferenceTitles,
} from '@/components/workflows/presentation/workflowReferenceOptions';

import { workflowEditorStyles } from './workflowEditorStyles';
import { formatWorkflowFieldLabel } from '../presentation/workflowValuePresentation';
import { formatWorkflowBindingLiteral, WorkflowBindingRow, WorkflowValueReferenceEditor } from './WorkflowStepDataEditor';

/** "Open ›": the child workflow's own page (its definition, built-in or saved). */
function WorkflowNestedOpenAction(props: Readonly<{ workflowRef: string; workflowName: string; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const router = useRouter();
    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="link"
            accessibilityLabel={t('workflows.page.blocks.openWorkflow', { workflow: props.workflowName })}
            onPress={() => router.push(createWorkflowDefinitionRoute(props.workflowRef) as never)}
            style={(state) => [workflowEditorStyles.actionTarget, workflowEditorStyles.trailingControl,
                state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
        >
            <Text style={workflowEditorStyles.footAction}>{t('common.open')}</Text>
            <Icon name="caret-right" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        </HappierPressable>
    );
}

/** A child input's declared default, in the reader's words (an option label when the child names one). */
function formatChildInputDefault(
    draft: WorkflowEditorDraft,
    input: WorkflowInputDefinition | undefined,
    optionLabel: (value: string) => string | undefined,
): string | undefined {
    if (input?.default === undefined) return undefined;
    if (typeof input.default === 'string') {
        const label = optionLabel(input.default);
        if (label !== undefined) return label;
    }
    return formatWorkflowBindingLiteral(draft, { kind: 'literal', value: input.default }, isWorkflowBrowserSizeInput(input) ? input.name : undefined);
}

type NestedChoiceFieldProps = Readonly<{
    hint: EffectiveActionInputField;
    value: unknown;
    onChange: (next: unknown) => void;
    resolveOptions: ResolveSessionActionFieldOptions;
    editable: boolean;
    testID: string;
}>;

/** A child input with declared choices, drawn by the fields an Action step uses. */
function NestedChoiceField(props: NestedChoiceFieldProps): React.ReactElement {
    const { hint } = props;
    return <ActionInputFields fields={[hint]} input={{ [hint.path]: props.value }} editable={props.editable} frame="none"
        resolveFieldOptions={props.resolveOptions} onPatch={(patch) => props.onChange(patch[hint.path])}
        resolveFieldTestID={() => props.testID} />;
}

/** Reviewers are whole selections: each engine stands for the Reviewer already saved for it. */
function NestedReviewersField(props: NestedChoiceFieldProps & Readonly<{ serverId: string | null }>): React.ReactElement {
    const { resolveOptions } = props;
    const options = useReviewerInputOptions(props.value, resolveOptions(props.hint), props.serverId);
    const resolveReviewers = React.useMemo<ResolveSessionActionFieldOptions>(
        () => Object.assign(() => options, resolveOptions), [options, resolveOptions]);
    return <NestedChoiceField {...props} resolveOptions={resolveReviewers} />;
}

/** Saved Reviewers by name, at rest. */
function NestedReviewersValue(props: Readonly<{ value: unknown; serverId: string | null }>): React.ReactNode {
    return useReviewerInputOptions(props.value, [], props.serverId).map((option) => option.label).join(', ');
}

/** A participant is chosen in the Run form's own picker, which this card has no room for; its value stays as entered. */
function isNestedChoiceInput(input: WorkflowInputDefinition): boolean {
    return isWorkflowChoiceInput(input) && !(input.inputType !== undefined && 'hostType' in input.inputType && input.inputType.hostType === 'agentParticipant');
}

/**
 * A Run a workflow step (U4, 04 §4.3; lab `editor-S6` "Review the release"):
 * the same card an Action step uses — the child's mark, name and origin with
 * Open ›, one label/value row per declared input (bound by reference, or its
 * default, or "+ Set"), and the foot "Runs another workflow · its steps show in
 * this run" with Step options. Inputs already bound but not declared (a child
 * this client cannot read, or one that changed) stay visible.
 */
export function WorkflowNestedWorkflowBlockEditor(props: Readonly<{
    block: WorkflowNestedLeafV1;
    draft: WorkflowEditorDraft;
    ordinal: number;
    /** The block's visible number (`workflowBlockOrdinalV1`); `null` for a container. */
    visibleOrdinal?: string | null;
    /** Whether this step is the selected block: its ordinal fills. */
    selected?: boolean;
    nameEditor?: WorkflowBlockNameEditor;
    total: number;
    actions: readonly WorkflowBlockAction[];
    onSelect: () => void;
    onChangeBlock: (next: WorkflowNestedLeafV1) => void;
    /** Where the child's declared choices are read from. */
    composerScope?: AuthoringComposerScope;
    editable?: boolean;
    /** Registers the block's heading as its focus target (blocks without a prompt). */
    focusRegistration?: (focus: (() => void) | null) => void;
    /** Each input's revealed issue, by input name, in the editor's words (DESIGN-6 P3). */
    fieldIssues?: Readonly<Record<string, string>>;
    slots?: WorkflowDocumentStepSlots | null;
    /** `false` on the Step page, whose head already names and numbers the block: only what it does is written here. */
    heading?: false;
    /** Opens this block's Step options, anchored beside its options control; absent when read-only. */
    onOpenOptions?: (anchorRef: React.RefObject<View | null>) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { block, testIDPrefix } = props;
    const { theme } = useUnistyles();
    const editable = props.editable !== false;
    const frozen = props.slots?.nestedDefinition;
    const known = listBuiltinWorkflowReferenceOptions()
        .find((option) => option.ref === block.workflowRef) ?? null;
    const child = useWorkflowReferenceDefinition(frozen === undefined ? block.workflowRef : null, frozen === undefined);
    const titleRefs = React.useMemo(() => [block.workflowRef], [block.workflowRef]);
    const referenceTitle = useWorkflowReferenceTitles(titleRefs);
    const childName = known?.title ?? referenceTitle(block.workflowRef) ?? child.title ?? t('workflows.page.blocks.menuRun');
    const displayName = workflowBlockReferenceLabel(block, childName);
    const definition = frozen === undefined ? child.definition : frozen;
    const declared = React.useMemo(() => definition === null ? null
        : projectWorkflowRunInputFields({ inputs: definition.inputs, values: {} }).map((field) => field.definition), [definition]);
    const inputNames = React.useMemo(() => {
        // An input no person is asked for is no field here either, unless this step already fills it.
        const names = (declared ?? []).filter((input) => isWorkflowPersonInput(input) || block.input[input.name] !== undefined).map((input) => input.name);
        for (const name of Object.keys(block.input)) if (!names.includes(name)) names.push(name);
        return names;
    }, [block.input, declared]);
    const choices = React.useMemo(() => new Map((declared ?? []).filter(isNestedChoiceInput).map((input) => {
        const hint = workflowInputToFieldHint(input, resolveWorkflowInputCopy);
        return [input.name, { ...hint, visible: true, required: input.required, disabled: false } satisfies EffectiveActionInputField] as const;
    })), [declared]);
    const requests = React.useMemo(() => {
        const draftInput = Object.fromEntries(Object.entries(block.input).flatMap(([name, binding]) => binding.kind === 'literal' ? [[name, binding.value]] : []));
        return [...choices.values()].map((field) => ({ field, draftInput, consumer: { kind: 'workflow' as const, workflow: block.workflowRef } }));
    }, [block.input, block.workflowRef, choices]);
    // At rest only a chosen value needs its list, to read by its name.
    const readsChoices = editable && [...choices.keys()].some((name) => props.selected === true || block.input[name]?.kind === 'literal');
    const catalogScope = useWorkflowActionCatalogScope(props.composerScope, { enabled: readsChoices });
    const { resolveOptions } = useInputFieldOptions({ requests, machineId: catalogScope.machineId, sessionId: catalogScope.sessionId,
        serverId: catalogScope.serverId, enabled: readsChoices });
    const rowPrefix = `${testIDPrefix}-workflow-${block.id}`;
    const suiteChoosesSize = React.useMemo(() => readWorkflowSuiteBrowserSizes(props.draft).length > 0, [props.draft]);
    // Unnamed, the heading carries the card's identity (mark, title, Built-in, Open ›); the card shows its rows.
    const headingCarriesCard = props.heading !== false && resolveWorkflowUnnamedHeading(block) === 'card';
    const openAction = known === null ? undefined
        : <WorkflowNestedOpenAction workflowRef={block.workflowRef} workflowName={childName} testID={`${rowPrefix}-open`} />;

    const setBinding = (name: string, binding: WorkflowValueReference | undefined) => {
        const { [name]: _previous, ...rest } = block.input;
        props.onChangeBlock({ ...block, input: binding === undefined ? rest : { ...rest, [name]: binding } });
    };

    return (
        <View testID={rowPrefix} style={workflowEditorStyles.blockBody}>
            {props.heading === false ? null : <WorkflowBlockHeading
                nameEditor={props.nameEditor}
                kindMark={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH.workflow} size={ICON_SIZE.sm} />}
                ordinal={props.ordinal}
                selected={props.selected}
                unnamed={resolveWorkflowUnnamedHeading(block)}
                visibleOrdinal={props.visibleOrdinal ?? null}
                {...(props.focusRegistration === undefined ? {} : { focusRegistration: props.focusRegistration })}
                displayName={displayName}
                {...(headingCarriesCard && known?.origin === 'builtin' ? { sourceLabel: t('workflows.page.blocks.builtin') } : {})}
                {...(headingCarriesCard && openAction !== undefined ? { trailing: openAction } : {})}
                accessibilityLabel={t('workflows.a11y.stepContext', { block: displayName, position: props.ordinal, total: props.total })}
                actions={editable ? props.actions : []}
                accessory={props.slots?.state}
                onSelect={props.onSelect}
                testID={`${rowPrefix}-label`}
                actionsTestID={`${rowPrefix}-actions`}
            />}
            {props.slots?.occurrenceSelector ?? null}
            <WorkflowKindCard
                testID={`${rowPrefix}-card`}
                mark={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH.workflow} size={ICON_SIZE.sm} />}
                title={childName}
                {...(known?.origin === 'builtin' ? { source: t('workflows.page.blocks.builtin') } : {})}
                {...(openAction === undefined || headingCarriesCard ? {} : { headerAction: openAction })}
                header={!headingCarriesCard}
                flat={props.heading === false}
                note={t('workflows.page.blocks.workflowSub')}
                footAccessory={props.onOpenOptions === undefined || !editable ? undefined : (
                    <WorkflowStepOptionsMore onOpen={props.onOpenOptions} blockLabel={childName} testID={`${rowPrefix}-options`} />
                )}
            >
                {child.status === 'loading' && inputNames.length === 0
                    ? <Text style={workflowEditorStyles.kindCardNote}>{t('common.loading')}</Text> : null}
                {child.status === 'failed' ? <View style={workflowEditorStyles.metaRow}>
                    <Text accessibilityRole="alert" style={workflowEditorStyles.metaText}>{t('workflows.editor.loadFailedBody')}</Text>
                    <HappierPressable accessibilityRole="button" testID={`${rowPrefix}-retry`}
                        accessibilityLabel={t('workflows.page.blocks.retryLoading')}
                        style={(state) => [workflowEditorStyles.actionTarget, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                        onPress={child.retry}>
                        <Text style={workflowEditorStyles.metaAction}>{t('workflows.page.blocks.retryLoading')}</Text>
                    </HappierPressable>
                </View> : null}
                {frozen === null ? <Text style={workflowEditorStyles.metaText}>{t('workflows.contentUnavailable')}</Text> : null}
                {inputNames.map((name) => {
                    const binding = block.input[name];
                    const declaration = declared?.find((input) => input.name === name);
                    const hint = declaration && workflowInputToFieldHint(declaration, resolveWorkflowInputCopy);
                    const optionLabel = (value: string) => declaration?.presentation?.optionLabels
                        && Object.hasOwn(declaration.presentation.optionLabels, value)
                        ? hint?.options?.find(option => option.value === value)?.label : undefined;
                    const fieldId = `${rowPrefix}-input-${name}`;
                    const fromOrigin = declaration?.defaultFrom === 'origin_session';
                    const defaultLabel = formatChildInputDefault(props.draft, declaration, optionLabel)
                        // The start names this Session, so an unset one already has its value.
                        ?? (fromOrigin ? t('workflows.page.inspector.originSession') : undefined);
                    const choice = choices.get(name);
                    // A suite that runs at chosen sizes gives every test its size: that is said here, and changed there.
                    if (name === WORKFLOW_BROWSER_SIZE_INPUT_V1 && suiteChoosesSize) return (
                        <WorkflowBindingRow key={name} testID={fieldId} label={formatWorkflowFieldLabel(name)} binding={undefined}
                            defaultLabel={t('workflowSuites.sizes.chosen')} draft={props.draft} editable={false} />
                    );
                    const sizeField = declaration === undefined || !isWorkflowBrowserSizeInput(declaration) ? undefined
                        : (value: unknown, onChange: (next: unknown) => void) => (
                            <WorkflowBrowserSizeField testID={`${fieldId}-literal`} value={value as JsonValue} disabled={!editable} onChange={onChange} />
                        );
                    const reviewers = declaration !== undefined && isReviewerChoiceInput(declaration);
                    const serverId = catalogScope.serverId ?? null;
                    const required = declaration?.required === true && !fromOrigin;
                    // An emptied choice is the child's own default again.
                    const bindLiteral = (next: unknown) => setBinding(name, defaultLabel !== undefined
                        && (next === undefined || next === '' || (Array.isArray(next) && next.length === 0)) ? undefined
                        : { kind: 'literal', value: next as Extract<WorkflowValueReference, { kind: 'literal' }>['value'] });
                    const choiceField = (hint: EffectiveActionInputField) => (value: unknown, onChange: (next: unknown) => void) => {
                        const field = { hint, value, onChange, resolveOptions, editable, testID: `${fieldId}-literal` };
                        return reviewers ? <NestedReviewersField {...field} serverId={serverId} /> : <NestedChoiceField {...field} />;
                    };
                    const renderLiteral = sizeField ?? (choice !== undefined ? choiceField(choice) : declaration?.valueType === 'string'
                        ? (value: unknown, onChange: (next: unknown) => void) => (
                            <TextInput testID={`${fieldId}-input-0-literal`}
                                style={workflowEditorStyles.inlineValue} editable={editable}
                                value={formatWorkflowInputValue(value as JsonValue, declaration.valueType)}
                                placeholder={t('workflows.condition.literalPlaceholder')}
                                accessibilityLabel={t('workflows.condition.valuePlaceholder')}
                                onChangeText={(text) => onChange(parseWorkflowInputTextDraft(declaration, text).value ?? '')} />
                        )
                        : undefined);
                    // A required list nobody chose from is blank, as an Action step's is, so it can't be saved as an answer.
                    const initialLiteral = choice?.widget === 'multiselect' && !required ? [] : '';
                    return (
                        <WorkflowBindingRow
                            key={name}
                            testID={fieldId}
                            label={declaration?.presentation?.title === undefined ? formatWorkflowFieldLabel(name) : hint!.title}
                            required={required}
                            binding={binding}
                            {...(defaultLabel === undefined ? {} : { defaultLabel })}
                            draft={props.draft}
                            {...(sizeField === undefined ? {} : { fieldName: name })}
                            editable={editable}
                            editing={props.selected === true}
                            onEdit={props.onSelect}
                            {...(props.fieldIssues?.[name] === undefined ? {} : { issue: props.fieldIssues[name] })}
                            {...(choice === undefined ? {} : { formatLiteral: (value: unknown) => reviewers
                                ? Array.isArray(value) && value.length > 0 ? <NestedReviewersValue value={value} serverId={serverId} /> : null
                                : (typeof value === 'string' ? optionLabel(value) : undefined)
                                    ?? (readsChoices ? formatActionInputFieldChoice(choice, value, resolveOptions) : null) })}
                            onSet={() => {
                                // The origin Session has no value to bind here: pressing it opens its list.
                                const value = declaration?.default ?? (fromOrigin ? undefined : initialLiteral);
                                if (value !== undefined) setBinding(name, { kind: 'literal', value });
                                props.onSelect();
                            }}
                            renderEditor={() => binding === undefined && sizeField !== undefined ? sizeField(declaration?.default, bindLiteral)
                                : binding === undefined ? choice === undefined || defaultLabel === undefined ? null : (
                                // Unset, the choice reads its default as its value; choosing one binds it.
                                <WorkflowValueReferenceEditor
                                    reference={{ kind: 'literal', value: initialLiteral }}
                                    index={0}
                                    draft={props.draft}
                                    stepId={block.id}
                                    onChange={(next) => next.kind === 'literal' ? bindLiteral(next.value) : setBinding(name, next)}
                                    renderLiteral={choiceField({ ...choice, placeholder: defaultLabel })}
                                    testIDPrefix={fieldId}
                                />
                            ) : (
                                <WorkflowValueReferenceEditor
                                    reference={binding}
                                    index={0}
                                    draft={props.draft}
                                    stepId={block.id}
                                    {...(choice === undefined ? {} : { initialLiteral })}
                                    {...(renderLiteral === undefined ? {} : { renderLiteral })}
                                    onChange={(next) => next.kind === 'literal' && choice !== undefined ? bindLiteral(next.value) : setBinding(name, next)}
                                    {...(required ? {} : { onRemove: () => setBinding(name, undefined) })}
                                    testIDPrefix={fieldId}
                                />
                            )}
                        />
                    );
                })}
            </WorkflowKindCard>
            {props.slots?.reviewedCard ?? null}
            {props.slots?.footer ?? null}
        </View>
    );
}

import { formatWorkflowResultFieldType, formatWorkflowValueReference, workflowResultFieldText } from '../presentation/workflowValuePresentation';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, HAPPIER_TYPE_SCALE, HappierPageRowFieldLayoutContext, HappierPressable, HAPPIER_PRESS_FEEDBACK_V1, useHappierTextPresentation } from '@happier-dev/plugin-ui/presentation';
import { useLocalSetting } from '@/sync/store/hooks';

import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowAuthoredResultReference, WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { renderWorkflowActionTextV1, type WorkflowActionTextBindingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import type { WorkflowResultContract, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowBlockResultFields, projectWorkflowResultFields } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { readWorkflowStepInputIndexV1 } from '@happier-dev/protocol/workflows/workflowComposerDocumentV1';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { WorkflowBlockActionsMenu } from './WorkflowBlockActionsMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { FIELD_BOX_METRICS, resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { FieldValueInsetContext } from '@/components/ui/forms/FieldValueText';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { focusFirstEntryWithin } from '@/keyboard/webOverlayFocusContainment';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { t } from '@/text';

import { workflowEditorStyles } from './workflowEditorStyles';
import { listWorkflowActionFieldTextParts } from './workflowActionTextField';
import { WorkflowReferenceRawPathInput, WorkflowValuePicker } from './WorkflowValuePicker';

function literalText(value: JsonValue): string {
    return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseLiteral(value: string): JsonValue {
    try { return JSON.parse(value) as JsonValue; } catch { return value; }
}

const WHOLE_RESULT = 'whole';
const OTHER_PATH = 'other';
const RESULT_FIELD_PREFIX = 'field:';

/**
 * A result's field path. When the producer declares named fields (04 §6.1) the
 * field is chosen from them ("Whole result", each field, "Another path…");
 * otherwise, or for another path, the raw path keeps its edit ("summary.")
 * while the draft echoes parsed segments.
 */
export function WorkflowResultFieldPathInput(props: Readonly<{
    reference: WorkflowAuthoredResultReference;
    onChange: (reference: WorkflowAuthoredResultReference) => void;
    testID: string;
    style?: React.ComponentProps<typeof TextInput>['style'];
    draft?: WorkflowEditorDraft;
}>): React.ReactElement {
    const producer = props.draft === undefined ? null : findWorkflowBlock(props.draft, props.reference.producer.blockId);
    const projection = producer === null ? null : projectWorkflowBlockResultFields(producer);
    const fields = projection?.kind === 'fields' ? projection.fields : [];
    const [otherPath, setOtherPath] = React.useState(false);
    const path = props.reference.path;
    const namedField = fields.find((field) => sameStrictJsonValue(field.path, path))?.name ?? null;
    const selectedId = otherPath ? OTHER_PATH : path.length === 0 ? WHOLE_RESULT : namedField === null ? OTHER_PATH : `${RESULT_FIELD_PREFIX}${namedField}`;
    const raw = <WorkflowReferenceRawPathInput {...props} />;
    if (fields.length === 0) return raw;
    return <>
        <WorkflowFieldSelect
            testID={`${props.testID}-field`}
            label={workflowResultFieldText('field')}
            items={[
                { id: WHOLE_RESULT, testID: `${props.testID}-field-whole`, title: workflowResultFieldText('wholeResult') },
                ...fields.map((field) => ({ id: `${RESULT_FIELD_PREFIX}${field.name}`, testID: `${props.testID}-field-name-${field.name}`, title: field.name, subtitle: formatWorkflowResultFieldType(field) })),
                { id: OTHER_PATH, testID: `${props.testID}-field-other`, title: workflowResultFieldText('otherPath') },
            ]}
            selectedId={selectedId}
            onSelect={(id) => {
                setOtherPath(id === OTHER_PATH);
                if (id === OTHER_PATH) return;
                const field = fields.find((candidate) => `${RESULT_FIELD_PREFIX}${candidate.name}` === id);
                if (id === WHOLE_RESULT || field !== undefined) {
                    props.onChange({ ...props.reference, path: field === undefined ? [] : [...field.path] });
                }
            }}
        />
        {selectedId === OTHER_PATH ? raw : null}
    </>;
}


/**
 * The document's reference token, including in a loop/condition sentence. A literal is the value
 * itself, so it reads as words in the sentence ("Repeat 2 times"), never as a binding token.
 */
export function WorkflowValueReferenceToken(props: Readonly<{
    draft?: WorkflowEditorDraft | null; reference: WorkflowValueReference; label?: string; testID?: string;
    /** `1`: one line ending in an ellipsis, where the token stands in a control (the Result field select). */
    numberOfLines?: 1;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const resolvedLabel = props.label ?? (props.draft ? formatWorkflowValueReference(props.draft, props.reference) : '');
    if (props.reference.kind === 'literal') {
        return <Text testID={props.testID} selectable>{resolvedLabel}</Text>;
    }
    // A reference reads as the lab's tinted chip (`.uwe-ref`): the accent's own tint behind accent words,
    // inline in a sentence or on a step's footer line, never a bare link-coloured run of text.
    return <Text testID={props.testID} style={{ color: theme.colors.state.active.textForeground, backgroundColor: theme.colors.state.active.background,
        borderRadius: theme.borderRadius.sm, paddingHorizontal: theme.space.s4,
        // On one line it ends in an ellipsis at its field's edge rather than running past the card (FIN-DESIGN-ACCEPT-3 R5).
        ...(props.numberOfLines === undefined ? {} : { maxWidth: '100%' as const }) }} selectable
        {...(props.numberOfLines === undefined ? {} : { numberOfLines: props.numberOfLines })}>
        {/* A chip wraps whole, never inside its words (owner 2026-11-06): its spaces do not break. */}
        {`↵ ${resolvedLabel}`.replace(/ /g, '\u00A0')}</Text>;
}

/** Keeps the localized sentence intact while its references use the same token owner. */
export function WorkflowReferenceSentence(props: Readonly<{
    draft?: WorkflowEditorDraft | null;
    sentence: string;
    references: readonly WorkflowValueReference[];
    referenceLabels?: readonly string[];
}>): React.ReactElement {
    const labels = props.references.map((reference, index) => ({
        reference,
        label: props.referenceLabels?.[index] ?? (props.draft ? formatWorkflowValueReference(props.draft, reference) : ''),
    }))
        .filter(item => item.label.length > 0).sort((a, b) => b.label.length - a.label.length);
    const parts: React.ReactNode[] = [];
    let offset = 0;
    while (offset < props.sentence.length) {
        const next = labels.map(item => ({ ...item, at: props.sentence.indexOf(item.label, offset) }))
            .filter(item => item.at >= 0).sort((a, b) => a.at - b.at)[0];
        if (!next) { parts.push(props.sentence.slice(offset)); break; }
        parts.push(props.sentence.slice(offset, next.at));
        parts.push(<WorkflowValueReferenceToken key={next.at} draft={props.draft} reference={next.reference} label={next.label} />);
        offset = next.at + next.label.length;
    }
    return <>{parts}</>;
}

/** An Action field's text with workflow values inside: its words, each value as the same token chip a sentence uses. */
/**
 * A structured (JSON) field's text with values inside reads at rest as what it holds ("1 item"), never
 * as its JSON source. Values inside are counted, not read: the summary parses with each value as null.
 */
function readWorkflowStructuredTextSummary(binding: WorkflowActionTextBindingV1): string | null {
    const rendered = renderWorkflowActionTextV1(binding.document, 'json', () => null);
    if (!rendered.ok || !Array.isArray(rendered.value)) return null;
    return t('workflows.page.blocks.structuredItems', { count: rendered.value.length });
}

export function WorkflowActionFieldTextValue(props: Readonly<{ draft: WorkflowEditorDraft; binding: WorkflowActionTextBindingV1; testID?: string }>): React.ReactElement {
    const parts = React.useMemo(() => listWorkflowActionFieldTextParts(props.binding), [props.binding]);
    return (
        <Text testID={props.testID} style={workflowEditorStyles.actionFieldText} selectable>
            {parts.map((part, index) => part.kind === 'text' ? part.text
                : part.reference.kind === 'origin_session_id'
                    ? <Text key={index} selectable>{formatWorkflowValueReference(props.draft, part.reference)}</Text>
                    : <WorkflowValueReferenceToken key={index} draft={props.draft} reference={part.reference} label={part.label} />)}
        </Text>
    );
}

export type WorkflowBindingRowHandle = Readonly<{ focus: () => void }>;

/**
 * One label/value row of a typed step's card (lab `.uwe-kr`): an Action field or a child workflow's
 * input. The label column says what it is (and "Required" while it is unset); the value reads as the
 * document reads it — a literal as its words, anything else as the reference token — and, editing,
 * as the caller's binding editor. An unset field shows its declared default quietly (pressing it
 * binds that value to edit) or "+ Set"; a reader sees "Not set" only on a required field, and an
 * optional unset field without a default is left out of a reading document (lab S6 reads two rows).
 */
export function WorkflowBindingRow(props: Readonly<{
    label: string;
    required?: boolean;
    /** The field takes a JSON structure: at rest its text with values inside reads as its item count. */
    structured?: boolean;
    /** A fact about how this field binds ("Values go in as environment variables"). */
    note?: string;
    binding: WorkflowActionFieldBindingV1 | undefined;
    /** The row producer's words for references, independent of unrelated prompt edits. */
    referenceLabels?: readonly string[];
    /** The value an unset field resolves to, already in the reader's words. */
    defaultLabel?: string;
    draft: WorkflowEditorDraft;
    /** The field name a declared literal is read against (an Action's `target`, `permissionMode`). */
    fieldName?: string;
    editable: boolean;
    /**
     * Whether the bound value's editor shows: while its step is selected. At rest an editable card
     * reads its values as values ("Channel  #releases", lab S6) and pressing one selects the step.
     */
    editing?: boolean;
    /** Selects the step so its values can be edited (pressing a value at rest). */
    onEdit?: () => void;
    /** Binds an unset field (editing only). */
    onSet?: () => void;
    /**
     * Draws the bound value's editor (editing only). For an unset field with a `defaultLabel`, it may draw the
     * field reading that default (non-null); `null` keeps the default as the row's pressable value.
     */
    renderEditor?: () => React.ReactNode;
    /**
     * The editor draws the field's label line itself, with Insert at its end (round 1116b g: a text
     * field's label sits above its box). Only while editing; at rest the row keeps the card's label track.
     */
    editorOwnsLabel?: boolean;
    /** This field's revealed issue, in the editor's words; marks the row (DESIGN-6 P3). */
    issue?: string | null;
    /** A bound literal in the field's own option words ("Acme reviewer"), when it has options. */
    formatLiteral?: (value: JsonValue) => React.ReactNode;
    /** Takes the person to this field: its entry on the web, the field in view elsewhere. */
    focusRef?: React.Ref<WorkflowBindingRowHandle>;
    testID: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { binding } = props;
    const rowRef = React.useRef<View>(null);
    const scrollSource = usePopoverScrollSourceRef();
    React.useImperativeHandle(props.focusRef, () => ({ focus: () => {
        const node: unknown = rowRef.current;
        if (Platform.OS !== 'web') revealInScrollSource(node, scrollSource, { reducedMotion: true });
        else if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) focusFirstEntryWithin(node);
    } }), [scrollSource]);
    const editing = props.editable && props.editing !== false;
    // "+ Set" unmounts the control that had focus; its value editor takes it, so focus never drops
    // to the page body (DESIGN-9 N5). Web only: native focus has no body to fall to.
    const valueRef = React.useRef<View>(null);
    const focusValueOnOpen = React.useRef(false);
    const valueEditorOpen = (binding !== undefined || props.defaultLabel !== undefined) && editing && props.renderEditor !== undefined;
    React.useEffect(() => {
        if (!focusValueOnOpen.current || !valueEditorOpen) return;
        focusValueOnOpen.current = false;
        const node = valueRef.current as unknown;
        if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) focusFirstEntryWithin(node);
    }, [valueEditorOpen]);
    // A reader sees what the step will use: a field nobody set, with no default, says nothing — a
    // read-only built-in never reads "Required · Not set" (DESIGN-5 M4). Editing still offers "+ Set".
    if (!props.editable && binding === undefined && props.defaultLabel === undefined) return null;
    // The whole pair is the one press target while it has one action ("+ Set", a default to take,
    // a value to edit), so a value needs no touch frame of its own and stays right under its label
    // on a phone (DESIGN-7 N5). Editing, the binding's own controls take the presses.
    let rowAction: Readonly<{ testID: string; accessibilityLabel: string; onPress: () => void }> | null = null;
    let value: React.ReactNode;
    // A declared default is the field's value until one is chosen: selected, the caller's editor draws the same
    // field a chosen value gets, reading the default (an Action field's `unsetLabel`, FIN-DESIGN-ACCEPT-10 M4).
    const unsetEditor = binding === undefined && editing && props.defaultLabel !== undefined ? props.renderEditor?.() ?? null : null;
    if (unsetEditor !== null) {
        value = unsetEditor;
    } else if (binding === undefined) {
        const settable = props.editable && props.onSet !== undefined;
        if (settable) rowAction = { testID: `${props.testID}-set`, accessibilityLabel: `${t('workflows.page.blocks.set')}: ${props.label}`, onPress: () => {
            focusValueOnOpen.current = true;
            props.onSet!();
        } };
        // The default reads as the value it is, in the value's ink; only "Not set" is a quiet caption.
        value = props.defaultLabel !== undefined ? <Text style={workflowEditorStyles.actionFieldText}>{props.defaultLabel}</Text>
            : settable ? (
                <View style={workflowEditorStyles.addRow}>
                    <Icon name="plus" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text style={workflowEditorStyles.footAction}>{t('workflows.page.blocks.set')}</Text>
                </View>
            ) : <Text style={workflowEditorStyles.metaText}>{t('workflows.page.blocks.notSet')}</Text>;
    } else if (editing && props.renderEditor !== undefined) {
        value = props.renderEditor();
    } else {
        if (props.editable && props.onEdit !== undefined) {
            rowAction = { testID: `${props.testID}-edit`, accessibilityLabel: `${t('common.edit')}: ${props.label}`, onPress: props.onEdit };
        }
        const structuredSummary = props.structured === true && binding.kind === 'text' ? readWorkflowStructuredTextSummary(binding) : null;
        value = (
            <View testID={`${props.testID}-value`} style={workflowEditorStyles.metaRow}>
                {structuredSummary !== null ? <Text style={workflowEditorStyles.actionFieldText}>{structuredSummary}</Text>
                    : binding.kind === 'text' ? <WorkflowActionFieldTextValue draft={props.draft} binding={binding} /> : (binding.kind === 'object' ? Object.entries(binding.fields)
                    : (binding.kind === 'list' ? binding.items : [binding]).map(reference => [null, reference] as const)).map(([field, reference], index) => (
                    <React.Fragment key={field ?? index}>
                        {field === null ? null : <Text style={workflowEditorStyles.actionFieldLabel}>{field}</Text>}
                        {reference.kind === 'origin_session_id'
                            ? <Text style={workflowEditorStyles.actionFieldText} selectable>{formatWorkflowValueReference(props.draft, reference)}</Text>
                            : reference.kind === 'literal'
                                ? isBlankWorkflowLiteral(reference.value)
                                    // A blank value is no value: it reads as unset, never as an empty row (DESIGN-7 N24).
                                    ? <Text style={workflowEditorStyles.metaText}>{t('workflows.page.blocks.notSet')}</Text>
                                    : <Text style={workflowEditorStyles.actionFieldText} selectable>
                                        {props.formatLiteral?.(reference.value) ?? formatWorkflowBindingLiteral(props.draft, reference, props.fieldName)}
                                    </Text>
                                // A value token stands alone in the row, so it stays on one line inside the field's width.
                                : <WorkflowValueReferenceToken draft={props.draft} reference={reference} label={props.referenceLabels?.[index]} numberOfLines={1} />}
                    </React.Fragment>
                ))}
            </View>
        );
    }
    if (editing && binding !== undefined && props.renderEditor !== undefined && props.editorOwnsLabel === true) {
        return (
            <View testID={props.testID} ref={(node) => { valueRef.current = node; rowRef.current = node; }} style={workflowEditorStyles.actionFieldStacked}>
                {value}
                {props.note === undefined ? null
                    : <Text testID={`${props.testID}-note`} style={workflowEditorStyles.kindCardNote}>{props.note}</Text>}
                {props.issue === undefined || props.issue === null ? null
                    : <Text testID={`${props.testID}-issue`} style={workflowEditorStyles.issueText}>{props.issue}</Text>}
            </View>
        );
    }
    // Every editor but a text or an object field's starts with a value's field box on its binding line.
    const drawsBindingLine = (unsetEditor !== null || (editing && binding !== undefined && props.renderEditor !== undefined))
        && binding?.kind !== 'text' && binding?.kind !== 'object';
    const pair = (
        <WorkflowFieldPair
            label={props.label}
            trackKey={props.testID}
            // The Action or Workflow names its fields, at any length: a name wraps rather than lose its end.
            labelLines={0}
            valueRef={valueRef}
            labelAlign={drawsBindingLine ? 'bindingLine' : 'center'}
            marker={props.required === true && (binding === undefined || (binding.kind === 'literal' && isBlankWorkflowLiteral(binding.value))) ? (
                <Text testID={`${props.testID}-required`} style={workflowEditorStyles.actionFieldMarker}>{t('workflows.page.blocks.required')}</Text>
            ) : null}
        >
            {value}
            {/* How a field binds is help for the one changing it: it shows under the value while the
                step is selected, never as a paragraph in the label column of a resting card. */}
            {props.note === undefined || !editing ? null
                : <Text testID={`${props.testID}-note`} style={workflowEditorStyles.kindCardNote}>{props.note}</Text>}
            {props.issue === undefined || props.issue === null ? null
                : <Text testID={`${props.testID}-issue`} style={workflowEditorStyles.issueText}>{props.issue}</Text>}
        </WorkflowFieldPair>
    );
    return (
        <View testID={props.testID} ref={rowRef}>
            {rowAction === null ? <View style={workflowEditorStyles.actionFieldRow}>{pair}</View> : (
                <HappierPressable testID={rowAction.testID} accessibilityRole="button"
                    accessibilityLabel={rowAction.accessibilityLabel} onPress={rowAction.onPress}
                    style={(state) => [workflowEditorStyles.actionFieldRow,
                        state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                    {pair}
                </HappierPressable>
            )}
        </View>
    );
}

const VALUE_TRACK_FIELD_LAYOUT = Object.freeze({ maxWidthPx: null, stacked: true });
/** A label level with a field box's first line: the box's height less the label's line, halved, above it. */
const CONTROL_LABEL_ALIGN = Object.freeze({
    alignSelf: 'flex-start' as const,
    paddingTop: (FIELD_BOX_METRICS.minHeightPx - HAPPIER_TYPE_SCALE.label.lineHeight) / 2,
});
/** The inspector's label column (S6 `.uwe-kr`, Option A) at the default text size, from the UI System owner. */
const ACTION_FIELD_LABEL_COLUMN_PX = HAPPIER_PAGE_METRICS.inspectorLabelColumnPx;

/**
 * A typed row's label column and value track (lab `.uwe-kr`): the label says what the value is, on the
 * card's one label track, and the value starts where every other value on the card starts.
 */
export function WorkflowFieldPair(props: Readonly<{
    /** Empty on a field's further values: they keep the label column, so they line up under the first. */
    label: string;
    /** Identifies the row on the card's label track. */
    trackKey: string;
    marker?: React.ReactNode;
    valueRef?: React.Ref<View>;
    /** More than one only where the value is taller than the label, or the name isn't ours to shorten; 0 is all of it. */
    labelLines?: number;
    /**
     * `control`: the value is a field box with lines beneath it (a Machine's outcome), so the label reads level with the
     * box's first line rather than centred on the whole value (WF-ACCEPT-1118 item 9). `bindingLine`: that box stands on a
     * binding's line, inside the line's own padding. Default: centred on the value.
     */
    labelAlign?: 'center' | 'control' | 'bindingLine';
    /**
     * What the row's choice means, as quiet copy under the control in the value column, never inside the label, so the
     * label stays level with its control's first line (lab wc Round 7d).
     */
    note?: React.ReactNode;
    children: React.ReactNode;
}>): React.ReactElement {
    const track = React.useContext(WorkflowKindCardLabelTrack);
    const stacked = track?.stacked === true;
    // The column is measured in text: at a larger text size it widens with its labels, so "Command" never runs into its value.
    const { metricScale } = useHappierTextPresentation({ textScale: useLocalSetting('uiFontScale') });
    // One wrapper at every width, so crossing the phone breakpoint restyles the pair rather than remounting its value: a row
    // (label beside value) when wide; stacked, one column (label, then value) that reads the same in any row that holds it.
    return (
        <View style={[workflowEditorStyles.actionFieldPair, stacked ? workflowEditorStyles.actionFieldStack : null]}>
            <View
                style={[workflowEditorStyles.actionFieldLabelColumn, stacked
                    ? { flexBasis: '100%' }
                    : { width: track?.width ?? (ACTION_FIELD_LABEL_COLUMN_PX * metricScale) },
                    stacked ? null : props.labelAlign === 'control' ? CONTROL_LABEL_ALIGN
                        : props.labelAlign === 'bindingLine' ? [CONTROL_LABEL_ALIGN, workflowEditorStyles.bindingLineLabel] : null]}
                onLayout={track === null || track.width !== null || stacked ? undefined
                    : (event) => track.report(props.trackKey, event.nativeEvent.layout.width)}
            >
                {/* One line (lab BRIEF: one-line labels): a label longer than the column ends in an ellipsis rather than
                    pushing its control down a line. */}
                <Text numberOfLines={props.labelLines ?? 1} style={workflowEditorStyles.actionFieldLabel}>{props.label}</Text>
                {props.marker ?? null}
            </View>
            <View ref={props.valueRef} style={[workflowEditorStyles.actionFieldValue, stacked ? workflowEditorStyles.actionFieldValueStacked : null]}>
                {/* The value track owns its width: a field box in it spans the track, the room this row gives it,
                    rather than holding a page field's inline minimum past a narrow card's edge. */}
                <HappierPageRowFieldLayoutContext.Provider value={VALUE_TRACK_FIELD_LAYOUT}>
                    <FieldValueInsetContext.Provider value={!stacked && props.labelAlign === 'control' ? CONTROL_LABEL_ALIGN.paddingTop : 0}>
                        {props.children}
                    </FieldValueInsetContext.Provider>
                </HappierPageRowFieldLayoutContext.Provider>
                {props.note == null ? null : <View style={workflowEditorStyles.actionFieldNoteLine}>{props.note}</View>}
            </View>
        </View>
    );
}

/** A literal with nothing in it (`""`, spaces): what a pressed "+ Set" leaves before a value is typed. */
function isBlankWorkflowLiteral(value: JsonValue): boolean {
    return typeof value === 'string' && value.trim().length === 0;
}

/**
 * A literal in a label/value row — bound, or a child input's default — reads as the value itself:
 * "complete", "#releases", "open" — no quotes (the row already says it is a value, lab S6), an
 * identifier's underscores as spaces.
 * Declared execution fields (`target`, `permissionMode`) keep their own words.
 */
export function formatWorkflowBindingLiteral(draft: WorkflowEditorDraft, reference: Extract<WorkflowValueReference, { kind: 'literal' }>, fieldName?: string): string {
    if (typeof reference.value === 'string' && fieldName !== 'permissionMode') {
        return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u.test(reference.value) ? reference.value.replaceAll('_', ' ') : reference.value;
    }
    return formatWorkflowValueReference(draft, reference, fieldName);
}

/**
 * One label track per typed card (lab `.uwe-kr`: every value starts on one column). Each row
 * reports its label's natural width once; the card's track is the widest, so values line up
 * instead of starting where each label ends (DESIGN-6 N5).
 */
export const WorkflowKindCardLabelTrack = React.createContext<Readonly<{
    width: number | null;
    report: (rowKey: string, width: number) => void;
    /** A phone sheet's rows (Step options at 390): each label sits on its own line above its value. */
    stacked?: boolean;
}> | null>(null);

/** Step options presented as the phone sheet: labels above their values, no shared column to measure. */
export const WORKFLOW_STACKED_LABEL_TRACK = Object.freeze({ width: null, report: () => {}, stacked: true });

/** The Result row's one line: "Named fields · fixed Yes/No, notes Text". */
export function formatWorkflowNamedResultSummary(
  result: WorkflowResultContract | undefined,
): string | null {
  const projection = projectWorkflowResultFields(result);
  if (projection.kind !== 'fields' || projection.fields.length === 0)
    return null;
  return workflowResultFieldText('summary', {
    fields: projection.fields
      .map((field) => `${field.name} ${formatWorkflowResultFieldType(field)}`)
      .join(', '),
  });
}


/** What a result contract returns, in Step options' Result row. */
export function formatWorkflowResultSummary(result: WorkflowResultContract | undefined): string {
    if (result === undefined || result.kind === 'text') return t('workflows.page.blocks.returnsText');
    if (result.kind === 'json') return formatWorkflowNamedResultSummary(result) ?? t('workflows.page.inspector.returnsStructured');
    return t('workflows.page.inspector.returnsDecision');
}

export function formatWorkflowStepReplySummary(step: Pick<WorkflowStep, 'decisionMode' | 'result'>): string {
    const projection = projectWorkflowResultFields(step.result);
    if (step.decisionMode !== undefined || projection.kind === 'decision') return t('workflows.page.inspector.returnsDecision');
    if (projection.kind === 'fields') return t('workflows.run.stepIo.repliesAsJson', { count: projection.fields.length });
    if (projection.kind === 'advanced') return t('workflows.page.inspector.returnsStructured');
    return t('workflows.run.stepIo.repliesAsText');
}

/**
 * The editor's field select (a binding's source, input, step or field; an input's type): the
 * canonical `DropdownMenu` drawn as a field box, so a choice set never becomes a row of text tabs
 * that runs past the pane (07 §3 control table).
 */
export function WorkflowFieldSelect(props: Readonly<{
    testID: string;
    label: string;
    items: readonly DropdownMenuItem[];
    selectedId: string | null;
    onSelect: (id: string) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const selected = props.items.find((item) => item.id === props.selectedId) ?? null;
    return (
        <View style={workflowEditorStyles.referenceSelect}>
            <DropdownMenu
                testID={props.testID}
                open={open}
                onOpenChange={setOpen}
                items={props.items}
                selectedId={props.selectedId}
                matchTriggerWidth={false}
                onSelect={(id) => { setOpen(false); props.onSelect(id); }}
                trigger={({ toggle }) => (
                    <HappierPressable
                        testID={`${props.testID}-trigger`}
                        accessibilityRole="button"
                        accessibilityLabel={`${props.label}: ${selected?.title ?? ''}`}
                        hasPopup="menu"
                        expanded={open}
                        onPress={toggle}
                        // The field box inside draws the ring.
                        style={HAPPIER_FOCUS_RING_DELEGATED_STYLE}
                    >
                        {(state) => renderDropdownItemTriggerRightElement({
                            detail: typeof selected?.title === 'string' ? selected.title : null,
                            open,
                            detailColor: theme.colors.text.primary,
                            chevronColor: theme.colors.text.secondary,
                            detailDensity: 'compact',
                            field: resolveFieldBoxColors(theme, state.focused ? 'focused' : 'idle'),
                        })}
                    </HappierPressable>
                )}
            />
        </View>
    );
}

export function WorkflowLiteralInput(props: Readonly<{
    rowId: string;
    value: JsonValue;
    displayLabel?: string | null;
    onChange: (value: JsonValue) => void;
}>) {
    const [focused, setFocused] = React.useState(false);
    const [text, setText] = React.useState(() => literalText(props.value));
    const lastEdit = React.useRef<JsonValue | undefined>(undefined);
    React.useEffect(() => {
        if (lastEdit.current !== undefined && sameStrictJsonValue(lastEdit.current, props.value)) return;
        lastEdit.current = undefined;
        setText(literalText(props.value));
    }, [props.value]);

    return (
        <TextInput
            testID={`${props.rowId}-literal`}
            style={workflowEditorStyles.inlineValue}
            value={focused ? text : props.displayLabel ?? literalText(props.value)}
            onFocus={() => { setText(literalText(props.value)); setFocused(true); }}
            onBlur={() => { lastEdit.current = undefined; setFocused(false); }}
            // An empty value well says what goes in it (DESIGN-7 N5), never a blank grey box.
            placeholder={t('workflows.condition.literalPlaceholder')}
            accessibilityLabel={t('workflows.condition.valuePlaceholder')}
            onChangeText={(text) => {
                const value = parseLiteral(text);
                lastEdit.current = value;
                setText(text);
                props.onChange(value);
            }}
        />
    );
}

export function WorkflowValueReferenceEditor(props: Readonly<{
    reference: WorkflowValueReference;
    index: number;
    draft: WorkflowEditorDraft;
    stepId: string;
    initialLiteral?: JsonValue;
    /** True for a loop's after-each-round consumer (`stopWhen`), which resolves inside the body. */
    continuation?: boolean;
    allowStructuredTriggerEvent?: boolean;
    /** The consuming field's canonical contract accepts authored literals only. */
    literalOnly?: boolean;
    onChange: (value: WorkflowValueReference) => void;
    onRemove?: () => void;
    /** The field this value fills, named by its row's "…" menu. */
    label?: string;
    /**
     * Draws a literal value with the consumer's own field (an Action field's
     * options picker), in place of the plain text entry. The binding stays this
     * owner's: the callback receives the literal and reports the next one.
     */
    renderLiteral?: (value: unknown, onChange: (next: unknown) => void) => React.ReactNode;
    /** The presented label for a known literal. Editing still uses the serialized value. */
    literalDisplayLabel?: string | null;
    testIDPrefix: string;
}>): React.ReactElement {
    const rowId = `${props.testIDPrefix}-input-${props.index}`;
    const reference = props.reference;
    return (
        <View style={[workflowEditorStyles.inlineControl, workflowEditorStyles.bindingLine]}>
            {/* A typed value is the field itself, first, so one press on "+ Set" lands in it and typing
                starts (owner G1, 11-15); choosing a value from elsewhere is the picker after it. */}
            {reference.kind === 'literal' && props.renderLiteral !== undefined
                // The consumer's own field sits on the binding's line, like the plain value entry.
                ? <View style={workflowEditorStyles.inlineLiteral}>{props.renderLiteral(reference.value, (next) => props.onChange({
                    kind: 'literal',
                    value: next as Extract<WorkflowValueReference, { kind: 'literal' }>['value'],
                }))}</View>
                : null}
            {reference.kind === 'literal' && props.renderLiteral === undefined ? (
                <WorkflowLiteralInput
                    rowId={rowId}
                    value={reference.value}
                    displayLabel={props.literalDisplayLabel ?? null}
                    onChange={(value) => props.onChange({ kind: 'literal', value })}
                />
            ) : null}
            {props.literalOnly === true && reference.kind === 'literal' ? null : <WorkflowValuePicker
                draft={props.draft}
                consumerBlockId={props.stepId}
                {...(props.continuation === true ? { continuation: true } : {})}
                {...(props.allowStructuredTriggerEvent === true ? { allowStructuredTriggerEvent: true } : {})}
                {...(props.literalOnly === true ? { fixedOnly: true } : {})}
                reference={reference}
                label={t('workflows.input.valueKindGroup')}
                // Moving between inputs keeps the path into them; every other choice names its own.
                onChange={(next) => props.onChange(next.kind === 'input' && reference.kind === 'input' && next.path === undefined && reference.path !== undefined
                    ? { ...next, path: reference.path } : next)}
                onChooseFixedValue={() => props.onChange({ kind: 'literal', value: props.initialLiteral ?? '' })}
                // A typed value is the field itself: choosing one from elsewhere is a quiet press beside it, as a
                // condition's compared value is, never a second select naming the mode (FIN-DESIGN-ACCEPT-2 F12).
                {...(reference.kind === 'literal' ? { renderTrigger: ({ toggle }: Readonly<{ toggle: () => void }>) => (
                    <IconButton testID={`${rowId}-value-trigger`} variant="plain" iconName="link"
                        accessibilityLabel={t('workflows.condition.chooseValue')} tooltip={t('workflows.condition.chooseValue')} onPress={toggle} />
                ) } : {})}
                testID={`${rowId}-value`}
                pathTestID={`${rowId}-path`}
            />}
            {/* Removing a value lives in its row's own "…", never an x beside the field (UI refinements ruling
                2026-11-21); the menu keeps the picker's line on a phone. */}
            {props.onRemove === undefined ? null : (
                <WorkflowBlockActionsMenu testID={`${rowId}-actions`} blockLabel={props.label ?? t('workflows.condition.valuePlaceholder')}
                    actions={[{ id: 'remove', label: t('workflows.editor.remove'), destructive: true,
                        testID: `${rowId}-remove`, onSelect: props.onRemove }]} />
            )}
        </View>
    );
}

/**
 * The values a step's prompt gets without naming them (owner 2026-11-15: no "Uses …" or
 * "Returns …" lines). A value the prompt mentions reads in the prompt as its token; the runtime
 * appends every other bound value after the prompt text, so those trail the prompt as tokens, in
 * the card body. Selected, each trailing value is its binding editor; at rest pressing one selects
 * the step. What a step returns is Step options' Result row.
 */
export function WorkflowStepDataEditor(props: Readonly<{
    draft?: WorkflowEditorDraft | null;
    readDraft?: () => WorkflowEditorDraft;
    trailingReferenceLabels?: readonly Readonly<{ index: number; label: string }>[];
    step: WorkflowStep;
    editable?: boolean;
    /** Whether the trailing values' binding editors show: while the step is selected. */
    editing?: boolean;
    /** Selects the step so its values can be edited (pressing them at rest). */
    onEdit?: () => void;
    onChangeInput: (input: readonly WorkflowValueReference[]) => void;
    onRemoveInput?: (index: number) => void;
    /** A reader's fact on the step's footer line (05's "Open conversation", a Test Run's output). */
    footerAccessory?: React.ReactNode;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const id = `${props.testIDPrefix}-step-${props.step.id}`;
    const editable = props.editable !== false;
    const editing = editable && props.editing !== false;
    const trailing = listWorkflowStepTrailingInputIndexes(props.step);
    const labelByIndex = React.useMemo(
        () => props.trailingReferenceLabels ? new Map(props.trailingReferenceLabels.map(entry => [entry.index, entry.label])) : null,
        [props.trailingReferenceLabels],
    );
    if (trailing.length === 0 && props.footerAccessory == null) return null;
    const activeDraft = editing ? (props.draft ?? props.readDraft?.() ?? null) : null;
    const tokens = editing ? [] : trailing.map((index) => (
        <WorkflowValueReferenceToken key={index} draft={props.draft} label={labelByIndex?.get(index)}
            reference={props.step.input[index]!} testID={`${id}-input-${index}`} />
    ));
    return (
        <View>
            {!editing || activeDraft === null ? null : trailing.map((index) => (
                <View key={index} testID={`${id}-input-${index}-row`} style={workflowEditorStyles.actionFieldRow}>
                    <WorkflowValueReferenceEditor
                        reference={props.step.input[index]!}
                        index={index}
                        draft={activeDraft}
                        stepId={props.step.id}
                        onChange={(value) => props.onChangeInput(props.step.input.map((current, candidate) => (
                            candidate === index ? value : current
                        )))}
                        onRemove={props.onRemoveInput ? () => props.onRemoveInput?.(index) : undefined}
                        // Rows are addressed by their step, exactly as the loop editors
                        // address theirs; the bare editor prefix gave every step's first
                        // input the same identity.
                        testIDPrefix={id}
                    />
                </View>
            ))}
            {tokens.length === 0 && props.footerAccessory == null ? null : <View testID={`${id}-footer`} style={workflowEditorStyles.metaRow}>
                {editable && tokens.length > 0 && props.onEdit !== undefined ? (
                    <HappierPressable
                        testID={`${id}-inputs-edit`}
                        accessibilityRole="button"
                        accessibilityLabel={t('workflows.page.blocks.editInputs')}
                        onPress={props.onEdit}
                        style={(state) => [workflowEditorStyles.metaRow, workflowEditorStyles.inputTokensTarget,
                            state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                    >
                        {tokens}
                    </HappierPressable>
                ) : tokens}
                {props.footerAccessory ?? null}
            </View>}
        </View>
    );
}

/** The step's bound values its prompt does not mention by token, in their bound order. */
export function listWorkflowStepTrailingInputIndexes(step: WorkflowStep): readonly number[] {
    const mentioned = new Set<number>();
    for (const reference of step.document.references) {
        if (reference.kind !== MENTION_KIND_V1.workflowInput) continue;
        const index = readWorkflowStepInputIndexV1(reference.ref);
        if (index !== null) mentioned.add(index);
    }
    return step.input.flatMap((_, index) => (mentioned.has(index) ? [] : [index]));
}

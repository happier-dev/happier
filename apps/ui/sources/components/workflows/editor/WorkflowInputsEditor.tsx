import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID } from '@happier-dev/protocol/inputs/inputTypes';
import { readPreviousMonthDefault } from '@/sync/domains/workflows/workflowAuthoring';
import { readDeviceTimeZone } from '@/utils/datetime/cachedIntlFormatters';
import { isWorkflowAgentChoiceInput } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import type { WorkflowEditorInput } from '@/sync/domains/workflows/workflowEditorDraft';
import { formatWorkflowInputValue, parseWorkflowInputTextDraft } from '@/sync/domains/workflows/workflowInputText';
import type { WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FIELD_BOX_METRICS, resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Switch } from '@/components/ui/forms/Switch';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import {
    describeWorkflowInputRepair,
    describeWorkflowInputValueType,
} from '@/components/workflows/presentation/workflowBlockedReasonText';
import { formatWorkflowValueReference } from '@/components/workflows/presentation/workflowValuePresentation';
import { WorkflowYesNoChoice } from '@/components/workflows/presentation/WorkflowYesNoChoice';
import { isWorkflowBrowserSizeInput } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';
import { WorkflowBrowserSizeField } from '@/components/workflows/run/WorkflowBrowserSizeField';

import { WorkflowQuietAction } from './WorkflowStepInspector';
import { WorkflowDocumentGridContext, workflowEditorStyles } from './workflowEditorStyles';

/**
 * Workflow inputs as one compact table (WF-REDESIGN-1116 change d): Name, Type, Default, Description
 * and Required edited in place, a "…" per row and "Add an input" at its foot. A phone keeps Name, Type
 * and Required; Default and Description move into the row's "…". Workflow settings gives each input a
 * card of its own instead: name and type, then required and default, then the description.
 */
const WEB_TEXT_OVERFLOW = { textOverflow: 'ellipsis' };

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s8 },
    title: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
    table: {
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        borderRadius: theme.borderRadius.md,
        overflow: 'hidden',
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: theme.space.s8,
        paddingHorizontal: theme.space.s8,
        minHeight: FIELD_BOX_METRICS.minHeightPx + theme.space.s8,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    headRow: {
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: theme.space.s8,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s6,
    },
    cardRequired: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    cardRequiredLabel: { ...Typography.variant('label'), color: theme.colors.text.secondary },
    cardsNote: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
    head: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.tertiary, paddingHorizontal: theme.space.s4 },
    nameCol: { flexGrow: 3, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    typeCol: { flexGrow: 2, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    // Beside Name and Required alone, a short type stays whole on one line on a phone; a longer one wraps.
    typeColCompact: { flexGrow: 4 },
    defaultCol: { flexGrow: 3, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    descriptionCol: { flexGrow: 3, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    requiredCol: { width: 72, alignItems: 'flex-start' },
    moreCol: { width: 32, alignItems: 'center' },
    cell: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
        paddingHorizontal: theme.space.s6,
        paddingVertical: theme.space.s4,
        borderWidth: 1,
        borderColor: 'transparent',
        borderRadius: FIELD_BOX_METRICS.radiusPx,
        minWidth: 0,
        // A cell longer than its column ends in an ellipsis instead of a clipped word (WF-ACCEPT-1118B item 10);
        // react-native-web draws it on the single-line input through this web-only property.
        ...WEB_TEXT_OVERFLOW,
    },
    cellMono: { ...Typography.mono() },
    cellFocused: { borderColor: theme.colors.border.strong, backgroundColor: theme.colors.input.background },
    cellInvalid: { borderColor: theme.colors.state.danger.foreground },
    /** A cell that only says what it is, on the edge of the cells that are typed in. */
    fixed: { ...Typography.variant('body'), color: theme.colors.text.primary, paddingHorizontal: theme.space.s6 },
    quiet: { ...Typography.variant('body'), color: theme.colors.text.tertiary, paddingHorizontal: theme.space.s6 },
    typeTrigger: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2, paddingHorizontal: theme.space.s6, alignSelf: 'flex-start', maxWidth: '100%' },
    typeField: { flexShrink: 0, borderRadius: FIELD_BOX_METRICS.radiusPx },
    // In the row's own sheet the choice stands on its label's edge.
    sheetTrigger: { marginLeft: -theme.space.s6 },
    defaultCell: { flexDirection: 'row', alignItems: 'center' },
    defaultText: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
    yesNo: { gap: theme.space.s4, minWidth: 0 },
    repair: { ...Typography.variant('meta'), color: theme.colors.state.danger.textForeground },
    typeText: { ...Typography.variant('body'), color: theme.colors.text.primary, flexShrink: 1 },
    foot: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s12,
        rowGap: theme.space.s4,
        justifyContent: 'space-between',
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s8,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    add: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingHorizontal: theme.space.s4 },
    addLabel: { ...Typography.variant('label'), color: theme.colors.text.secondary },
    // Beside Add it stands at the row's end; on a line of its own it starts on Add's edge.
    note: { ...Typography.variant('meta'), color: theme.colors.text.tertiary, flexShrink: 1, paddingHorizontal: theme.space.s4 },
    sheet: { gap: theme.space.s12, padding: theme.space.s16 },
    sheetLabel: { ...Typography.variant('label'), color: theme.colors.text.secondary },
    remove: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, alignSelf: 'flex-start', paddingVertical: theme.space.s4 },
    removeLabel: { ...Typography.variant('label'), color: theme.colors.state.danger.textForeground },
}));

const VALUE_TYPES = ['string', 'number', 'boolean', 'json'] as const;
const AGENT_TYPE = 'agent';
const PARTICIPANT_TYPE = 'agentParticipant';
const PARTICIPANT_LIST_TYPE = 'agentParticipantList';

function nextInputName(inputs: readonly WorkflowInputDefinition[]): string {
    const taken = new Set(inputs.map((input) => input.name));
    if (!taken.has('input')) return 'input';
    let ordinal = 2;
    while (taken.has(`input${ordinal}`)) ordinal += 1;
    return `input${ordinal}`;
}

function parseDefault(type: WorkflowInputDefinition['valueType'], text: string): Pick<WorkflowEditorInput, 'default' | 'unresolvedDefaultText'> {
    const parsed = parseWorkflowInputTextDraft({ valueType: type }, text.trim().length === 0 ? '' : text);
    return { default: parsed.value, ...(parsed.invalid ? { unresolvedDefaultText: text } : {}) };
}

const TYPE_ITEMS = (rowId: string): DropdownMenuItem[] => [
    ...VALUE_TYPES.map((valueType) => ({
        id: valueType, testID: `${rowId}-type-${valueType}`, title: describeWorkflowInputValueType(valueType),
    })),
    { id: AGENT_TYPE, testID: `${rowId}-type-${AGENT_TYPE}`, title: t('agentInput.agent.sectionTitle') },
    { id: PARTICIPANT_TYPE, testID: `${rowId}-type-${PARTICIPANT_TYPE}`, title: t('workflows.inputs.typeParticipant') },
    { id: PARTICIPANT_LIST_TYPE, testID: `${rowId}-type-${PARTICIPANT_LIST_TYPE}`, title: t('workflows.inputs.typeParticipants') },
];

const PREVIOUS_MONTH = 'previousMonth';
const NO_DEFAULT = 'none';
const DEFAULT_ITEMS = (rowId: string): DropdownMenuItem[] => [
    { id: NO_DEFAULT, testID: `${rowId}-default-from-${NO_DEFAULT}`, title: t('workflows.inputs.noDefault') },
    { id: PREVIOUS_MONTH, testID: `${rowId}-default-from-${PREVIOUS_MONTH}`, title: t('workflows.inputs.previousMonth'),
        subtitle: t('workflows.inputs.previousMonthHint') },
];

/** A table cell edited in place: its value as text, the field box only while it has the caret. */
function InputCell(props: Readonly<{
    value: string;
    onChangeText: (text: string) => void;
    accessibilityLabel: string;
    placeholder?: string;
    monospace?: boolean;
    invalid?: boolean;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [focused, setFocused] = React.useState(false);
    return (
        <TextInput
            testID={props.testID}
            value={props.value}
            onChangeText={props.onChangeText}
            accessibilityLabel={props.accessibilityLabel}
            {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
            placeholderTextColor={theme.colors.input.placeholder}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            autoCapitalize="none"
            autoCorrect={false}
            numberOfLines={1}
            style={[styles.cell, props.monospace ? styles.cellMono : null, focused ? styles.cellFocused : null,
                props.invalid ? styles.cellInvalid : null]}
        />
    );
}

function WorkflowInputRow(props: Readonly<{
    input: WorkflowEditorInput;
    index: number;
    compact: boolean;
    card: boolean;
    onChange: (next: WorkflowEditorInput) => void;
    onRemove: () => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { input } = props;
    const { unresolvedDefaultText, ...inputWithoutUnresolvedDefault } = input;
    const [defaultText, setDefaultText] = React.useState(() => unresolvedDefaultText ?? formatWorkflowInputValue(input.default, input.valueType));
    // The draft is the source of truth; the typed text survives only while it
    // still means the draft's default, so an unresolved default keeps the exact
    // text on screen and an external change (undo, reopen) replaces it.
    const defaultTextRef = React.useRef(defaultText);
    defaultTextRef.current = defaultText;
    React.useEffect(() => {
        const meant = parseDefault(input.valueType, defaultTextRef.current);
        if (meant.unresolvedDefaultText === unresolvedDefaultText && sameStrictJsonValue(meant.default, input.default)) return;
        setDefaultText(unresolvedDefaultText ?? formatWorkflowInputValue(input.default, input.valueType));
    }, [input.default, input.valueType, unresolvedDefaultText]);
    const defaultInvalid = !input.required && unresolvedDefaultText !== undefined;
    const defaultRepair = defaultInvalid ? describeWorkflowInputRepair({ valueType: input.valueType, errorCode: 'invalid_input' }) : null;
    const rowId = `${props.testIDPrefix}-input-${props.index}`;
    const [typeOpen, setTypeOpen] = React.useState(false);
    const [defaultOpen, setDefaultOpen] = React.useState(false);
    const defaultItems = React.useMemo(() => DEFAULT_ITEMS(rowId), [rowId]);
    const [moreOpen, setMoreOpen] = React.useState(props.compact && defaultInvalid);
    const moreAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const typeItems = React.useMemo(() => TYPE_ITEMS(rowId), [rowId]);
    const typeId = input.inputType && 'hostType' in input.inputType && input.inputType.hostType === 'agentParticipant'
        ? input.multiple ? PARTICIPANT_LIST_TYPE : PARTICIPANT_TYPE
        : isWorkflowAgentChoiceInput(input) ? AGENT_TYPE : input.valueType;
    const selectType = (id: string) => {
        setTypeOpen(false);
        const { minItems, uniqueItems, ...scalarInput } = inputWithoutUnresolvedDefault;
        if (id === AGENT_TYPE) {
            const { inputType: _inputType, multiple: _multiple, enum: _enum,
                optionsSourceId: _optionsSourceId, default: _default, defaultFrom: _defaultFrom, ...base } = scalarInput;
            setDefaultText('');
            props.onChange({ ...base, valueType: 'string', optionsSourceId: EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID });
            return;
        }
        if (id === PARTICIPANT_TYPE || id === PARTICIPANT_LIST_TYPE) {
            const { inputType: _inputType, multiple: _multiple, enum: _enum,
                optionsSourceId: _optionsSourceId, default: _default, defaultFrom: _defaultFrom, ...base } = scalarInput;
            setDefaultText('');
            props.onChange({ ...base, valueType: 'json', inputType: { hostType: 'agentParticipant' },
                ...(id === PARTICIPANT_LIST_TYPE ? { multiple: true,
                    ...(minItems === undefined ? {} : { minItems }),
                    ...(uniqueItems === undefined ? {} : { uniqueItems }),
                } : {}) });
            return;
        }
        const valueType = VALUE_TYPES.find((candidate) => candidate === id);
        if (valueType === undefined) return;
        const nextDefault = parseDefault(valueType, defaultText);
        const { inputType: _inputType, multiple: _multiple, defaultFrom: _defaultFrom, optionsSourceId, enum: choices, ...base } = scalarInput;
        props.onChange({ ...base, valueType,
            ...(valueType === 'string' && choices !== undefined ? { enum: choices } : {}),
            ...(optionsSourceId === undefined || isWorkflowAgentChoiceInput(input) ? {} : { optionsSourceId }),
            ...nextDefault });
    };
    const changeDefault = (text: string) => {
        setDefaultText(text);
        props.onChange({ ...inputWithoutUnresolvedDefault, ...parseDefault(input.valueType, text) });
    };
    const changeDescription = (description: string) => props.onChange({
        ...input,
        ...(description.length === 0 ? { description: undefined } : { description }),
    });
    const previousMonth = readPreviousMonthDefault(input) !== null;
    const typeLabel = (title: string | undefined) => previousMonth ? t('workflows.inputs.typeMonth') : title ?? '';
    // A Yes or no default is chosen in its own control, never typed or taken from a month.
    const yesNo = input.valueType === 'boolean' && !input.multiple;
    // Only an input typed in place can take its month from the start; a choice keeps its own options.
    const takesMonth = previousMonth || !yesNo && input.inputType === undefined && input.optionsSourceId === undefined && input.enum === undefined;
    const selectDefault = (id: string) => {
        setDefaultOpen(false);
        if ((id === PREVIOUS_MONTH) === previousMonth) return;
        const { default: _default, defaultFrom: _defaultFrom, ...base } = inputWithoutUnresolvedDefault;
        setDefaultText('');
        // The start fills it in, so it is always there; the zone is for a start whose schedule names none.
        props.onChange(id === PREVIOUS_MONTH ? { ...base, valueType: 'json', required: true,
            defaultFrom: { kind: 'previous_calendar_month', timeZone: readDeviceTimeZone() ?? undefined } } : { ...base, required: false });
    };
    const defaultMenu = !takesMonth || isWorkflowBrowserSizeInput(input) ? null : <DropdownMenu
        testID={`${rowId}-default-from`}
        open={defaultOpen}
        onOpenChange={setDefaultOpen}
        items={defaultItems}
        selectedId={previousMonth ? PREVIOUS_MONTH : input.default === undefined && unresolvedDefaultText === undefined ? NO_DEFAULT : null}
        matchTriggerWidth={false}
        onSelect={selectDefault}
        trigger={({ toggle }) => (
            <HappierPressable
                testID={`${rowId}-default-from-trigger`}
                accessibilityRole="button"
                accessibilityLabel={previousMonth ? `${t('workflows.inputs.defaultValue')}: ${t('workflows.inputs.previousMonth')}` : t('workflows.inputs.defaultValue')}
                hasPopup="menu"
                expanded={defaultOpen}
                onPress={toggle}
                style={(state) => [styles.typeTrigger, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
            >
                {previousMonth ? <Text numberOfLines={1} style={styles.typeText}>{t('workflows.inputs.previousMonth')}</Text> : null}
                <Icon name={defaultOpen ? 'caret-up' : 'caret-down'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            </HappierPressable>
        )}
    />;
    const yesNoDefault = (testID: string) => <View style={styles.yesNo}>
        <WorkflowYesNoChoice testIDPrefix={testID} accessibilityLabel={t('workflows.inputs.defaultValue')}
            value={unresolvedDefaultText !== undefined ? null : input.default === undefined || typeof input.default === 'boolean' ? input.default : null}
            unsetLabel={t('workflows.inputs.noDefault')}
            onChange={(next) => changeDefault(next === undefined ? '' : String(next))} />
        {defaultInvalid ? <Text testID={`${testID}-repair`} style={styles.repair}>{t('workflows.condition.mismatchYesNo', {
            source: t('workflows.inputs.defaultValue'), value: formatWorkflowValueReference({ blocks: [] }, { kind: 'literal', value: unresolvedDefaultText }),
        })}</Text> : null}
    </View>;
    // A required input has no fallback: a run must supply it, so its Default cell says so quietly.
    // A saved test's browser size is known by its name and always has one: only the size itself is changed here.
    const size = isWorkflowBrowserSizeInput(input);
    const typedDefaultCell = size
        ? <WorkflowBrowserSizeField testID={`${rowId}-size`} value={input.default} onChange={(next) => props.onChange({ ...inputWithoutUnresolvedDefault, default: next })} />
        : input.required
        ? <Text style={styles.quiet} accessibilityLabel={t('workflows.inputs.defaultValue')}>{'\u2014'}</Text>
        : yesNo ? yesNoDefault(`${rowId}-default`)
        : <InputCell testID={`${rowId}-default`} value={defaultText} onChangeText={changeDefault}
            accessibilityLabel={defaultRepair ?? t('workflows.inputs.defaultValue')} placeholder={t('workflows.inputs.defaultValue')}
            invalid={defaultInvalid} />;
    const defaultCell = previousMonth ? defaultMenu : <View style={styles.defaultCell}>
        <View style={styles.defaultText}>{typedDefaultCell}</View>{defaultMenu}
    </View>;
    const descriptionCell = <InputCell testID={`${rowId}-description`} value={input.description ?? ''} onChangeText={changeDescription}
        accessibilityLabel={t('workflows.inputs.descriptionPlaceholder')} placeholder={t('workflows.inputs.descriptionPlaceholder')} />;
    const typeCell = size ? <Text numberOfLines={1} style={styles.fixed}>{t('workflows.page.inspector.resultFields.typeChoice')}</Text> : <DropdownMenu
        testID={`${rowId}-type`}
        open={typeOpen}
        onOpenChange={setTypeOpen}
        items={typeItems}
        selectedId={typeId}
        matchTriggerWidth={false}
        onSelect={selectType}
        trigger={({ toggle, selectedItem }) => (
            <HappierPressable
                testID={`${rowId}-type-trigger`}
                accessibilityRole="button"
                accessibilityLabel={`${t('workflows.inputs.typeLabel')}: ${typeLabel(selectedItem?.title)}`}
                hasPopup="menu"
                expanded={typeOpen}
                onPress={toggle}
                style={(state) => [props.card ? styles.typeField : styles.typeTrigger, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
            >
                {/* In a card the type is a field beside the name's; in the table it is a cell. */}
                {props.card ? renderDropdownItemTriggerRightElement({
                    detail: typeLabel(selectedItem?.title), open: typeOpen, detailColor: theme.colors.text.primary,
                    chevronColor: theme.colors.text.secondary, field: resolveFieldBoxColors(theme), fieldSpan: 'intrinsic',
                }) : <>
                    <Text numberOfLines={props.compact ? 2 : 1} style={styles.typeText}>{typeLabel(selectedItem?.title)}</Text>
                    <Icon name={typeOpen ? 'caret-up' : 'caret-down'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                </>}
            </HappierPressable>
        )}
    />;
    const requiredSwitch = (
        <Switch
            testID={`${rowId}-required`}
            accessibilityLabel={t('workflows.inputs.required')}
            value={input.required}
            disabled={size}
            onValueChange={(required) => props.onChange(required
                ? { ...inputWithoutUnresolvedDefault, required: true, default: undefined }
                // Without the start's own month there is a plain, empty default again.
                : { ...input, required: false, ...(previousMonth ? { defaultFrom: undefined } : {}) })}
        />
    );
    if (props.card) {
        const plainDefault = !size && !previousMonth && !input.required;
        return (
            <View testID={rowId} style={workflowEditorStyles.settingsCard} accessibilityRole="summary">
                <View style={workflowEditorStyles.settingsCardLine}>
                    <View style={workflowEditorStyles.settingsCardField}>
                        {size ? <Text testID={`${rowId}-name`} numberOfLines={1} style={styles.fixed}>{t('workflowSuites.sizes.size')}</Text>
                            : <FieldTextInput testID={`${rowId}-name`} value={input.name} monospace autoCapitalize="none"
                                onChangeText={(name) => props.onChange({ ...input, name })}
                                accessibilityLabel={t('workflows.inputs.namePlaceholder')} placeholder={t('workflows.inputs.namePlaceholder')} />}
                    </View>
                    {typeCell}
                    <IconButton testID={`${rowId}-remove`} iconName="x" variant="plain" accessibilityLabel={t('workflows.editor.remove')}
                        accessibilityHint={size ? t('workflowSuites.sizes.size') : input.name} onPress={props.onRemove} />
                </View>
                <View style={workflowEditorStyles.settingsCardLine}>
                    <View style={styles.cardRequired}>
                        {requiredSwitch}
                        <Text aria-hidden style={styles.cardRequiredLabel}>{t('workflows.inputs.required')}</Text>
                    </View>
                    {plainDefault ? <View style={workflowEditorStyles.settingsCardField}>
                        {yesNo ? yesNoDefault(`${rowId}-default`) : <FieldTextInput testID={`${rowId}-default`} value={defaultText} onChangeText={changeDefault}
                            placeholder={t('workflows.inputs.defaultValue')} accessibilityLabel={t('workflows.inputs.defaultValue')}
                            error={defaultRepair} />}
                    </View> : size ? <View style={workflowEditorStyles.settingsCardField}>{typedDefaultCell}</View> : null}
                    {defaultMenu}
                </View>
                <FieldTextInput testID={`${rowId}-description`} value={input.description ?? ''} onChangeText={changeDescription}
                    placeholder={t('workflows.inputs.descriptionPlaceholder')} accessibilityLabel={t('workflows.inputs.descriptionPlaceholder')} />
            </View>
        );
    }
    return (
        <View testID={rowId} style={styles.row} accessibilityRole="summary">
            <View style={styles.nameCol}>
                {size ? <Text testID={`${rowId}-name`} numberOfLines={1} style={styles.fixed}>{t('workflowSuites.sizes.size')}</Text> : <InputCell testID={`${rowId}-name`} value={input.name} monospace onChangeText={(name) => props.onChange({ ...input, name })}
                    accessibilityLabel={t('workflows.inputs.namePlaceholder')} placeholder={t('workflows.inputs.namePlaceholder')} />}
            </View>
            <View style={[styles.typeCol, props.compact ? styles.typeColCompact : null]}>
                {typeCell}
            </View>
            {props.compact ? null : <View style={styles.defaultCol}>{defaultCell}</View>}
            {props.compact ? null : <View style={styles.descriptionCol}>{descriptionCell}</View>}
            <View style={styles.requiredCol}>
                {requiredSwitch}
            </View>
            <View style={styles.moreCol} ref={moreAnchorRef} collapsable={false}>
                <IconButton
                    testID={`${rowId}-more`}
                    iconName="dots-three"
                    variant="plain"
                    accessibilityLabel={t('common.moreActions')}
                    accessibilityHint={size ? t('workflowSuites.sizes.size') : input.name}
                    onPress={() => setMoreOpen((current) => !current)}
                    expanded={moreOpen}
                    hasPopup="dialog"
                />
            </View>
            {moreOpen ? (
                <Popover
                    open
                    anchorRef={moreAnchorRef}
                    boundaryRef={null}
                    placement="auto-vertical"
                    phonePresentation="sheet"
                    sheetHeader="none"
                    accessibilityLabel={size ? t('workflowSuites.sizes.size') : input.name}
                    edgePadding={{ horizontal: 12, vertical: 12 }}
                    portal={{ web: { target: 'body' }, native: true, matchAnchorWidth: false }}
                    maxWidthCap={360}
                    onRequestClose={() => setMoreOpen(false)}
                >
                    {({ maxHeight, maxWidth }) => (
                        <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={{ width: Math.min(maxWidth, 360) }}>
                            <View style={styles.sheet}>
                                {/* A phone's table keeps three columns; the rest of the input is edited here. */}
                                {props.compact ? (
                                    <>
                                        <Text style={styles.sheetLabel}>{t('workflows.inputs.defaultColumn')}</Text>
                                        {previousMonth ? <View style={styles.sheetTrigger}>{defaultMenu}</View> : <View style={styles.defaultCell}>
                                            <View style={styles.defaultText}>
                                                {size ? typedDefaultCell : input.required ? <Text style={styles.quiet}>{t('workflows.inputs.required')}</Text> : yesNo ? yesNoDefault(`${rowId}-default-sheet`) : (
                                                    <FieldTextInput testID={`${rowId}-default-sheet`} value={defaultText} onChangeText={changeDefault}
                                                        placeholder={t('workflows.inputs.defaultValue')} accessibilityLabel={t('workflows.inputs.defaultValue')}
                                                        error={defaultRepair} />
                                                )}
                                            </View>
                                            {defaultMenu}
                                        </View>}
                                        <Text style={styles.sheetLabel}>{t('workflows.inputs.descriptionColumn')}</Text>
                                        <FieldTextInput testID={`${rowId}-description-sheet`} value={input.description ?? ''} onChangeText={changeDescription}
                                            placeholder={t('workflows.inputs.descriptionPlaceholder')} accessibilityLabel={t('workflows.inputs.descriptionPlaceholder')} />
                                    </>
                                ) : null}
                                <HappierPressable
                                    testID={`${rowId}-remove`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('workflows.editor.remove')}
                                    onPress={() => { setMoreOpen(false); props.onRemove(); }}
                                    style={(state) => [styles.remove, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                                        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                                >
                                    <Icon name="trash" size={ICON_SIZE.xs} color={theme.colors.state.danger.foreground} />
                                    <Text style={styles.removeLabel}>{t('workflows.editor.remove')}</Text>
                                </HappierPressable>
                            </View>
                        </FloatingOverlay>
                    )}
                </Popover>
            ) : null}
        </View>
    );
}

export function WorkflowInputsEditor(props: Readonly<{
    inputs: readonly WorkflowEditorInput[];
    onChange: (inputs: readonly WorkflowEditorInput[]) => void;
    /** The heading in its host's words ("Workflow inputs" in How and where it runs). */
    title?: string;
    /** What the inputs are for, at the table's foot. */
    note?: string;
    /** `cards`: one card per input, for a panel that gives the inputs its whole width (Workflow settings). */
    presentation?: 'table' | 'cards';
    testIDPrefix: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const compact = React.useContext(WorkflowDocumentGridContext) !== 'wide';
    const cards = props.presentation === 'cards';
    const addInput = () => props.onChange([...props.inputs, {
        name: nextInputName(props.inputs),
        valueType: 'string',
        required: false,
    }]);
    const rows = props.inputs.map((input, index) => (
        <WorkflowInputRow
            key={index}
            input={input}
            index={index}
            compact={compact}
            card={cards}
            onChange={(next) => props.onChange(props.inputs.map((current, candidate) => (
                candidate === index ? next : current
            )))}
            onRemove={() => props.onChange(props.inputs.filter((_current, candidate) => candidate !== index))}
            testIDPrefix={props.testIDPrefix}
        />
    ));
    if (cards) return (
        <View testID={`${props.testIDPrefix}-inputs`} style={workflowEditorStyles.settingsCards} accessibilityRole="list">
            {rows}
            <WorkflowQuietAction place="plain" leadingPlus label={t('workflows.inputs.addInput')} onPress={addInput}
                testID={`${props.testIDPrefix}-inputs-add`} />
            {props.note === undefined ? null : <Text style={styles.cardsNote}>{props.note}</Text>}
        </View>
    );
    return (
        <View testID={`${props.testIDPrefix}-inputs`} style={styles.root}>
            <Text style={styles.title}>{props.title ?? t('workflows.inputs.title')}</Text>
            <View style={styles.table} accessibilityRole="list">
                {props.inputs.length === 0 ? null : (
                    <View style={styles.headRow} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                        <Text style={[styles.head, styles.nameCol]}>{t('workflows.inputs.nameColumn')}</Text>
                        <Text style={[styles.head, styles.typeCol, compact ? styles.typeColCompact : null]}>{t('workflows.inputs.typeLabel')}</Text>
                        {compact ? null : <Text style={[styles.head, styles.defaultCol]}>{t('workflows.inputs.defaultColumn')}</Text>}
                        {compact ? null : <Text style={[styles.head, styles.descriptionCol]}>{t('workflows.inputs.descriptionColumn')}</Text>}
                        <Text style={[styles.head, styles.requiredCol]}>{t('workflows.inputs.required')}</Text>
                        <View style={styles.moreCol} />
                    </View>
                )}
                {rows}
                <View style={[styles.foot, props.inputs.length === 0 ? { borderTopWidth: 0 } : null]}>
                    <HappierPressable
                        testID={`${props.testIDPrefix}-inputs-add`}
                        accessibilityRole="button"
                        accessibilityLabel={t('workflows.inputs.addInput')}
                        onPress={addInput}
                        style={(state) => [styles.add, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                    >
                        <Icon name="plus" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                        <Text style={styles.addLabel}>{t('workflows.inputs.addInput')}</Text>
                    </HappierPressable>
                    {props.note === undefined ? null : <Text style={styles.note}>{props.note}</Text>}
                </View>
            </View>
        </View>
    );
}

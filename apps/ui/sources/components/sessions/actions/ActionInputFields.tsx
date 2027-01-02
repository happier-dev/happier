import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
    actionInputOptionValueKey,
    isSameActionInputOptionValue,
    readActionInputOptionValue,
    type ActionInputFieldHint,
    type ActionInputOption,
    type ActionInputOptionValue,
    type EffectiveActionInputField,
} from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import {
    HAPPIER_FOCUS_RING_DELEGATED_STYLE,
    HappierField,
    HappierForm,
    HappierPressable,
    happierFormMarksOptionalFields,
    HappierInputField,
    patchHappierActionInputPath,
    planHappierSelectOptions,
    readHappierActionInputPath,
    resolveHappierActionFieldPresentation,
    resolveHappierChoiceControl,
    type HappierActionFieldPresentation,
    type HappierSelectOption,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { DropdownMenu, type DropdownMenuFooterNote } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readInputOptionsDependencyPath, type InputFieldOptionsState } from './inputFieldOptionsStore';
import { ActionInputOptionsNotice } from './ActionInputOptionsNotice';
import { t } from '@/text';
import type { ResolveSessionActionFieldOptions } from './sessionActionFieldOptions';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { WithInputPickerValueLabel } from './InputPickerValueLabel';
import { InputTypePickerHostProvider } from './InputTypePickerHostProvider';

export type ActionFieldOption = ActionInputOption;

const FIELD_STYLE = { marginTop: 10 } as const;
// The Home-readable token field brings the saved-secret owner with it, so it loads only when a form declares one.
const LazyHostedWorkerSecretActionField = retryableLazy(async () => ({
    default: (await import('./HostedWorkerSecretActionField')).HostedWorkerSecretActionField,
}));
/** A framed marked choice's press spans its field; the drawn box inside carries the focus ring. */
const FIELD_TRIGGER_STYLE = { alignSelf: 'stretch', ...HAPPIER_FOCUS_RING_DELEGATED_STYLE } as const;
export const CHOICE_ACTION_VALUE = { kind: 'choice-action' } as const;

/** Compatibility names for existing core callers; algorithms live in plugin-ui presentation. */
export const getValueAtPath = readHappierActionInputPath;
export const setValueAtTopLevelPatch = patchHappierActionInputPath;

function readActionInputSelectionForPresentation(
    field: Pick<ActionInputFieldHint, 'widget'>,
    value: unknown,
): ActionInputOptionValue | readonly ActionInputOptionValue[] | undefined {
    if (field.widget === 'select') return readActionInputOptionValue(value);
    if (field.widget !== 'multiselect') return undefined;
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        const optionValue = readActionInputOptionValue(item);
        return optionValue === undefined ? [] : [optionValue];
    });
}

/** The presentation this file renders a field from, for a given input record. */
export function resolveActionFieldPresentationForInput(
    field: ActionInputFieldHint,
    input: Record<string, unknown>,
): HappierActionFieldPresentation<ActionInputOptionValue> | null {
    const path = typeof field?.path === 'string' ? field.path : '';
    const widget = typeof field?.widget === 'string' ? field.widget : '';
    if (!path || !widget) return null;
    const value = readHappierActionInputPath(input, path);
    return resolveHappierActionFieldPresentation<ActionInputOptionValue>(
        field,
        value,
        readActionInputSelectionForPresentation(field, value),
    );
}

/** A number that stands for an empty field reads as its words. A declared choice reads by the same options as its picker; unavailable choices never become raw identifiers. */
export function formatActionInputFieldChoice(
    field: ActionInputFieldHint,
    value: unknown,
    resolveOptions: ResolveSessionActionFieldOptions,
): string | null {
    if (field.emptyValue !== undefined && value === field.emptyValue.value) return field.emptyValue.label;
    if (field.widget !== 'select' && field.widget !== 'multiselect') return null;
    const selection = readActionInputSelectionForPresentation(field, value);
    const values = field.widget === 'multiselect' && Array.isArray(selection) ? selection
        : selection === undefined ? [] : [selection];
    if (values.length === 0) return null;
    const options = resolveOptions(field);
    const labels = values.map(selected => options.find(option => isSameActionInputOptionValue(selected, option.value))?.label);
    if (labels.every(label => label !== undefined)) return labels.join(', ');
    if (selection === null || selection === '') return null;
    if (field.allowCustomValue === true) return null;
    return resolveOptions.state?.(field).status === 'loading' ? t('common.loading') : t('common.unavailable');
}

function OptionsEmptyAction(props: Readonly<{
    action: NonNullable<InputFieldOptionsState['emptyAction']>;
    pluginId: string;
    pickerContext: ResolveSessionActionFieldOptions['pickerContext'];
}>) {
    const navigation = usePluginSurfaceDestinationNavigationBinding();
    const localize = usePluginLocalizedTextResolver({ projection: props.pickerContext?.pluginUiProjection ?? navigation?.projection });
    if (!navigation) return null;
    const label = localize(props.pluginId, props.action.label);
    return <RoundButton size="small" display="secondary" title={label} accessibilityLabel={label} action={async () => {
        const result = await navigation.openSurface({ destination: props.action.destination }, props.pickerContext?.accountLifetime?.scope);
        if (!result.ok) Modal.alert(t('common.unavailable'));
    }} />;
}

export function ActionInputFields(props: Readonly<{
    /**
     * Forms resolve visibility, requiredness, and disabled state at the Protocol
     * input-hints owner before entering this shared presentation adapter.
     */
    fields: readonly EffectiveActionInputField[];
    input: Record<string, unknown>;
    editable: boolean;
    /** Submission state projected by the form lifecycle owner. */
    busy?: boolean;
    resolveFieldOptions: ResolveSessionActionFieldOptions;
    presentMarkedOptions?: boolean;
    /**
     * A host's identity mark for a field's choices (Setup's resource field wears its platform's mark, as its New name
     * does): it stands for every option's declared glyph, in the menu and on the field, so the marks agree (R3 D10).
     */
    resolveOptionMark?: (field: EffectiveActionInputField) => React.ReactNode | undefined;
    /**
     * A marked choice's state at its row's end ("Connected", or "Signed out" in the warning ink): an account picker's
     * rows say which accounts work now (lab machine-pick-1204 o-2acc).
     */
    resolveOptionStatus?: (field: EffectiveActionInputField, option: ActionFieldOption) => Readonly<{ label: string; tone?: 'warning' }> | undefined;
    /** One quiet line under a marked choice's rows (where an account's key stays), set on the menu's row columns. */
    resolveChoiceFooter?: (field: EffectiveActionInputField) => DropdownMenuFooterNote | undefined;
    resolveChoiceAction?: (field: EffectiveActionInputField) => Readonly<{
        label: string;
        run: () => void;
        presentation?: 'dropdown';
        /** The row's mark when it leads somewhere instead of making a new choice. */
        icon?: ActionFieldOption['icon'];
    }> | undefined;
    /** The host's next step beside a settled empty choice list, when the plugin declares none of its own. */
    resolveOptionsEmptyAction?: (field: EffectiveActionInputField) => Readonly<{ label: string; onPress: () => void; testID?: string }> | undefined;
    onPatch: (patch: Record<string, unknown>) => void;
    resolveFieldTestID?: (field: EffectiveActionInputField) => string | undefined;
    /** The form owner's validation for one field, said under that field. */
    resolveFieldIssue?: (field: EffectiveActionInputField) => string | undefined;
    /** Every required field keeps the line its issue will take, so the form does not grow when one is said. */
    reserveFieldIssue?: boolean;
    /**
     * The choice above that this field waits on, by its drawn label, when the form owner holds the field back until it
     * is made (Setup's Project before an account is chosen): the field stays closed and says what to choose first.
     * `{ reading }` is a wait that is not another field, said as given ("After you connect", lab machine-pick-1204
     * o-2none). Any widget waits the same way: a closed box with the reading in it.
     */
    resolveFieldWaitsOn?: (field: EffectiveActionInputField) => string | Readonly<{ reading: string }> | undefined;
    /**
     * `none`: an enclosing row already names the field, so the control draws no label of its own. `field`: each field
     * stands on its host's flow grid (a machine flow step's pairs): its label over its box, with no row around it and
     * no space of its own above it.
     */
    frame?: 'field' | 'none';
    getChipAccessibilityLabel?: (args: Readonly<{
        field: EffectiveActionInputField;
        option: ActionFieldOption;
        selected: boolean;
    }>) => string | undefined;
}>) {
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);

    return (
        <InputTypePickerHostProvider enabled={props.fields.some((field) => field.inputType !== undefined)}
            requiresPluginTypes={props.fields.some(field => field.inputType !== undefined && 'pluginId' in field.inputType)}
            {...props.resolveFieldOptions.pickerContext}>
        <CoreCollectionScope>
        <HappierForm busy={props.busy} marksOptionalFields={happierFormMarksOptionalFields(props.fields)} stacked={props.frame !== 'none'}>
            {props.fields.map((field, index) => {
                const path = typeof field?.path === 'string' ? field.path : '';
                const widget = typeof field?.widget === 'string' ? field.widget : '';
                if (!path || !widget) return null;
                const label = typeof field?.title === 'string' ? field.title : path;
                const value = readHappierActionInputPath(props.input, path);
                if (field.inputType && 'hostType' in field.inputType && field.inputType.hostType === 'hostedWorkerSecret') {
                    const waiting = <MarkedActionChoice label={label} frame={props.frame ?? 'field'} required={field.required} theme={presentationTheme} value={undefined}
                        options={[]} placeholder={t('common.loading')} disabled testID={props.resolveFieldTestID?.(field)} onChange={() => {}} />;
                    return <View key={path} style={props.frame !== undefined && index === 0 ? undefined : FIELD_STYLE}>
                        <React.Suspense fallback={waiting}>
                            <LazyHostedWorkerSecretActionField field={field} consent={field.inputType.consent} value={value}
                                lifetime={props.resolveFieldOptions.pickerContext?.accountLifetime}
                                onChange={next => props.onPatch(patchHappierActionInputPath(props.input, path, next))}
                                disabled={!props.editable || field.disabled === true || props.busy === true} frame={props.frame}
                                issue={props.resolveFieldIssue?.(field)} testID={props.resolveFieldTestID?.(field)} theme={presentationTheme} />
                        </React.Suspense>
                    </View>;
                }
                const selection = readActionInputSelectionForPresentation(field, value);
                const choices = widget === 'select' || widget === 'multiselect';
                const optionState = choices ? props.resolveFieldOptions.state?.(field) : undefined;
                const inputTypePluginId = field.inputType && 'pluginId' in field.inputType ? field.inputType.pluginId : undefined;
                // Choices that read another field's answer wait for it: the field stays closed and says what to choose
                // first, rather than reporting the owner's dependency refusal as a failed read.
                const dependencyPath = readInputOptionsDependencyPath(optionState);
                const waitsOn = dependencyPath === undefined ? undefined : props.fields.find(candidate => candidate.path === dependencyPath);
                const waitsOnHost = props.resolveFieldWaitsOn?.(field);
                const waitsOnLabel = typeof waitsOnHost === 'string' ? waitsOnHost
                    : waitsOnHost === undefined && waitsOn ? (typeof waitsOn.title === 'string' ? waitsOn.title : waitsOn.path) : undefined;
                const waitingReading = typeof waitsOnHost === 'object' ? waitsOnHost.reading
                    : waitsOnLabel === undefined ? undefined : t('workflows.start.choicesNeedField', { field: waitsOnLabel });
                const unsetLabel = value === undefined && waitingReading === undefined ? field.unsetLabel : undefined;
                const readsDefaultBesideControl = widget === 'multiselect' || widget === 'boolean' || widget === 'date_range' || widget === 'database_values';
                const selectedValues = widget === 'multiselect' && Array.isArray(selection)
                    ? selection : (selection === undefined ? [] : [selection]);
                const choiceAction = widget === 'select' && !field.allowCustomValue
                    && (optionState === undefined || optionState.status === 'ready')
                    ? props.resolveChoiceAction?.(field) : undefined;
                const options: Array<HappierSelectOption<ActionInputOptionValue> & Pick<ActionFieldOption, 'icon'>> = choices
                    ? props.resolveFieldOptions(field).map((option) => ({
                        ...option,
                        accessibilityLabel: props.getChipAccessibilityLabel?.({
                            field,
                            option,
                            selected: selectedValues.some((selected) => isSameActionInputOptionValue(selected, option.value)),
                        }),
                    }))
                    : [];
                // A reader without edit access may only lack the right to list it. A saved item is gone; a choice from a host list
                // may also just not fit the other answers, so it reads as it does where the form is only read.
                const unavailableReading = (inputTypePluginId || field.optionsSourceId) && props.editable && waitingReading === undefined && !field.allowCustomValue
                    && optionState?.status === 'ready' && optionState.unlisted !== true && optionState.nextCursor === undefined
                    && selectedValues.some(selected => selected !== null && selected !== ''
                        && !options.some(option => isSameActionInputOptionValue(selected, option.value)))
                    ? t(inputTypePluginId ? 'agentInput.agent.noLongerAvailable' : 'common.unavailable') : undefined;
                // An unanswered choice reads its default in the control: the choice that is the default is marked, any
                // other default is the closed list's words. Only a few-way choice without it says it above the control.
                const defaultChoice = widget === 'select' && unsetLabel !== undefined
                    ? options.find(option => option.label === unsetLabel) : undefined;
                const shownSelection = defaultChoice === undefined ? selection : defaultChoice.value;
                const segmented = (unsetLabel !== undefined || unavailableReading !== undefined)
                    && resolveHappierChoiceControl(resolveHappierActionFieldPresentation(field, value, selection), options) === 'segmented';
                const defaultAboveControl = unsetLabel !== undefined && (readsDefaultBesideControl || (defaultChoice === undefined && segmented));
                const onChange = (next: unknown) => {
                    if (choiceAction && next === CHOICE_ACTION_VALUE) {
                        choiceAction.run();
                        return;
                    }
                    const nextValue = widget === 'text' && field.required !== true && field.unsetLabel !== undefined && next === ''
                        ? undefined
                        : next;
                    props.onPatch(patchHappierActionInputPath(props.input, path, nextValue));
                };
                const mark = props.presentMarkedOptions ? props.resolveOptionMark?.(field) : undefined;
                const markedChoiceLoading = mark !== undefined && optionState?.status === 'loading';
                if (widget === 'select' && !field.allowCustomValue
                    && (markedChoiceLoading || ((optionState === undefined || optionState.status === 'ready')
                        && (choiceAction?.presentation === 'dropdown' || mark !== undefined
                            || (props.presentMarkedOptions && options.some(option => option.icon !== undefined)))))) {
                    return <MarkedActionChoice key={path} label={label} frame={props.frame} required={field.required} theme={presentationTheme} value={selection}
                        status={props.resolveOptionStatus ? option => props.resolveOptionStatus!(field, option) : undefined}
                        footer={props.resolveChoiceFooter?.(field)}
                        mark={mark} placeholder={waitingReading ?? (markedChoiceLoading ? t('common.loading') : unavailableReading ?? unsetLabel)}
                        // The choice that makes a new one reads as an addition, behind the add mark (D17 "New Project…").
                        options={choiceAction ? [...options, { label: choiceAction.label, value: CHOICE_ACTION_VALUE, icon: choiceAction.icon ?? 'add' }] : options}
                        disabled={waitingReading !== undefined || markedChoiceLoading || !props.editable || field.disabled || props.busy === true}
                        testID={props.resolveFieldTestID?.(field)} onChange={onChange} />;
                }
                const hostEmptyAction = choices && !optionState?.emptyAction ? props.resolveOptionsEmptyAction?.(field) : undefined;
                const hasEmptyAction = !props.busy && (optionState?.emptyAction !== undefined || hostEmptyAction !== undefined);
                const unavailableAboveControl = unavailableReading !== undefined
                    && (widget === 'multiselect' || (segmented && choiceAction === undefined) || (options.length === 0 && hasEmptyAction));
                const leadingReading = unavailableAboveControl ? unavailableReading : defaultAboveControl ? unsetLabel : undefined;
                const valueReading = waitingReading ?? (unavailableAboveControl ? undefined : unavailableReading);
                const toggleLabel = widget === 'boolean'
                    ? props.getChipAccessibilityLabel?.({
                        field,
                        option: { value: String(value === true), label },
                        selected: value === true,
                    })
                    : undefined;
                return (
                    <WithInputPickerValueLabel key={path} inputType={valueReading === undefined ? field.inputType : undefined} value={value}
                        optionCount={options.length} optionsStatus={optionState?.status}
                        scope={props.resolveFieldOptions.pickerContext?.accountLifetime?.scope}>{pickedLabel => (
                    <HappierInputField<ActionInputOptionValue>
                        // A waiting field of any kind is the same closed box that says what comes first.
                        field={{
                            ...field,
                            title: label,
                            ...(waitingReading !== undefined && !choices ? { widget: 'select' as const } : {}),
                            ...(unsetLabel !== undefined && !readsDefaultBesideControl ? { placeholder: unsetLabel } : {}),
                        }}
                        leading={leadingReading === undefined ? undefined : <Text variant="meta">{leadingReading}</Text>}
                        value={value}
                        selection={shownSelection}
                        // A field that waits on another has nothing to read yet: it says what to choose first, with no list
                        // and no "Loading" under it (nothing is loading until that choice is made).
                        {...(waitingReading === undefined ? { options } : {})}
                        // It makes a choice rather than being one, so it is the step after the choices, never one of them.
                        {...(choiceAction && waitingReading === undefined ? { choiceFooterAction: { label: choiceAction.label, onPress: choiceAction.run } } : {})}
                        {...(optionState === undefined || waitingReading !== undefined ? {} : { optionsStatus: optionState.status })}
                        valueLabel={valueReading ?? pickedLabel}
                        optionsNotice={optionState?.status === 'failed' && waitingReading === undefined
                            ? <ActionInputOptionsNotice state={optionState} retry={props.resolveFieldOptions.retry} /> : null}
                        optionsEmptyAction={optionState?.emptyAction && inputTypePluginId && !props.busy
                            ? <OptionsEmptyAction action={optionState.emptyAction} pluginId={inputTypePluginId}
                                pickerContext={props.resolveFieldOptions.pickerContext} />
                            : hostEmptyAction && !props.busy ? <RoundButton size="small" display="secondary" title={hostEmptyAction.label}
                                accessibilityLabel={hostEmptyAction.label} onPress={hostEmptyAction.onPress} testID={hostEmptyAction.testID} />
                            : undefined}
                        disabled={!props.editable || waitingReading !== undefined}
                        // A field waiting on another already says what to choose first; it is not also "missing".
                        issue={waitingReading === undefined ? props.resolveFieldIssue?.(field) : undefined}
                        {...(props.reserveFieldIssue ? { reserveIssue: true } : {})}
                        isEqual={isSameActionInputOptionValue}
                        keyForOption={(option) => actionInputOptionValueKey(option.value)}
                        {...(toggleLabel === undefined ? {} : { toggleLabel })}
                        {...(widget === 'boolean' ? {} : { controlTestID: props.resolveFieldTestID?.(field) })}
                        {...(props.frame === undefined ? {} : { frame: props.frame })}
                        // An unframed field stands on its host's line (a Workflow binding), and a flow field on its host's grid:
                        // the first field keeps that line's top edge.
                        {...(props.frame !== undefined && index === 0 ? {} : { style: FIELD_STYLE })}
                        theme={presentationTheme}
                        onChange={onChange}
                    />
                    )}</WithInputPickerValueLabel>
                );
            })}
        </HappierForm>
        </CoreCollectionScope>
        </InputTypePickerHostProvider>
    );
}

/**
 * A fixed choice with a declared mark, or an explicit trailing mode switch. The shared option plan owns the value.
 * `field` (a flow step): a field like its siblings, its label over the drawn box on the grid's own edge, the menu
 * hanging from that box (lab machine-pick-1204 o-2 / o-2acc). Otherwise a page field row; `none` inside its host's row.
 */
export function MarkedActionChoice(props: Readonly<{
    label: string;
    frame: 'field' | 'none' | undefined;
    required?: boolean;
    theme: React.ComponentProps<typeof HappierField>['theme'];
    value: ActionInputOptionValue | readonly ActionInputOptionValue[] | undefined;
    options: readonly (HappierSelectOption<ActionInputOptionValue> & Pick<ActionFieldOption, 'icon'>)[];
    /** One mark for every choice in place of its declared glyph; the choice that makes a new one keeps its add mark. */
    mark?: React.ReactNode;
    status?: (option: ActionFieldOption) => Readonly<{ label: string; tone?: 'warning' }> | undefined;
    footer?: DropdownMenuFooterNote;
    placeholder?: string;
    disabled: boolean;
    testID: string | undefined;
    onChange: (value: unknown) => void;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const boxRef = React.useRef<View>(null);
    const choices = planHappierSelectOptions({
        options: props.options, value: props.value, isEqual: isSameActionInputOptionValue,
        keyForOption: option => actionInputOptionValueKey(option.value), disabled: props.disabled,
    }).options;
    const items = choices.map(({ key, option, selected, disabled }) => {
        const status = option.value === CHOICE_ACTION_VALUE ? undefined : props.status?.(option);
        return {
        id: key, title: option.label, subtitle: option.description,
        accessibilityLabel: status ? `${option.accessibilityLabel ?? option.label} · ${status.label}` : option.accessibilityLabel,
        checked: selected, disabled,
        ...(status ? { rightElement: <Text variant="meta" numberOfLines={1} style={{ color: status.tone === 'warning'
            ? theme.colors.state.warning.textForeground : theme.colors.text.secondary }}>{status.label}</Text> } : {}),
        icon: props.mark !== undefined && option.value !== CHOICE_ACTION_VALUE ? props.mark
            : option.icon === undefined ? undefined : <Icon name={resolvePluginUiIconName(option.icon)}
                size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
    };
    });
    const selected = items.find(item => item.checked);
    const onSelect = (id: string) => {
        const entry = choices.find(option => option.key === id);
        if (entry && !entry.disabled) props.onChange(entry.nextValue());
    };
    const reading = selected?.title ?? props.placeholder;
    const accessibilityLabel = reading === undefined ? props.label : `${props.label}: ${reading}`;
    if (props.frame === 'field') {
        return <HappierField label={props.label} required={props.required} theme={props.theme}>
            <DropdownMenu open={open} onOpenChange={setOpen} items={items} selectedId={selected?.id}
                footerNote={props.footer} fieldAnchorRef={boxRef} popoverAccessibilityLabel={props.label}
                trigger={({ open: menuOpen, toggle }) => <HappierPressable testID={props.testID} accessibilityRole="button"
                    accessibilityLabel={accessibilityLabel} expanded={menuOpen} disabled={props.disabled} onPress={toggle}
                    style={FIELD_TRIGGER_STYLE}>
                    {state => renderDropdownItemTriggerRightElement({
                        detail: selected?.title ?? null, open: menuOpen,
                        detailColor: theme.colors.text.primary, chevronColor: theme.colors.text.secondary,
                        field: resolveFieldBoxColors(theme, state.focused ? 'focused' : 'idle'), fieldSpan: 'row', boxRef,
                        leading: selected?.icon ?? props.mark,
                        placeholder: props.placeholder ?? t('common.choose'), placeholderColor: theme.colors.input.placeholder,
                    })}
                </HappierPressable>}
                onSelect={onSelect} />
        </HappierField>;
    }
    return <ListPresentationProvider value="page">
        <DropdownMenu open={open} onOpenChange={setOpen} items={items} selectedId={selected?.id}
            testID={props.testID} footerNote={props.footer}
            itemTrigger={{
                title: props.frame === 'none' ? '' : props.label,
                showSelectedSubtitle: false,
                placeholder: props.placeholder,
                field: { leading: selected?.icon ?? props.mark },
                itemProps: { disabled: props.disabled, webRole: 'combobox', accessibilityLabel },
            }}
            onSelect={onSelect} />
    </ListPresentationProvider>;
}

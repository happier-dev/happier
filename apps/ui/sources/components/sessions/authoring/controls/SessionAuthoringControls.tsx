import * as React from 'react';
import { ApprovalProfileSelect } from '@/components/approvals/ApprovalProfileSelect';
import { resolveApprovalProfileMachineDefault, useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { View } from 'react-native';

import { usePopoverBoundaryRef } from '@/components/ui/popover/PopoverBoundary';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, HAPPIER_PAGE_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';

import type { WorkflowInputDefinition, WorkflowSessionAuthoringSelection, WorkflowStepExecutionSelection, WorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { readAuthoredSessionModelRef } from '@/sync/domains/teams/teamCredentialProviderModelSelection';
import type { WorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';

import { DEFAULT_AGENT_ID } from '@/agents/catalog/catalog';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { presentAgentSessionStartBlockLine, type AgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { SessionInstrumentStrip } from '@/components/sessions/agentInput/instrumentStrip';
import type { AgentInputExtraActionChipRenderContext } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import { Text, TextInput } from '@/components/ui/text/Text';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Item } from '@/components/ui/lists/Item';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { useRoleDisplayName } from '@/components/roles/catalog/useRoleCatalog';
import { useProviderConnectionModelName } from '@/providers/hooks/useProviderConnectionModelName';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { findKnownModelName } from '@/sync/domains/models/knownModelName';
import { Typography } from '@/constants/Typography';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import { resolveWorkflowInputTitle } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';
import { t } from '@/text';

import {
    findSessionAuthoringAgentTargetOption,
    formatSessionAuthoringToolList,
    parseSessionAuthoringToolList,
    resolveSessionAuthoringAgentId,
    resolveSessionAuthoringFieldControl,
    resolveSessionAuthoringFieldTitle,
    resolveSessionAuthoringFieldValue,
    type SessionAuthoringControlFacts,
    type SessionAuthoringFieldControlModel,
    type SessionAuthoringFieldId,
    type SessionAuthoringFieldUnavailableReason,
    type SessionAuthoringFieldOption,
} from './sessionAuthoringFieldControls';
import { SessionAuthoringConnectedServicesField } from './SessionAuthoringConnectedServicesField';
import { SessionAuthoringCapabilitiesField } from './SessionAuthoringCapabilitiesField';
import { useSessionAuthoringControls } from './useSessionAuthoringControls';
import { useSessionAuthoringEnginePicker } from './useSessionAuthoringEnginePicker';
import { SessionAuthoringFieldSelectTrigger } from './SessionAuthoringFieldSelectTrigger';
import { SESSION_AUTHORING_CHIP_HIT_REACH, SessionAuthoringChipTrigger, sessionAuthoringChipStyles } from './SessionAuthoringChipTrigger';
import { PERMISSION_CONTROL_ICON } from '@/components/sessions/agentInput/definitions/createPermissionActionChip';
import { Icon } from '@/components/ui/icons/Icon';

/**
 * The standalone, controlled Session-authoring controls.
 *
 * Values in, `onChangeField` out. This composition deliberately has no composer,
 * no submit affordance and registers no keyboard command: launching is the
 * host's own explicit action (page Run now / Save), never a side effect of
 * editing a value here. It also never selects a draft, navigates, creates a
 * resource or records a remembered selection — choosing a value only reports
 * that value to its owner.
 *
 * The chips, popovers and effective-policy owner are the ones ordinary Session
 * authoring already uses, so a workflow step and New Session cannot offer
 * different choices for the same field.
 */

/**
 * These chips and the window-name input keep the chip row's dense design height under every pointer.
 * A finger reaches the chips through the shared pressable's hit area; a wrapping chip row meets at its
 * gap rather than overlapping because the reach of each side is bounded by the free space.
 */

const styles = StyleSheet.create((theme) => ({
    root: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
        // Never wider than its column, also inside a host's row (a step card's header): the chip anchors cap at
        // this width, so a long value truncates inside its chip instead of running past the card edge (C24).
        maxWidth: '100%',
    },
    /** A set of chips wraps as one flow: its lines sit closer than the chips sit apart (lab 1116b A, FIN-DESIGN-ACCEPT-4 E). */
    chipsFlow: {
        rowGap: theme.space.s4,
    },
    /** Its own row above the set, in a wrapping chip row too. */
    startBlockLine: {
        width: '100%',
    },
    fields: {
        alignSelf: 'stretch',
    },
    /** A form card's rows add no space of their own (`FieldCardRowsContext`): the set keeps the card's step between fields. */
    fieldsInCard: {
        gap: theme.space.s12,
    },
    fieldTrigger: {
        alignSelf: 'stretch',
    },
    unavailableText: {
        ...Typography.variant('body'),
        color: theme.colors.text.tertiary,
    },
    preservedChip: {
        alignSelf: 'flex-start',
        gap: theme.space.s2,
    },
    fieldAnchor: {
        alignSelf: 'stretch',
        minWidth: 0,
    },
    textInput: {
        ...Typography.default('regular'),
        color: theme.colors.text.primary,
        paddingVertical: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        minHeight: HAPPIER_PAGE_METRICS.controlHeightPx,
        minWidth: 160,
    },
    /** The input already carries its own text inset inside the chip. */
    toolListChip: {
        paddingVertical: 0,
        paddingRight: 0,
        gap: 0,
    },
}));

/** The incumbent Connected Services chip presentation, shared by non-composer authoring hosts. */
export function useSessionAuthoringChipRenderContext(
    popoverAnchorRef: React.RefObject<React.ComponentRef<typeof View> | null>,
): AgentInputExtraActionChipRenderContext {
    const { theme } = useUnistyles();
    return React.useMemo(() => ({
        chipStyle: (pressed: boolean) => [sessionAuthoringChipStyles.chip, pressed ? sessionAuthoringChipStyles.chipPressed : null],
        showLabel: true,
        iconColor: theme.colors.composer.chipTint,
        textStyle: sessionAuthoringChipStyles.chipText,
        countTextStyle: sessionAuthoringChipStyles.chipText,
        popoverAnchorRef,
    }), [popoverAnchorRef, theme.colors.composer.chipTint]);
}

/** One selectable value: a chip that names the current choice and its picker. */
/** A field the Agent or the target can never offer here, or that another owner supplies: a set leaves it out. */
function isNeverOfferedHere(control: SessionAuthoringFieldControlModel): boolean {
    return control.kind === 'unavailable' && (control.reason === 'not_supported_on_target'
        || control.reason === 'agent_has_no_options' || control.reason === 'owned_by_host');
}

/** The picker row that returns a changed value to the one it inherits; never a field's own option id. */
const RESET_OPTION_ID = '$inherit';

export function SessionAuthoringOptionChip(props: Readonly<{
    controlId: string;
    title: string;
    options: readonly SessionAuthoringFieldOption[];
    selectedOptionId: string | null;
    /** Shown instead of "Default" when the selection names no offered option. */
    unselectedLabel?: string;
    valueLabel?: string;
    /** The `fields` presentation: the value is what applies while nothing is chosen. */
    quietValue?: boolean;
    pickerOptions?: readonly AgentInputChipPickerOption[];
    disabled?: boolean;
    presentation: SessionAuthoringControlsPresentation;
    /** Set for this subject rather than inherited: the chip is bordered and says so. */
    changed?: boolean;
    changedAccessibilityHint?: string;
    /** A changed value's way back: the picker leads with it ("Use workflow's"), choosing it clears the value. */
    reset?: Readonly<{ label: string; onReset: () => void }>;
    onSelect: (optionId: string) => void;
    /** The value's identity mark (the Agent's), leading a bordered chip. */
    leading?: React.ReactNode;
    /** Mounted only while the picker is open (the engine picker's readiness read). */
    openDemand?: React.ReactNode;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    // A labelled select sits in a host's panel (Step options): its choices open within that panel. A chip keeps
    // the composer's rule of opening over the whole window (agent-input popovers ignore a modal's boundary).
    const panelBoundaryRef = usePopoverBoundaryRef();
    const currentLabel = props.valueLabel ?? resolveSessionAuthoringOptionLabel(props.options, props.selectedOptionId, props.unselectedLabel);
    const offered = props.pickerOptions ?? props.options;
    const reset = props.changed === true ? props.reset : undefined;
    const pickerOptions = React.useMemo(() => reset === undefined ? offered
        // Its own group: the rail groups by first appearance, so an ungrouped way back would pull the Agents ahead of
        // a grouped Roles row (lab round 1116b: Roles first, then the Agents).
        : [{ id: RESET_OPTION_ID, sectionId: RESET_OPTION_ID, label: reset.label, onSelectImmediate: reset.onReset }, ...offered], [offered, reset]);
    const onSelect = props.onSelect;
    const select = React.useCallback((optionId: string) => {
        if (optionId === RESET_OPTION_ID) reset?.onReset();
        else onSelect(optionId);
    }, [onSelect, reset]);

    const picker = (
        <AgentInputChipPickerPopover
            open={open}
            anchorRef={anchorRef}
            title={props.title}
            options={pickerOptions}
            selectedOptionId={props.selectedOptionId}
            onSelect={select}
            onRequestClose={() => setOpen(false)}
            maxHeightCap={460}
            {...(props.presentation === 'selects' && panelBoundaryRef !== null ? { boundaryRef: panelBoundaryRef } : {})}
        />
    );
    const openDemand = open ? props.openDemand : null;
    if (props.presentation === 'values') return <FieldValueText testID={props.testID}>{currentLabel}</FieldValueText>;
    if (props.presentation === 'selects') {
        // The bordered field select, unlabelled: the host's group names the set (WF-REDESIGN-1116 change b).
        return (
            <>
                <SessionAuthoringFieldSelectTrigger
                    anchorRef={anchorRef}
                    title={props.title}
                    label={currentLabel}
                    leading={props.leading}
                    open={open}
                    {...(props.disabled === true ? { disabled: true } : {})}
                    {...(props.changed === true && props.changedAccessibilityHint !== undefined
                        ? { accessibilityHint: props.changedAccessibilityHint } : {})}
                    onPress={() => setOpen((current) => !current)}
                    testID={props.testID}
                />
                {picker}
                {openDemand}
            </>
        );
    }
    if (props.presentation === 'chips') {
        // Quiet while inherited, the canonical bordered "Field: Value" chip once this subject sets it, so the row
        // (a step card's foot, the header's Where and Triggers chips) reads as one set (lab E1). The chooser stays this
        // field's own picker, anchored to the chip. Quiet, a value that alone would not name its field says which
        // field it is ("Default terminal"), from its option (FIN-DESIGN-ACCEPT-4 F); changed, the chip names it itself.
        const chipLabel = props.changed === true || props.valueLabel !== undefined ? undefined
            : props.options.find((option) => option.id === props.selectedOptionId)?.chipLabel;
        return (
            <>
                <SessionAuthoringChipTrigger
                    anchorRef={anchorRef}
                    title={props.title}
                    label={chipLabel ?? currentLabel}
                    {...(props.leading === undefined ? {} : { leading: props.leading })}
                    changed={props.changed === true}
                    {...(props.changed === true && props.changedAccessibilityHint !== undefined
                        ? { accessibilityHint: props.changedAccessibilityHint } : {})}
                    open={open}
                    disabled={props.disabled === true}
                    onPress={() => setOpen((current) => !current)}
                    testID={props.testID}
                />
                {picker}
                {openDemand}
            </>
        );
    }

    return (
        <>
            <View
                ref={anchorRef}
                collapsable={false}
                style={styles.fieldAnchor}
            >
                <HappierPressable
                    testID={props.testID}
                    accessibilityRole="button"
                    accessibilityLabel={`${props.title}: ${currentLabel}`}
                    {...(props.changed === true && props.changedAccessibilityHint !== undefined
                        ? { accessibilityHint: props.changedAccessibilityHint }
                        : {})}
                    disabled={props.disabled === true}
                    expanded={open}
                    hasPopup="menu"
                    hitReach={SESSION_AUTHORING_CHIP_HIT_REACH}
                    onPress={() => setOpen((current) => !current)}
                    // The field box inside draws the ring.
                    style={[styles.fieldTrigger, HAPPIER_FOCUS_RING_DELEGATED_STYLE]}
                >
                    {(state) => renderDropdownItemTriggerRightElement({
                            leading: props.leading,
                            detail: currentLabel,
                            open,
                            detailColor: theme.colors.text.primary,
                            chevronColor: theme.colors.text.secondary,
                            // A page select: beside its label it takes the field's width, beneath it on a narrow row it
                            // spans the column (AGENTS.md "field selects are adaptive"; R3-12).
                            fieldSpan: 'column',
                            ...(props.quietValue === true ? { quietValue: true, quietValueColor: theme.colors.text.secondary } : {}),
                            // The field box carries the keyboard focus ring.
                            field: resolveFieldBoxColors(theme, state.focused ? 'focused' : 'idle'),
                        })}
                </HappierPressable>
            </View>
            {picker}
            {openDemand}
        </>
    );
}

function SessionAuthoringFieldControl(props: Readonly<{
    control: SessionAuthoringFieldControlModel;
    values: WorkflowSessionAuthoringSelection;
    facts: SessionAuthoringControlFacts;
    disabled?: boolean;
    onChangeField: (
        field: SessionAuthoringFieldId,
        value: WorkflowSessionAuthoringSelection[SessionAuthoringFieldId],
    ) => void;
    chipRenderContext: AgentInputExtraActionChipRenderContext;
    onStartBlockLineChange?: (line: AgentSessionStartBlockLine | null) => void;
    presentation: SessionAuthoringControlsPresentation;
    changed: boolean;
    changedAccessibilityHint?: string;
    reset?: Readonly<{ label: string; onReset: () => void }>;
    testIDPrefix: string;
}>): React.ReactElement {
    const { control, facts, onChangeField, values } = props;
    const chipState = {
        presentation: props.presentation,
        changed: props.changed,
        ...(props.changedAccessibilityHint === undefined ? {} : { changedAccessibilityHint: props.changedAccessibilityHint }),
        ...(props.reset === undefined ? {} : { reset: props.reset }),
    };
    const testID = `${props.testIDPrefix}-${control.field}`;
    const chipMark = sessionAuthoringChipMark(control.field);

    const apply = React.useCallback((optionId: string, groupId?: string) => {
        onChangeField(control.field, resolveSessionAuthoringFieldValue({
            selection: groupId === undefined
                ? { field: control.field, optionId }
                : { field: control.field, optionId, groupId },
            values,
            facts,
            now: Date.now(),
        }));
    }, [control.field, facts, onChangeField, values]);

    switch (control.kind) {
        case 'unavailable':
            // Explicitly unavailable, never silently missing: the reader can see
            // that the field exists and that this target cannot offer it.
            return (
                <Text testID={`${testID}-unavailable`} style={styles.unavailableText}>
                    {sessionAuthoringUnavailableText(control.field, control.reason)}
                </Text>
            );

        case 'connectedServices':
            return (
                <SessionAuthoringConnectedServicesField
                    agentId={control.agentId}
                    agentIdentity={control.agentIdentity}
                    agentTarget={control.agentTarget}
                    nativeAgentTargetKey={control.agentTargetKey}
                    machineAgent={control.machineAgent}
                    onStartBlockLineChange={props.onStartBlockLineChange}
                    connectedAccounts={control.connectedAccounts}
                    context={control.context}
                    modelSelection={values.modelSelection?.ref}
                    value={values.connectedServices}
                    onChange={(bindings) => onChangeField('connectedServices', bindings)}
                    chipRenderContext={props.chipRenderContext}
                    trigger={props.presentation === 'selects' ? 'select' : props.presentation === 'values' ? 'value' : 'chip'}
                    testID={`${testID}-connected-services`}
                />
            );

        case 'mcp':
            return (
                <SessionAuthoringCapabilitiesField
                    agentId={control.agentId}
                    context={control.context}
                    value={values.capabilitySelection}
                    onChange={(selection) => onChangeField('capabilitySelection', selection)}
                    chipRenderContext={props.chipRenderContext}
                    trigger={props.presentation === 'selects' ? 'select' : props.presentation === 'values' ? 'value' : 'chip'}
                    // Read beside its field's name, nothing chosen says so rather than repeating that name.
                    {...(props.presentation === 'values' ? { unsetLabel: t('workflows.page.blocks.notSet') } : {})}
                    testID={`${testID}-mcp`}
                />
            );

        case 'text':
            if (props.presentation === 'values') return <FieldValueText testID={testID}>{control.value || t('workflows.page.blocks.notSet')}</FieldValueText>;
            return (
                <TextInput
                    testID={`${testID}-input`}
                    style={styles.textInput}
                    value={control.value}
                    placeholder={control.placeholder}
                    accessibilityLabel={control.title}
                    editable={props.disabled !== true}
                    onChangeText={(next) => apply(next)}
                />
            );

        case 'toolList':
            if (props.presentation === 'values') return <FieldValueText testID={testID}>
                {formatSessionAuthoringToolList(control.value) || t('workflows.page.blocks.notSet')}
            </FieldValueText>;
            return (
                <SessionAuthoringToolListInput
                    boxed={props.presentation === 'selects'}
                    testID={`${testID}-input`}
                    title={control.title}
                    value={control.value}
                    // In a set of chips nothing beside the input names it, so an empty list reads as its field, led by
                    // its mark like every chip; wire-syntax examples belong to a labelled form row (FIN-DESIGN-ACCEPT-3 R2).
                    placeholder={props.presentation === 'chips' ? control.title : control.placeholder}
                    {...(props.presentation === 'chips' && chipMark !== undefined ? { leading: chipMark } : {})}
                    disabled={props.disabled === true}
                    onChange={(tools) => onChangeField('allowedTools', tools)}
                />
            );

        case 'options': {
            const chip = (
                <SessionAuthoringOptionChip
                    controlId={control.field}
                    {...(props.presentation === 'selects' && control.field === 'permissionMode'
                        ? { leading: <SessionAuthoringFieldMark name={PERMISSION_CONTROL_ICON} /> }
                        : props.presentation === 'chips' && chipMark !== undefined ? { leading: chipMark } : {})}
                    title={control.title}
                    options={control.options}
                    selectedOptionId={control.selectedOptionId}
                    {...(control.unselectedLabel === undefined
                        ? {}
                        : { unselectedLabel: control.unselectedLabel })}
                    {...(props.disabled === true ? { disabled: true } : {})}
                    {...chipState}
                    onSelect={(optionId) => apply(optionId)}
                    testID={testID}
                />
            );
            // A preserved value states its repair beside the chip; the fields
            // presentation states it as the row's description instead.
            if (control.preserved === undefined || props.presentation === 'fields' || props.presentation === 'values') return chip;
            return (
                <View style={styles.preservedChip}>
                    {chip}
                    <Text testID={`${testID}-repair`} style={styles.unavailableText}>{control.preserved.repair}</Text>
                </View>
            );
        }

        case 'optionGroups':
            return (
                <View style={styles.root}>
                    {control.groups.map((group) => (
                        <SessionAuthoringOptionChip
                            key={group.id}
                            controlId={`${control.field}-${group.id}`}
                            title={group.title}
                            options={group.options}
                            selectedOptionId={group.selectedOptionId}
                            {...(props.presentation === 'chips' && chipMark !== undefined ? { leading: chipMark } : {})}
                            {...(props.disabled === true ? { disabled: true } : {})}
                            {...chipState}
                            onSelect={(optionId) => apply(optionId, group.id)}
                            testID={`${testID}-${group.id}`}
                        />
                    ))}
                </View>
            );
    }
}

/**
 * `chips` (default): the composer's chips, as the header and a step's composer
 * show them. `fields`: one labelled row per field whose trigger is a bordered
 * field select, as a settings pane shows them. `selects`: a wrapping row of
 * those bordered field selects with no rows or per-field labels, for a page
 * outside the composer that names the set in its own group ("Who runs it").
 * All present the same field models and open the same pickers.
 */
export type SessionAuthoringControlsPresentation = 'chips' | 'fields' | 'selects' | 'values';

export type SessionAuthoringLeadingEngineOption = Readonly<{
    /** This choice means "not set here", so a form reads it as quietly as its other unset rows. */
    quiet?: boolean;
    option: AgentInputChipPickerOption;
    selected: boolean;
    valueLabel: string;
}>;

export type SessionAuthoringControlsProps = Readonly<{
    /** The host's own options that belong to this set, in the same flow after its fields. */
    trailing?: React.ReactNode;
    /** Such options right after one field; at the end while that field isn't here. */
    trailingAfter?: Readonly<{ field: SessionAuthoringFieldId; options: React.ReactNode }>;
    metadata?: Metadata | null;
    presentation?: SessionAuthoringControlsPresentation;
    /** A titled host section can omit the engine row's repeated title with null. */
    engineFieldTitle?: string | null;
    /** The engine row's description in `fields`: the consequence of the current choice. */
    engineFieldDescription?: string;
    /**
     * Fields this subject sets itself rather than inherits (own-property
     * presence, never equality). Their chips are bordered; `'all'` borders every
     * chip (a subject whose values are always its own, like the workflow defaults).
     */
    overriddenFields?: ReadonlySet<SessionAuthoringFieldId> | 'all';
    /** Announced on a changed chip ("Changed for this step"). */
    overriddenAccessibilityHint?: string;
    /**
     * A subject that inherits its values (a workflow step): a changed chip's picker leads with
     * `label` ("Use workflow's"), which returns the field to the inherited value. The engine resets as
     * one field, `agentTarget`.
     */
    resetOverride?: Readonly<{ label: string; onResetField: (field: SessionAuthoringFieldId) => void }>;
    /**
     * An unset field inherits its parent's value when it runs (a workflow's own fields inherit the Machine's), so an
     * unset Approval names the default it inherits rather than its field. A subject with `resetOverride` inherits too.
     */
    inheritsUnsetValues?: boolean;
    /** What an unset Approval really gets and where from, when the host knows it (a workflow step). */
    inheritedApprovalLabel?: string;
    approvalProfileMode?: 'session' | 'draft';
    /** The host draws the engine chip beside these chips (a step card's header), so it alone says "Choose an agent". */
    engineChipBeside?: boolean;
    /** Which fields to render, in the caller's order. */
    fields: readonly SessionAuthoringFieldId[];
    values: WorkflowStepExecutionSelection;
    canonicalReasoningEffort?: boolean;
    /** A running Run takes only the Agent, its model and a Role: no effort, mode, Team model or setting that would be dropped. */
    agentAndModelOnly?: boolean;
    /** Atomic engine selection (Agent, model, mode and effort/config). */
    onChangeFields?: (fields: Partial<WorkflowStepExecutionSelection>) => void;
    engine?: SessionAuthoringEngine;
    /** The workflow's inputs: an Agent a Run supplies is called what its input asks for. */
    workflowInputs?: readonly WorkflowInputDefinition[];
    workflowRoles?: readonly WorkflowRoleV1[];
    onChangeEngine?: (engine: WorkflowEngineChoiceV1) => void;
    onChangeField: (
        field: SessionAuthoringFieldId,
        value: WorkflowSessionAuthoringSelection[SessionAuthoringFieldId],
    ) => void;
    facts?: SessionAuthoringControlFacts;
    /**
     * `fields` presentation: what a host states on a field's own row, end-aligned on its title line
     * (a step's "Workflow defaults" and reset), so the row names the field once.
     */
    fieldMeta?: Readonly<Partial<Record<SessionAuthoringFieldId, React.ReactNode>>>;
    /** The `fields` presentation: a row's leading mark and what it decides, for a host whose rows carry them. */
    fieldRows?: Readonly<Partial<Record<SessionAuthoringFieldId, Readonly<{ icon?: React.ReactNode; description?: string }>>>>;
    /**
     * `selects` or `values` in a host with its own label track (a workflow's More settings): each field on a row
     * the host draws from the field's canonical title and its field select, as Machine and Folder are.
     */
    renderFieldRow?: (field: SessionAuthoringFieldId, title: string, control: React.ReactNode) => React.ReactNode;
    /** Renders the current values without allowing a change. */
    disabled?: boolean;
    testIDPrefix?: string;
    /**
     * Host choices in the shared engine picker, such as Auto or a Run input.
     * The selected choice supplies the control's value label.
     */
    engineOpenDemand?: React.ReactNode;
    engineLeadingOptions?: readonly SessionAuthoringLeadingEngineOption[];
}>;

/**
 * Which Agent answers a selection's fields, and that Agent's effective policy.
 *
 * Decided here, once, from the selected target and the host's catalog facts. A
 * caller that resolved its own id could only re-derive it — and the workflow
 * editor's re-derivation was how a plugin Agent ended up displaying and
 * persisting the bundled default's models, permission modes and configuration.
 * The controls and the summary below both read it, so a summary can never name
 * a value the controls would not show.
 */
function useResolvedSessionAuthoringControls(
    values: WorkflowSessionAuthoringSelection,
    facts: SessionAuthoringControlFacts,
    metadata: Metadata | null | undefined,
) {
    const agentId = resolveSessionAuthoringAgentId({
        agentTarget: values.agentTarget ?? null,
        facts,
    });

    const controls = useSessionAuthoringControls({
        // The policy hook always answers for some Agent; an unresolved
        // selection is handled by the field projection, which refuses to
        // present Agent-owned fields rather than show this one's answers.
        agentId: agentId ?? DEFAULT_AGENT_ID,
        metadata: metadata ?? null,
        permissionMode: isPermissionMode(values.permissionMode) ? values.permissionMode : null,
        modelMode: readAuthoredSessionModelRef(values)?.modelId ?? null,
        // Authoring a definition can always change these; whether the *target*
        // supports a field is answered by that field's own capability facts.
        canChangeModel: true,
        canChangeSessionMode: true,
        canChangeConfigOption: true,
        acpSessionModeSelectedIdOverride: values.acpSessionModeId ?? null,
        acpConfigOptionOverridesOverride: values.sessionConfigOptionOverrides ?? null,
    });
    return { agentId, controls };
}

/**
 * The allowed-tools list as typed text. It keeps what the person typed (a
 * trailing comma, a half-written name) and reports the parsed list, so the
 * value and the text never fight while typing.
 */
function SessionAuthoringToolListInput(props: Readonly<{
    /** `selects`: the bordered page field beside its row label. */
    boxed?: boolean;
    /** A set of chips: the field's mark before the input. */
    leading?: React.ReactNode;
    testID: string;
    title: string;
    value: readonly string[];
    placeholder: string;
    disabled: boolean;
    onChange: (tools: string[] | undefined) => void;
}>): React.ReactElement {
    const [text, setText] = React.useState(() => formatSessionAuthoringToolList(props.value));
    const valueKey = props.value.join('\n');
    React.useEffect(() => {
        setText((current) => (parseSessionAuthoringToolList(current) ?? []).join('\n') === valueKey
            ? current
            : formatSessionAuthoringToolList(props.value));
    }, [valueKey]);
    const change = (next: string) => {
        setText(next);
        props.onChange(parseSessionAuthoringToolList(next));
    };
    if (props.boxed === true) return (
        <FieldTextInput
            testID={props.testID}
            value={text}
            monospace
            placeholder={props.placeholder}
            accessibilityLabel={props.title}
            editable={!props.disabled}
            autoCapitalize="none"
            onChangeText={change}
        />
    );
    const input = (
        <TextInput
            testID={props.testID}
            style={styles.textInput}
            value={text}
            placeholder={props.placeholder}
            accessibilityLabel={props.title}
            editable={!props.disabled}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(next) => {
                setText(next);
                props.onChange(parseSessionAuthoringToolList(next));
            }}
        />
    );
    if (props.leading === undefined) return input;
    // The chip's own inset and gap, so the mark and the words sit as a chip's do.
    return <View style={[sessionAuthoringChipStyles.chip, styles.toolListChip]}>{props.leading}{input}</View>;
}

/** What an option chip says for its current selection: the one reading every presentation shares. */
function resolveSessionAuthoringOptionLabel(
    options: readonly SessionAuthoringFieldOption[],
    selectedOptionId: string | null,
    unselectedLabel: string | undefined,
): string {
    return options.find((option) => option.id === selectedOptionId)?.label ?? unselectedLabel ?? t('common.default');
}

/**
 * The effective value of each option field, as its chip reads it — the closed
 * summary of a settings group ("Opus 5.5 · Accept edits"). Fields without a
 * single chosen option (text, grouped, MCP, services) are left out rather than
 * summarized differently from their control.
 */
export function useSessionAuthoringFieldSummary(params: Readonly<{
    fields: readonly SessionAuthoringFieldId[];
    values: WorkflowSessionAuthoringSelection;
    facts?: SessionAuthoringControlFacts;
    metadata?: Metadata | null;
    /** The fields are ones the person set: one with no single value to say (tools, sign-ins) reads by its title. */
    namesOthers?: boolean;
    /** The host's own words for a field, in its place: what an unset one comes to, or null to leave it out. */
    words?: Partial<Record<SessionAuthoringFieldId, string | null>>;
}>): readonly string[] {
    const facts = params.facts ?? EMPTY_FACTS;
    const { agentId, controls } = useResolvedSessionAuthoringControls(params.values, facts, params.metadata);
    return React.useMemo(() => params.fields.flatMap((field) => {
        const words = params.words?.[field];
        if (words !== undefined) return words === null ? [] : [words];
        const control = resolveSessionAuthoringFieldControl({ field, values: params.values, controls, facts, agentId });
        if (control.kind !== 'options') {
            const title = params.namesOthers === true ? resolveSessionAuthoringFieldTitle(field) : null;
            return title === null ? [] : [title];
        }
        return [resolveSessionAuthoringOptionLabel(control.options, control.selectedOptionId, control.unselectedLabel)];
    }), [agentId, controls, facts, params.fields, params.namesOthers, params.values, params.words]);
}

const EMPTY_FACTS: SessionAuthoringControlFacts = {};

/** What a step's engine chip reads: its own engine, or the participant a Run supplies for it. */
type SessionAuthoringEngine = WorkflowEngineChoiceV1 | NonNullable<WorkflowStepSelectionV1['participant']>;

/** An Agent the Run supplies, under the name its input asks for it by ("From input · Agent for step 1"). */
export function formatWorkflowInputEngineLabel(name: string, inputs: readonly WorkflowInputDefinition[] | undefined): string {
    const input = inputs?.find(candidate => candidate.name === name);
    return t('workflows.page.blocks.fromInput', { name: input ? resolveWorkflowInputTitle(input) : name });
}

/**
 * What the Agent & model control says: a role by its name, or the Agent and its model ("Claude ·
 * Opus 5.5"). The chip and a phone's value row read it here, so they never word it two ways.
 */
export function formatSessionAuthoringEngineLabel(params: Readonly<{
    engine: SessionAuthoringEngine | undefined;
    /** Declares the input a Run supplies the Agent from, so it is called what the person is asked for. */
    workflowInputs?: readonly WorkflowInputDefinition[];
    workflowRoles: readonly WorkflowRoleV1[] | undefined;
    /** The engine's Role by name (`useRoleDisplayName`), never its id. */
    roleName: string | null;
    agentLabel: string;
    values: WorkflowSessionAuthoringSelection;
    modelLabel?: string;
    /** The Agent to start on is still being found, so none is asked for. */
    defaultAgentPending?: boolean;
}>): string {
    if (params.engine && 'roleId' in params.engine) return params.roleName ?? t('common.loading');
    // An identity the Run supplies from a named input is that input's, not an unchosen Agent.
    if (params.engine && 'kind' in params.engine && params.engine.kind === 'input') {
        return formatWorkflowInputEngineLabel(params.engine.name, params.workflowInputs);
    }
    if (!params.values.agentTarget) return t(params.defaultAgentPending ? 'machineAgents.checking' : 'agentInput.agent.unselected');
    return [params.agentLabel, params.modelLabel].filter(Boolean).join(' · ');
}

/** The Agent & model summary for a host that shows it as a value row rather than the chip. */
export function useSessionAuthoringEngineSummary(params: Readonly<{
    values: WorkflowStepExecutionSelection;
    engine?: SessionAuthoringEngine;
    workflowInputs?: readonly WorkflowInputDefinition[];
    workflowRoles?: readonly WorkflowRoleV1[];
    facts?: SessionAuthoringControlFacts;
    metadata?: Metadata | null;
}>): string {
    const facts = params.facts ?? EMPTY_FACTS;
    const { agentId, controls } = useResolvedSessionAuthoringControls(params.values, facts, params.metadata);
    const roleName = useRoleDisplayName(params.engine && 'roleId' in params.engine ? params.engine.roleId : null,
        params.workflowRoles, facts.agentPickerContext?.serverId ?? undefined);
    const enginePicker = useSessionAuthoringEnginePicker({ values: params.values, facts, disabled: true });
    const modelControl = resolveSessionAuthoringFieldControl({ field: 'modelSelection', values: params.values,
        controls, facts, agentId });
    const modelRef = params.values.modelSelection?.ref;
    const providedModelName = useProviderConnectionModelName({
        connectionId: modelRef && 'providerConnectionId' in modelRef ? modelRef.providerConnectionId : null, modelId: modelRef?.modelId,
        machineId: facts.agentPickerContext?.machineId ?? null, serverId: facts.agentPickerContext?.serverId ?? null });
    // The CLI's own model is no choice to name: the summary is the Agent alone.
    const listedLabel = providedModelName ?? (params.values.modelSelection == null
        ? readAuthoredSessionModelRef(params.values)?.modelId
        : modelControl.kind === 'options'
            ? modelControl.selectedOptionId === 'default' ? undefined
                : resolveSessionAuthoringOptionLabel(modelControl.options, modelControl.selectedOptionId, modelControl.unselectedLabel)
            : params.values.modelSelection.ref.modelId);
    // The model list is read only while its picker is open: a closed select still names the model, never its raw id.
    const modelId = readAuthoredSessionModelRef(params.values)?.modelId;
    const modelLabel = listedLabel !== undefined && listedLabel === modelId && params.values.agentTarget
        ? findKnownModelName({ agentId, agentTargetKey: resolveBackendTargetKeyV2(params.values.agentTarget), modelId,
            serverId: facts.agentPickerContext?.serverId }) ?? listedLabel
        : listedLabel;
    return formatSessionAuthoringEngineLabel({ engine: params.engine, workflowInputs: params.workflowInputs, workflowRoles: params.workflowRoles, roleName,
        agentLabel: enginePicker.label, values: params.values, modelLabel, defaultAgentPending: facts.defaultAgentPending });
}

export function SessionAuthoringControls(props: SessionAuthoringControlsProps): React.ReactElement {
    const { theme } = useUnistyles();
    const testIDPrefix = props.testIDPrefix ?? 'session-authoring-control';
    const facts = props.facts ?? EMPTY_FACTS;
    const overlayAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);

    const { agentId, controls } = useResolvedSessionAuthoringControls(props.values, facts, props.metadata);
    const engineSummary = useSessionAuthoringEngineSummary(props);
    const selectedRoleId = props.engine && 'roleId' in props.engine ? props.engine.roleId : null;
    const roleSelection = React.useMemo(() => props.onChangeEngine === undefined ? undefined : {
        value: selectedRoleId,
        workflowRoles: props.workflowRoles,
        onChange: (roleId: string) => { if (!props.disabled) props.onChangeEngine?.({ roleId }); },
    }, [props.disabled, selectedRoleId, props.onChangeEngine, props.workflowRoles]);
    const leadingOptions = React.useMemo(() => props.engineLeadingOptions?.map(entry => entry.option), [props.engineLeadingOptions]);
    const enginePicker = useSessionAuthoringEnginePicker({ values: props.values, facts,
        disabled: props.disabled, canonicalReasoningEffort: props.canonicalReasoningEffort, agentAndModelOnly: props.agentAndModelOnly,
        onChangeFields: props.onChangeFields, roleSelection, leadingOptions });
    const leadingSelection = props.engineLeadingOptions?.find(entry => entry.selected) ?? null;
    const engineField = props.onChangeFields === undefined ? undefined
        : props.fields.find(field => field === 'agentTarget' || field === 'modelSelection');

    const chipRenderContext = useSessionAuthoringChipRenderContext(overlayAnchorRef);

    const [startBlockLine, setStartBlockLine] = React.useState<AgentSessionStartBlockLine | null>(null);
    // A preset may bring the Agent's own key, which only the start reads; a view of saved values offers nothing.
    const offersStartRepair = props.disabled !== true && !props.values.profileId;

    const presentation = props.presentation ?? 'chips';
    const formCard = React.useContext(FieldCardRowsContext) && presentation === 'fields';
    const isChanged = (field: SessionAuthoringFieldId) => props.overriddenFields === 'all'
        || (props.overriddenFields?.has(field) ?? false);
    // Controls without an option picker still need the same way back to inheritance.
    const withReset = (field: SessionAuthoringFieldId, control: React.ReactNode): React.ReactNode => {
        const reset = props.resetOverride;
        if (reset === undefined || !isChanged(field)) return control;
        const title = resolveSessionAuthoringFieldTitle(field,
            findSessionAuthoringAgentTargetOption(facts.agentTargets, props.values.agentTarget)) ?? field;
        return <View key={field} style={styles.root}>
            {control}
            <HappierPressable testID={`${testIDPrefix}-${field}-reset`} accessibilityRole="button"
                accessibilityLabel={`${title}: ${reset.label}`} disabled={props.disabled}
                onPress={() => reset.onResetField(field)}
                style={(state) => [sessionAuthoringChipStyles.chip, state.pressed ? sessionAuthoringChipStyles.chipPressed : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                <Text style={sessionAuthoringChipStyles.chipText}>{reset.label}</Text>
            </HappierPressable>
        </View>;
    };
    const controlFor = (field: SessionAuthoringFieldId) => resolveSessionAuthoringFieldControl({
        field,
        values: props.values,
        controls,
        facts,
        agentId,
    });
    // A settings form with no Agent chosen yet says so once, where its Agent-owned fields would be,
    // instead of a row of "Unavailable" each (owner 2026-11-06). A one-field form (a host listing its
    // fields one by one, as Step options do) only hides the row; that host says it once.
    const waitsOnAgent = presentation === 'fields' && props.fields.length > 1 && props.fields.some((field) => {
        if (engineField !== undefined && (field === 'agentTarget' || field === 'modelSelection'
            || field === 'acpSessionModeId' || field === 'sessionConfigOptionOverrides')) return false;
        const control = controlFor(field);
        return control.kind === 'unavailable' && control.reason === 'requires_agent_target';
    });
    let agentLineShown = false;
    const { renderFieldRow } = props;
    const placeTrailing = (fields: readonly React.ReactNode[]): React.ReactNode => {
        const after = props.trailingAfter;
        const at = after === undefined ? -1 : props.fields.indexOf(after.field);
        const upTo = at < 0 ? fields.length : at + 1;
        return <>{fields.slice(0, upTo)}{after?.options}{fields.slice(upTo)}{props.trailing}</>;
    };
    // `selects` and `values` on a host's label track: the row names the field with its canonical title.
    const inRow = (field: SessionAuthoringFieldId, control: React.ReactNode): React.ReactNode => (presentation !== 'selects' && presentation !== 'values') || renderFieldRow === undefined
        ? control
        : <React.Fragment key={field}>{renderFieldRow(field, resolveSessionAuthoringFieldTitle(field,
            findSessionAuthoringAgentTargetOption(facts.agentTargets, props.values.agentTarget)) ?? field, control)}</React.Fragment>;

    return (
        <View
            ref={overlayAnchorRef}
            testID={testIDPrefix}
            style={presentation === 'fields' || props.renderFieldRow !== undefined ? [styles.fields, formCard ? styles.fieldsInCard : null]
                : presentation === 'chips' ? [styles.root, styles.chipsFlow] : styles.root}
        >
            {offersStartRepair && startBlockLine ? (
                <View testID={`${testIDPrefix}-start-block`} style={styles.startBlockLine}>
                    <SessionInstrumentStrip contentInsetX={0} connectionStatus={presentAgentSessionStartBlockLine(startBlockLine, theme.colors.state.warning)} />
                </View>
            ) : null}
            {placeTrailing(props.fields.map((field) => {
                if (field === 'approvalProfileId') return inRow(field, withReset(field, <SessionAuthoringApprovalProfileField key={field}
                    value={props.values.approvalProfileId} serverId={facts.agentPickerContext?.serverId}
                    mode={props.approvalProfileMode}
                    machineId={facts.agentPickerContext?.machineId ?? null} presentation={presentation}
                    // A host whose unset values inherit (a workflow, or a step with a way back to its workflow's) names the
                    // inherited default (WF-ACCEPT-1118B item 5).
                    {...(props.inheritsUnsetValues === true || props.resetOverride !== undefined ? { inherited: true } : {})}
                    {...(props.inheritedApprovalLabel === undefined ? {} : { inheritedLabel: props.inheritedApprovalLabel })}
                    // Quiet while inherited and bordered once changed, as every chip in its row (WF-ACCEPT-1119 item 7).
                    changed={isChanged('approvalProfileId')}
                    {...(props.overriddenAccessibilityHint === undefined ? {} : { changedAccessibilityHint: props.overriddenAccessibilityHint })}
                    {...(presentation === 'chips' ? { icon: sessionAuthoringChipMark('approvalProfileId') } : {})}
                    onChange={value => props.onChangeField('approvalProfileId', value)} disabled={props.disabled}
                    titleMeta={props.fieldMeta?.approvalProfileId} testID={`${testIDPrefix}-approvalProfileId`} />));
                if (presentation !== 'chips' && field === 'profileId' && !props.values.profileId && props.inheritsUnsetValues !== true) return null;
                if (engineField !== undefined && (field === 'acpSessionModeId' || field === 'sessionConfigOptionOverrides')) return null;
                if (engineField !== undefined && (field === 'agentTarget' || field === 'modelSelection')) {
                    if (field !== engineField) return null;
                    const rendered = <SessionAuthoringOptionChip
                        controlId="engine" title={t('workflows.page.sections.agentTitle')}
                        options={[]} pickerOptions={enginePicker.options}
                        selectedOptionId={leadingSelection?.option.id ?? enginePicker.selectedOptionId ?? ''}
                        // Somebody who can only read isn't asked to choose one.
                        valueLabel={leadingSelection?.valueLabel ?? (presentation === 'values' && !props.engine && !props.values.agentTarget
                            ? t('workflows.page.blocks.notSet') : engineSummary)}
                        quietValue={leadingSelection?.quiet === true}
                        // The Session list's own agent mark, read on the picker's Machine (it knows Machine-contributed Agents).
                        {...(leadingSelection === null && agentId !== null ? { leading: <SessionAgentCatalogIdentityIcon agentId={agentId}
                            machineId={facts.agentPickerContext?.machineId ?? null} serverId={facts.agentPickerContext?.serverId ?? null} size={14} /> } : {})}
                        disabled={props.disabled} presentation={presentation}
                        changed={isChanged('agentTarget') || isChanged('modelSelection')}
                        {...(props.overriddenAccessibilityHint === undefined ? {} : { changedAccessibilityHint: props.overriddenAccessibilityHint })}
                        {...(props.resetOverride === undefined ? {} : { reset: { label: props.resetOverride.label,
                            onReset: () => props.resetOverride?.onResetField('agentTarget') } })}
                        onSelect={enginePicker.onSelect} testID={`${testIDPrefix}-${engineField}`}
                        openDemand={<>{enginePicker.readinessDemand}{props.engineOpenDemand}</>}
                    />;
                    if ((presentation === 'values' || presentation === 'selects') && renderFieldRow !== undefined) {
                        return <React.Fragment key={field}>{renderFieldRow(field, t('workflows.page.sections.agentTitle'), rendered)}</React.Fragment>;
                    }
                    return presentation !== 'fields' || props.engineFieldTitle === null ? <React.Fragment key={field}>{rendered}</React.Fragment>
                        : <Item key={field} testID={`${testIDPrefix}-${engineField}-row`}
                            title={props.engineFieldTitle === undefined ? t('workflows.page.sections.agentTitle') : props.engineFieldTitle} mode="info"
                            {...(props.fieldRows?.[engineField]?.icon === undefined ? {} : { icon: props.fieldRows[engineField].icon })}
                            {...(props.disabled === true ? { disabled: true } : {})}
                            // A select sits beside its label and moves beneath it on a narrow row (R3-12).
                            accessoryLayout="adaptive" fieldAccessory rightElement={rendered}
                            {...(props.engineFieldDescription === undefined ? {} : { subtitle: props.engineFieldDescription,
                                subtitleTestID: `${testIDPrefix}-${engineField}-description` })}
                            titleMeta={props.fieldMeta?.[engineField]} />;
                }
                const control = controlFor(field);
                const fieldControl = (
                    <SessionAuthoringFieldControl
                        key={field}
                        control={control}
                        values={props.values}
                        facts={facts}
                        {...(props.disabled === true ? { disabled: true } : {})}
                        onChangeField={props.onChangeField}
                        chipRenderContext={chipRenderContext}
                        onStartBlockLineChange={setStartBlockLine}
                        presentation={presentation}
                        changed={isChanged(field)}
                        {...(props.overriddenAccessibilityHint === undefined
                            ? {}
                            : { changedAccessibilityHint: props.overriddenAccessibilityHint })}
                        {...(props.resetOverride === undefined ? {} : { reset: { label: props.resetOverride.label,
                            onReset: () => props.resetOverride?.onResetField(field) } })}
                        testIDPrefix={testIDPrefix}
                    />
                );
                const rendered = control.kind === 'options' || control.kind === 'optionGroups'
                    ? fieldControl : withReset(field, fieldControl);
                // A chip row beside its engine chip (in this row, or the host's: a step card's header) says "Choose an
                // agent" once, there; the fields that wait on it add nothing. A lone field still says why.
                if (presentation === 'chips') {
                    if ((engineField !== undefined || props.engineChipBeside === true)
                        && control.kind === 'unavailable' && control.reason === 'requires_agent_target') return null;
                    // A host listing a subject's whole set (a step's options) leaves out what it can never offer, as a form does,
                    // and a feature turned off: its help belongs to Settings, not inside the set (FIN-DESIGN-ACCEPT-3 R2).
                    return props.engineChipBeside === true && (isNeverOfferedHere(control)
                        || (control.kind === 'unavailable' && control.reason === 'feature_disabled')) ? null : rendered;
                }
                // What nobody can choose here has no value to read either.
                if (presentation === 'values') return control.kind === 'unavailable' ? null : inRow(field, rendered);
                // A row of field selects, like a form, holds only the decisions this subject has (see below).
                if (presentation === 'selects') return control.kind === 'unavailable' && (control.reason === 'not_supported_on_target'
                    || control.reason === 'agent_has_no_options' || control.reason === 'owned_by_host'
                    // The engine in this row or beside it (a step card header's chip) asks for the Agent once.
                    || (control.reason === 'requires_agent_target' && (engineField !== undefined || props.engineChipBeside === true))) ? null : inRow(field, rendered);
                // A settings form holds only the decisions this step has: a field the Agent or the target can
                // never offer (a Windows-only field on Linux, an Agent with no such options) is left out rather
                // than listed as "Unavailable". Fields that wait on something or say what to do stay.
                // A control this host never supplies (`owned_by_host`) is not this form's decision either
                // (owner 2026-11-06). Agent-owned fields with no Agent yet give way to one line, said where
                // the first of them would be.
                if (control.kind === 'unavailable' && control.reason === 'requires_agent_target' && waitsOnAgent && !agentLineShown
                    && !facts.defaultAgentPending) {
                    agentLineShown = true;
                    // A form row like its siblings, so the line keeps the rows' text edge.
                    return <Item key={field} testID={`${testIDPrefix}-requires-agent`} title={t('newSession.chooseAgentFirst')}
                        titleStyle={styles.unavailableText} mode="info" showChevron={false} />;
                }
                if (control.kind === 'unavailable' && (control.reason === 'requires_agent_target' || isNeverOfferedHere(control))) return null;
                return (
                    <Item
                        key={field}
                        testID={`${testIDPrefix}-${field}-row`}
                        title={resolveSessionAuthoringFieldTitle(field, findSessionAuthoringAgentTargetOption(facts.agentTargets, props.values.agentTarget)) ?? field}
                        {...(control.kind === 'options' && control.preserved !== undefined
                            ? { subtitle: control.preserved.repair, subtitleTestID: `${testIDPrefix}-${field}-repair` }
                            : props.fieldRows?.[field]?.description !== undefined ? { subtitle: props.fieldRows[field].description } : {})}
                        {...(props.fieldRows?.[field]?.icon === undefined ? {} : { icon: props.fieldRows[field].icon })}
                        mode="info"
                        // A select sits beside its label and moves beneath it on a narrow row; a text input, a tool
                        // list or a set of selects needs the row's width (R3-12).
                        {...(control.kind === 'options' ? { accessoryLayout: 'adaptive' as const, fieldAccessory: true }
                            : { accessoryLayout: 'stacked' as const })}
                        rightElement={rendered}
                        titleMeta={props.fieldMeta?.[field]}
                    />
                );
            }))}
        </View>
    );
}

/**
 * Why a field cannot be chosen here, and what to do about it, where the reader can act. A field with
 * no remedy of its own stays plainly unavailable.
 */
export function SessionAuthoringApprovalProfileField(props: Readonly<{
    value: string | null | undefined; serverId?: string | null; machineId?: string | null; testID: string; disabled?: boolean;
    presentation?: SessionAuthoringControlsPresentation; titleMeta?: React.ReactNode; onChange: (value: string | null | undefined) => void;
    mode?: 'session' | 'draft';
    /** The `fields` presentation: `adaptive` sets the select beside its words where there is room. */
    layout?: 'stacked' | 'adaptive';
    /** An unset value inherits its host's parent (a workflow step): the chip names the inherited Machine default. */
    inherited?: boolean;
    inheritedLabel?: string;
    /** Set for this subject rather than inherited (the `chips` presentation borders it). */
    changed?: boolean;
    changedAccessibilityHint?: string;
    /** The chip's field mark, in a set of chips. */
    icon?: React.ReactNode;
}>) {
    const source = useApprovalProfiles(props.value, props.serverId ?? undefined, { demand: false, machineId: props.machineId });
    const machineDefault = React.useMemo(() => resolveApprovalProfileMachineDefault(source, props.machineId),
        [source.displayProfiles, source.machineApprovalProfiles, props.machineId]); // eslint-disable-line react-hooks/exhaustive-deps
    return <ApprovalProfileSelect mode={props.mode ?? 'session'} value={props.value} source={source} machineDefault={machineDefault}
        testID={props.testID} disabled={props.disabled} titleMeta={props.titleMeta} presentation={props.presentation} layout={props.layout}
        {...(props.inherited === true ? { inherited: true } : {})} onChange={props.onChange}
        {...(props.inheritedLabel === undefined ? {} : { inheritedLabel: props.inheritedLabel })}
        {...(props.icon === undefined ? {} : { icon: props.icon })}
        {...(props.changed === true ? { changed: true } : {})}
        {...(props.changedAccessibilityHint === undefined ? {} : { changedAccessibilityHint: props.changedAccessibilityHint })} />;
}

function sessionAuthoringUnavailableText(field: SessionAuthoringFieldId, reason: SessionAuthoringFieldUnavailableReason): string {
    if (reason === 'loading') return t('common.loading');
    if (reason === 'profile_catalog_unavailable') return t('common.unavailable');
    if (field === 'profileId') return t('newSession.profileUnavailableNoneYet');
    return t('common.unavailable');
}

/** A field select's leading mark, at the size and tone the placement fields' marks use; a chip's in its tint. */
export function SessionAuthoringFieldMark(props: Readonly<{ name: React.ComponentProps<typeof Icon>['name']; tone?: 'chip' }>): React.ReactElement {
    const { theme } = useUnistyles();
    return <Icon name={props.name} size={14} color={props.tone === 'chip' ? theme.colors.composer.chipTint : theme.colors.text.secondary} />;
}

/**
 * The mark that names a field in a set of chips, where a chip shows only its value: "Default" or "Happier" reads as
 * the field it belongs to (lab round 1116b A). The engine draws its Agent's mark; MCP and Connected Services their own.
 */
const SESSION_AUTHORING_FIELD_MARKS: Readonly<Partial<Record<SessionAuthoringFieldId, React.ComponentProps<typeof Icon>['name']>>> = {
    allowedTools: 'list-checks',
    unlistedTools: 'question',
    permissionMode: PERMISSION_CONTROL_ICON,
    approvalProfileId: 'hand',
    acpSessionModeId: 'sparkle',
    profileId: 'user-circle',
    sessionConfigOptionOverrides: 'sliders-horizontal',
    transcriptStorage: 'archive',
    terminal: 'terminal',
    runtimeDescriptorV1: 'cpu',
    windowsRemoteSessionLaunchMode: 'windows-logo',
    windowsRemoteSessionConsole: 'windows-logo',
    windowsTerminalWindowName: 'windows-logo',
};

function sessionAuthoringChipMark(field: SessionAuthoringFieldId): React.ReactElement | undefined {
    const name = SESSION_AUTHORING_FIELD_MARKS[field];
    return name === undefined ? undefined : <SessionAuthoringFieldMark name={name} tone="chip" />;
}

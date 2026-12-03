import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { RoleEngineSessionSelectionV1, RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { WorkflowSessionAuthoringSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { resolveRoleEngineTargetKey, useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { useSessionAuthoringEnginePicker } from '@/components/sessions/authoring/controls/useSessionAuthoringEnginePicker';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { useActiveServerAccountScope, useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { useActiveMachineFacts } from '@/sync/store/hooks';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { resolvePreferredMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { resolveDefaultDirectoryForMachine } from '@/utils/sessions/machineDefaultDirectory';
import { t } from '@/text';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { useAgentUiSettings } from '@/agents/catalog/useAgentUiSettings';
import { buildSessionAgentPickerOptions } from '@/components/sessions/agentPicker/buildSessionAgentPickerOptions';
import { buildSessionAgentPickerDetailContent } from '@/components/sessions/agentPicker/buildSessionAgentPickerDetailContent';
import { buildRolesRailPickerOption, type RolesRailPickerOptionParams } from '../rail/buildRolesRailPickerOption';
import { AgentInputSelectionPopover } from '@/components/sessions/agentInput/selection/AgentInputSelectionPopover';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

const ROLE_EFFORT_CONFIG_OPTION_ID = PROVIDER_REASONING_EFFORT_OPTION_ID;

/** Stored Roles edit their legacy engine; Workflow overrides retain the canonical Session selection. */
export type RoleEngineFieldValueProps =
    | Readonly<{ engine: RoleEngineV1 | undefined; onChange: (engine: RoleEngineV1) => void; selection?: never; onChangeSelection?: never }>
    | Readonly<{ selection: RoleEngineSessionSelectionV1; onChangeSelection: (selection: RoleEngineSessionSelectionV1) => void; engine?: never; onChange?: never }>;

/**
 * A role's engine as a page field: the value ("Claude · opus-5.5") in the field box, opening the same
 * engine popover the composer uses (Agents in the rail, the chosen Agent's models beside it).
 * Nothing is asked of a machine until the popover opens on an Agent.
 */
export const RoleEngineField = React.memo(function RoleEngineField(props: RoleEngineFieldValueProps & Readonly<{
    serverId?: string | null;
    /** A launch edits its own Machine's native options; neutral Account settings use the incumbent preferences. */
    machineId?: string | null;
    directory?: string | null;
    label: string | null;
    /** Assistive tech's full name for the engine, when `label` leaves out what the leading mark says (the agent). */
    accessibleLabel?: string | null;
    leading?: React.ReactNode;
    /** The agent a role without an engine follows is not known yet: the field shows a quiet bar, no words. */
    pending?: boolean;
    /** `chip`: a soft borderless pill among a row's quiet facts (a Work row); `field` (default): a configuration page's bordered field. */
    presentation?: 'field' | 'chip';
    disabled?: boolean;
    /** Engine-group consumers may also choose a Role through the incumbent rail. */
    roleSelection?: RolesRailPickerOptionParams;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const scope = useActiveServerAccountScope(props.serverId);
    const unavailable = props.serverId !== undefined && scope === null;
    const anchorRef = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const trigger = renderDropdownItemTriggerRightElement({
        detail: props.label ?? t('roles.rail.defaultEngine'),
        open,
        detailColor: theme.colors.text.primary,
        chevronColor: theme.colors.text.secondary,
        field: resolveFieldBoxColors(theme, 'idle', props.presentation === 'chip' ? 'document' : 'field'),
        ...(props.presentation === 'chip' ? { fieldDensity: 'chip' as const } : {}),
        placeholder: t('roles.rail.defaultEngine'),
        leading: props.pending ? undefined : props.leading,
        loading: props.pending === true,
    });
    return (
        <View ref={anchorRef} collapsable={false}>
            <HappierPressable
                testID={props.testID}
                accessibilityRole="button"
                accessibilityLabel={props.pending ? t('roles.settings.engineTitle') : `${t('roles.settings.engineTitle')}: ${props.accessibleLabel ?? props.label ?? t('roles.rail.defaultEngine')}`}
                disabled={props.disabled || unavailable}
                // The chip is drawn compact; the pressable's hit area reaches the platform's target size.
                {...(props.presentation === 'chip' ? { style: { justifyContent: 'center' as const } } : {})}
                onPress={() => { if (!unavailable) setOpen(true); }}
            >
                {trigger}
            </HappierPressable>
            {open ? (
                <RoleEnginePicker
                    {...(props.selection ? { selection: props.selection, onChangeSelection: props.onChangeSelection }
                        : { engine: props.engine, onChange: props.onChange })}
                    serverId={props.serverId}
                    machineId={props.machineId}
                    directory={props.directory}
                    anchorRef={anchorRef}
                    roleSelection={props.roleSelection}
                    onRequestClose={() => setOpen(false)}
                />
            ) : null}
        </View>
    );
});

/**
 * The engine popover on its own, for a surface whose row is the trigger (Session Info › Roles: the
 * row opens it, lab csinfo I2). Mount it only while open; it draws nothing when the role's Home has
 * no Account scope on this device.
 */
export function RoleEnginePicker(props: RoleEngineFieldValueProps & Readonly<{
    serverId?: string | null;
    machineId?: string | null;
    directory?: string | null;
    anchorRef: React.RefObject<View | null>;
    roleSelection?: RolesRailPickerOptionParams;
    onRequestClose: () => void;
}>) {
    const scope = useActiveServerAccountScope(props.serverId);
    if (props.serverId !== undefined && scope === null) return null;
    // Stored Roles retain their native/Account engine contract; Session selections keep their source sidecar.
    if (props.selection === undefined) return <LegacyRoleEnginePopover
        capabilityServerId={scope?.serverId ?? ''} machineId={props.machineId} directory={props.directory}
        anchorRef={props.anchorRef} engine={props.engine} onChange={props.onChange}
        roleSelection={props.roleSelection} onRequestClose={props.onRequestClose} />;
    return <RoleEnginePopover capabilityServerId={scope?.serverId ?? ''} machineId={props.machineId} directory={props.directory}
        anchorRef={props.anchorRef} value={props.selection} onChange={props.onChangeSelection} roleSelection={props.roleSelection}
        onRequestClose={props.onRequestClose} />;
}

/** Mounted only while open: the Agent catalog, readiness and model probes belong to the open popover. */
function RoleEnginePopover(props: Readonly<{
    capabilityServerId: string;
    machineId?: string | null;
    directory?: string | null;
    anchorRef: React.RefObject<View | null>;
    value: RoleEngineSessionSelectionV1;
    onChange: (value: RoleEngineSessionSelectionV1) => void;
    roleSelection?: RolesRailPickerOptionParams;
    onRequestClose: () => void;
}>) {
    const { ready, scope, snapshot } = useRoleEngineCatalog(props.capabilityServerId || undefined);
    const machines = useActiveMachineFacts();
    const recentMachinePaths = useAuthoringMemoryField('recentMachinePaths');
    const reachabilityRevision = useMachineReachabilityRevision(scope != null, scope ?? undefined);
    const selectedMachineId = React.useMemo(() => props.machineId !== undefined ? props.machineId : resolvePreferredMachineId({
        machines, scope, recentMachinePaths, onlineOnly: true,
    }), [props.machineId, machines, scope, recentMachinePaths, reachabilityRevision]);
    const cwd = React.useMemo(() => props.directory !== undefined ? props.directory : resolveDefaultDirectoryForMachine({
        machineId: selectedMachineId, machines,
        recentPaths: recentMachinePaths.filter(entry => entry.machineId === selectedMachineId).map(entry => entry.path),
    }) || null, [props.directory, selectedMachineId, machines, recentMachinePaths]);
    // The same facts and the same engine picker the composer uses: Agents with
    // their readiness on this Machine, models, effort, connected services.
    const facts = useSessionAuthoringControlFacts({ machineId: selectedMachineId ?? null,
        serverId: props.capabilityServerId || null, directory: cwd, profilesDemanded: false });
    const { onChange, value } = props;
    const onChangeFields = React.useCallback((fields: Partial<WorkflowSessionAuthoringSelection>) => {
        // The shared picker clears the Agent with `null`; a role selection has no Agent key then.
        const { agentTarget: changedTarget, ...changed } = fields;
        const { agentTarget: currentTarget, ...current } = value;
        const agentTarget = changedTarget === undefined ? currentTarget : changedTarget ?? undefined;
        onChange({ ...current, ...changed, ...(agentTarget ? { agentTarget } : {}) });
    }, [onChange, value]);
    const picker = useSessionAuthoringEnginePicker({ values: value, facts, onChangeFields,
        ...(props.roleSelection ? { roleSelection: props.roleSelection } : {}) });

    if (!ready) {
        const unavailable = scope === null || snapshot?.catalog.status === 'unavailable' || snapshot?.catalog.status === 'partial';
        return <AgentInputSelectionPopover open anchorRef={props.anchorRef} onRequestClose={props.onRequestClose}>
            {() => <SurfaceStateCard testID="role-engine-catalog-state" size="line" kind={unavailable ? 'error' : 'loading'}
                title={t(unavailable ? 'common.unavailable' : 'common.loading')} />}
        </AgentInputSelectionPopover>;
    }
    return (
        <>
            <AgentInputChipPickerPopover
                open
                anchorRef={props.anchorRef}
                title=""
                options={picker.options}
                selectedOptionId={picker.selectedOptionId}
                onSelect={picker.onSelect}
                onRequestClose={props.onRequestClose}
                detailContentOwnsScroll
                maxHeightCap={460}
            />
        </>
    );
}

/** Mounted only while open: the Agent catalog and model probes belong to the open popover. */
function LegacyRoleEnginePopover(props: Readonly<{
    capabilityServerId: string;
    machineId?: string | null;
    directory?: string | null;
    anchorRef: React.RefObject<View | null>;
    engine: RoleEngineV1 | undefined;
    onChange: (engine: RoleEngineV1) => void;
    roleSelection?: RolesRailPickerOptionParams;
    onRequestClose: () => void;
}>) {
    const { entries, ready, scope, snapshot } = useRoleEngineCatalog(props.capabilityServerId || undefined);
    const machines = useActiveMachineFacts();
    const recentMachinePaths = useAuthoringMemoryField('recentMachinePaths');
    const reachabilityRevision = useMachineReachabilityRevision(scope != null, scope ?? undefined);
    const selectedMachineId = React.useMemo(() => props.machineId !== undefined ? props.machineId : resolvePreferredMachineId({
        machines, scope, recentMachinePaths, onlineOnly: true,
    }), [props.machineId, machines, scope, recentMachinePaths, reachabilityRevision]);
    const settings = useAgentUiSettings({ agentIds: entries.map(entry => entry.agentId), machineId: selectedMachineId, accountScope: scope, domain: 'runtime' });
    const cwd = React.useMemo(() => props.directory !== undefined ? props.directory : resolveDefaultDirectoryForMachine({
        machineId: selectedMachineId, machines,
        recentPaths: recentMachinePaths.filter(entry => entry.machineId === selectedMachineId).map(entry => entry.path),
    }) || null, [props.directory, selectedMachineId, machines, recentMachinePaths]);
    const { capabilityServerId } = props;
    const { engine, onChange } = props;
    const engineTargetKey = engine ? resolveRoleEngineTargetKey(engine.agentTargetKey) : null;
    const options = React.useMemo(() => buildSessionAgentPickerOptions({
        entries,
        leadingOptions: props.roleSelection ? [buildRolesRailPickerOption(props.roleSelection)] : undefined,
        identityScope: { machineId: null, serverId: capabilityServerId || null, current: false },
        resolvePresentation: () => ({ disabled: false, muted: false }),
        resolveBehavior: ({ entry }) => ({
            detailTitle: entry.title,
            deferRenderDetailContent: true,
            deferredDetailContentCacheKey: `role-engine:${entry.backendTargetKey}`,
            closeOnSelectImmediate: false,
            onSelectImmediate: () => {
                if (engineTargetKey !== entry.backendTargetKey) {
                    onChange({ agentTargetKey: entry.backendTargetKey });
                }
            },
            renderDetailContent: () => buildSessionAgentPickerDetailContent({
                backendTarget: entry.backendTarget,
                agentCatalogEntry: entry.agentCatalogEntry,
                runtimeCarrierAgentId: entry.agentId,
                selectedMachineId,
                accountScope: scope,
                capabilityServerId,
                cwd,
                settings,
                selection: {
                    modelId: engine && engineTargetKey === entry.backendTargetKey ? engine.modelId ?? '' : '',
                    sessionModeId: null,
                    // The role's effort is the Agent's `reasoning_effort` option, the one the picker
                    // offers beside the models; admission stamps it back the same way (`admitAgentStartV1`).
                    configOverrides: engine?.effort && engineTargetKey === entry.backendTargetKey
                        ? { [ROLE_EFFORT_CONFIG_OPTION_ID]: engine.effort } : {},
                },
                onSelectionChange: (next) => {
                    const effort = next.configOverrides[ROLE_EFFORT_CONFIG_OPTION_ID];
                    onChange({
                        agentTargetKey: entry.backendTargetKey,
                        ...(next.modelId ? { modelId: next.modelId } : {}),
                        ...(effort ? { effort } : {}),
                    });
                },
            }),
        }),
    }), [capabilityServerId, cwd, selectedMachineId, engine, engineTargetKey, entries, onChange, props.roleSelection, scope, settings]);

    if (!ready) {
        const unavailable = scope === null || snapshot?.catalog.status === 'unavailable' || snapshot?.catalog.status === 'partial';
        return <AgentInputSelectionPopover open anchorRef={props.anchorRef} onRequestClose={props.onRequestClose}>
            {() => <SurfaceStateCard testID="role-engine-catalog-state" size="line" kind={unavailable ? 'error' : 'loading'}
                title={t(unavailable ? 'common.unavailable' : 'common.loading')} />}
        </AgentInputSelectionPopover>;
    }
    return (
        <AgentInputChipPickerPopover
            open
            anchorRef={props.anchorRef}
            title=""
            options={options}
            selectedOptionId={engineTargetKey}
            onSelect={() => {}}
            onRequestClose={props.onRequestClose}
            detailContentOwnsScroll
            maxHeightCap={460}
        />
    );
}

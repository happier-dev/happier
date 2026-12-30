import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { SetupPlacementDirectoryField, useSetupPlacementMenu } from '@/components/profiles/edit/SlimProfilePlacementFields';
import { SessionAuthoringCapabilitiesField } from '@/components/sessions/authoring/controls/SessionAuthoringCapabilitiesField';
import { SessionAuthoringChipTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringChipTrigger';
import { SessionAuthoringConnectedServicesField } from '@/components/sessions/authoring/controls/SessionAuthoringConnectedServicesField';
import { SessionAuthoringControls, useSessionAuthoringChipRenderContext, type SessionAuthoringControlsProps } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { findSessionAuthoringAgentTargetOption } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { usePreferredAuthoringPlacement } from '@/components/sessions/authoring/controls/usePreferredAuthoringPlacement';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { CustomAgentFrame } from './CustomAgentFrame';
import { applySetupAuthoringSelection, readSetupAuthoringSelection } from './setupAuthoringSelection';

const ENGINE_FIELDS = ['agentTarget'] as const;
const PERMISSION_FIELDS = ['permissionMode', 'approvalProfileId'] as const;
const INHERITED_ENGINE = 'inherited-engine';

/**
 * A Custom agent over one Setup: the composer's own chips in the shared Custom agent frame. The host takes the Setup
 * with "Use here", or the preset it was saved as.
 */
export function CustomAgentEditor(props: Readonly<{
    initialSetup: SessionSetupBodyV1;
    /** Who uses it ("Used by this row only"). */
    subtitle: string;
    /** What an unset engine follows ("Builder's own"). */
    inheritedEngine: Readonly<{ label: string; icon?: React.ReactNode }>;
    /** What an unset place follows; omitted where the host fixes the place (a Subagent runs beside its parent). */
    inheritedPlacementLabel?: string;
    folderHint?: string;
    /** The row's Role may not change files, so only Agents that can be kept from it are offered. */
    requireWorkspaceWriteDenial?: boolean;
    scope: ServerAccountScope | null;
    /** "Use here", after a choice was made; without one the host keeps what it had. */
    onUse: (choice: Readonly<{ kind: 'custom'; setup: SessionSetupBodyV1 }>) => void;
    /** Saves the preset and uses it, also when this editor is gone by then. `false` when refused; the host says why. */
    onSavePreset: (preset: AiLaunchProfile) => Promise<boolean>;
    /** Closes the editor: used, saved or canceled. */
    onClose: () => void;
    testID: string;
}>) {
    const { scope, testID } = props;
    const [openedWith] = React.useState(props.initialSetup);
    const [setup, setSetup] = React.useState(openedWith);
    // One pick may change several fields in turn, each on top of the last.
    const latestSetup = React.useRef(setup);
    const changeSetup = useEventCallback((change: (current: SessionSetupBodyV1) => SessionSetupBodyV1) => {
        latestSetup.current = change(latestSetup.current);
        setSetup(latestSetup.current);
    });
    const changePlacement = (placement: Placement) => changeSetup(current => ({ ...current, placement }));

    const serverId = scope?.serverId ?? null;
    const fixed = typeof setup.placement === 'object' && setup.placement !== null && 'fixed' in setup.placement ? setup.placement.fixed : null;
    const place = usePreferredAuthoringPlacement({ scope, ...(fixed ? { machineId: fixed.machineId } : {}) });
    const facts = useSessionAuthoringControlFacts({ machineId: place.machineId, serverId, directory: place.directory, profilesDemanded: false,
        requireWorkspaceWriteDenial: props.requireWorkspaceWriteDenial, savedAgentTargetKey: setup.preferredAgentTargetKey });
    const values = React.useMemo(() => readSetupAuthoringSelection(setup), [setup]);
    const agent = serverId === null ? undefined : findSessionAuthoringAgentTargetOption(facts.agentTargets, values.agentTarget);
    const catalogEntry = agent?.pickerEntry?.agentCatalogEntry;
    const authoredAgentTargetKey = setup.preferredAgentTargetKey;
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const chipRenderContext = useSessionAuthoringChipRenderContext(anchorRef);

    const changeFields = React.useCallback((fields: Partial<WorkflowStepExecutionSelection>) =>
        changeSetup(current => applySetupAuthoringSelection(current, fields, Date.now())), [changeSetup]);
    const changeField = React.useCallback<SessionAuthoringControlsProps['onChangeField']>((field, value) =>
        changeFields({ [field]: value }), [changeFields]);
    const { label: inheritedLabel, icon: inheritedIcon } = props.inheritedEngine;
    const inheritsEngine = setup.preferredAgentTargetKey === undefined;
    const engineLeadingOptions = React.useMemo(() => [{
        option: {
            id: INHERITED_ENGINE, label: inheritedLabel, icon: inheritedIcon,
            onSelectImmediate: () => changeFields({ agentTarget: undefined }),
        },
        selected: inheritsEngine,
        valueLabel: inheritedLabel,
    }], [changeFields, inheritedIcon, inheritedLabel, inheritsEngine]);

    const savePreset = async (name: string) => {
        const saved = await props.onSavePreset({ ...createEmptyCustomProfile(), ...latestSetup.current, name });
        if (saved) props.onClose();
        return saved;
    };

    return <CustomAgentFrame testID={testID} subtitle={props.subtitle} onSavePreset={savePreset} onCancel={props.onClose}
        onUse={() => {
            if (latestSetup.current !== openedWith) props.onUse({ kind: 'custom', setup: latestSetup.current });
            props.onClose();
        }}>
        {saving => <><View ref={anchorRef} collapsable={false} style={styles.chips}>
            <SessionAuthoringControls presentation="chips" fields={ENGINE_FIELDS} values={values} facts={facts}
                canonicalReasoningEffort engineLeadingOptions={engineLeadingOptions} onChangeFields={changeFields} onChangeField={changeField}
                disabled={saving} testIDPrefix={testID} />
            {agent && authoredAgentTargetKey && catalogEntry?.identity && catalogEntry.connectedAccounts.length > 0
                ? <SessionAuthoringConnectedServicesField
                    agentId={agent.agentId}
                    agentIdentity={catalogEntry.identity}
                    connectedAccounts={catalogEntry.connectedAccounts}
                    context={facts.connectedServices}
                    setupAccounts={{
                        value: setup.connectedAccounts,
                        onChange: connectedAccounts => changeSetup(current => ({ ...current, connectedAccounts })),
                        agentTargetKey: authoredAgentTargetKey,
                    }}
                    chipRenderContext={chipRenderContext}
                    testID={`${testID}.accounts`}
                /> : null}
            <SessionAuthoringControls presentation="chips" fields={PERMISSION_FIELDS} values={values} facts={facts}
                engineChipBeside inheritsUnsetValues approvalProfileMode="draft"
                onChangeFields={changeFields} onChangeField={changeField} disabled={saving} testIDPrefix={testID} />
            {agent && serverId !== null ? <SessionAuthoringCapabilitiesField agentId={agent.agentId}
                context={{ serverId, machineId: fixed?.machineId ?? null, machineName: null, directory: '' }} portableOnly={fixed === null}
                value={setup.capabilitySelection}
                onChange={capabilitySelection => changeSetup(current => ({ ...current, capabilitySelection }))}
                chipRenderContext={chipRenderContext} testID={`${testID}.tools`} /> : null}
            {props.inheritedPlacementLabel === undefined ? null : <PlacementChip
                placement={setup.placement} inheritedLabel={props.inheritedPlacementLabel} serverId={serverId} disabled={saving}
                onChange={changePlacement} testID={`${testID}.placement`} />}
        </View>
        {props.inheritedPlacementLabel === undefined ? null : <SetupPlacementDirectoryField placement={setup.placement}
            onChange={changePlacement} inputTestID={`${testID}.placement.directory`}
            subtitle={props.folderHint} placeholder={props.folderHint === undefined ? undefined : ''} />}</>}
    </CustomAgentFrame>;
}

type Placement = SessionSetupBodyV1['placement'];

/** Where it runs, as one more chip: the host's own place, or a place this Setup names. */
function PlacementChip(props: Readonly<{
    placement: Placement;
    inheritedLabel: string;
    serverId: string | null;
    disabled: boolean;
    onChange: (placement: Placement) => void;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const { label, missing: _missing, onSelect, ...menu } = useSetupPlacementMenu({ placement: props.placement, inheritedLabel: props.inheritedLabel,
        // A row starts without anyone at the composer, so "always ask" is only shown where a Setup already holds it.
        serverId: props.serverId, offersAsk: false, onChange: props.onChange, testID: `${props.testID}.menu` });
    return <DropdownMenu testID={`${props.testID}.menu`} open={open} onOpenChange={setOpen} {...menu}
        variant="slim" matchTriggerWidth={false} popoverAnchorAlign="start" popoverPortalWebTarget="body"
        onSelect={(id, selection) => {
            setOpen(false);
            onSelect(id, selection);
        }}
        trigger={({ toggle }) => <SessionAuthoringChipTrigger title={t('profiles.launchPlacement.title')}
            label={label}
            leading={<Icon name="laptop" size={14} color={theme.colors.composer.chipTint} />}
            open={open} disabled={props.disabled} onPress={toggle} testID={props.testID} />} />;
}

const styles = StyleSheet.create(theme => ({
    chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6, marginStart: -2 },
}));

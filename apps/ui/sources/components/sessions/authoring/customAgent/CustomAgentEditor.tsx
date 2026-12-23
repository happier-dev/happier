import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Checkbox } from '@happier-dev/plugin-ui/components';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useSetupPlacementMenu } from '@/components/profiles/edit/SlimProfilePlacementFields';
import { useSaveLaunchProfile, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { SessionAuthoringCapabilitiesField } from '@/components/sessions/authoring/controls/SessionAuthoringCapabilitiesField';
import { SessionAuthoringChipTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringChipTrigger';
import { SessionAuthoringConnectedServicesField } from '@/components/sessions/authoring/controls/SessionAuthoringConnectedServicesField';
import { SessionAuthoringControls, useSessionAuthoringChipRenderContext, type SessionAuthoringControlsProps } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { findSessionAuthoringAgentTargetOption } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { usePreferredAuthoringPlacement } from '@/components/sessions/authoring/controls/usePreferredAuthoringPlacement';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { LaunchProfileSaveNotice } from '@/components/settings/profiles/LaunchProfileSaveNotice';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { applySetupAuthoringSelection, readSetupAuthoringSelection } from './setupAuthoringSelection';

const ENGINE_FIELDS = ['agentTarget'] as const;
const PERMISSION_FIELDS = ['permissionMode', 'approvalProfileId'] as const;
const INHERITED_ENGINE = 'inherited-engine';

export type CustomAgentChoice =
    | Readonly<{ kind: 'custom'; setup: SessionSetupBodyV1 }>
    | Readonly<{ kind: 'preset'; presetId: string; presetName: string }>;

/**
 * A Custom agent: the composer's own chips over one Setup, framed where they are asked for. Each choice applies as it
 * is made; "Save as a preset" also keeps it for elsewhere, and then the choice is that preset.
 */
export function CustomAgentEditor(props: Readonly<{
    initialSetup: SessionSetupBodyV1;
    /** Who uses it ("Used by this row only"). */
    subtitle: string;
    /** What an unset engine follows ("Builder's own"). */
    inheritedEngine: Readonly<{ label: string; icon?: React.ReactNode }>;
    /** What an unset place follows; omitted where the host fixes the place (a Subagent runs beside its parent). */
    inheritedPlacementLabel?: string;
    /** The row's Role may not change files, so only Agents that can be kept from it are offered. */
    requireWorkspaceWriteDenial?: boolean;
    scope: ServerAccountScope | null;
    onChange: (choice: CustomAgentChoice) => void;
    /** Closes the editor; the choices already apply. */
    onDone: () => void;
    testID: string;
}>) {
    const { scope, testID } = props;
    const [setup, setSetup] = React.useState(props.initialSetup);
    // One pick may change several fields in turn, each on top of the last.
    const latestSetup = React.useRef(setup);
    const changeSetup = useEventCallback((change: (current: SessionSetupBodyV1) => SessionSetupBodyV1) => {
        latestSetup.current = change(latestSetup.current);
        setSetup(latestSetup.current);
        props.onChange({ kind: 'custom', setup: latestSetup.current });
    });
    const [keep, setKeep] = React.useState(false);
    const [name, setName] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const [failure, setFailure] = React.useState<LaunchProfileSaveRefusal | null>(null);
    const savePreset = useSaveLaunchProfile({ scope, onRefusal: setFailure });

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

    const trimmed = name.trim();
    const saveAsPreset = async () => {
        setFailure(null);
        setSaving(true);
        try {
            const saved = await savePreset({ ...createEmptyCustomProfile(), ...setup, name: trimmed });
            if (!saved) return;
            props.onChange({ kind: 'preset', presetId: saved.profile.id, presetName: saved.profile.name });
            props.onDone();
        } finally {
            setSaving(false);
        }
    };

    return <View testID={testID} style={styles.card}>
        <View style={styles.heading}>
            <Text variant="body" emphasis="semiBold">{t('crews.customAgent')}</Text>
            <Text variant="meta" style={styles.quiet}>{props.subtitle}</Text>
        </View>
        <View ref={anchorRef} collapsable={false} style={styles.chips}>
            <SessionAuthoringControls presentation="chips" fields={ENGINE_FIELDS} values={values} facts={facts}
                engineLeadingOptions={engineLeadingOptions} onChangeFields={changeFields} onChangeField={changeField}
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
                onChange={placement => changeSetup(current => ({ ...current, placement }))} testID={`${testID}.placement`} />}
        </View>
        <View style={styles.foot}>
            <CorePluginUiPresentationScope>
                <Checkbox testID={`${testID}.keep`} checked={keep} disabled={saving} label={t('crews.saveAsPreset')}
                    {...(keep ? {} : { hint: t('crews.saveAsPresetHint') })}
                    onChange={next => { setKeep(next); setFailure(null); }} />
            </CorePluginUiPresentationScope>
            {keep ? <View style={styles.name}>
                <FieldTextInput testID={`${testID}.name`} value={name} onChangeText={setName} autoFocus editable={!saving}
                    accessibilityLabel={t('crews.presetName')} placeholder={t('crews.presetName')} />
            </View> : null}
            <View style={styles.actions}>
                {keep ? <RoundButton testID={`${testID}.use`} size="small" loading={saving} disabled={trimmed.length === 0}
                    title={failure ? t('common.retry') : t('crews.saveAndUse')} action={saveAsPreset} />
                    : <RoundButton testID={`${testID}.done`} size="small" display="secondary" title={t('common.done')} onPress={props.onDone} />}
            </View>
        </View>
        {failure ? <LaunchProfileSaveNotice testID={`${testID}.failure`} refusal={failure} /> : null}
    </View>;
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
    card: {
        borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base,
        padding: theme.space.s12, gap: theme.space.s10,
    },
    heading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.tertiary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6, marginStart: -2 },
    foot: {
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s10,
        paddingTop: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle,
    },
    name: { flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0 },
    actions: { flexDirection: 'row', gap: theme.space.s6, marginStart: 'auto' },
}));

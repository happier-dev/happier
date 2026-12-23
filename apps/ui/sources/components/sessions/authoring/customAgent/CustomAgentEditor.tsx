import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Checkbox } from '@happier-dev/plugin-ui/components';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { nextSlimProfilePlacementV1, readSlimProfilePlacementSelectionV1 } from '@/components/profiles/edit/SlimProfilePlacementFields';
import { describeLaunchProfileSaveRefusal, useSaveLaunchProfile } from '@/components/profiles/edit/useSaveLaunchProfile';
import { SessionAuthoringCapabilitiesField } from '@/components/sessions/authoring/controls/SessionAuthoringCapabilitiesField';
import { SessionAuthoringChipTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringChipTrigger';
import { SessionAuthoringControls, useSessionAuthoringChipRenderContext, type SessionAuthoringControlsProps } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { findSessionAuthoringAgentTargetOption } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { usePreferredAuthoringPlacement } from '@/components/sessions/authoring/controls/usePreferredAuthoringPlacement';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu, type DropdownMenuSelection } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { applySetupAuthoringSelection, readSetupAuthoringSelection } from './setupAuthoringSelection';

const ENGINE_FIELDS = ['agentTarget'] as const;
const PERMISSION_FIELDS = ['permissionMode', 'approvalProfileId'] as const;
const INHERITED_ENGINE = 'inherited-engine';
const CHOOSE_MACHINE = 'choose-machine';

export type CustomAgentChoice =
    | Readonly<{ kind: 'custom'; setup: SessionSetupBodyV1 }>
    | Readonly<{ kind: 'preset'; presetId: string; presetName: string }>;

/**
 * A Custom agent: the composer's own chips over one Setup, framed where they are asked for. Nothing is written until
 * Use; "Save as a preset" also keeps it for elsewhere, and then the choice is that preset.
 */
export function CustomAgentEditor(props: Readonly<{
    initialSetup: SessionSetupBodyV1;
    /** Who uses it ("Used by this row only"). */
    subtitle: string;
    /** What an unset engine follows ("Builder's own"). */
    inheritedEngine: Readonly<{ label: string; icon?: React.ReactNode }>;
    /** What an unset place follows; omitted where the host fixes the place (a Subagent runs beside its parent). */
    inheritedPlacementLabel?: string;
    scope: ServerAccountScope | null;
    onUse: (choice: CustomAgentChoice) => void;
    onCancel: () => void;
    testID: string;
}>) {
    const { scope, testID } = props;
    const [setup, setSetup] = React.useState(props.initialSetup);
    const [keep, setKeep] = React.useState(false);
    const [name, setName] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const savePreset = useSaveLaunchProfile({ scope, onRefusal: refusal => setFailure(describeLaunchProfileSaveRefusal(refusal)) });

    const serverId = scope?.serverId ?? null;
    const fixed = typeof setup.placement === 'object' && setup.placement !== null && 'fixed' in setup.placement ? setup.placement.fixed : null;
    const place = usePreferredAuthoringPlacement({ scope, ...(fixed ? { machineId: fixed.machineId } : {}) });
    const facts = useSessionAuthoringControlFacts({ machineId: place.machineId, serverId, directory: place.directory, profilesDemanded: false });
    const values = React.useMemo(() => readSetupAuthoringSelection(setup), [setup]);
    const agent = findSessionAuthoringAgentTargetOption(facts.agentTargets, values.agentTarget);
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const chipRenderContext = useSessionAuthoringChipRenderContext(anchorRef);

    const changeFields = React.useCallback((fields: Partial<WorkflowStepExecutionSelection>) =>
        setSetup(current => applySetupAuthoringSelection(current, fields, Date.now())), []);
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
    const use = async () => {
        if (!keep) return props.onUse({ kind: 'custom', setup });
        setFailure(null);
        setSaving(true);
        try {
            const saved = await savePreset({ ...createEmptyCustomProfile(), ...setup, name: trimmed });
            if (saved) props.onUse({ kind: 'preset', presetId: saved.profile.id, presetName: saved.profile.name });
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
            <SessionAuthoringControls presentation="chips" fields={PERMISSION_FIELDS} values={values} facts={facts}
                engineChipBeside inheritsUnsetValues approvalProfileMode="draft"
                onChangeFields={changeFields} onChangeField={changeField} disabled={saving} testIDPrefix={testID} />
            {agent && serverId !== null ? <SessionAuthoringCapabilitiesField agentId={agent.agentId}
                context={{ serverId, machineId: fixed?.machineId ?? null, machineName: null, directory: '' }} portableOnly={fixed === null}
                value={setup.capabilitySelection}
                onChange={capabilitySelection => setSetup(current => ({ ...current, capabilitySelection }))}
                chipRenderContext={chipRenderContext} testID={`${testID}.tools`} /> : null}
            {props.inheritedPlacementLabel === undefined ? null : <PlacementChip
                placement={setup.placement} inheritedLabel={props.inheritedPlacementLabel} serverId={serverId} disabled={saving}
                onChange={placement => setSetup(current => ({ ...current, placement }))} testID={`${testID}.placement`} />}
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
                <RoundButton testID={`${testID}.cancel`} size="small" display="secondary" title={t('common.cancel')}
                    disabled={saving} onPress={props.onCancel} />
                <RoundButton testID={`${testID}.use`} size="small" loading={saving} disabled={keep && trimmed.length === 0}
                    title={failure ? t('common.retry') : t(keep ? 'crews.saveAndUse' : 'crews.use')}
                    action={use} />
            </View>
        </View>
        {failure ? <Text testID={`${testID}.failure`} variant="meta" style={styles.failure} accessibilityLiveRegion="polite">
            {`${t('crews.saveFailed')}: ${failure}`}
        </Text> : null}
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
    const selected = readSlimProfilePlacementSelectionV1(props.placement);
    const inherited = readSlimProfilePlacementSelectionV1(undefined);
    const fixed = typeof props.placement === 'object' && props.placement !== null && 'fixed' in props.placement ? props.placement.fixed : null;
    const machine = useServerScopedMachine(fixed?.serverId ?? null, fixed?.machineId ?? null);
    const items = [
        { id: inherited, title: props.inheritedLabel },
        { id: 'automatic', title: t('profiles.launchPlacement.automatic') },
        { id: 'managed', title: t('newSession.folder.noFolder') },
        // A row starts without anyone at the composer, so "always ask" is only shown where a Setup already holds it.
        ...(selected === 'ask' ? [{ id: 'ask', title: t('profiles.launchPlacement.ask') }] : []),
        ...(fixed ? [{ id: 'fixed', title: machine ? getMachineDisplayName(machine) ?? fixed.machineId : t('machine.removedMachine') }] : []),
        ...(props.serverId ? [{ id: CHOOSE_MACHINE, title: t('settingsPlugins.targetSelection.chooseMachine') }] : []),
    ].map(item => ({ ...item, testID: `${props.testID}.menu:${item.id}` }));
    const chooseMachine = async (serverId: string, selection?: DropdownMenuSelection) => {
        const { presentSessionServerStartDraftMachineSelection } = await import('@/components/sessions/new/serverStartDraftMachineSelection');
        const target = await presentSessionServerStartDraftMachineSelection(serverId, selection?.anchor).result;
        if (target) props.onChange({ fixed: target });
    };
    return <DropdownMenu testID={`${props.testID}.menu`} open={open} onOpenChange={setOpen} items={items} selectedId={selected}
        variant="slim" matchTriggerWidth={false} popoverAnchorAlign="start" popoverPortalWebTarget="body"
        onSelect={(id, selection) => {
            setOpen(false);
            if (id === CHOOSE_MACHINE) fireAndForget(chooseMachine(props.serverId!, selection), { tag: 'CustomAgentEditor.chooseMachine' });
            else props.onChange(nextSlimProfilePlacementV1(id, props.placement, null));
        }}
        trigger={({ toggle }) => <SessionAuthoringChipTrigger title={t('profiles.launchPlacement.title')}
            label={items.find(item => item.id === selected)?.title ?? props.inheritedLabel}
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
    failure: { color: theme.colors.state.danger.foreground },
}));

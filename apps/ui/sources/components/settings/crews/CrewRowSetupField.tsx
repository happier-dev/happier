import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { roleEngineToSessionSelectionV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { isCrewRowPresetEligibleV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { ContextualStartComposerBody, useContextualStartComposer, type ContextualStartAdmissibleSet, type ContextualStartSource } from '@/components/sessions/authoring/ContextualStartComposer';
import { CustomAgentEditor } from '@/components/sessions/authoring/customAgent/CustomAgentEditor';
import { applySetupAuthoringSelection, EMPTY_SESSION_SETUP, readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { useStartAsRowOption } from '@/components/sessions/new/startAs/useStartAsRowOption';
import { renderValueFieldTrigger } from '@/components/ui/forms/ValueFieldSelect';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { refreshProfileCatalog } from '@/sync/engine/settings/profileCatalogEngine';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { crewRowOwnSetupLabel, crewRowSetupLabel, findCrewRowPreset, readCrewRowSetupEngine } from './crewRowPresentation';
import { crewMarkAgentIds, useCrewMarkIds } from './crewMarks';
import type { CrewRowSetupControl } from './CrewRosterRow';
import { useCrewCollection, useScopedCrewActions } from './useCrewCollection';

const presetName = (preset: Parameters<typeof projectAiLaunchProfileForLegacyUi>[0]) => getProfileDisplayName(projectAiLaunchProfileForLegacyUi(preset));

const OWN = 'own';
const CREW_ROW_ADMISSIBLE: ContextualStartAdmissibleSet = { who: ['own', 'preset', 'crew', 'newAgent'], machine: 'fixed', folder: 'fixed' };
const presetChoiceId = (id: string) => `preset:${id}`;
const crewChoiceId = (id: string) => `crew:${id}`;

/**
 * What a crew row starts with: its Role's own engine, a Session preset, another crew the row leads, or a Custom
 * agent only this row uses. The four choices are exactly the arms `CrewRowV1.setup` stores.
 *
 * `unsavedPresets` are the ones a copied crew brings: they are saved with it, so until then only its draft lists them.
 */
export function CrewRowSetupField({ row, role, scope, lead, hasChildren, onSelect, editing, onEditingChange, onSavePreset, inheritedEngine, startedBySession, unsavedPresets = [], crewId }: React.ComponentProps<CrewRowSetupControl>
    & Readonly<{ unsavedPresets?: readonly LaunchProfileV2[]; /** The Crew this row is in, which it can't lead as well. */ crewId?: string | null }>) {
    const { setup } = row;
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const anchorRef = React.useRef<View | null>(null);
    const close = () => { setOpen(false); setQuery(''); };
    const present = useStartAsRowOption();
    const testID = `crew.row.${row.rowId}.setup`;
    const presentEngine = useRoleEnginePresentation(scope?.serverId);
    const presets = useHomeAiLaunchProfileCatalog(scope);
    // A crew chosen here is led by this row, so only a Session with nobody under it can take one.
    const offersCrews = row.as === 'session' && !lead && !hasChildren;
    const crewActions = useScopedCrewActions(scope?.serverId, offersCrews && open);
    const crews = useCrewCollection(crewActions.api, offersCrews && open && crewActions.ready);
    const roles = useRoleCatalog(scope?.serverId);
    const markId = useCrewMarkIds(roles.entries, presets.profiles);

    const namedEngine = role?.role.engine ?? inheritedEngine;
    const ownEngine = !namedEngine && startedBySession ? { icon: null, label: t('agentInput.agent.sameAsSession') } : presentEngine(namedEngine, 14);
    const ownLabel = crewRowOwnSetupLabel(row, role);
    const eligible = [...presets.profiles, ...unsavedPresets.filter(({ id }) => !presets.profiles.some(profile => profile.id === id))]
        .filter(profile => isCrewRowPresetEligibleV1(profile, row.roleId));

    if (editing) return <CustomAgentEditor testID={`${testID}.custom`} scope={scope}
        requireWorkspaceWriteDenial={role?.role.workspaceWrites === 'deny'}
        initialSetup={setup?.kind === 'custom' ? setup.setup
            : applySetupAuthoringSelection(EMPTY_SESSION_SETUP, roleEngineToSessionSelectionV1(role?.originalRole.engine), Date.now())}
        subtitle={t('crews.usedByRowOnly')} inheritedEngine={{ label: ownLabel, icon: ownEngine.icon }}
        inheritedPlacementLabel={row.as === 'subagent' ? undefined : lead ? t('profiles.launchPlacement.none') : t('crews.sameAsLead')}
        folderHint={lead ? undefined : t('crews.memberFolderHint')}
        onUse={onSelect} onSavePreset={onSavePreset} onClose={() => onEditingChange(false)} />;

    const selectedId = !setup ? OWN : setup.kind === 'preset' ? presetChoiceId(setup.presetId)
        : setup.kind === 'crew' ? crewChoiceId(setup.crewId) : null;
    const selectedPreset = findCrewRowPreset(row, eligible);
    const selectedEngine = readCrewRowSetupEngine(row, role?.role.engine, selectedPreset);
    const presentedEngine = selectedEngine ? presentEngine(selectedEngine, 14) : null;
    const choose = (id: string, setup: CrewRowV1['setup']) => () => {
        close();
        if (id !== selectedId) onSelect(setup);
    };
    const failed = (hint: string, onPress: () => void) => ({ kind: 'failed' as const, hint, retry: { label: t('common.retry'), onPress } });
    const loading = { kind: 'loading' as const, skeletonRows: 2 };
    const source: ContextualStartSource = {
        enabled: true, where: null,
        search: { value: query, onChange: setQuery },
        selectedIds: new Set(selectedId === null ? [] : [selectedId]),
        addAgent: { testID: `${testID}.custom.open`, label: t('crews.customAgent'), open: () => { close(); onEditingChange(true); } },
        sections: [
            { category: 'own', section: { kind: 'static', id: 'crew-row-own', options: [{ id: OWN, testID: `${testID}:${OWN}`, label: ownLabel,
                icon: ownEngine.icon ?? <Icon name="user-circle" size={ICON_SIZE.sm} />, onSelect: choose(OWN, undefined),
                ...(role && ownEngine.label ? { subtitle: t('crews.followsRole', { engine: ownEngine.label }) } : {}) }] } },
            { category: 'preset', section: { kind: 'static', id: 'crew-row-presets', title: t('newSession.startAs.presetsTitle'),
                options: eligible.map(preset => {
                    const id = presetChoiceId(preset.id);
                    const engine = readSetupEngine(preset);
                    const presented = engine ? presentEngine(engine, 14) : null;
                    const name = presetName(preset);
                    return { ...present({ kind: 'preset', id: preset.id, title: name, summary: presented?.label ?? preset.description ?? '',
                        mark: presented?.icon ?? <Icon name={START_AS_ICONS.preset} size={ICON_SIZE.sm} />, details: { sections: [] } }),
                    testID: `${testID}:${id}`, id, onSelect: choose(id, { kind: 'preset', presetId: preset.id, presetName: name }) };
                }),
                ...(presets.hasCompleteData ? {} : { status: scope && (presets.status === 'unavailable' || presets.status === 'partial')
                    ? failed(t('common.unavailable'), () => { void refreshProfileCatalog(scope); }) : loading }) } },
            ...(offersCrews ? [{ category: 'crew' as const, section: { kind: 'static' as const, id: 'crew-row-crews', title: t('crews.title'),
                options: [
                    ...crews.items.filter(crew => crew.startable && crew.crewId !== crewId).map(crew => {
                        const id = crewChoiceId(crew.crewId);
                        return { ...present({ kind: 'crew', id: crew.crewId, title: crew.name, summary: crew.description ?? '',
                            mark: <CrewMark icon={crew.icon} agentIds={crewMarkAgentIds(crew, markId)} size={ICON_SIZE.sm} />, details: { sections: [] } }),
                        testID: `${testID}:${id}`, id, onSelect: choose(id, { kind: 'crew', crewId: crew.crewId, crewName: crew.name }) };
                    }),
                    ...(crews.cursor && !crews.pending && !crews.failure ? [{ id: 'crews:more', testID: `${testID}:crews-more`, label: t('crews.more'),
                        onSelect: () => { void crews.more(); } }] : []),
                ],
                ...(crews.failure ? { status: failed(t('crews.loadFailed'), () => { if (crews.items.length) void crews.more(); else crews.refresh(); }) }
                    : crews.pending ? { status: loading } : {}) } }] : []),
        ],
    };

    return <View ref={anchorRef} testID={testID} collapsable={false}>
        {renderValueFieldTrigger(theme, { testID, label: t('crews.setup'),
            // The stored name stands in until its catalog answers, and stays when the document is gone.
            title: selectedPreset ? presetName(selectedPreset) : crewRowSetupLabel(setup, ownLabel),
            detail: (setup ? presentedEngine?.label : ownEngine.label) || undefined,
            leading: !setup ? ownEngine.icon : setup.kind === 'crew' ? <Icon name="users" size={ICON_SIZE.sm} /> : presentedEngine?.icon,
            open, onPress: () => open ? close() : setOpen(true),
            invalid: setup?.kind === 'preset' && presets.hasCompleteData && !selectedPreset, fieldSpan: 'row' })}
        <AgentInputContentPopover open={open} anchorRef={anchorRef} anchor="field" testID={`${testID}.picker`} onRequestClose={close}
            header={{ title: t('crews.setup'), placement: 'label' }} keyboardShouldPersistTaps="handled"
            content={() => <View style={styles.picker}><CrewRowSetupPicker source={source} /></View>} />
    </View>;
}

/** The shared Who picker with one choice (lab pcAgent): the row's own setup, presets, the Crews it can lead, Add an agent. */
function CrewRowSetupPicker({ source }: Readonly<{ source: ContextualStartSource }>) {
    const model = useContextualStartComposer(source, CREW_ROW_ADMISSIBLE);
    return <ContextualStartComposerBody model={model} choice="single" whoLabel={t('crews.setup')} />;
}

const styles = StyleSheet.create((theme) => ({ picker: { padding: theme.space.s12 } }));

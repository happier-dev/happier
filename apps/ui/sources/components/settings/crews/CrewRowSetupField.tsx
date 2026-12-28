import * as React from 'react';
import { roleEngineToSessionSelectionV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { isCrewRowPresetEligibleV1 } from '@happier-dev/protocol/sessions';

import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { CustomAgentEditor } from '@/components/sessions/authoring/customAgent/CustomAgentEditor';
import { applySetupAuthoringSelection, EMPTY_SESSION_SETUP, readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { ValueFieldSelect, type ValueFieldSelectItem } from '@/components/ui/forms/ValueFieldSelect';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { crewRowOwnSetupLabel, crewRowSetupLabel, findCrewRowPreset, readCrewRowSetupEngine } from './crewRowPresentation';
import type { CrewRowSetupControl } from './CrewRosterRow';
import { useCrewCollection, useScopedCrewActions } from './useCrewCollection';

const presetName = (preset: Parameters<typeof projectAiLaunchProfileForLegacyUi>[0]) => getProfileDisplayName(projectAiLaunchProfileForLegacyUi(preset));

const OWN = 'own';
const CREWS_MORE = 'crews-more';
const CREWS_RETRY = 'crews-retry';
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
    const [open, setOpen] = React.useState(false);
    const testID = `crew.row.${row.rowId}.setup`;
    const presentEngine = useRoleEnginePresentation(scope?.serverId);
    const presets = useHomeAiLaunchProfileCatalog(scope);
    // A crew chosen here is led by this row, so only a Session with nobody under it can take one.
    const offersCrews = row.as === 'session' && !lead && !hasChildren;
    const crewActions = useScopedCrewActions(scope?.serverId, offersCrews && open);
    const crews = useCrewCollection(crewActions.api, offersCrews && open && crewActions.ready);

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
        onChange={onSelect} onSavePreset={onSavePreset} onDone={() => onEditingChange(false)} />;

    const presetsTitle = t('newSession.startAs.presetsTitle');
    const crewsTitle = t('crews.title');
    const stateRow = (id: string, title: string, category: string, disabled = true): ValueFieldSelectItem => ({ id, title, category, disabled });
    const items: ValueFieldSelectItem[] = [
        { id: OWN, title: ownLabel, icon: ownEngine.icon,
            ...(role && ownEngine.label ? { subtitle: t('crews.followsRole', { engine: ownEngine.label }) } : {}) },
        ...eligible.map(preset => {
            const engine = readSetupEngine(preset);
            const presented = engine ? presentEngine(engine, 14) : null;
            return { id: presetChoiceId(preset.id), title: presetName(preset), category: presetsTitle,
                icon: presented?.icon ?? <Icon name="sliders-horizontal" size={14} />,
                ...(presented?.label ? { subtitle: presented.label } : {}) };
        }),
        ...(presets.hasCompleteData ? [] : [stateRow('presets-state',
            t(presets.status === 'unavailable' || presets.status === 'partial' ? 'common.unavailable' : 'common.loading'), presetsTitle)]),
        ...(offersCrews ? [
            ...crews.items.filter(crew => crew.startable && crew.crewId !== crewId).map(crew => ({ id: crewChoiceId(crew.crewId), title: crew.name, category: crewsTitle,
                icon: <Icon name="users" size={14} />, ...(crew.description ? { subtitle: crew.description } : {}) })),
            ...(crews.pending ? [stateRow('crews-state', t('common.loading'), crewsTitle)]
                : crews.failure ? [stateRow(crews.items.length ? CREWS_MORE : CREWS_RETRY, t('common.retry'), crewsTitle, false)]
                    : crews.cursor ? [stateRow(CREWS_MORE, t('crews.more'), crewsTitle, false)] : []),
        ] : []),
    ];
    const selectedId = !setup ? OWN : setup.kind === 'preset' ? presetChoiceId(setup.presetId)
        : setup.kind === 'crew' ? crewChoiceId(setup.crewId) : null;
    const selectedPreset = findCrewRowPreset(row, eligible);
    const selectedEngine = readCrewRowSetupEngine(row, role?.role.engine, selectedPreset);

    return <ValueFieldSelect testID={testID} label={t('crews.setup')} items={items} selectedId={selectedId} fill
        // The stored name stands in until its catalog answers, and stays when the document is gone.
        selectedLabel={selectedPreset ? presetName(selectedPreset)
            : setup ? crewRowSetupLabel(setup, ownLabel) : undefined}
        selectedDetail={setup ? selectedEngine && presentEngine(selectedEngine).label || undefined : ownEngine.label ?? undefined}
        placeholder={t('crews.setup')}
        searchPlaceholder={t(offersCrews ? 'crews.searchPresetsAndCrews' : 'crews.searchPresets')}
        invalid={setup?.kind === 'preset' && presets.hasCompleteData && !selectedPreset}
        onOpenChange={setOpen}
        keepsOpen={id => id === CREWS_MORE || id === CREWS_RETRY}
        footer={<ItemAddRow testID={`${testID}.custom.open`} title={t('crews.customAgentAdd')} subtitle={t('crews.customAgentHint')} subtitleLines={0}
            onPress={() => { setOpen(false); onEditingChange(true); }} />}
        onSelect={id => {
            if (id === CREWS_MORE) return void crews.more();
            if (id === CREWS_RETRY) return crews.refresh();
            if (id === selectedId) return;
            if (id === OWN) return onSelect(undefined);
            const preset = eligible.find(candidate => presetChoiceId(candidate.id) === id);
            if (preset) return onSelect({ kind: 'preset', presetId: preset.id, presetName: presetName(preset) });
            const crew = crews.items.find(candidate => crewChoiceId(candidate.crewId) === id);
            if (crew) onSelect({ kind: 'crew', crewId: crew.crewId, crewName: crew.name });
        }} />;
}

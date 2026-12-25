import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { AuthoredAgentParticipantSelectionV1, AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';
import { roleEngineModelFieldsV1, type RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';

import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { resolveRoleEngineTargetKey, useRoleEngineCatalog, useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { StartAsDetailsBody } from '@/components/sessions/new/startAs/StartAsDetails';
import { startAsChoiceKey, type StartAsRow, type StartAsSource } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { useStartAsPresetSource } from '@/components/sessions/new/startAs/useStartAsPresetSource';
import { useStartAsRoleSource } from '@/components/sessions/new/startAs/useStartAsRoleSource';
import { useStartAsRowOption } from '@/components/sessions/new/startAs/useStartAsRowOption';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { useLastUsedBackendSelection } from '@/hooks/session/useLastUsedBackendSelection';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { readProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readRememberedEngineSelectionForTargetKey } from '@/sync/domains/session/authoring/rememberedEngineSelections';
import { useScopedAccountSettingsValues, useSetting } from '@/sync/store/settingsReadHooks';
import { useAuthoringMemoryField, useMachineListForServer } from '@/sync/domains/state/storage';
import { useHomeAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

const PROFILE_PREFERENCES = ['favoriteProfiles', 'profileEnabledById'] as const;
const NO_FAVORITES: string[] = [];
type Choice = AuthoredAgentParticipantSelectionV1['choice'];
type Placement = AuthoredAgentParticipantSelectionV1['placement'];

export function participantStartAsKey(choice: Choice): string {
    return startAsChoiceKey({ kind: choice.kind, id: choice.kind === 'preset' ? choice.presetId : choice.roleId });
}

/**
 * What a start brings when its setup leaves the Agent or its model open, as `prepareSessionSpawnNewInput` fills it: the
 * Agent used last, with the Account's own default model for it, else the model used last with it.
 */
function useStartedEngine(serverId: string): (engine: RoleEngineV1 | undefined) => RoleEngineV1 | undefined {
    const { entries, ready } = useRoleEngineCatalog(serverId);
    const lastUsed = useLastUsedBackendSelection();
    const defaultModels = useSetting('providerDefaultModelSelectionsByAgentTargetKeyV1');
    const remembers = useSetting('rememberLastEngineSelectionsV1') !== false;
    const selectionsByScope = useAuthoringMemoryField('currentRememberedEngineSelectionsByScopeV1');
    const preferred = React.useMemo(() => ready && entries.length > 0 ? resolveBackendTargetKeyV2(resolvePreferredBackendTarget({
        ...lastUsed, availableBackendTargets: entries.map(entry => entry.backendTarget) })) : undefined, [entries, lastUsed, ready]);
    return React.useCallback(engine => {
        const agentTargetKey = engine?.agentTargetKey ?? preferred;
        if (!agentTargetKey || engine?.modelId) return engine;
        const targetKey = resolveRoleEngineTargetKey(agentTargetKey);
        const model = defaultModels[targetKey]
            ?? readRememberedEngineSelectionForTargetKey({ enabled: remembers, selectionsByScope, serverId, targetKey })?.modelSelection;
        return { ...engine, agentTargetKey, ...roleEngineModelFieldsV1(model?.ref) };
    }, [defaultModels, preferred, remembers, selectionsByScope, serverId]);
}

/** Demand this inventory once for an open participant picker, even when it edits several steps. */
export function useParticipantStartAsSources(accountLifetime: ServerAccountScopeLifetime, machineId: string | null, active = true) {
    const { scope } = accountLifetime;
    const savedProfiles = useHomeAiLaunchProfiles(active ? scope : null);
    const profiles = React.useMemo(() => savedProfiles
        .filter(profile => !('startsAs' in profile && profile.startsAs?.kind === 'crew'))
        .map(projectAiLaunchProfileForLegacyUi), [savedProfiles]);
    const { settings } = useScopedAccountSettingsValues(active ? scope : null, PROFILE_PREFERENCES);
    const enabled = React.useMemo(() => readProfileEnabledById(settings?.profileEnabledById), [settings?.profileEnabledById]);
    const { source: presets } = useStartAsPresetSource({ profiles, favoriteProfileIds: settings?.favoriteProfiles ?? NO_FAVORITES,
        profileEnabledById: enabled, defaultPresetId: DEFAULT_SESSION_PRESET_ID, machineId, serverId: scope.serverId });
    const roles = useStartAsRoleSource(scope.serverId, { runsAs: 'session', accountLifetime, active });
    const presentEngine = useRoleEnginePresentation(scope.serverId, { namesDefault: false });
    const machines = useMachineListForServer(scope.serverId, active);
    const startedEngine = useStartedEngine(scope.serverId);
    // Who a Preset's start brings, and on which computer; null while either name is unknown, so the row keeps its own summary.
    const presetStart = React.useCallback((presetId: string, startMachineId: string): string | null => {
        const saved = savedProfiles.find(profile => profile.id === presetId);
        const engine = startedEngine(saved && isLaunchProfileV2(saved) ? readSetupEngine(saved) : undefined);
        const agent = engine ? presentEngine(engine).label : null;
        const machine = machines?.find(entry => entry.id === startMachineId);
        return agent && machine ? t('workflows.start.participantModel', { agent, machine: getMachineDisplayName(machine) }) : null;
    }, [machines, presentEngine, savedProfiles, startedEngine]);
    return React.useMemo(() => active ? { presets, roles, presetStart } : null, [active, presetStart, presets, roles]);
}

export type ParticipantStartAsSources = NonNullable<ReturnType<typeof useParticipantStartAsSources>>;

/**
 * The saved kinds a host takes, and where a chosen one starts: a place the person already named, or one read when
 * they choose. Without either nothing can be offered yet.
 */
export type ParticipantStartAsInput = Readonly<{
    kinds: readonly Choice['kind'][];
    sources: ParticipantStartAsSources | null;
    placement: Placement | (() => Placement | null) | null;
    /** False while that place can't start one: its rows stay to choose, and none is chosen for the person. */
    canStart?: boolean;
    /** This start asks for an answer: a Role that makes changes waits in Show all. */
    answersOnly?: true;
}>;

/** Project the existing Start as rows into Who, attaching only the placement authored by its host. */
export function useParticipantStartAsSections(input: ParticipantStartAsInput | undefined, query: string,
    selected: readonly AuthoredExecutableParticipantSelectionV1[], onChoose: (selection: AuthoredAgentParticipantSelectionV1) => void,
): readonly Readonly<{ category: Choice['kind']; section: SelectionListSectionDescriptor }>[] {
    const present = useStartAsRowOption();
    const { theme } = useUnistyles();
    return React.useMemo(() => {
        if (!input?.sources || !input.placement) return [];
        const { sources, placement, kinds, answersOnly, canStart } = input;
        const readPlacement = () => typeof placement === 'function' ? placement() : placement;
        const startMachineId = readPlacement()?.executionTarget.machineId;
        const needle = query.trim().toLocaleLowerCase();
        const matches = (row: StartAsRow) => needle.length === 0
            || [row.title, row.summary, row.searchText].filter(Boolean).join(' ').toLocaleLowerCase().includes(needle);
        const section = (category: Choice['kind'], title: string, source: StartAsSource,
            toChoice: (row: StartAsRow) => Choice): SelectionListSectionDescriptor => {
            const id = `participant-${category}s`;
            const chosen = new Map(selected.flatMap(entry => entry.kind === 'agent' && entry.choice.kind === category
                ? [[participantStartAsKey(entry.choice), entry] as const] : []));
            const rows = source.status === 'ready' ? source.rows : [];
            const listed = new Set(rows.map(startAsChoiceKey));
            // A saved choice that is gone stays in sight with its cause, so it can be taken back; Start refuses it.
            const gone = source.status !== 'ready' ? [] : [...chosen].filter(([key]) => !listed.has(key)).map(([, { choice }]): StartAsRow => ({
                kind: choice.kind, id: choice.kind === 'preset' ? choice.presetId : choice.roleId,
                title: choice.kind === 'preset' ? choice.presetName : t('roles.rail.title'), summary: '',
                mark: <Icon name={choice.kind === 'preset' ? 'sliders-horizontal' : 'user-circle'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                unavailable: { reason: t('roles.rail.unavailableRole') }, details: { sections: [] },
            }));
            const options = [...gone, ...rows].filter(matches).map(row => {
                const saved = chosen.get(startAsChoiceKey(row));
                const start = row.kind === 'preset' && startMachineId ? sources.presetStart(row.id, startMachineId) : null;
                return { ...present(start ? { ...row, summary: start } : row), disabled: row.unavailable !== undefined && !saved, pick: row.unavailable === undefined && canStart !== false
                    && (!answersOnly || row.kind !== 'role' || row.handsOff === true),
                    detailContent: () => <StartAsDetailsBody row={row} composerFacts={[]} />,
                    onSelect: () => {
                        const place = readPlacement();
                        if (saved) onChoose(saved);
                        else if (place) onChoose({ kind: 'agent', choice: toChoice(row), placement: place });
                    } };
            });
            return { kind: 'static', id, title, options, ...(source.status === 'failed'
                ? { status: { kind: 'failed' as const, hint: source.message, retry: { label: t('common.retry'), onPress: source.retry } } }
                : source.status === 'loading' ? { status: { kind: 'loading' as const, skeletonRows: 2 } } : {}) };
        };
        return kinds.map(category => ({ category, section: category === 'role'
            ? section(category, t('newSession.startAs.rolesTitle'), sources.roles, row => ({ kind: 'role', roleId: row.id }))
            : section(category, t('newSession.startAs.presetsTitle'), sources.presets,
                row => ({ kind: 'preset', presetId: row.id, presetName: row.title })) }));
    }, [input?.answersOnly, input?.canStart, input?.kinds, input?.placement, input?.sources, onChoose, present, query, selected, theme.colors.text.secondary]);
}

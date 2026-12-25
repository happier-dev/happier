import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { AuthoredAgentParticipantSelectionV1, AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { StartAsDetailsBody } from '@/components/sessions/new/startAs/StartAsDetails';
import { startAsChoiceKey, type StartAsRow, type StartAsSource } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { useStartAsPresetSource } from '@/components/sessions/new/startAs/useStartAsPresetSource';
import { useStartAsRoleSource } from '@/components/sessions/new/startAs/useStartAsRoleSource';
import { useStartAsRowOption } from '@/components/sessions/new/startAs/useStartAsRowOption';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { isProfileCompatibleWithAgent } from '@/sync/domains/profiles/profileCompatibility';
import { readProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';
import { useMachineListForServer } from '@/sync/domains/state/storage';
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

/** Demand this inventory once for an open participant picker, even when it edits several steps. */
export function useParticipantStartAsSources(accountLifetime: ServerAccountScopeLifetime, machineId: string | null, active = true) {
    const { scope } = accountLifetime;
    const savedProfiles = useHomeAiLaunchProfiles(active ? scope : null);
    const profiles = React.useMemo(() => savedProfiles
        .filter(profile => !('startsAs' in profile && profile.startsAs?.kind === 'crew'))
        .map(projectAiLaunchProfileForLegacyUi), [savedProfiles]);
    const { settings } = useScopedAccountSettingsValues(active ? scope : null, PROFILE_PREFERENCES);
    const enabled = React.useMemo(() => readProfileEnabledById(settings?.profileEnabledById), [settings?.profileEnabledById]);
    const { source: presets, profileById } = useStartAsPresetSource({ profiles, favoriteProfileIds: settings?.favoriteProfiles ?? NO_FAVORITES,
        profileEnabledById: enabled, defaultPresetId: DEFAULT_SESSION_PRESET_ID, machineId, serverId: scope.serverId });
    const roles = useStartAsRoleSource(scope.serverId, { runsAs: 'session', accountLifetime, active });
    const presentEngine = useRoleEnginePresentation(scope.serverId, { namesDefault: false });
    const machines = useMachineListForServer(scope.serverId, active);
    // Who a Preset's start brings, and on which computer. One without its own Agent starts Happier's default Agent,
    // as the start itself does; null while either name is unknown, so the row keeps its own summary.
    const presetStart = React.useCallback((presetId: string, startMachineId: string): string | null => {
        const saved = savedProfiles.find(profile => profile.id === presetId);
        const profile = profileById.get(presetId);
        const engine = (saved && isLaunchProfileV2(saved) ? readSetupEngine(saved) : undefined)
            ?? (profile && isProfileCompatibleWithAgent(profile, DEFAULT_AGENT_ID)
                ? { agentTargetKey: resolveBackendTargetKeyV2({ kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID }) } : undefined);
        const agent = engine ? presentEngine(engine).label : null;
        const machine = machines?.find(entry => entry.id === startMachineId);
        return agent && machine ? t('workflows.start.participantModel', { agent, machine: getMachineDisplayName(machine) }) : null;
    }, [machines, presentEngine, profileById, savedProfiles]);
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

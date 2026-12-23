import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { AuthoredAgentParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import { StartAsDetailsBody } from '@/components/sessions/new/startAs/StartAsDetails';
import { startAsChoiceKey, type StartAsRow, type StartAsSource } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { useStartAsPresetSource } from '@/components/sessions/new/startAs/useStartAsPresetSource';
import { useStartAsRoleSource } from '@/components/sessions/new/startAs/useStartAsRoleSource';
import { useStartAsRowOption } from '@/components/sessions/new/startAs/useStartAsRowOption';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { readProfileEnabledById } from '@/sync/domains/profiles/profileEnablement';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';
import { useHomeAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

const PROFILE_PREFERENCES = ['favoriteProfiles', 'profileEnabledById'] as const;
const NO_FAVORITES: string[] = [];
type Choice = AuthoredAgentParticipantSelectionV1['choice'];
type Placement = AuthoredAgentParticipantSelectionV1['placement'];

export function participantStartAsKey(choice: Choice): string {
    return startAsChoiceKey({ kind: choice.kind, id: choice.kind === 'preset' ? choice.presetId : choice.roleId });
}

/** Demand this inventory once for an open participant picker, even when it edits several steps. */
export function useParticipantStartAsSources(accountLifetime: ServerAccountScopeLifetime, machineId: string) {
    const { scope } = accountLifetime;
    const savedProfiles = useHomeAiLaunchProfiles(scope);
    const profiles = React.useMemo(() => savedProfiles
        .filter(profile => !('startsAs' in profile && profile.startsAs?.kind === 'crew'))
        .map(projectAiLaunchProfileForLegacyUi), [savedProfiles]);
    const { settings } = useScopedAccountSettingsValues(scope, PROFILE_PREFERENCES);
    const enabled = React.useMemo(() => readProfileEnabledById(settings?.profileEnabledById), [settings?.profileEnabledById]);
    const presets = useStartAsPresetSource({ profiles, favoriteProfileIds: settings?.favoriteProfiles ?? NO_FAVORITES,
        profileEnabledById: enabled, defaultPresetId: DEFAULT_SESSION_PRESET_ID, machineId, serverId: scope.serverId }).source;
    const roles = useStartAsRoleSource(scope.serverId, { runsAs: 'session', accountLifetime });
    return React.useMemo(() => ({ presets, roles }), [presets, roles]);
}

export type ParticipantStartAsSources = ReturnType<typeof useParticipantStartAsSources>;

export type ParticipantStartAsInput = Readonly<{
    sources: ParticipantStartAsSources | null;
    /** Where a chosen Role or Preset starts; without one nothing can be offered yet. */
    placement: Placement | null;
    admissible: readonly Choice['kind'][];
    selected: readonly AuthoredAgentParticipantSelectionV1[];
    /** Adds the choice, or takes back the one already chosen. */
    onToggle: (selection: AuthoredAgentParticipantSelectionV1) => void;
}>;

export function sameParticipantStartAs(left: AuthoredAgentParticipantSelectionV1, right: AuthoredAgentParticipantSelectionV1): boolean {
    return participantStartAsKey(left.choice) === participantStartAsKey(right.choice);
}

/** Project the existing Start as rows into Who, attaching only the placement authored by its host. */
export function useParticipantStartAsSections(input: ParticipantStartAsInput | undefined, query: string,
): readonly Readonly<{ category: Choice['kind']; section: SelectionListSectionDescriptor }>[] {
    const present = useStartAsRowOption();
    const { theme } = useUnistyles();
    return React.useMemo(() => {
        const { sources, placement, onToggle, admissible, selected } = input ?? NOT_OFFERED;
        if (!sources || !placement) return [];
        const needle = query.trim().toLocaleLowerCase();
        const matches = (row: StartAsRow) => needle.length === 0
            || [row.title, row.summary, row.searchText].filter(Boolean).join(' ').toLocaleLowerCase().includes(needle);
        const section = (category: Choice['kind'], title: string, source: StartAsSource,
            toChoice: (row: StartAsRow) => Choice): SelectionListSectionDescriptor => {
            const id = `participant-${category}s`;
            const chosen = new Map(selected.filter(entry => entry.choice.kind === category)
                .map(entry => [participantStartAsKey(entry.choice), entry] as const));
            const rows = source.status === 'ready' ? source.rows : [];
            const listed = new Set(rows.map(startAsChoiceKey));
            // A saved choice that is gone stays in sight with its cause, so it can be taken back; Start refuses it.
            const gone = source.status !== 'ready' ? [] : [...chosen].filter(([key]) => !listed.has(key)).map(([, { choice }]): StartAsRow => ({
                kind: choice.kind, id: choice.kind === 'preset' ? choice.presetId : choice.roleId,
                title: choice.kind === 'preset' ? choice.presetName : choice.roleId, summary: '',
                mark: <Icon name={choice.kind === 'preset' ? 'sliders-horizontal' : 'user-circle'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                unavailable: { reason: t('roles.rail.unavailableRole') }, details: { sections: [] },
            }));
            const options = [...gone, ...rows].filter(matches).map(row => {
                const saved = chosen.get(startAsChoiceKey(row));
                return { ...present(row), disabled: row.unavailable !== undefined && !saved,
                    detailContent: () => <StartAsDetailsBody row={row} composerFacts={[]} />,
                    onSelect: () => onToggle(saved ?? { kind: 'agent', choice: toChoice(row), placement }) };
            });
            return { kind: 'static', id, title, options, ...(source.status === 'failed'
                ? { status: { kind: 'failed' as const, hint: source.message, retry: { label: t('common.retry'), onPress: source.retry } } }
                : source.status === 'loading' ? { status: { kind: 'loading' as const, skeletonRows: 2 } } : {}) };
        };
        return admissible.map(category => ({ category, section: category === 'role'
            ? section(category, t('newSession.startAs.rolesTitle'), sources.roles, row => ({ kind: 'role', roleId: row.id }))
            : section(category, t('newSession.startAs.presetsTitle'), sources.presets,
                row => ({ kind: 'preset', presetId: row.id, presetName: row.title })) }));
    }, [input, present, query, theme.colors.text.secondary]);
}

const NOT_OFFERED: ParticipantStartAsInput = { sources: null, placement: null, admissible: [], selected: [], onToggle: () => undefined };

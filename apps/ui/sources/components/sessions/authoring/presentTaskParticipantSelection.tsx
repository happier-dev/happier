import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import type { PluginUiSelectActionInputRequestV1, PluginUiSelectActionInputResultV1 } from '@happier-dev/protocol/plugins/ui';

import { resolveAgentExecutionTargetForBackendTarget } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { refreshMachineAgents, useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { resolveMachineAgentPickerPlacement } from '@/components/machines/agents/machineAgentPresentation';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { usePluginUiPeopleDirectory } from '@/components/plugins/surfaces/usePluginUiPeopleDirectory';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { isBackendEntrySelectableForNewSession, isSessionCapableBackendEntry } from '@/components/sessions/new/modules/newSessionAgentSelection';
import { isOwnComputerDefaultCandidate } from '@/components/settings/pickers/resolvePreferredMachineId';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import type { CrewSummary } from '@/components/settings/crews/crewEditorActions';
import { crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { useCrewCollection, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import type { PopoverAnchor } from '@/components/ui/popover';
import { resolveSelectionListModalHeightBehavior, SelectionList, SELECTION_LIST_MODAL_MAX_HEIGHT, type SelectionListOption, type SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import { resolveNewParticipantLaunchMachines, resolveNewParticipantPlace } from '@/sync/domains/discussions/resolveNewParticipantPlace';
import { sortItemsByFavoriteTargetKey } from '@/sync/domains/session/authoring/favoriteBackendTargets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineListForServer } from '@/sync/store/hooks';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';
import { getDeviceType } from '@/utils/platform/responsive';
import { readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities/machineAgentInventory';

type TaskPeople = Pick<Extract<PluginUiSelectActionInputRequestV1, { people: unknown }>, 'people' | 'includeAccountPeople' | 'discussionAccountIds' | 'discussionHasCollectiveGrant'>;
type TaskParticipantResult = Extract<PluginUiSelectActionInputResultV1, { kind: 'taskParticipant' }>;
type TaskParticipantSettlement = TaskParticipantResult | Extract<PluginUiSelectActionInputResultV1, { kind: 'cancelled' }>;

const CREW_FACE_PX = 40;
const FACE_PX = 24;

/** A Crew stands in the list as the ones who come along: each face with its name and what it is there for. */
function CrewLineup({ crew, agentIds, roles }: Readonly<{
    crew: CrewSummary; agentIds: readonly (string | null)[]; roles: ReturnType<typeof useRoleCatalog>;
}>) {
    return <View style={styles.lineup}>{crew.marks.map((mark, index) => {
        const role = roles.entries.find(entry => entry.roleId === mark.roleId);
        const name = crewRowTitle(mark, role, roles.status);
        const roleName = mark.roleId === undefined ? null : findRoleDisplayName(mark.roleId, undefined, role);
        const part = index === 0 ? name === t('crews.lead') ? null : t('crews.lead') : roleName !== name ? roleName : null;
        return <View key={index} style={styles.member}>
            <View style={styles.face}><AgentIcon agentId={agentIds[index] ?? null} size={ICON_SIZE.md} /></View>
            <Text variant="meta" emphasis="semiBold" numberOfLines={1}>{name}</Text>
            {part ? <Text variant="meta" style={styles.part} numberOfLines={1}>{part}</Text> : null}
        </View>;
    })}</View>;
}

function TaskParticipantPickerBody({ accountLifetime, people, includeAccountPeople, discussionAccountIds, discussionHasCollectiveGrant, only, choose, close }: TaskPeople & Readonly<{
    only?: 'agents' | 'anotherPerson' | 'agentsAndOthers';
    accountLifetime: ServerAccountScopeLifetime;
    close(): void;
    choose(choice: TaskParticipantResult['choice']): void;
}>) {
    const { scope } = accountLifetime;
    const { serverId } = scope;
    const [query, setQuery] = React.useState('');
    const current = accountLifetime.isCurrent();
    const directory = usePluginUiPeopleDirectory({ scope, enabled: current && includeAccountPeople === true, query });
    const { api, ready } = useScopedCrewActions(accountLifetime, current && only === undefined);
    const { items, cursor, failure, pending, more, refresh } = useCrewCollection(api, ready);
    const roles = useRoleCatalog(serverId, accountLifetime);
    const presets = useHomeAiLaunchProfileCatalog(scope);
    const markId = useCrewMarkIds(roles.entries, presets.profiles);
    const { entries } = useRoleEngineCatalog(serverId, scope);
    const crewOptions = React.useMemo(() => items.filter(crew => crew.startable).map((crew): SelectionListOption => ({
        id: 'crew:' + crew.crewId,
        testID: 'task-participant-crew:' + crew.crewId,
        label: crew.name,
        labelContent: <Text variant="body" emphasis="semiBold" numberOfLines={1}>{crew.name}</Text>,
        expandedContent: <CrewLineup crew={crew} agentIds={crewMarkAgentIds(crew, markId)} roles={roles} />,
        expandedContentVisibility: 'always',
        expandedContentInset: 'none',
        searchText: crew.description,
        onSelect: () => choose({ kind: 'crew', crewId: crew.crewId, label: crew.name }),
    })), [choose, items, markId, roles]);
    const agentsEnabled = current && only !== 'anotherPerson';
    const machines = useMachineListForServer(serverId, agentsEnabled, true, 'launch');
    const launchMachines = React.useMemo(() => resolveNewParticipantLaunchMachines(scope, machines), [scope, machines]);
    const place = React.useMemo(() => resolveNewParticipantPlace({ scope, launchMachines }), [scope, launchMachines]);
    const machineId = agentsEnabled ? place?.machineId : undefined;
    const machine = launchMachines.find(candidate => candidate.id === machineId);
    const computer = readDisplayedMachineName(machine, launchMachines);
    const ownComputer = machine !== undefined && isOwnComputerDefaultCandidate(machine);
    const favorites = useScopedAccountSetting(scope, 'favoriteBackendTargetKeysV1');
    const inventory = useObservedMachineAgents({ serverId, machineId });
    React.useEffect(() => {
        if (!machineId) return;
        const abort = new AbortController();
        // One request on open. The inventory store supplies held and later published facts.
        void refreshMachineAgents({ serverId, machineId, accountLifetime, signal: abort.signal, skipLatestVersion: true }).catch(() => {});
        return () => abort.abort();
    }, [accountLifetime, machineId, serverId]);
    const agentRows = React.useMemo(() => {
        if (!agentsEnabled) return [];
        const machineAgentsById = Object.fromEntries(inventory.agents.map(agent => [buildMachineAgentInventoryKey(agent), agent]));
        const ordered = sortItemsByFavoriteTargetKey(entries, favorites, entry => entry.backendTargetKey);
        return ordered.flatMap(entry => {
            if (!isSessionCapableBackendEntry(entry)) return [];
            const agentTarget = resolveAgentExecutionTargetForBackendTarget({ backendTarget: entry.backendTarget });
            if (!agentTarget) return [];
            const agent = findMachineAgentForBackendTargetKey(inventory.agents, entry.backendTargetKey);
            if ((agent?.stale || inventory.status === 'loading')
                && resolveMachineAgentPickerPlacement(agent, null, inventory).group === 'notOnMachine') return [];
            // Keep the last-known executable offers while the computer is offline. The start still
            // owns admission. Unanswered inventory alone must not rule out an executable.
            const selectable = isBackendEntrySelectableForNewSession({ entry, machineAgentsById,
                machineAgentsStatus: inventory.status === 'offline' ? undefined : inventory.status });
            const signIn = agent?.signIn.via;
            const account = signIn?.kind === 'connected' ? signIn.profileLabel : signIn?.accountLabel ?? null;
            const subtitle = computer && (account || signIn?.kind === 'native' && ownComputer)
                ? t('session.collaboration.discussion.controls.taskParticipantAgentWhere', { computer, account })
                : !computer && ownComputer && signIn?.kind === 'native' && !account
                    ? t('sessionWork.cameBack.person.agentWhere') : undefined;
            const option: SelectionListOption = {
                id: `agent:${entry.backendTargetKey}`, testID: `task-participant-agent:${entry.backendTargetKey}`, label: entry.title, subtitle,
                disabled: !selectable,
                icon: <AgentCatalogIdentityIcon entry={entry.agentCatalogEntry} machineId={null} serverId={serverId}
                    current={current} size={ICON_SIZE.md} />,
                onSelect: () => choose({ kind: 'agent', agentTarget, label: entry.title }),
            };
            return [option];
        });
    }, [agentsEnabled, choose, computer, current, entries, favorites, inventory.agents, inventory.status, ownComputer, serverId]);
    const agentOptions = React.useMemo(() => query.trim() ? agentRows : agentRows.filter(row => !row.disabled), [agentRows, query]);
    const peopleOptions = React.useMemo(() => {
        const toOption = (id: string, label: string, subtitle?: string): SelectionListOption => ({
            id: 'person:' + id, testID: 'task-participant-person:' + id, label, subtitle,
            icon: <Avatar id={id} size={FACE_PX} />,
            onSelect: () => choose({ kind: 'person', id, label }),
        });
        if (!includeAccountPeople) return people.map(({ id, label }) => toOption(id, label));
        const discussionPeople = discussionAccountIds == null ? null : new Set(discussionAccountIds);
        // Oneself first.
        const options: SelectionListOption[] = directory.people
            .filter(person => (only !== 'anotherPerson' && only !== 'agentsAndOthers') || person.accountId !== scope.accountId)
            .sort((a, b) => Number(b.accountId === scope.accountId) - Number(a.accountId === scope.accountId))
            .map(person => person.accountId === scope.accountId
                ? { ...toOption(person.accountId, t('shareSheet.you'), t('session.collaboration.discussion.controls.taskParticipantSelf')), searchText: person.name }
                : { ...toOption(person.accountId, person.name, discussionAccountIds === null ? undefined
                    : discussionPeople === null || discussionPeople.has(person.accountId)
                        ? t('session.collaboration.discussion.controls.taskParticipantAsk')
                        : discussionHasCollectiveGrant ? t('sessionWork.cameBack.person.getsTask')
                            : t('session.collaboration.discussion.controls.taskParticipantOutsideDiscussion')), searchText: person.handle });
        if (directory.status === 'failed') {
            options.push({ id: 'people:retry', label: t('common.retry'), command: true, onSelect: directory.retry });
        } else if (directory.continuation) {
            options.push({ id: 'people:more', label: directory.continuation.label, command: true,
                disabled: directory.continuation.loading, onSelect: directory.continuation.load });
        } else if (directory.status === 'loading') {
            options.push({ id: 'people:loading', label: t('common.loading'), command: true, disabled: true });
        }
        return options;
    }, [choose, directory, discussionAccountIds, discussionHasCollectiveGrant, includeAccountPeople, only, people, scope.accountId]);
    const crewState: SelectionListOption | undefined = failure ? {
        id: 'crews:retry', label: t('common.retry'), subtitle: t('crews.loadFailed'), onSelect: cursor ? more : refresh,
    } : cursor ? {
        id: 'crews:more', label: t(pending ? 'common.loading' : 'crews.more'), disabled: pending, onSelect: more,
    } : pending && ready ? { id: 'crews:loading', label: t('common.loading'), disabled: true } : undefined;
    const agentSection: SelectionListSectionDescriptor = {
        id: 'task-agents', kind: 'static', title: t('agentInput.chipPicker.agentsTitle'), options: agentOptions,
    };
    const peopleSection: SelectionListSectionDescriptor = {
        id: 'task-people', kind: 'static',
        title: t('session.collaboration.discussion.controls.whoFilterPeople'), options: peopleOptions,
        // The directory has searched already: what it found counts as found.
        filterOptions: includeAccountPeople ? () => peopleOptions : undefined,
    };
    const sections: readonly SelectionListSectionDescriptor[] = only === 'agents' ? [agentSection] : only === 'anotherPerson' ? [peopleSection]
        : only === 'agentsAndOthers' ? [agentSection, peopleSection] : [
        { id: 'task-crews', kind: 'static', title: t('crews.title'),
            options: crewState ? [...crewOptions, crewState] : crewOptions },
        agentSection,
        peopleSection,
        { id: 'task-none', kind: 'static', options: [
            { id: 'who:none', testID: 'task-participant-none', command: true, label: t('session.collaboration.discussion.controls.taskParticipantNone'),
                onSelect: () => choose(null) },
        ] },
    ];
    return <SelectionList
        rootStep={{ id: 'task-participant', inputPlaceholder: t('session.collaboration.discussion.controls.taskParticipantSearch'), sections }}
        // A phone's sheet has its search as the quiet field under its title; at a button it is the list's first line.
        inputPlacement={getDeviceType() === 'phone' ? 'searchField' : undefined}
        inputValue={query}
        onChangeInputValue={setQuery}
        onSelect={() => {}}
        onRequestClose={close}
        maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
        heightBehavior={resolveSelectionListModalHeightBehavior()}
    />;
}

const styles = StyleSheet.create(theme => ({
    lineup: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.s8, paddingHorizontal: theme.space.s8, paddingBottom: theme.space.s8 },
    member: { width: '25%', alignItems: 'center', gap: theme.space.s2, paddingHorizontal: theme.space.s2 },
    face: { width: CREW_FACE_PX, height: CREW_FACE_PX, borderRadius: CREW_FACE_PX / 2, alignItems: 'center', justifyContent: 'center',
        borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    part: { color: theme.colors.text.secondary },
}));

/** Opens only the shared Who list. Task creation and start remain with their Action owners. */
export function presentTaskParticipantSelection(accountLifetime: ServerAccountScopeLifetime,
    { people, includeAccountPeople, discussionAccountIds, discussionHasCollectiveGrant, only, anotherPersonOnly }: TaskPeople & Readonly<{
        /** Where nothing records a person or a Crew yet, or no Crew and nobody. */
        only?: 'agents' | 'agentsAndOthers';
        anotherPersonOnly?: boolean;
    }>, anchor?: PopoverAnchor) {
    const mode = anotherPersonOnly ? 'anotherPerson' : only;
    const deferred = createDeferredOnce<TaskParticipantSettlement>();
    let modalId = '';
    let closed = false;
    const settle = (result: TaskParticipantSettlement) => {
        if (closed) return;
        closed = true;
        deferred.resolve(result);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle({ kind: 'cancelled' });
    modalId = Modal.show({
        component: TaskParticipantPickerBody,
        props: { accountLifetime, people, includeAccountPeople, discussionAccountIds, discussionHasCollectiveGrant, only: mode, choose: choice => settle({ kind: 'taskParticipant', choice }), close },
        chrome: {
            ...createAnchoredPickerChrome({ anchor, testID: 'task-participant-picker', title: t('session.collaboration.discussion.controls.taskParticipantTitle') }),
            // At its button the search leads; the sheet on a phone says what is being chosen.
            ...(anchor && getDeviceType() !== 'phone' ? { header: 'none' as const, dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow, size: 'md' as const } } : {}),
        },
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}

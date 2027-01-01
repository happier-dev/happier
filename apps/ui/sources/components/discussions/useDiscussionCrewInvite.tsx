import * as React from 'react';
import { useRouter } from 'expo-router';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { rankOptionsByQuery } from '@/components/ui/selectionList/SelectionListRenderPlan';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { DiscussionCrewInvite } from './DiscussionCrewInvite';
import { readCrewDraftLaunch, type DiscussionCrewInviteInput, type QueuedDiscussionAgent } from './draftDiscussionAgents';
import { useDiscussionCrewPicker, type DiscussionCrewPickerMember } from './useDiscussionCrewPicker';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';

/** The square of agent marks on a Crew's card. */
const CREW_CARD_MARK_PX = 26;

/**
 * Crews in a Discussion's Invite. A Crew is never a participant itself: choosing one shows its members in place of the
 * list (`panel`), and each ticked one is invited on its own. A draft's Crew can be opened again to change who comes.
 */
export function useDiscussionCrewInvite(input: Readonly<{
    scope: ServerAccountScope;
    enabled: boolean;
    query: string;
    /** Members still waiting for their invitation: the draft's own choice, or an existing Discussion's queue. */
    queuedAgents: readonly QueuedDiscussionAgent[];
    /** Who is in the Discussion already; absent while it is only being made. */
    existing?: Readonly<{ roster: DiscussionParticipantRoster | null }>;
    /** The default responder this Discussion has now (null: none); absent where this person can't set one. A draft has none. */
    defaultResponder?: string | null;
    onInvite: (input: DiscussionCrewInviteInput, members: readonly DiscussionCrewPickerMember[]) => void;
    /** The Crew whose members stand in place of the list, for the window's header; null while the list shows. */
    onStep?: (crewName: string | null) => void;
}>) {
    const { scope, enabled, existing, queuedAgents, onInvite, onStep, query } = input;
    const router = useRouter();
    const [crewId, setCrewId] = React.useState<string | null>(null);
    const { crews, members, groupStartPreviews, pending, errorCode, retry, more } = useDiscussionCrewPicker({ scope, open: enabled, crewId,
        ...(existing ? { roster: existing.roster, draftAgents: queuedAgents } : {}) });
    const roles = useRoleCatalog(scope.serverId, undefined, enabled);
    const presets = useHomeAiLaunchProfileCatalog(enabled ? scope : null);
    const markId = useCrewMarkIds(roles.entries, presets.profiles);
    const roleById = React.useMemo(() => new Map(roles.entries.map(role => [role.roleId, role])), [roles.entries]);
    const drafted = React.useMemo(() => {
        const byCrew = new Map<string, { crewRowIds: string[]; startNow: boolean; answersByDefault: boolean;
            answerPolicies: Partial<Record<string, QueuedDiscussionAgent['answerPolicy']>> }>();
        if (existing) return byCrew;
        for (const agent of queuedAgents) {
            const launch = readCrewDraftLaunch(agent);
            if (!launch) continue;
            const entry = byCrew.get(launch.crewId) ?? { crewRowIds: [], startNow: agent.startNow === true, answersByDefault: false, answerPolicies: {} };
            entry.crewRowIds.push(launch.crewRowId);
            if (agent.defaultResponder) entry.answersByDefault = true;
            if (agent.answerPolicy) entry.answerPolicies[launch.crewRowId] = agent.answerPolicy;
            byCrew.set(launch.crewId, entry);
        }
        return byCrew;
    }, [existing, queuedAgents]);
    const section = React.useMemo((): SelectionListSectionDescriptor | null => {
        if (crews.length === 0 && !errorCode) return null;
        const options = crews.map((crew): SelectionListOption => ({
            id: `crew:${crew.crewId}`, testID: `discussion-invite.crew:${crew.crewId}`, label: crew.name,
            // How it takes part; once some are chosen for a new Discussion, how many.
            subtitle: drafted.has(crew.crewId) ? t('session.collaboration.discussion.controls.crewAgents', { count: drafted.get(crew.crewId)?.crewRowIds.length ?? 0 })
                : t('session.collaboration.discussion.controls.crewComesAsleep'),
            // A phone's card is narrower: the sentence stays whole there.
            subtitleLines: 3,
            searchText: crew.marks.map(mark => crewRowTitle(mark, mark.roleId ? roleById.get(mark.roleId) : undefined, roles.status)).join(' '),
            icon: <CrewMark icon={crew.icon} agentIds={crewMarkAgentIds(crew, markId)} size={CREW_CARD_MARK_PX} presentation="cluster" />,
            onSelect: () => setCrewId(crew.crewId),
        }));
        return { kind: 'static', id: 'participant-crews', title: t('crews.title'), options: [...rankOptionsByQuery(options, query),
            ...(more ? [{ id: 'crews:more', label: t('crews.more'), onSelect: () => { void more(); } }] : [])],
            ...(errorCode && crews.length === 0
                ? { status: { kind: 'failed' as const, hint: t('crews.loadFailed'), retry: { label: t('common.retry'), onPress: retry } } } : {}) };
    }, [crews, drafted, errorCode, markId, more, query, retry, roleById, roles.status]);
    const selectedIds = React.useMemo(() => [...drafted.keys()].map(id => `crew:${id}`), [drafted]);
    const crew = crewId === null ? undefined : crews.find(entry => entry.crewId === crewId);
    const crewName = crew?.name ?? null;
    React.useEffect(() => { onStep?.(crewName); return () => onStep?.(null); }, [crewName, onStep]);
    const chosen = crew && drafted.get(crew.crewId);
    const canSetDefault = !existing || input.defaultResponder !== undefined;
    const panel = crew ? <DiscussionCrewInvite key={crew.crewId} crew={crew} members={members} pending={pending} failed={errorCode !== null}
        onRetry={retry} chosen={existing ? null : chosen?.crewRowIds ?? []} startNow={chosen?.startNow}
        answerPolicies={chosen?.answerPolicies} groupStartPreviews={groupStartPreviews}
        {...(canSetDefault ? { defaultResponder: chosen ? chosen.answersByDefault : !input.defaultResponder && !queuedAgents.some(agent => agent.defaultResponder) } : {})}
        onChooseComputer={() => router.push('/settings/machines')}
        onInvite={invited => { onInvite(invited, members); setCrewId(null); }} onBack={() => setCrewId(null)} /> : null;
    return { section, selectedIds, panel, crewName };
}

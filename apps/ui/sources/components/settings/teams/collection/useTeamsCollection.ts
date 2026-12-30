import * as React from 'react';

import { useHomeGovernanceEligibilitySnapshots } from '@/hooks/home/useHomeGovernanceEligibilitySnapshots';
import { useTeamsDirectory, type TeamsDirectoryBinding } from '@/hooks/teams/useTeamsDirectory';
import { useTeamBinding } from '@/hooks/teams/useTeamBinding';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { teamAddressKey, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import { resolveTeamsCollectionRows } from './teamsCollection';

import type { TeamsDirectoryRow } from '../teamsDirectoryViewState';
import { resolveTeamsCreateGuidance, type TeamsCreateAnswer, type TeamsCreateGuidance } from './teamsCreateGuidance';

function matchesDirectorySearch(row: TeamsDirectoryRow, normalizedQuery: string): boolean {
    if (normalizedQuery.length === 0) return true;
    return row.team.name.toLocaleLowerCase().includes(normalizedQuery)
        || row.homeName.toLocaleLowerCase().includes(normalizedQuery);
}

export type TeamsCollection = Readonly<{
    active: TeamsDirectoryBinding;
    activeRows: readonly TeamsDirectoryRow[];
    multiHome: boolean;
    archived: TeamsDirectoryBinding;
    visibleActiveRows: readonly TeamsDirectoryRow[];
    visibleArchivedRows: readonly TeamsDirectoryRow[];
    showArchived: boolean;
    /** Archive browsing is available without first reading the archive. */
    offerArchived: boolean;
    toggleArchived: () => void;
    /** Still being read, as opposed to read and refused. */
    archivedPending: boolean;
    /** A Home in view offers Team creation to this viewer. */
    showCreateTeam: boolean;
    /** …and has said so in a current answer, so a create would be admitted. */
    canCreateTeam: boolean;
    /**
     * When no Home in view offers this viewer Team creation, why and who can, from the Homes' current
     * answers; and, for an administrator of managed creation, the Home whose policy could open it up.
     */
    createGuidance: TeamsCreateGuidance;
    createEligibilityFailure: ScopedSnapshotError | null;
    refreshCreateEligibility: () => void;
    normalizedQuery: string;
    /** The search message for the displayed lists and their coverage. */
    searchEmptyKey: 'teams.directory.noLoadedMatches' | 'teams.directory.noMatches' | null;
    /** Last-known count of an answered, fully paged collection, retained while refreshing. */
    activeCount: number | null;
    /**
     * Whether a search field belongs over the list: it no longer fits at a glance (or more pages
     * exist), or a search is already in progress. Never over an empty or short list.
     */
    searchable: boolean;
}>;

/** A list longer than this no longer fits at a glance, so the rail and the page offer a search. */
const TEAMS_SEARCH_THRESHOLD = 8;

/**
 * The Teams collection: one calm list across the exact Home set, not a per-Home dashboard. The rail
 * beside a Team and the Teams page where no rail shows both read it, so they list, search, group
 * archived Teams and offer creation identically.
 *
 * A Home that answered keeps its rows through every refresh and failure, and a Home that could not
 * answer is named with its own reason instead of quietly shrinking the list — so "no Teams" is only
 * ever shown when every admitted Home actually said so.
 */
export function useTeamsCollection(options: Readonly<{
    query: string;
    selectedAddress?: TeamAddress | null;
}>): TeamsCollection {
    const [showArchived, setShowArchived] = React.useState(false);

    const active = useTeamsDirectory({ archived: 'active' });
    const createEligibility = useHomeGovernanceEligibilitySnapshots(active.scopes);
    const archived = useTeamsDirectory({ archived: 'archived', enabled: showArchived });
    const selected = useTeamBinding(options.selectedAddress?.serverId ?? '', options.selectedAddress?.teamId ?? '');
    // The routed Team joins the list only once the directory has answered: alone, before that, it would read as
    // the whole set, and the rest would be inserted around it when the list arrives.
    const directoryUnknown = active.kind === 'loading' && active.rows.length === 0;
    const selectedRow = !directoryUnknown && selected.kind === 'bound' && selected.state.kind === 'ready'
        ? { address: selected.address, team: selected.state.team, homeName: selected.homeName }
        : null;
    const selectedTeam = selectedRow?.team;
    const selectedHomeName = selectedRow?.homeName;
    const selectedAddress = selectedRow?.address;
    const { rows: activeRows, supplemented } = React.useMemo(
        () => resolveTeamsCollectionRows(active.rows, selectedTeam && selectedHomeName && selectedAddress
            ? { team: selectedTeam, homeName: selectedHomeName, address: selectedAddress }
            : null),
        [active.rows, selectedTeam, selectedHomeName, selectedAddress],
    );

    const toggleArchived = React.useCallback(() => {
        setShowArchived((current) => !current);
    }, []);

    // A Team archived from this device is already in the active sequence's own
    // answer, and the archived sequence returns it again once it has been read.
    // Both are kept — the local one so the section is never empty on arrival —
    // but one Team is one row, in the order it was first known here.
    const archivedRows = React.useMemo(() => {
        const seen = new Set<string>();
        const merged: TeamsDirectoryRow[] = [];
        const selectedArchived = selectedRow?.team.archivedAt != null ? [selectedRow] : [];
        for (const row of [...active.archivedRows, ...archived.archivedRows, ...selectedArchived]) {
            const key = teamAddressKey(row.address);
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(row);
        }
        return merged;
    }, [active.archivedRows, archived.archivedRows, selectedTeam, selectedHomeName, selectedAddress]);

    const normalizedQuery = options.query.trim().toLocaleLowerCase();
    const selectedArchivedKey = selectedTeam?.archivedAt != null && selectedAddress ? teamAddressKey(selectedAddress) : null;
    const visibleActiveRows = React.useMemo(
        () => activeRows.filter((row) => matchesDirectorySearch(row, normalizedQuery)),
        [activeRows, normalizedQuery],
    );
    const visibleArchivedRows = React.useMemo(
        () => archivedRows.filter((row) => (showArchived || teamAddressKey(row.address) === selectedArchivedKey)
            && matchesDirectorySearch(row, normalizedQuery)),
        [archivedRows, normalizedQuery, selectedArchivedKey, showArchived],
    );

    // Every Home that has not contributed is simply not finished. A failure
    // must not keep a spinner on screen, so this is derived from the reasons
    // rather than from the absence of rows.
    const archivedPending = archived.unavailableHomes.length > 0
        && archived.unavailableHomes.every((home) => home.reason === 'loading');

    const showCreateTeam = active.scopes.some((scope) => {
        const snapshot = createEligibility.snapshotsByServerId.get(scope.serverId);
        return snapshot?.data?.teamsEnabled === true && snapshot.data.createTeam;
    });
    // The archive is offered once the directory has answered: not over a list still being read (the
    // routed Team alone is not the set), and not under a directory that could not be read at all.
    const archiveEmpty = archived.answered && !archived.hasMore
        && archived.unavailableHomes.length === 0 && archivedRows.length === 0;
    const offerArchived = active.scopes.length > 0 && active.answered && !archiveEmpty;

    // Only a current answer from a Home that offers Teams can explain creation.
    const createGuidance = React.useMemo(() => resolveTeamsCreateGuidance({
        homesInView: active.scopes.length,
        answers: active.scopes.flatMap((scope): TeamsCreateAnswer[] => {
            const snapshot = createEligibility.snapshotsByServerId.get(scope.serverId);
            if (snapshot?.status !== 'ready' || snapshot.stale || snapshot.data?.teamsEnabled !== true) return [];
            return [{
                serverId: scope.serverId,
                homeName: resolveHomeDisplayLabel(getServerProfileById(scope.serverId), scope.serverId),
                eligibility: snapshot.data,
            }];
        }),
    }), [active.scopes, createEligibility.snapshotsByServerId]);

    const canCreateTeam = active.scopes.some((scope) => {
        const snapshot = createEligibility.snapshotsByServerId.get(scope.serverId);
        return snapshot?.status === 'ready'
            && !snapshot.stale
            && snapshot.data?.teamsEnabled === true
            && snapshot.data.createTeam;
    });
    const eligibilityErrors = !canCreateTeam && !createGuidance.refusal
        ? active.scopes.flatMap((scope) => {
            const snapshot = createEligibility.snapshotsByServerId.get(scope.serverId);
            return snapshot?.status === 'error' && snapshot.error ? [snapshot.error] : [];
        })
        : [];
    const createEligibilityFailure = eligibilityErrors.find((failure) => failure.retryable) ?? eligibilityErrors[0] ?? null;

    const searchIncomplete = supplemented || active.kind === 'loading' || active.hasMore || active.partial
        || (showArchived && (!archived.answered || archived.hasMore || archived.partial));
    const searchEmptyKey = normalizedQuery.length > 0 && visibleActiveRows.length === 0 && visibleArchivedRows.length === 0
        ? (searchIncomplete ? 'teams.directory.noLoadedMatches' : 'teams.directory.noMatches')
        : null;

    return {
        active,
        activeRows,
        multiHome: active.multiHome || new Set(activeRows.map((row) => row.address.serverId)).size > 1,
        archived,
        visibleActiveRows,
        visibleArchivedRows,
        showArchived,
        offerArchived,
        toggleArchived,
        archivedPending,
        showCreateTeam,
        canCreateTeam,
        createGuidance,
        createEligibilityFailure,
        refreshCreateEligibility: createEligibility.refresh,
        normalizedQuery,
        activeCount: supplemented || active.kind === 'loading' || active.hasMore || active.unavailableHomes.length > 0
            ? null : activeRows.length,
        searchEmptyKey,
        searchable: activeRows.length > TEAMS_SEARCH_THRESHOLD || active.hasMore || normalizedQuery.length > 0,
    };
}

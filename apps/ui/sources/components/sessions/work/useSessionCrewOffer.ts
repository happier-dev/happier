import * as React from 'react';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { prepareCrewUpdateV1 } from '@happier-dev/protocol/sessions';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { createCrewEditorActions } from '@/components/settings/crews/crewEditorActions';
import { crewRoute, crewSettingsHref } from '@/components/settings/crews/crewCollectionRoutes';
import { readCrewOwnership } from '@/components/settings/crews/crewOwnerGroups';
import { useCrewDetail } from '@/components/settings/crews/useCrewCollection';
import { useOpenCrewDraft } from '@/components/settings/crews/useOpenCrewDraft';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useTeamsDirectoryRow } from '@/hooks/teams/useTeamsDirectoryRow';
import { Modal } from '@/modal';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { projectSessionCrewDraft } from './projectSessionCrewDraft';
import { SessionCrewUpdateSheet } from './SessionCrewUpdateSheet';

/** What this session's list can become: the line at the end of the tree and the panel's ⋯ both draw this one answer. */
export type SessionCrewOffer = Readonly<{
    kind: 'save' | 'update' | 'copy' | 'updated';
    title: string;
    subtitle: string;
    action: string;
    /** The Crew an Update changes. */
    crewName?: string;
    /** Update waits for the Crew it would change. */
    ready: boolean;
    run: () => void;
    /** Open this session's rows as a new Crew draft. */
    saveAsNew: () => void;
}>;

type Updated = Readonly<{ crewId: string; name: string; roster: string; acknowledged: boolean }>;

/**
 * PLAN "Update crew from this session" (lab saveCrew, updateCrew):
 *
 * - a list edited here that came from a Crew: Update crew when you can edit that Crew, or Save a copy when it is a
 *   Team's or someone else's, or gone;
 * - a list that came from no Crew: Save these as a crew.
 *
 * The count needs no read (the session's edit record). Whether you can edit the Crew comes from the same `crews.get`
 * reply the summary uses, read only while the panel is presented.
 */
export function useSessionCrewOffer(input: Readonly<{
    sessionId: string;
    serverId: string | null;
    /** The title this Session was given, or null: its first message never names a Crew. */
    title: string | null;
    session: ExistingSessionAuthoringSnapshotSession | null;
    roles: SessionRolesV1 | null;
    presented: boolean;
}>): SessionCrewOffer | null {
    const { sessionId, title, session, roles } = input;
    const resolution = useServerCredentialAccountScopeResolution(input.serverId);
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const roster = roles?.crew;
    const source = roster?.source.kind === 'session_edit' ? roster.source.crew : roster?.source.kind === 'crew' ? roster.source : undefined;
    const changes = roster?.source.kind === 'session_edit' && source ? roster.editedRowIds?.length ?? 0 : 0;
    const { execute, ready } = useMountedActionExecution(scope);
    const api = React.useMemo(() => createCrewEditorActions(execute), [execute]);
    const { result } = useCrewDetail(api, changes > 0 ? source?.crewId ?? null : null, ready && input.presented);
    const opened = result?.ok ? result.value : null;
    const team = useTeamsDirectoryRow(scope, opened ? readCrewOwnership(opened).teamId ?? '' : '');
    const openDraft = useOpenCrewDraft();
    const router = useRouter();
    const [updated, setUpdated] = React.useState<Updated | null>(null);

    const saveAsNew = useEventCallback(() => {
        if (!scope) return;
        openDraft(opened && roster ? prepareCrewUpdateV1({ roster, crew: opened.crew, revision: opened.revision }).crew
            : projectSessionCrewDraft({ title, roles, session }), scope);
    });
    const review = useEventCallback(() => {
        if (!scope || !roster || !source) return;
        Modal.show({ component: SessionCrewUpdateSheet, props: {
            sessionId, scope, roster, source, onCopy: crew => openDraft(crew, scope),
            onUpdated: (name: string, acknowledged: boolean) =>
                setUpdated({ crewId: source.crewId, name, roster: JSON.stringify(roster), acknowledged }),
        } });
    });
    const openCrew = useEventCallback(() => {
        if (updated && scope) router.push(crewSettingsHref(crewRoute(updated.crewId), scope.serverId));
    });

    // The saved result stays until the list is edited again, also while its saved edits are still listed here.
    const showUpdated = updated !== null && (changes === 0 || JSON.stringify(roster) === updated.roster);
    const missing = result?.ok === false && (result.errorCode === 'crew_not_found' || result.errorCode === 'artifact_not_found'
        || result.errorCode === 'artifact_access_forbidden');
    const readOnly = opened !== null && !hasResourceAccessLevelV1(opened.access, 'edit');
    const crewName = opened?.crew.name ?? source?.crewName;
    const hasScope = scope !== null;
    const hasRows = roster !== undefined && roster.rows.length > 0;
    const isCrew = source !== undefined;
    const teamName = team?.name;
    return React.useMemo((): SessionCrewOffer | null => {
        if (!hasScope) return null;
        if (showUpdated && updated) return { kind: 'updated', title: t('crews.updated', { name: updated.name }),
            subtitle: t(updated.acknowledged ? 'crews.updatedHint' : 'crews.updatedStillListed'),
            action: t('crews.openCrew'), ready: true, run: openCrew, saveAsNew };
        if (!isCrew) return hasRows ? { kind: 'save', title: t('crews.saveFromSession'), subtitle: t('crews.saveFromSessionHint'),
            action: t('common.save'), ready: true, run: saveAsNew, saveAsNew } : null;
        if (changes === 0 || !crewName) return null;
        const changed = t('crews.changesSinceStart', { count: changes });
        if (missing || readOnly) return { kind: 'copy', title: changed, action: t('crews.saveCopy'), ready: true, run: saveAsNew, saveAsNew,
            subtitle: missing ? t('crews.copyWhenGone', { name: crewName })
                : teamName ? t('crews.copyTeamCrew', { name: crewName, team: teamName }) : t('crews.copySharedCrew', { name: crewName }) };
        return { kind: 'update', title: changed, subtitle: t('crews.changesHint'), action: t('crews.updateCrew'), crewName,
            ready: opened !== null, run: review, saveAsNew };
    }, [changes, crewName, hasRows, hasScope, isCrew, missing, openCrew, opened, readOnly, review, saveAsNew, showUpdated, teamName, updated]);
}

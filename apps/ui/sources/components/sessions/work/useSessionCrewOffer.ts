import * as React from 'react';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { projectPortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { prepareCrewUpdateV1 } from '@happier-dev/protocol/sessions';
import type { SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { createCrewEditorActions, isCrewGone } from '@/components/settings/crews/crewEditorActions';
import { readCrewOwnership } from '@/components/settings/crews/crewOwnerGroups';
import { preparePortableCrewDraft } from '@/components/settings/crews/preparePortableCrewDraft';
import { readCrewPublicationSources } from '@/components/store/publish/readCrewPublicationSources';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useCrewDetail } from '@/components/settings/crews/useCrewCollection';
import { useOpenCrewDraft, useOpenUpdatedCrew } from '@/components/settings/crews/useOpenCrewDraft';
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
 * - a list that came from no Crew: Save these as a crew, or the Session itself when it lists nobody.
 *
 * The count needs no read (the session's edit record). Whether you can edit the Crew comes from the same `crews.get`
 * reply the summary uses, read while the panel is presented and again when that Crew changes elsewhere.
 */
export function useSessionCrewOffer(input: Readonly<{
    sessionId: string;
    serverId: string | null;
    /** The title this Session was given, or null: its first message never names a Crew. */
    title: string | null;
    /** What the App calls this Session: the Crew page names it as the source, and nothing keeps it. */
    name: string;
    /** This Session is the person's own, so it can be saved as a Crew. */
    own: boolean;
    session: ExistingSessionAuthoringSnapshotSession | null;
    roles: SessionRolesV1 | null;
    presented: boolean;
}>): SessionCrewOffer | null {
    const { sessionId, title, name, own, session, roles } = input;
    const resolution = useServerCredentialAccountScopeResolution(input.serverId);
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const roster = roles?.crew;
    const source = roster?.source.kind === 'session_edit' ? roster.source.crew : roster?.source.kind === 'crew' ? roster.source : undefined;
    const changes = roster?.source.kind === 'session_edit' && source ? roster.editedRowIds?.length ?? 0 : 0;
    const { binding, execute, ready, getSignal } = useMountedActionExecution(scope);
    const api = React.useMemo(() => createCrewEditorActions(execute), [execute]);
    const crewId = changes > 0 ? source?.crewId ?? null : null;
    const { result } = useCrewDetail(api, crewId, ready && input.presented, binding);
    const opened = result?.ok ? result.value : null;
    const team = useTeamsDirectoryRow(scope, opened ? readCrewOwnership(opened).teamId ?? '' : '');
    const openDraft = useOpenCrewDraft();
    const openUpdated = useOpenUpdatedCrew();
    const [updated, setUpdated] = React.useState<Updated | null>(null);

    const saveAsNew = useEventCallback(async () => {
        if (!scope) return;
        const fromSession = { sessionId, name };
        const crew = opened && roster ? prepareCrewUpdateV1({ roster, crew: opened.crew, revision: opened.revision }).crew
            : projectSessionCrewDraft({ title, roles, session });
        if (source) {
            openDraft(crew, scope, fromSession);
            return;
        }

        const signal = getSignal();
        try {
            const { copy, removed, omittedRoleRows } = await projectPortableCrewV1(crew, readCrewPublicationSources(scope, signal));
            if (signal.aborted) return;
            const draft = await preparePortableCrewDraft(copy, scope);
            if (!signal.aborted) openDraft(draft, scope, fromSession, { removed, omittedRoleRows });
        } catch (error) {
            if (!signal.aborted) {
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('crews.loadFailed')));
            }
        }
    });
    const review = useEventCallback(() => {
        if (!scope || !roster || !source || !opened) return;
        Modal.show({ component: SessionCrewUpdateSheet, props: {
            sessionId, scope, roster, source, opened, onCopy: crew => openDraft(crew, scope, { sessionId, name }),
            onUpdated: (name: string, acknowledged: boolean) =>
                setUpdated({ crewId: source.crewId, name, roster: JSON.stringify(roster), acknowledged }),
        } });
    });
    const openCrew = useEventCallback(() => {
        if (updated && scope) openUpdated(updated.crewId, scope, { sessionId, name });
    });

    // The saved result stays until the list is edited again, also while its saved edits are still listed here.
    const showUpdated = updated !== null && (changes === 0 || JSON.stringify(roster) === updated.roster);
    const missing = result?.ok === false && isCrewGone(result);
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
        if (!isCrew) return hasRows || own ? { kind: 'save', title: t(hasRows ? 'crews.saveFromSession' : 'crews.saveSession'),
            subtitle: t(hasRows ? 'crews.saveFromSessionHint' : 'crews.saveSessionHint'),
            action: t('common.save'), ready: true, run: saveAsNew, saveAsNew } : null;
        if (changes === 0 || !crewName) return null;
        const changed = t('crews.changesSinceStart', { count: changes });
        if (missing || readOnly) return { kind: 'copy', title: changed, action: t('crews.saveCopy'), ready: true, run: saveAsNew, saveAsNew,
            subtitle: missing ? t('crews.copyWhenGone', { name: crewName })
                : teamName ? t('crews.copyTeamCrew', { name: crewName, team: teamName }) : t('crews.copySharedCrew', { name: crewName }) };
        return { kind: 'update', title: changed, subtitle: t('crews.changesHint'), action: t('crews.updateCrew'), crewName,
            ready: opened !== null, run: review, saveAsNew };
    }, [changes, crewName, hasRows, hasScope, isCrew, missing, openCrew, opened, own, readOnly, review, saveAsNew, showUpdated, teamName, updated]);
}

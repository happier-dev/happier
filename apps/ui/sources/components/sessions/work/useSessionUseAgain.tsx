import * as React from 'react';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { projectSessionStartPresetEditorSetup } from '@/components/profiles/edit/projectPresetEditorSetup';
import { crewRoute } from '@/components/settings/crews/crewCollectionRoutes';
import { newProfileFromSessionRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import type { PopoverAnchor } from '@/components/ui/popover';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import { readSessionCrewOrigin, readSessionCrewTitle } from './prepareSessionCrewDraft';
import { readSessionWorkflowStepRunId } from './readSessionWorkflowStepRunId';
import { useSessionCrewOffer } from './useSessionCrewOffer';

export const SESSION_USE_AGAIN_MENU_ID = 'header.useAgain';
const PRESET_ID = `${SESSION_USE_AGAIN_MENU_ID}.preset`;
const CREW_ID = `${SESSION_USE_AGAIN_MENU_ID}.crew`;
const WORKFLOW_ID = `${SESSION_USE_AGAIN_MENU_ID}.workflow`;

const LazySessionWorkflowCapture = retryableLazy(async () => ({
    default: (await import('@/components/workflows/authoring/SessionWorkflowCapture')).SessionWorkflowCapture,
}));

/**
 * "Use again" in a Session's ⋯ menu: keep how it started as a Preset, its agents as a Crew, or its work as a Workflow.
 * Each opens the editor that already owns it, unsaved; a Workflow's steps are chosen first, in `panel`. The rows are read when the menu opens, not while the Session works.
 */
export function useSessionUseAgain(input: Readonly<{
    sessionId: string;
    serverId: string | null;
    session: Session | null;
    accountScope: ServerAccountScope | null;
    iconColor: string;
    /** Opens the Session's Work, where the edits made to its Crew can update it. */
    openWork: () => void;
    /** The signed-in Account the Session's work is read with. */
    accountLifetime: ServerAccountScopeLifetime | null;
    /** A cached Session is on screen while the rest of it loads: how it started isn't known yet. */
    loading?: boolean;
}>) {
    const { sessionId, serverId, session, accountScope, accountLifetime, iconColor, loading = false } = input;
    const router = useRouter();
    const workflows = useWorkflowsAvailability({ scopeKind: 'spawn', serverId: serverId ?? undefined });
    const activeServerId = useStorage(state => state.profileScope?.serverId);
    const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
    const roles = React.useMemo(() => readSessionRolesV1(ownerMetadata), [ownerMetadata]);
    // A Workflow step's agents are the Workflow's.
    const own = ownerMetadata !== null && accountScope !== null;
    const crewRoles = session && readSessionWorkflowStepRunId(session) === null ? roles : null;
    const name = session ? getSessionName(session, serverId) : '';
    const crewOffer = useSessionCrewOffer({
        sessionId, serverId, session, roles: crewRoles, own, presented: false,
        name,
        title: readSessionCrewTitle(session, roles),
    });
    const crewSource = crewRoles?.crew?.source;
    const startedFrom = readSessionCrewOrigin(crewRoles);
    const changed = crewSource?.kind === 'session_edit' && startedFrom ? crewRoles?.crew?.editedRowIds?.length ?? 0 : 0;
    const hasTeam = own && (crewRoles?.crew?.rows.length ?? 0) > 0;
    // A Workflow is saved in the active Home. Somebody who can only read the Session did none of its work.
    const workflowOffered = workflows.available && accountLifetime !== null && session !== null && session.accessLevel !== 'view'
        && areServerProfileIdentifiersEquivalent(activeServerId, serverId);
    const captureKey = `${serverId ?? ''}\n${sessionId}`;
    const [capture, setCapture] = React.useState<Readonly<{ key: string; open: boolean; anchor?: PopoverAnchor }> | null>(null);
    const closeCapture = React.useCallback(() => setCapture(current => current && { ...current, open: false }), []);

    const readChoices = useEventCallback((): DropdownMenuItem[] => {
        const row = (id: string, icon: IconName, title: string, subtitle: string, disabled = false): DropdownMenuItem => ({
            id, testID: id, title, subtitle, disabled, icon: <Icon name={icon} size={16} color={iconColor} />,
        });
        const presetReady = own && serverId !== null && projectSessionStartPresetEditorSetup(session, serverId).status === 'ready';
        return [
            ...(own ? [row(PRESET_ID, 'sliders-horizontal', t('crews.useAgainPreset'),
                t(presetReady ? 'crews.useAgainPresetHint' : loading ? 'common.loading' : 'crews.useAgainPresetUnavailable'), !presetReady)] : []),
            ...(hasTeam ? [row(CREW_ID, 'users', startedFrom && changed > 0
                ? t('crews.updateNamed', { name: startedFrom.crewName }) : t('crews.useAgainCrew'),
                !startedFrom ? t('crews.useAgainCrewHint') : changed > 0 ? t('crews.changesSinceStart', { count: changed })
                    : t('crews.openNamed', { name: startedFrom.crewName }))] : []),
            ...(workflowOffered ? [row(WORKFLOW_ID, 'tree-structure', t('crews.useAgainWorkflow'), t('crews.useAgainWorkflowHint'))] : []),
        ];
    });
    const available = own || workflowOffered;
    // An open menu reads its rows again once the Session has loaded: a render later, when `readChoices` sees that Session.
    const loadedForMenu = React.useDeferredValue(!loading);
    const item = React.useMemo((): DropdownMenuItem | null => available ? {
        id: SESSION_USE_AGAIN_MENU_ID, testID: SESSION_USE_AGAIN_MENU_ID, title: t('crews.useAgain'),
        icon: <Icon name="arrows-clockwise" size={16} color={iconColor} />,
        submenu: { items: [], readChoices },
    } : null, [available, iconColor, loadedForMenu, readChoices]);

    const select = useEventCallback((actionId: string, anchor?: PopoverAnchor): boolean => {
        if (actionId === PRESET_ID) {
            if (accountScope) router.push(newProfileFromSessionRoute(sessionId, accountScope) as Href);
        } else if (actionId === CREW_ID) {
            if (changed > 0) input.openWork();
            else if (startedFrom) router.push({ pathname: crewRoute(startedFrom.crewId), params: { serverId } } as Href);
            else crewOffer?.saveAsNew();
        } else if (actionId === WORKFLOW_ID) {
            setCapture({ key: captureKey, open: true, anchor });
        } else return false;
        return true;
    });
    // Kept once opened, so closing it to look at the chat keeps what was chosen.
    const panel = React.useMemo(() => capture?.key === captureKey && workflowOffered && accountLifetime !== null && serverId !== null ? (
        <React.Suspense fallback={null}>
            <LazySessionWorkflowCapture key={captureKey} sessionId={sessionId} serverId={serverId} title={name}
                accountLifetime={accountLifetime} open={capture.open} anchor={capture.anchor} onClose={closeCapture} />
        </React.Suspense>
    ) : null, [accountLifetime, capture, captureKey, closeCapture, name, serverId, sessionId, workflowOffered]);
    return { item, select, panel };
}

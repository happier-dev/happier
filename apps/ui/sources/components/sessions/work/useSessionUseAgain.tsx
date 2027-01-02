import * as React from 'react';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { projectSessionStartPresetEditorSetup } from '@/components/profiles/edit/projectPresetEditorSetup';
import { canSaveSkillFor, openSkillFromFinishedWork, type OpenSkillFromWork, type SkillFromWorkRefusal } from '@/components/settings/skills/add/openSkillFromFinishedWork';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { crewRoute } from '@/components/settings/crews/crewCollectionRoutes';
import { newProfileFromSessionRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import type { PopoverAnchor } from '@/components/ui/popover';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionWorkStateSource, readSessionWorkStateSourceForDisplay } from '@/sync/domains/session/workState/readSessionWorkState';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';
import { getSessionName, isUntitledSessionName } from '@/utils/sessions/sessionUtils';

import { resolveEditableGoalItem } from '../workState/sessionGoalSelectors';
import { readSessionCrewOrigin, readSessionCrewTitle } from './prepareSessionCrewDraft';
import { readSessionWorkflowStepRunId } from './readSessionWorkflowStepRunId';
import { useSessionCrewOffer } from './useSessionCrewOffer';

export const SESSION_USE_AGAIN_MENU_ID = 'header.useAgain';
const PRESET_ID = `${SESSION_USE_AGAIN_MENU_ID}.preset`;
const CREW_ID = `${SESSION_USE_AGAIN_MENU_ID}.crew`;
const SETUP_ACTION_IDS = {
    workflow: `${SESSION_USE_AGAIN_MENU_ID}.workflow`,
    skill: `${SESSION_USE_AGAIN_MENU_ID}.skill`,
    template: `${SESSION_USE_AGAIN_MENU_ID}.botTemplate`,
} as const;

export type SessionSetupKind = keyof typeof SETUP_ACTION_IDS;
type ResultOrigin = Pick<ReturnedResultRow, 'serverId' | 'returned'>;

const LazySessionWorkflowCapture = retryableLazy(async () => ({
    default: (await import('@/components/workflows/authoring/SessionWorkflowCapture')).SessionWorkflowCapture,
}));
const LazySessionSkillCapture = retryableLazy(async () => ({
    default: (await import('@/components/workflows/authoring/SessionSkillCapture')).SessionSkillCapture,
}));
const LazySessionBotTemplateCapture = retryableLazy(async () => ({
    default: (await import('@/components/workflows/authoring/SessionBotTemplateCapture')).SessionBotTemplateCapture,
}));

/**
 * "Use again" in a Session's ⋯ menu: keep how it started as a Preset, its agents as a Crew, its work as a Workflow or,
 * once it is finished, as a Skill, and its setup as a Bot template. Each opens the editor that already owns it, unsaved or as a private
 * draft; what goes into a Workflow, a Skill or a Bot template is chosen first, in `panel`. The rows are read when the menu opens, not while the Session works.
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
    const botsEnabled = useFeatureDecision('bots', { scopeKind: 'spawn', serverId: serverId ?? undefined })?.state === 'enabled';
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
    const templateReady = accountLifetime !== null && serverId !== null;
    const captureKey = `${serverId ?? ''}\n${sessionId}`;
    const [capture, setCapture] = React.useState<Readonly<{ key: string; kind: SessionSetupKind; open: boolean; anchor?: PopoverAnchor; /** The name somebody gave it before the editor opened. */ name?: string }> | null>(null);
    const closeCapture = React.useCallback(() => setCapture(current => current && { ...current, open: false }), []);
    const readName = () => {
        const shown = session ? getSessionName(session, serverId, { fallbackToWorkspace: false }) : '';
        return isUntitledSessionName(shown) ? null : shown;
    };
    const startSkill = (selectedMessages: Parameters<OpenSkillFromWork>[0], chosenName?: string) => {
        const goal = resolveEditableGoalItem(readSessionWorkStateSourceForDisplay(readSessionWorkStateSource(ownerMetadata)));
        return openSkillFromFinishedWork({
            // The name on screen, which is the first request while nobody has named the Session; never its folder.
            title: chosenName ?? readName(), goal: goal?.title, selectedMessages, lifetime: accountLifetime,
            push: href => router.push(href as Href),
        });
    };
    const openSkill: OpenSkillFromWork = useEventCallback(selectedMessages => startSkill(selectedMessages, capture?.name));

    const row = (id: string, icon: IconName, title: string, subtitle: string, disabled = false): DropdownMenuItem => ({
        id, testID: id, title, subtitle, disabled, icon: <Icon name={icon} size={16} color={iconColor} />,
    });
    const readSetupChoices = (): ReadonlyArray<Readonly<{ kind: SessionSetupKind; item: DropdownMenuItem }>> => {
        const skillRefusal: SkillFromWorkRefusal | null = !isSessionAccessOwner(session?.access, session?.accessLevel) ? 'work_read_only'
            : canSaveSkillFor(accountLifetime) ? null : 'account_unavailable';
        // Archived work says nothing about being ready any more; its last turn still says whether it was finished.
        const finished = session !== null && (session.archivedAt != null ? session.latestTurnStatus === 'completed'
            : readSessionWorkStatusFacts(session, Date.now()).settled);
        return [
            ...(workflowOffered ? [{ kind: 'workflow' as const,
                item: row(SETUP_ACTION_IDS.workflow, 'tree-structure', t('crews.useAgainWorkflow'), t('crews.useAgainWorkflowHint')) }] : []),
            ...(own && finished ? [{ kind: 'skill' as const,
                item: row(SETUP_ACTION_IDS.skill, 'book-open', t('crews.useAgainSkill'),
                    loading ? t('common.loading') : skillRefusal ? t(`crews.skill.reasons.${skillRefusal}`) : t('crews.useAgainSkillHint'),
                    loading || skillRefusal !== null) }] : []),
            ...(own && botsEnabled && isSessionAccessOwner(session?.access, session?.accessLevel) ? [{ kind: 'template' as const,
                item: row(SETUP_ACTION_IDS.template, BOTS_GLYPH, t('botTemplates.saveAs'),
                    t(loading ? 'common.loading' : templateReady ? 'botTemplates.saveAsHint' : 'common.unavailable'), loading || !templateReady) }] : []),
        ];
    };
    const readChoices = useEventCallback((): DropdownMenuItem[] => {
        const presetReady = own && serverId !== null && projectSessionStartPresetEditorSetup(session, serverId).status === 'ready';
        return [
            ...(own ? [row(PRESET_ID, 'sliders-horizontal', t('crews.useAgainPreset'),
                t(presetReady ? 'crews.useAgainPresetHint' : loading ? 'common.loading' : 'crews.useAgainPresetUnavailable'), !presetReady)] : []),
            ...(hasTeam ? [row(CREW_ID, 'users', startedFrom && changed > 0
                ? t('crews.updateNamed', { name: startedFrom.crewName }) : t('crews.useAgainCrew'),
                !startedFrom ? t('crews.useAgainCrewHint') : changed > 0 ? t('crews.changesSinceStart', { count: changed })
                    : t('crews.openNamed', { name: startedFrom.crewName }))] : []),
            ...readSetupChoices().map(({ item }) => item),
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

    const openCapture = (kind: SessionSetupKind, anchor?: PopoverAnchor, chosenName?: string) => {
        if (kind === 'skill' && !workflowOffered) {
            // Without Workflows, the name and goal are what a Skill starts from.
            void startSkill([], chosenName).then(result => {
                if (result.kind === 'unavailable') Modal.alert(t('crews.useAgainSkill'), t(`crews.skill.reasons.${result.reason}`));
            });
        } else {
            setCapture({ key: captureKey, kind, open: true, anchor, name: chosenName });
        }
    };
    /** What a result of this Session can be saved as now. Read while rendering, so it is no event callback. */
    const readSetupKinds = (result: ResultOrigin): readonly SessionSetupKind[] => {
        const { by } = result.returned;
        if (by.kind !== 'session' || by.id !== sessionId || !areServerProfileIdentifiersEquivalent(result.serverId, serverId)
            || accountLifetime?.isCurrent() !== true || session?.accessLevel === 'view') return [];
        return readSetupChoices().filter(({ item }) => !item.disabled).map(({ kind }) => kind);
    };
    const openSetup = useEventCallback((result: ResultOrigin, kind: SessionSetupKind, anchor?: PopoverAnchor, chosenName?: string): boolean => {
        if (!readSetupKinds(result).includes(kind)) return false;
        openCapture(kind, anchor, chosenName);
        return true;
    });

    const select = useEventCallback((actionId: string, anchor?: PopoverAnchor): boolean => {
        if (actionId === PRESET_ID) {
            if (accountScope) router.push(newProfileFromSessionRoute(sessionId, accountScope) as Href);
        } else if (actionId === CREW_ID) {
            if (changed > 0) input.openWork();
            else if (startedFrom) router.push({ pathname: crewRoute(startedFrom.crewId), params: { serverId } } as Href);
            else crewOffer?.saveAsNew();
        } else {
            const setup = readSetupChoices().find(({ item }) => item.id === actionId);
            if (!setup) return false;
            if (!setup.item.disabled) openCapture(setup.kind, anchor);
        }
        return true;
    });

    // Kept once opened, so closing it to look at the chat keeps what was chosen.
    const panel = React.useMemo(() => capture?.key === captureKey && (workflowOffered || capture.kind === 'template') && accountLifetime !== null && serverId !== null ? (
        <React.Suspense fallback={null}>
            {capture.kind === 'skill' ? <LazySessionSkillCapture key={captureKey} sessionId={sessionId} serverId={serverId} title={name}
                accountLifetime={accountLifetime} open={capture.open} anchor={capture.anchor} onClose={closeCapture} openSkill={openSkill} />
                : capture.kind === 'template' ? <LazySessionBotTemplateCapture key={captureKey} sessionId={sessionId} serverId={serverId} title={name}
                    accountLifetime={accountLifetime} readable={workflowOffered} open={capture.open} anchor={capture.anchor} onClose={closeCapture} />
                : <LazySessionWorkflowCapture key={captureKey} sessionId={sessionId} serverId={serverId} title={name} name={capture.name}
                    accountLifetime={accountLifetime} open={capture.open} anchor={capture.anchor} onClose={closeCapture} />}
        </React.Suspense>
    ) : null, [accountLifetime, capture, captureKey, closeCapture, name, openSkill, serverId, sessionId, workflowOffered]);
    // Read on menu open. Keep the panel mounted beside the menu so closing the menu leaves the editor open.
    return { item, select, panel, readSetupKinds, openSetup };
}

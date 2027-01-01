import * as React from 'react';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionBotSettingsV1, type SessionBotSettingsWriteV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { buildLiveSessionAuthoringContext } from '@/components/sessions/authoring/context/buildLiveSessionAuthoringContext';
import { resolveSessionComposerStateFromAuthoringContext } from '@/components/sessions/authoring/context/resolveSessionComposerStateFromAuthoringContext';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { useSessionApprovalInvolvement } from '@/components/sessions/composer/useSessionApprovalInvolvement';
import { AuthoredLeveledSettings, type LeveledSettingsOfBot } from '@/components/settings/levels/AuthoredLeveledSettings';
import { LeveledSettingPlacesContext } from '@/components/settings/levels/leveledSettingPlaces';
import { OFFERED_LEVELED_SETTING_IDS } from '@/components/settings/levels/offeredLeveledSettings';
import { useOpenTeamDefaults } from '@/components/settings/teams/defaults/useOpenTeamDefaults';
import { useProjectNameOnPage } from '@/hooks/projects/projectNameOnPage';
import { useSessionManagedDefaults } from '@/hooks/session/useSessionManagedDefaults';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getSessionDraftSnapshot, readSessionNextPromptPermissionModeFromDraft, subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import { useAccountSettingsScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';

const FACE_PX = 17;

type Edit = Readonly<{ settings: LeveledSettingChoicesV1; id: string }>;

/** How much the Bot asks, from the same owner as the composer's control, so the next message's mode counts here too. */
function useBotInvolvement(session: Session, serverId: string, scope: ServerAccountScope | null): LeveledSettingsOfBot['involvement'] {
    const address = React.useMemo(() => ({ kind: 'session' as const, sessionId: session.id }), [session.id]);
    const subscribe = React.useCallback((listener: () => void) => scope ? subscribeSessionDraft(scope, address, listener) : () => undefined, [address, scope]);
    const readNextMode = () => scope ? readSessionNextPromptPermissionModeFromDraft(getSessionDraftSnapshot(scope, address)?.document) : null;
    const nextMode = React.useSyncExternalStore(subscribe, readNextMode, readNextMode);
    const liveMode = React.useMemo(() => resolveSessionComposerStateFromAuthoringContext(buildLiveSessionAuthoringContext({ session })).permissionMode, [session]);
    const [execute] = React.useState(() => createFrontDoorActionExecute());
    const [failure, setFailure] = React.useState<ActionExecuteFailure | null>(null);
    const tried = React.useRef<(() => void) | null>(null);
    const control = useSessionApprovalInvolvement({
        offered: isSessionAccessOwner(session.access, session.accessLevel), session, serverId,
        metadata: readSessionOwnerMetadataView(session), permissionMode: nextMode ?? liveMode, execute,
        onFailure: error => setFailure(parseActionExecuteFailure(error instanceof Error ? error.cause : error) ?? { ok: false, errorCode: 'failed', error: 'failed' }),
    });
    // A mode or a profile set on its own is named, and left again, in the composer.
    if (!control || control.value === 'own_rules') return undefined;
    return {
        value: control.value,
        write: { saving: false, failure, retry: async () => tried.current?.() },
        onChange: level => { setFailure(null); tried.current = () => { setFailure(null); control.onChange(level); }; control.onChange(level); },
    };
}

/** A Bot's settings: what somebody chose for it, wherever it works. Each change is stored at once. */
export const SessionBotSettingsSection = React.memo(function SessionBotSettingsSection(props: Readonly<{ session: Session; serverId: string }>) {
    const { session, serverId } = props;
    const stored = readSessionBotSettingsV1(readSessionOwnerMetadataView(session));
    // The choice stands at once and until the Bot's own record says the same, or anything newer.
    const storedKey = JSON.stringify(stored ?? {});
    const [edit, setEdit] = React.useState<Edit | null>(null);
    const [failed, setFailed] = React.useState<Readonly<{ edit: Edit; failure: ActionExecuteFailure }> | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [adding, setAdding] = React.useState(false);
    React.useEffect(() => { setEdit(null); }, [storedKey]);
    const settings = edit?.settings ?? stored;

    const save = React.useCallback(async (next: Edit) => {
        setEdit(next);
        setFailed(null);
        setSaving(true);
        const change = { [next.id]: next.settings[next.id] ?? null } as SessionBotSettingsWriteV1['settings'];
        const result = await sessionDisplayActions.setBotSettings(session.id, change, { serverId });
        setSaving(false);
        if (result.ok) return;
        setEdit(null);
        setFailed({ edit: next, failure: result });
    }, [serverId, session.id]);

    const { ownerMetadata, read, projectRead, projectSelection, scope } = useSessionManagedDefaults({ session, serverId, enabled: adding || Object.keys(settings ?? {}).length > 0 });
    const projectName = useProjectNameOnPage({ project: projectSelection.project, path: ownerMetadata?.path, sourceName: projectRead.data?.source?.name });
    const groupNames = useLeveledSettingGroupNames(scope, read.context, OFFERED_LEVELED_SETTING_IDS);
    const openTeam = useOpenTeamDefaults(serverId, read.context.primaryTeamId);
    const places = React.useMemo(() => ({ openTeam }), [openTeam]);
    const accountScope = useAccountSettingsScope();
    const involvement = useBotInvolvement(session, serverId, accountScope?.serverId === serverId ? accountScope : null);
    const [botName] = useSessionDisplayTitles([{ sessionId: session.id, serverId }]);
    const face = readSessionBotFaceFacts(session, serverId);
    const bot: LeveledSettingsOfBot = {
        context: read.context, scope, groupNames,
        names: {
            projectName, teamName: projectRead.data?.teamName ?? read.context.teamName,
            organization: read.context.policyDefaults?.organization, botName: botName ?? undefined,
        },
        write: { id: failed?.edit.id ?? null, saving, failure: failed?.failure ?? null, retry: async () => { if (failed) await save(failed.edit); } },
        mark: face ? <SessionBotFace facts={face} size={FACE_PX} motion={false} /> : undefined,
        involvement,
        onAdd: () => setAdding(true),
    };
    return <LeveledSettingPlacesContext.Provider value={places}><AuthoredLeveledSettings testID="session-bot-settings" title={t('leveledSettings.bot.title')} settings={settings} bot={bot}
        onChange={(next, id) => { if (!saving) void save({ settings: next, id }); }} /></LeveledSettingPlacesContext.Provider>;
});

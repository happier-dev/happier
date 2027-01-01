import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionBotSettingsV1, type SessionBotSettingsWriteV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { AuthoredLeveledSettings, type LeveledSettingsOfBot } from '@/components/settings/levels/AuthoredLeveledSettings';
import { LeveledSettingPlacesContext } from '@/components/settings/levels/leveledSettingPlaces';
import { OFFERED_LEVELED_SETTING_IDS, type OfferedLeveledSettingId } from '@/components/settings/levels/offeredLeveledSettings';
import { useOpenTeamDefaults } from '@/components/settings/teams/defaults/useOpenTeamDefaults';
import { useProjectNameOnPage } from '@/hooks/projects/projectNameOnPage';
import { useSessionManagedDefaults } from '@/hooks/session/useSessionManagedDefaults';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';

const FACE_PX = 17;

type Edit = Readonly<{ settings: LeveledSettingChoicesV1; id: OfferedLeveledSettingId }>;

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
        onAdd: () => setAdding(true),
    };
    return <LeveledSettingPlacesContext.Provider value={places}><AuthoredLeveledSettings testID="session-bot-settings" title={t('leveledSettings.bot.title')} settings={settings} bot={bot}
        onChange={(next, id) => { if (!saving) void save({ settings: next, id }); }} /></LeveledSettingPlacesContext.Provider>;
});

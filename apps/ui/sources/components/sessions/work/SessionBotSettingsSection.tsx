import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionBotSettingsV1, type SessionBotSettingsWriteV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { AuthoredLeveledSettings, type LeveledSettingsOfBot } from '@/components/settings/levels/AuthoredLeveledSettings';
import type { OfferedLeveledSettingId } from '@/components/settings/levels/offeredLeveledSettings';
import { useSessionManagedDefaults } from '@/hooks/session/useSessionManagedDefaults';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import { t } from '@/text';
import { inferProjectTitleFromPath } from '@/utils/path/browseSegments';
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

    const { ownerMetadata, read, projectRead } = useSessionManagedDefaults({ session, serverId, enabled: Object.keys(settings ?? {}).length > 0 || failed !== null });
    const [botName] = useSessionDisplayTitles([{ sessionId: session.id, serverId }]);
    const face = readSessionBotFaceFacts(session, serverId);
    const bot: LeveledSettingsOfBot = {
        context: read.context,
        names: {
            projectName: projectRead.data?.source?.name ?? (ownerMetadata?.path ? inferProjectTitleFromPath(ownerMetadata.path) : undefined), teamName: projectRead.data?.teamName ?? read.context.teamName,
            organization: read.context.policyDefaults?.organization, botName: botName ?? undefined,
        },
        write: { saving, failure: failed?.failure ?? null, retry: async () => { if (failed) await save(failed.edit); } },
        mark: face ? <SessionBotFace facts={face} size={FACE_PX} motion={false} /> : undefined,
    };
    return <AuthoredLeveledSettings testID="session-bot-settings" title={t('leveledSettings.bot.title')} settings={settings} bot={bot}
        onChange={(next, id) => { if (!saving) void save({ settings: next, id }); }} />;
});

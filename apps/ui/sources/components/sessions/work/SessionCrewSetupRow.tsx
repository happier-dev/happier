import * as React from 'react';
import { readSessionRolesV1, type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useOpenSessionAgents } from '@/components/sessions/agents/navigation/useOpenSessionAgents';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { sessionCrewName } from '@/utils/sessions/sessionCrewNames';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';

/** Whose list this Session has, and where it comes from: Info's row and the Agents panel's heading say the same. */
export function useSessionCrewSourcePresentation(roles: SessionRolesV1 | null, sessionId: string, serverId: string) {
    const source = roles?.crew?.source;
    const crew = sessionCrewName(roles);
    const editSessionId = source?.kind === 'session_edit' && source.sessionId !== sessionId ? source.sessionId : undefined;
    const editSource = React.useMemo(() => editSessionId ? [{ sessionId: editSessionId, serverId }] : [], [editSessionId, serverId]);
    const [editSourceTitle] = useSessionDisplayTitles(editSource);
    const provenance = source?.kind === 'session_edit'
        ? editSessionId
            ? editSourceTitle
                ? t('sessionWork.crewSetup.editedFrom', { name: editSourceTitle })
                : t('sessionWork.crewSetup.editedInParent')
            : t('sessionWork.crewSetup.editedHere')
        : source?.kind === 'crew' || source === undefined ? undefined
            : source.name
                ? t('sessionWork.crewSetup.fromNamed', { name: source.name })
                : t(`sessionWork.crewSetup.origins.${source.kind}`);
    const detail = crew && provenance ? `${crew} · ${provenance}` : crew ?? provenance;
    return { crew, title: t(crew || roles?.crew?.rows.some(row => row.as === 'session') ? 'sessionWork.crewSetup.crew' : 'sessionWork.crewSetup.subagents'), provenance, detail };
}

export function SessionCrewSetupRow({ session, serverId }: Readonly<{ session: Session; serverId: string }>) {
    const open = useOpenSessionAgents({ target: { sessionId: session.id, serverId } });
    const metadata = readSessionOwnerMetadataView(session);
    const roles = React.useMemo(() => readSessionRolesV1(metadata), [metadata]);
    const { title, detail } = useSessionCrewSourcePresentation(roles, session.id, serverId);
    if (!roles?.crew) return null;
    return (
        <Item
            testID="session-setup-crew"
            title={title}
            detail={detail}
            icon={<Icon name="users" />}
            onPress={open}
        />
    );
}

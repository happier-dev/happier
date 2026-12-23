import * as React from 'react';
import { readSessionRolesV1, type SessionCrewSourceV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useOpenSessionAgents } from '@/components/sessions/agents/navigation/useOpenSessionAgents';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';

export function useSessionCrewSourcePresentation(source: SessionCrewSourceV1 | undefined, sessionId: string, serverId: string) {
    const editSessionId = source?.kind === 'session_edit' && source.sessionId !== sessionId ? source.sessionId : undefined;
    const editSource = React.useMemo(() => editSessionId ? [{ sessionId: editSessionId, serverId }] : [], [editSessionId, serverId]);
    const [editSourceTitle] = useSessionDisplayTitles(editSource);
    const crew = source?.kind === 'crew' ? source : source?.kind === 'session_edit' ? source.crew : undefined;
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
    const detail = crew && provenance ? `${crew.crewName} · ${provenance}` : crew?.crewName ?? provenance;
    return { crew, detail };
}

export function SessionCrewSetupRow({ session, serverId }: Readonly<{ session: Session; serverId: string }>) {
    const open = useOpenSessionAgents({ target: { sessionId: session.id, serverId } });
    const metadata = readSessionOwnerMetadataView(session);
    const source = React.useMemo(() => readSessionRolesV1(metadata)?.crew?.source, [metadata]);
    const { crew, detail } = useSessionCrewSourcePresentation(source, session.id, serverId);
    if (!source) return null;
    return (
        <Item
            testID="session-setup-crew"
            title={t(crew ? 'sessionWork.crewSetup.crew' : 'sessionWork.crewSetup.subagents')}
            detail={detail}
            icon={<Icon name="users" />}
            onPress={open}
        />
    );
}

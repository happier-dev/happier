import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';

import { useNewSessionPickerReturnHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { teamAddressKey } from '@/sync/domains/teams/teamAddress';
import { ProfileDetailScreen } from '@/components/settings/profiles/ProfileDetailScreen';
import { readTeamRouteAddress } from '@/components/settings/teams/teamRouteParams';

export function NewProfileRoute() {
    const params = useLocalSearchParams<{
        cloneFrom?: string | string[];
        fromDraft?: string | string[];
        fromSession?: string | string[];
        fromRun?: string | string[];
        draftServerId?: string;
        draftAccountId?: string;
        serverId?: string | string[];
        teamId?: string | string[];
    }>();
    const cloneFrom = (Array.isArray(params.cloneFrom) ? params.cloneFrom[0] : params.cloneFrom) ?? null;
    const fromDraftId = (Array.isArray(params.fromDraft) ? params.fromDraft[0] : params.fromDraft) ?? null;
    const returnToHost = useNewSessionPickerReturnHost();
    const fromSessionId = (Array.isArray(params.fromSession) ? params.fromSession[0] : params.fromSession) ?? null;
    const fromRunId = (Array.isArray(params.fromRun) ? params.fromRun[0] : params.fromRun) ?? null;
    const fromDraftScope = fromDraftId || fromSessionId || fromRunId ? createServerAccountScope(params.draftServerId, params.draftAccountId) : null;
    const fromTeam = fromDraftId || fromSessionId || fromRunId ? null : readTeamRouteAddress(params);
    const editorKey = fromTeam ? JSON.stringify([teamAddressKey(fromTeam), cloneFrom])
        : fromSessionId ? JSON.stringify(['session', fromDraftScope, fromSessionId])
        : fromRunId ? JSON.stringify(['run', fromDraftScope, fromRunId]) : fromDraftId ?? cloneFrom ?? 'blank';
    return <ProfileDetailScreen key={editorKey} target={{ kind: 'draft', cloneFrom, fromDraftId, fromSessionId, fromRunId, fromDraftScope, fromTeam }}
        returnToComposerHost={returnToHost} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { NewProfileRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewProfileRoute} />; }

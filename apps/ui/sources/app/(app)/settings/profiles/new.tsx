import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';

import { useNewSessionPickerReturnHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { ProfileDetailScreen } from '@/components/settings/profiles/ProfileDetailScreen';

export function NewProfileRoute() {
    const params = useLocalSearchParams<{
        cloneFrom?: string | string[];
        fromDraft?: string | string[];
        draftServerId?: string;
        draftAccountId?: string;
    }>();
    const cloneFrom = (Array.isArray(params.cloneFrom) ? params.cloneFrom[0] : params.cloneFrom) ?? null;
    const fromDraftId = (Array.isArray(params.fromDraft) ? params.fromDraft[0] : params.fromDraft) ?? null;
    const returnToHost = useNewSessionPickerReturnHost();
    const fromDraftScope = fromDraftId ? createServerAccountScope(params.draftServerId, params.draftAccountId) : null;
    return <ProfileDetailScreen key={fromDraftId ?? cloneFrom ?? 'blank'} target={{ kind: 'draft', cloneFrom, fromDraftId, fromDraftScope }}
        returnToComposerHost={returnToHost} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { NewProfileRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewProfileRoute} />; }

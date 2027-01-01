import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import type { WorkItem } from './workProjection';

export function useFolderWorkLeadNames(binding: ServerAccountScopeLifetime | undefined, sessions: readonly WorkItem[]) {
    const scope = binding?.isCurrent() ? binding.scope : null;
    const isSessionVisible = useSessionRecordingVisibility(scope !== null);
    const serverId = scope?.serverId;
    const leadAddresses = React.useMemo(() => {
        if (!serverId) return [];
        const ids = new Set(sessions.flatMap(item => item.managerSessionId ? [item.managerSessionId] : []));
        return [...ids].flatMap(sessionId => isSessionVisible({ serverId, sessionId }) ? [{ serverId, sessionId }] : []);
    }, [isSessionVisible, serverId, sessions]);
    useSessionContentDemand(leadAddresses, { tag: 'sessionWork.folderLeads', hydrate: 'unsettled', contentDemand: 'list-display', active: scope !== null });
    const titles = useSessionDisplayNameProjections(leadAddresses, readableSessionDisplayTitle);
    const names = React.useMemo(() => new Map(leadAddresses.flatMap(({ sessionId }, index) => {
        const title = titles[index];
        return title ? [[sessionId, title] as const] : [];
    })), [leadAddresses, titles]);
    const lead = leadAddresses.find(({ sessionId }) => sessions.every(item => item.managerSessionId === sessionId
        || (item.open.kind === 'session' && item.open.sessionId === sessionId)));
    const leadName = lead ? names.get(lead.sessionId) : undefined;
    const leadId = leadName ? lead?.sessionId : undefined;
    // A Session here that already leads some of the others takes the rest too, instead of a second lead.
    const leadingHere = leadId ? [] : sessions.filter(item => item.open.kind === 'session' && names.has(item.open.sessionId));
    return { leadId, leadName, names, currentLeadId: lead?.sessionId, partialLead: leadingHere.length === 1 ? leadingHere[0] : undefined };
}

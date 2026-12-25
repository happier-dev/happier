import * as React from 'react';
import type { SessionAccessGrantsListResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';

import { projectSessionAccessPrincipal } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createSessionAccessClient } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

/** "Shared with Sam", "Shared with Sam +2"; nothing for a private Session, or one a Team or group is in. */
function presentSharedPeople(snapshot: SessionAccessGrantsListResponseV1, viewerAccountId: string): string | null {
    const [first, ...others] = snapshot.grants;
    if (!first || snapshot.grants.some((row) => row.principal.kind !== 'account')) return null;
    const name = projectSessionAccessPrincipal(first.principal, { accountId: viewerAccountId }).displayName;
    return t('artifacts.browser.facts.sharedWithTeam', {
        team: others.length > 0 ? t('session.access.withCount', { label: name, count: others.length }) : name,
    });
}

/**
 * The single people an owner shared this Session with, for the People pane's Share row. Share's own list read, once
 * while the pane shows and again when that list changes. Nothing while it loads or when it can't be read.
 */
export function useSessionSharedPeopleLine(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    /** The viewer owns the Session and no Team or group names its audience. */
    enabled: boolean;
}>): string | null {
    const { serverId, accountId } = input.scope;
    const { sessionId } = input;
    const active = useLayoutPresentationActive() && input.enabled;
    const [line, setLine] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (!active) return;
        let newest = 0;
        let current = true;
        const client = createSessionAccessClient({ scope: { serverId, accountId }, sessionId, availability: 'available', isCurrent: () => current });
        const read = async () => {
            const revision = ++newest;
            const next = await client.list().then((snapshot) => presentSharedPeople(snapshot, accountId), () => null);
            if (current && revision === newest) setLine(next);
        };
        const unsubscribe = subscribeHomeAccountChange((event) => {
            if (event.sessionAccessAffects === false || !areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
            if (event.entityIds && !event.entityIds.includes(sessionId)) return;
            void read();
        }, { reconnect: 'refresh' });
        void read();
        return () => { current = false; unsubscribe(); };
    }, [accountId, active, serverId, sessionId]);
    return input.enabled ? line : null;
}

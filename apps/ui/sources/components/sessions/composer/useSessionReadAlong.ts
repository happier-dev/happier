import * as React from 'react';

import { useHomeAccountDisplayName } from '@/components/account/useHomeAccountProfiles';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSharedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Session } from '@/sync/domains/state/storageTypes';

export type SessionReadAlong = Readonly<{
    ownerName: string;
    write(): void;
}>;

export function useSessionReadAlong({ session, scope }: Readonly<{
    session: Pick<Session, 'id' | 'access' | 'ownerAccountId' | 'owner'>;
    scope: ServerAccountScope | null;
}>): SessionReadAlong | null {
    const access = session.access;
    const readsAlong = access?.role === 'recipient' && access.capabilities.readTranscript
        && access.capabilities.submitAgentInput === false;
    const href = useSharedSessionTaskItems(scope, readsAlong ? session.id : undefined)?.links[0]?.href ?? null;
    const ownerName = useHomeAccountDisplayName(scope?.serverId, href ? session.ownerAccountId ?? session.owner ?? null : null, scope?.accountId);
    const router = useRouter();
    return React.useMemo(() => href ? {
        ownerName: ownerName ?? resolveUnknownAccountActorName('value'),
        write: () => router.push(href as never),
    } : null, [href, ownerName, router]);
}

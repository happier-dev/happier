import * as React from 'react';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

import type { InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage, useStorage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScope } from '@/sync/store/hooks';

const MINUTE = 60_000;
const SERVICE = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
const ACCOUNT = 'specimen-work';
const SESSIONS = { 'winter-catalogue': 'Winter catalogue', 'returns-page': 'Returns page', 'stock-alerts': 'Stock alerts' } as const;

function withoutSpecimen<T extends Readonly<{ ref: Readonly<{ accountId: string }> }>>(accounts: readonly T[]): T[] {
    return accounts.filter(account => account.ref.accountId !== ACCOUNT);
}

/**
 * One signed-out Claude account that ended three Sessions, then the same account signed in with one of them going on.
 * It stands on the signed-in Home, because the row reads the account and its sign-in there, as in the App.
 */
export function useAccountCauseFixture(scene: 'signedOut' | 'signedIn' | null): readonly InboxSharedCause[] {
    const scope = useActiveServerAccountScope();
    const serverId = scope?.serverId ?? null;
    const [now] = React.useState(Date.now);
    const status = scene === 'signedOut' ? 'needs_reauth' : 'connected';
    // The Home's own profile read may arrive after the scene and would take the account away again.
    const seeded = useStorage(state => state.profile.connectedAccountsV4.some(account => account.ref.accountId === ACCOUNT && account.status === status));
    React.useLayoutEffect(() => {
        if (!scene || !serverId || seeded) return;
        const { connectedAccountsV4 } = AccountProfileSchema.parse({ id: 'specimen', connectedAccountsV4: [{
            ref: { service: SERVICE, accountId: ACCOUNT }, revisionSemantics: 'revisioned', credentialRevision: 'csr_specimen00000000000000',
            status, kind: 'oauth', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null, displayName: 'Studio work', scopes: [],
        }] });
        const rows = Object.fromEntries(Object.entries(SESSIONS).map(([id, name]) => [id, buildSessionListRenderableFromSession(
            createSessionFixture({ id, serverId, encryptionMode: 'plain', metadata: { path: '/shop', host: 'workshop', name, flavor: 'claude' } }))]));
        storage.setState(state => ({
            profile: { ...state.profile, connectedAccountsV4: [...withoutSpecimen(state.profile.connectedAccountsV4), ...connectedAccountsV4] },
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: { ...state.sessionListRowsByServerId[serverId], ...rows } },
        }));
    }, [scene, seeded, serverId, status]);
    React.useEffect(() => () => storage.setState(state => ({
        profile: { ...state.profile, connectedAccountsV4: withoutSpecimen(state.profile.connectedAccountsV4) },
    })), []);
    return React.useMemo(() => {
        if (!scene || !serverId) return [];
        const standings = scene === 'signedOut' ? ['waiting', 'waiting', 'needs_you'] as const : ['resumed', 'waiting', 'needs_you'] as const;
        return [{
            kind: 'account', key: 'specimen-account', serverId, serviceId: `${SERVICE.pluginId}/${SERVICE.localId}`, profileId: ACCOUNT,
            sinceMs: now - 12 * MINUTE,
            affected: Object.keys(SESSIONS).map((id, index) => ({ itemKey: `session:${id}`, standing: standings[index]!, turnId: `${id}-turn`, groupId: null, held: standings[index] !== 'resumed',
                address: { kind: 'session', serverId, id }, titleSource: { serverId, sessionId: id } })),
        }];
    }, [now, scene, serverId]);
}

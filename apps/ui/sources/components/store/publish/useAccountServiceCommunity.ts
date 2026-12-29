import * as React from 'react';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';

import { withAccountServiceContactTransport } from '@/auth/accountDirectory/accountServiceContactTransport';
import { probeServerFeaturesAtUrl } from '@/sync/api/capabilities/serverFeaturesClient';
import type { AccountServiceEndpointV1 } from '@/sync/domains/server/serverProfiles';

/** What the community's own server says: it lists community items, and (`takesSignUps`) somebody new can get an Account there. `answered`: it said so, rather than not being reached. */
export type AccountServiceCommunity = Readonly<{ reading: boolean; answered: boolean; open: boolean; takesSignUps: boolean }>;

const UNASKED: AccountServiceCommunity = { reading: false, answered: false, open: false, takesSignUps: false };
const READING: AccountServiceCommunity = { ...UNASKED, reading: true };

/**
 * Publishing to the community exists once the server behind it says so in its own features answer. No answer is the
 * same as not open for offering it. The features client keeps that answer, so a sheet opened again does not ask again.
 */
export function useAccountServiceCommunity(service: AccountServiceEndpointV1, enabled: boolean): AccountServiceCommunity {
  const { url, serverIdentityId } = service;
  const key = enabled && url ? `${url}|${serverIdentityId ?? ''}` : null;
  const [answer, setAnswer] = React.useState<Readonly<{ key: string; community: AccountServiceCommunity }> | null>(null);
  React.useEffect(() => {
    if (key === null) return;
    const request = new AbortController();
    void withAccountServiceContactTransport(url, { signal: request.signal }, transport => probeServerFeaturesAtUrl({
      endpointUrl: url, ...(serverIdentityId ? { serverId: serverIdentityId } : {}), ...transport, signal: request.signal,
    })).then(snapshot => snapshot.status === 'ready' && readServerEnabledBit(snapshot.features, 'communityIndex') === true
      ? { reading: false, answered: true, open: true,
        takesSignUps: (snapshot.features.capabilities.auth?.signup?.methods ?? []).some(method => method.enabled) }
      : { ...UNASKED, answered: snapshot.status !== 'error' }, () => UNASKED).then(community => { if (!request.signal.aborted) setAnswer({ key, community }); });
    return () => request.abort();
  }, [key, url, serverIdentityId]);
  return key === null ? UNASKED : answer?.key === key ? answer.community : READING;
}

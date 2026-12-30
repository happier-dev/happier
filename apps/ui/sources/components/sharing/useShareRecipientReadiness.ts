import * as React from 'react';
import type { AccountRecipientEnvelopeReadiness } from '@happier-dev/protocol/account/encryptionMode';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { readScopedAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { getUserProfile } from '@/sync/api/social/apiFriends';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

import type { SharePrincipalPresentation } from './shareSheetTypes';

type Readiness = ReadonlyMap<string, ResourceRecipientReadinessSummaryV1>;
const UNKNOWN: Readiness = new Map();

function summary(readiness: AccountRecipientEnvelopeReadiness): ResourceRecipientReadinessSummaryV1 {
    const unavailableCounts = { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 };
    if (readiness.status === 'unavailable') unavailableCounts[readiness.reason] = 1;
    return { readyCount: readiness.status === 'available' ? 1 : 0, pendingCount: 0, unavailableCounts };
}

/**
 * Whether these people could open something this Account encrypts, by principal key, before it is shared with
 * anybody: the Home's own answer per person, in the shape a roster gives later. Nothing is asked for an Account that
 * doesn't encrypt, and somebody the Home doesn't answer for stays unknown.
 */
export function useShareRecipientReadiness(scope: ServerAccountScope, people: readonly SharePrincipalPresentation[]): Readiness {
    const { serverId, accountId } = scope;
    const [read, setRead] = React.useState<Readonly<{ serverId: string; accountId: string; readiness: Readiness }> | null>(null);
    const known = read?.serverId === serverId && read.accountId === accountId ? read.readiness : UNKNOWN;
    const missing = JSON.stringify(people.flatMap(({ key, ref }) =>
        ref.kind === 'account' && ref.accountId !== accountId && !known.has(key) ? [[key, ref.accountId]] : []));
    React.useEffect(() => {
        const asked: readonly (readonly [key: string, personId: string])[] = JSON.parse(missing);
        if (asked.length === 0) return undefined;
        const abort = new AbortController();
        const own = { serverId, accountId };
        void (async () => {
            if (await readScopedAccountEncryptionMode(own, abort.signal) !== 'e2ee') return;
            const answers = await runWithServerRequestAuthorityForServerAccountScope({ scope: own, signal: abort.signal, activeRequest: serverFetch },
                async authority => await Promise.allSettled(asked.map(([, personId]) =>
                    getUserProfile(authority.context.credentials ?? { token: authority.context.token }, personId, { request: authority.request, retry: 'none' }))));
            if (abort.signal.aborted) return;
            const found = answers.flatMap((answer, index) => answer.status === 'fulfilled' && answer.value?.recipientEnvelopeReadiness
                ? [[asked[index]![0], summary(answer.value.recipientEnvelopeReadiness)] as const] : []);
            if (found.length > 0) setRead(previous => ({ ...own, readiness: new Map([
                ...(previous?.serverId === serverId && previous.accountId === accountId ? previous.readiness : []), ...found]) }));
        })().catch(() => {});
        return () => abort.abort();
    }, [serverId, accountId, missing]);
    return known;
}

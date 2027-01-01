import * as React from 'react';
import type { AccountRecipientEnvelopeReadiness } from '@happier-dev/protocol/account/encryptionMode';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { readShareRecipientReadiness } from './readShareRecipientReadiness';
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
 * doesn't encrypt, and somebody the Home doesn't answer for stays unknown. An answer holds as long as `asOf` stays the
 * same: what the list of people was read as, for a surface that reads it again.
 */
export function useShareRecipientReadiness(scope: ServerAccountScope, people: readonly Pick<SharePrincipalPresentation, 'key' | 'ref'>[], asOf?: unknown): Readiness {
    const { serverId, accountId } = scope;
    const [read, setRead] = React.useState<Readonly<{ serverId: string; accountId: string; asOf: unknown; readiness: Readiness }> | null>(null);
    const known = read?.serverId === serverId && read.accountId === accountId && read.asOf === asOf ? read.readiness : UNKNOWN;
    const missing = JSON.stringify(people.flatMap(({ key, ref }) =>
        ref.kind === 'account' && ref.accountId !== accountId && !known.has(key) ? [[key, ref.accountId]] : []));
    React.useEffect(() => {
        const asked: readonly (readonly [key: string, personId: string])[] = JSON.parse(missing);
        if (asked.length === 0) return undefined;
        const abort = new AbortController();
        const own = { serverId, accountId };
        void (async () => {
            const answers = await readShareRecipientReadiness(own, asked.map(([, personId]) => personId), abort.signal);
            if (!answers || abort.signal.aborted) return;
            const found = answers.flatMap((answer, index) => answer.status === 'fulfilled' && answer.value
                ? [[asked[index]![0], summary(answer.value)] as const] : []);
            if (found.length > 0) setRead(previous => ({ ...own, asOf, readiness: new Map([
                ...(previous?.serverId === serverId && previous.accountId === accountId && previous.asOf === asOf ? previous.readiness : []), ...found]) }));
        })().catch(() => {});
        return () => abort.abort();
    }, [serverId, accountId, asOf, missing]);
    return known;
}

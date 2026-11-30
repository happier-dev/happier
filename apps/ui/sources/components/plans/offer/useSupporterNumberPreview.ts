import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { log } from '@/log';
import { fetchCloudPublicSupporters, nextSupporterNumberFrom } from '@/sync/api/supporters/fetchCloudPublicSupporters';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { isHappierCloudServerUrl } from '@/sync/domains/server/serverProfiles';

const selectServerNext = (entry: AccountPlanEntry) => entry.data?.nextSupporterNumber ?? null;
const selectLoaded = (entry: AccountPlanEntry) => entry.data !== null;
const selectNumbered = (entry: AccountPlanEntry) => entry.data?.supporter.active === true && entry.data.supporter.number !== null;

/**
 * The Supporter number the unowned preview pass prints: the one owner for the offer block and the
 * offer sheet. Cloud says it in the plan read (`nextSupporterNumber`). A self-hosted server cannot,
 * so the preview is worked out from Cloud's public list, read once while the preview is shown.
 * Null, a blank number, when neither can say (offline, a failed read, or already numbered).
 */
export function useSupporterNumberPreview(): number | null {
    const fromServer = useAccountPlanValue(selectServerNext);
    const loaded = useAccountPlanValue(selectLoaded);
    const numbered = useAccountPlanValue(selectNumbered);
    const { serverUrl } = useActiveServerSnapshot();
    const readPublic = loaded && !numbered && fromServer === null && !isHappierCloudServerUrl(serverUrl);
    const [fromPublic, setFromPublic] = React.useState<number | null>(null);

    React.useEffect(() => {
        if (!readPublic) return undefined;
        const controller = new AbortController();
        fetchCloudPublicSupporters(controller.signal).then(
            (list) => {
                if (!controller.signal.aborted) setFromPublic(nextSupporterNumberFrom(list));
            },
            (error: unknown) => {
                if (!controller.signal.aborted) log.log(`[supporter] next number preview unavailable: ${error instanceof Error ? error.message : String(error)}`);
            },
        );
        return () => controller.abort();
    }, [readPublic]);

    if (numbered) return null;
    return fromServer ?? (readPublic ? fromPublic : null);
}

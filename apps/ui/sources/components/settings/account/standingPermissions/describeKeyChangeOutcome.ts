import type { BrokerSignerChangeOutcome } from '@/sync/ops/account/brokerSignerChange';
import { CONNECTED_ACCOUNTS_SETTINGS_ROUTE } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { SavedSignIn, SavedSignIns } from './savedSignInNames';

export type KeyChangeNotice = Readonly<{
    message: string;
    /** Where the person connects again; absent when there is nothing to do there. */
    route?: SavedSignIn['route'] | typeof CONNECTED_ACCOUNTS_SETTINGS_ROUTE;
}>;

/** What is left to do after the Account's key changed. Null when everything went over. */
export async function describeKeyChangeOutcome(outcome: BrokerSignerChangeOutcome | undefined,
    readSignIns: () => Promise<SavedSignIns>): Promise<KeyChangeNotice | null> {
    switch (outcome?.status) {
        case undefined: return null;
        case 'undelivered': return { message: t('standingPermissions.undelivered') };
        case 'refused': return { message: t('standingPermissions.refused'), route: CONNECTED_ACCOUNTS_SETTINGS_ROUTE };
        case 'formerKeyElsewhere': return { message: t('standingPermissions.formerKeyElsewhere'), route: CONNECTED_ACCOUNTS_SETTINGS_ROUTE };
        case 'delivered': {
            const count = outcome.reconnect.length;
            if (count === 0) return null;
            const signIns = await readSignIns().catch((): SavedSignIns => new Map());
            const left = outcome.reconnect.flatMap(digest => signIns.get(digest) ?? []);
            return {
                message: left.length === count ? t('standingPermissions.reconnect', { names: joinList(left.map(({ name }) => name)), count })
                    : t('standingPermissions.reconnectUnnamed', { count }),
                route: count === 1 && left[0] ? left[0].route : CONNECTED_ACCOUNTS_SETTINGS_ROUTE,
            };
        }
    }
}

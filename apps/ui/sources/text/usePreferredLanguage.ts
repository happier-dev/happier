import { useSyncExternalStore } from 'react';

import type { SupportedLanguage } from './_all';
import { getPreferredLanguage, subscribePreferredLanguage } from './preferredLanguage';

/** The active, ready locale: use it to invalidate translated presentation projections. */
const noSubscription = () => () => {};

export function usePreferredLanguage(enabled = true): SupportedLanguage {
    return useSyncExternalStore(enabled ? subscribePreferredLanguage : noSubscription, getPreferredLanguage, getPreferredLanguage);
}

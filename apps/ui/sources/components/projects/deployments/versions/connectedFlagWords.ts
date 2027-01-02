import { t } from '@/text';

import type { ConnectedReleaseRow } from './connectedReleaseRead';

/** What PostHog says about who gets it: a share only where it names one for everybody, otherwise that it has rules. */
export function connectedFlagShare({ state, enabled, sharePercent }: ConnectedReleaseRow): Readonly<{ share: number | null; words: string }> {
    if (state === 'disabled' || state === 'archived' || enabled === false || sharePercent === 0) return { share: 0, words: t('visitorVersions.nobody') };
    if (sharePercent === null) return { share: null, words: t('visitorVersions.connectedRules') };
    return { share: sharePercent, words: sharePercent === 100 ? t('visitorVersions.everybody') : t('visitorVersions.ofHundred', { count: sharePercent }) };
}

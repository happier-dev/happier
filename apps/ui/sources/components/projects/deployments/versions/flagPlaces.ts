import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentVersionAudienceView, DeploymentVersionView } from './deploymentVersionViews';

/** The five places a flag can stand at, from nobody to everybody. */
export const FLAG_PLACES = ['nobody', 'us', 'ten', 'half', 'everybody'] as const;
export type FlagPlace = (typeof FLAG_PLACES)[number];
const SHARES: Readonly<Record<FlagPlace, number>> = { nobody: 0, us: 0, ten: 10, half: 50, everybody: 100 };

export function hasNames(audience: DeploymentVersionAudienceView): boolean {
    return audience.people.length > 0 || audience.groups.length > 0 || !!audience.visitors?.length || !!audience.restricted?.length;
}

/** Anybody before the first share of visitors. */
export function hasChosen(audience: DeploymentVersionAudienceView): boolean {
    return audience.us || hasNames(audience);
}

/** Where an audience stands on the line; a share between two places stands between them. */
export function flagPosition(version: Pick<DeploymentVersionView, 'off' | 'audience'>): number {
    const { off, audience } = version;
    if (off) return 0;
    const { share } = audience;
    if (share <= 0) return hasChosen(audience) ? 1 : 0;
    if (share <= 10) return 1 + share / 10;
    if (share <= 50) return 2 + (share - 10) / 40;
    return 3 + (share - 50) / 50;
}

/** We see it at every place but "nobody", and whoever was chosen by name stays chosen. */
export function audienceAt(place: FlagPlace, audience: DeploymentVersionAudienceView): DeploymentVersionAudienceView {
    return place === 'nobody' ? { us: false, people: [], groups: [], share: 0 } : { ...audience, us: true, share: SHARES[place] };
}

export function flagPlaceShare(place: FlagPlace): number {
    return SHARES[place];
}

/** `short`: beside each other on a phone only the number has room. */
export function flagPlaceName(place: FlagPlace, named: boolean, short = false): string {
    switch (place) {
        case 'nobody': return t('visitorVersions.nobody');
        case 'us': return named ? t('visitorVersions.byName') : t(short ? 'visitorVersions.us' : 'visitorVersions.onlyUs');
        case 'everybody': return t(short ? 'visitorVersions.all' : 'visitorVersions.everybody');
        default: return short ? formatWithCachedNumberFormatter(SHARES[place]) : t('visitorVersions.ofHundred', { count: SHARES[place] });
    }
}

/** What the button does, and what it means for visitors. */
export function flagPlaceEffect(place: FlagPlace, audience: DeploymentVersionAudienceView): Readonly<{ button: string; sentence: string }> {
    switch (place) {
        case 'nobody': return { button: t('visitorVersions.giveNobody'), sentence: t('visitorVersions.pullNobody') };
        case 'us': {
            const [first, ...more] = [...audience.people.map((person) => person.name ?? person.id), ...audience.groups.map((group) => group.name)];
            const conditions = (audience.visitors?.length ?? 0) + (audience.restricted?.length ?? 0);
            return first === undefined && conditions === 0 ? { button: t('visitorVersions.giveUs'), sentence: t('visitorVersions.pullUs') }
                : { button: first === undefined || more.length + conditions > 0 ? t('visitorVersions.giveChosen') : t('visitorVersions.giveUsAnd', { name: first }), sentence: t('visitorVersions.pullUsChosen') };
        }
        case 'everybody': return { button: t('visitorVersions.giveEverybody'), sentence: t('visitorVersions.pullEverybody') };
        default: return { button: t('visitorVersions.giveTo', { count: SHARES[place] }), sentence: t('visitorVersions.pullShare', { count: SHARES[place] }) };
    }
}

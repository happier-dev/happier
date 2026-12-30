// The supporter planet of /open: the one from /supporters, one dot for each supporter number. The caption carries the live count; with no readable file
// the planet stays unlit and the caption says what a supporter gets. Both pages of /open use it (r11/data/open.js in English, pages/open.js).
import { substitute } from '../../i18n/rich';
import { fetchPublicStat, parseSupporters } from './publicWalls.ts';
import { mountSupporterPlanet } from './supporter-planet.js';

export function mountOpenPlanet(figure, { copy, locale }) {
  const number = new Intl.NumberFormat(locale), plurals = new Intl.PluralRules(locale), canHover = matchMedia('(hover: hover)').matches;
  const caption = (file) => {
    if (!file) return copy.planetUnknown;
    if (file.total === 0) return copy.planetEmpty;
    return [substitute(plurals.select(file.total) === 'one' ? copy.planetOne : copy.planetOther, { count: number.format(file.total) }), canHover ? copy.planetHover : ''].filter(Boolean).join(' ');
  };
  const planet = mountSupporterPlanet(figure, { caption, supporterLabel: (value) => substitute(copy.supporterNumber, { number: number.format(value) }) });
  fetchPublicStat('supporters.json', parseSupporters).then((file) => planet.show(file));
  return planet;
}

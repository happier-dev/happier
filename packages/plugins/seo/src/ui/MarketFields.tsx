import { Stack, Text, TextField } from '@happier-dev/plugin-ui';
import { dataForSeoMarketNames } from '@happier-dev/seo-protocol/v1';
import { useLastChosen } from './useDataForSeoResearch.js';
import { useSeoWords } from './useSeoWords.js';
import type { SeoWords } from './words.js';

/** "United States · English"; a part without a name keeps its code. */
export function marketText(locationCode: number, languageCode: string, { text, locale }: SeoWords): string {
  const { country, language } = dataForSeoMarketNames(locationCode, languageCode, locale);
  return `${country ?? `${text('plugins.seo.ui.locationCode', 'Location code')} ${locationCode}`} · ${language ?? languageCode}`;
}

/** The market of a site's paid research, as the person last chose it for that site. */
export function useResearchMarket(domain: string) {
  const { text } = useSeoWords();
  const [location, setLocation] = useLastChosen(`research/location/${domain}`);
  const [language, setLanguage] = useLastChosen(`research/language/${domain}`);
  const locationCode = Number(location);
  const languageCode = language.trim();
  const hasLocation = Number.isSafeInteger(locationCode) && locationCode > 0;
  return {
    location, setLocation, language, setLanguage, locationCode, languageCode,
    missing: [
      hasLocation ? null : text('plugins.seo.ui.locationCode', 'Location code'),
      languageCode ? null : text('plugins.seo.ui.languageCode', 'Language code'),
    ],
  };
}

/** What still keeps a paid search from running, as one line beside its button; null once nothing is missing. */
export function missingNote(text: SeoWords['text'], fields: readonly (string | null)[]): string | null {
  const missing = fields.filter(field => field !== null);
  return missing.length ? text('plugins.seo.ui.stillMissing', 'Still missing: {fields}', { fields: missing.join(', ') }) : null;
}

export function MarketFields({ market }: Readonly<{ market: ReturnType<typeof useResearchMarket> }>) {
  const words = useSeoWords();
  const { text } = words;
  return (
    <Stack gap="small">
      <TextField label={text('plugins.seo.ui.locationCode', 'Location code')} value={market.location} onChange={market.setLocation}
        keyboardType="numeric" required />
      <TextField label={text('plugins.seo.ui.languageCode', 'Language code')} value={market.language} onChange={market.setLanguage}
        autoCapitalize="none" autoCorrect={false} required />
      <Text variant="meta" tone="secondary" value={market.missing.some(field => field !== null)
        ? text('plugins.seo.ui.marketExample', 'For example 2840 and en for the United States in English.')
        : marketText(market.locationCode, market.languageCode, words)} />
    </Stack>
  );
}

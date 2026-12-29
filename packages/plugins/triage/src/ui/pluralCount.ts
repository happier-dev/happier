import * as React from 'react';
import { usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { getTriagePluralRules } from './triageIntlCache.js';

/** A count sentence: the catalog key under `plugins.triage.`, the count, and its English one/other forms. */
export type TriagePluralCountV1 = (
  key: string,
  count: number,
  english: Readonly<{ one: string; other: string }>,
  /** Further values the sentence names beside its count. */
  extra?: Readonly<Record<string, string>>,
) => string;

/** A count sentence in the reader's plural form, from 'plugins.triage.<key>.<form>' then its '.other', then English. */
export function useTriagePluralCount(): TriagePluralCountV1 {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const rules = React.useMemo(() => getTriagePluralRules(locale), [locale]);
  return React.useCallback(
    (key, count, english, extra) => {
      const values = { ...extra, count: String(count) };
      const form = rules.select(count);
      const other = text(`plugins.triage.${key}.other`, english.other, values);
      return form === 'other'
        ? other
        : text(`plugins.triage.${key}.${form}`, form === 'one' ? english.one : other, values);
    },
    [rules, text],
  );
}

import { getTriageNameListFormat } from '../triageIntlCache.js';

/**
 * A list of names as a reader says it in their locale ("A, B and C").
 *
 * Not every JavaScript engine the host runs ships `Intl.ListFormat`; a comma
 * list says the same thing there.
 */
export function createTriageNameListFormatter(locale: string | undefined): (names: readonly string[]) => string {
  const listFormat = getTriageNameListFormat(locale);
  if (listFormat === null) return (names) => names.join(', ');
  return (names) => listFormat.format(names);
}

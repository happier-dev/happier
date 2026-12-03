export function plural({
  count,
  singular,
  plural,
}: {
  count: number;
  singular: string;
  plural: string;
}): string {
  return count === 1 ? singular : plural;
}

/**
 * The indefinite article for a number written in digits, by how it is spoken: "an 8-day", "an 11-day", "an 18-day",
 * "an 80-day", but "a 1-day", "a 100-day". Eleven and eighteen lead only when the digits group as tens (11, 18, 11,000).
 */
export function numberArticle(count: number): 'a' | 'an' {
  const digits = String(Math.trunc(Math.abs(count)));
  if (digits.startsWith('8')) return 'an';
  return digits.length % 3 === 2 && (digits.startsWith('11') || digits.startsWith('18')) ? 'an' : 'a';
}

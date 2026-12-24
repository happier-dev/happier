import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { manifest } from './manifest.js';

it('gives every person the plugin in their own language', () => {
  const used = new Map([...JSON.stringify(manifest).matchAll(/"key":"([^"]+)","fallback":"((?:[^"\\]|\\.)*)"/gu)]
    .map(match => [match[1]!, JSON.parse(`"${match[2]}"`) as string]));
  expect(used.size).toBeGreaterThan(0);
  const translations = manifest.contributes?.ui?.translations ?? [];
  expect(translations).toHaveLength(12);
  for (const { locale } of translations) {
    const texts = JSON.parse(readFileSync(new URL(`../assets/i18n/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    expect({ locale, keys: Object.keys(texts).sort() }).toEqual({ locale, keys: [...used.keys()].sort() });
    if (locale === 'en') expect(texts).toEqual(Object.fromEntries(used));
  }
});

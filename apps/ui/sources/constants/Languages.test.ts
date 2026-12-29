import { expect, it } from 'vitest';

import { getLanguageDisplayNameForCode } from './Languages';

it.each([
    ['zh-Hant-TW', /Traditional.*Taiwan/],
    ['sr-Latn-RS', /Latin.*Serbia/],
    ['fr-CA', /French.*Canada/],
])('labels the language and locale of %s', (tag, label) => {
    expect(getLanguageDisplayNameForCode(tag)).toMatch(label);
});

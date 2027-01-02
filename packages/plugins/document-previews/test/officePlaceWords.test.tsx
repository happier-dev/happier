import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';

import { createSurfaceContextFixture } from '../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { useDocumentPreviewCopy } from '../src/ui/copy.js';
import { officePlaceWords } from '../src/ui/office/placeWords.js';

function Words({ range }: Readonly<{ range: string }>) {
    return officePlaceWords(useDocumentPreviewCopy(), { format: 'xlsx', sheet: 'Prices', range });
}

it.each([
    ['B4', 'Prices, B4'],
    ['B4:B9', 'Prices, B4 to B9'],
    ['B1:B1048576', 'Prices, column B'],
    ['B1:D1048576', 'Prices, columns B to D'],
    ['A5:XFD5', 'Prices, row 5'],
    ['A5:XFD7', 'Prices, rows 5 to 7'],
    ['A1:XFD1048576', 'Prices, the whole sheet'],
])('says the place %s as a person does', (range, words) => {
    const page = defineUiSurface(() => <Words range={range} />)({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }), plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: { async readResource() { throw new Error('Unexpected Resource read'); }, async watchContext() { return { async dispose() {} }; } } as unknown as RenderContext['hostApi'],
    });
    expect(renderToStaticMarkup(page).replace(/<[^>]+>/gu, '')).toBe(words);
});

import { describe, expect, it } from 'vitest';
import { writeZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';

import { readDesignAssetImportSelectionV1 } from './designAssetImportFiles.js';

describe('Design asset import files', () => {
    it('associates separately selected Iconify info with its generated SVG media', async () => {
        const encoder = new TextEncoder();
        const result = await readDesignAssetImportSelectionV1([
            { filename: 'info.json', mime: 'application/json', bytes: encoder.encode(JSON.stringify({
                author: { name: 'Icon Author', url: 'https://example.com/author' },
                license: { title: 'MIT', url: 'https://example.com/license' },
            })) },
            { filename: 'icons.json', mime: 'application/json', bytes: encoder.encode(JSON.stringify({
                prefix: 'sample', icons: { mark: { body: '<path d="M0 0L1 1"/>' } },
            })) },
        ]);

        expect(result.files).toEqual([{
            path: 'icons/sample-mark.svg', mime: 'image/svg+xml', source: 'generated',
            bytes: encoder.encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0L1 1"/></svg>'),
            metadata: {
                author: { text: 'Icon Author', url: 'https://example.com/author' },
                licence: { label: 'MIT', termsUrl: 'https://example.com/license' },
            },
        }]);
        expect(result.diagnostics).toEqual([]);
    });

    it('retains Iconify attribution text while omitting a non-HTTPS optional URL', async () => {
        const encoder = new TextEncoder();
        const result = await readDesignAssetImportSelectionV1([
            { filename: 'info.json', mime: 'application/json', bytes: encoder.encode(JSON.stringify({
                author: { name: 'Icon Author', url: 'http://example.com/author' },
                license: { title: 'MIT', url: 'not a URL' },
            })) },
            { filename: 'icons.json', mime: 'application/json', bytes: encoder.encode(JSON.stringify({
                prefix: 'sample', icons: { mark: { body: '<path/>' } },
            })) },
        ]);

        expect(result.files[0]?.metadata).toEqual({
            author: { text: 'Icon Author' },
            licence: { label: 'MIT' },
        });
    });

    it('keeps each archive collection metadata with its own generated icons', async () => {
        const encoder = new TextEncoder();
        const archive = async (author: string) => writeZipEntriesV1([
            { path: 'info.json', bytes: encoder.encode(JSON.stringify({ author: { name: author } })) },
            { path: 'icons.json', bytes: encoder.encode(JSON.stringify({ prefix: 'sample', icons: { mark: { body: '<path/>' } } })) },
        ]);
        const result = await readDesignAssetImportSelectionV1([
            { filename: 'first.zip', mime: 'application/zip', bytes: await archive('First author') },
            { filename: 'second.zip', mime: 'application/zip', bytes: await archive('Second author') },
        ]);

        expect(result.files.map(file => file.metadata?.author?.text)).toEqual(['First author', 'Second author']);
    });
});

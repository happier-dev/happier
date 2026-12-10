import assert from 'node:assert/strict';
import { mkdir, open, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { createTempFixture } from '../../../stack/scripts/testkit/core/temp_fixture.mjs';
import { verifyWebChunkCost } from './webChunkCost.mjs';

async function writeExport(t, scripts) {
    const root = await createTempFixture(t, { prefix: 'happier-web-chunk-cost-' });
    const directory = '_expo/static/js/web';
    await mkdir(root.path(directory), { recursive: true });
    for (const [name, bytes] of scripts) {
        const file = await open(root.path(directory, name), 'w');
        try {
            await file.truncate(bytes);
        } finally {
            await file.close();
        }
    }
    const [first, ...others] = scripts.map(([name]) => `/${directory}/${name}`);
    await writeFile(root.path('index.html'), [
        `<script defer src="${first}"></script>`,
        ...others.map(href => `<link href="${href}" as="script" rel="preload">`),
    ].join('\n'));
    return root.root;
}

test('accepts multiple shared groups at the recorded A11 size with a small web entry', async t => {
    const root = await writeExport(t, [
        ['__common-main.js', 13_331_749],
        ['__common-route.js', 4_848_505],
        ['index-entry.js', 1_884_641],
    ]);
    assert.deepEqual(await verifyWebChunkCost(root), {
        scripts: 3,
        sharedChunks: 2,
        largestShared: { name: '__common-main.js', bytes: 13_331_749 },
        documentScriptBytes: 20_064_895,
    });
});

test('rejects a swollen web entry even when document JavaScript fits', async t => {
    const root = await writeExport(t, [
        ['index-entry.js', 2 * 1024 * 1024],
        ['__shared-first.js', 100],
        ['__shared-second.js', 100],
    ]);
    await assert.rejects(verifyWebChunkCost(root), /Entry script .*2097152 bytes/);
});

test('rejects request fan-out from too many individually small shared chunks', async t => {
    const root = await writeExport(t, [
        ['index-entry.js', 1_884_641],
        ...Array.from({ length: 201 }, (_, index) => [`__shared-${index}.js`, 100]),
    ]);
    await assert.rejects(verifyWebChunkCost(root), /Shared chunks 201 .*maximum 200/);
});

test('rejects document JavaScript above A11 even when individual chunks fit', async t => {
    const scripts = Array.from({ length: 5 }, (_, index) => [`__shared-${index}.js`, 13_300_000]);
    const root = await writeExport(t, scripts);
    await assert.rejects(verifyWebChunkCost(root), /Document scripts 66500000 bytes/);
});

test('rejects the A12 shared chunk collapse even with other route files', async t => {
    const root = await writeExport(t, [
        ['__common-all-routes.js', 82_183_540],
        ['index-entry.js', 1_841_444],
        ['settings-route.js', 916_564],
    ]);
    await assert.rejects(verifyWebChunkCost(root), /Shared chunks 1 \(minimum 2\).*82183540 bytes/);
});

test('applies the size ceiling to granular output too', async t => {
    const root = await writeExport(t, [
        ['__shared-first.js', 16_664_687],
        ['__shared-second.js', 100],
    ]);
    await assert.rejects(verifyWebChunkCost(root), /Shared chunks 2 .*16664687 bytes/);
});

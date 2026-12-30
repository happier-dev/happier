import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';

import type { RuntimeLoader } from '../../src/office/createTrackedCopy.js';
import { attribute, descendants, parseXml, textContent } from '../../src/formats/xml.js';

const assetDirectory = process.env.HAPPIER_TEST_DOCXODUS_ASSET_DIRECTORY;
const documentPart = 'word/document.xml';
const options = { signal: new AbortController().signal };

async function copyWith(runtime: URL) {
    const { createTrackedCopy } = await import('../../src/office/createTrackedCopy.js');
    return createTrackedCopy(runtime, () => import(/* @vite-ignore */ new URL('_framework/dotnet.js', runtime).href) as Promise<RuntimeLoader>);
}

/** The page's own requests, answered from the installed package while `online`. */
function serveRuntime() {
    const network = { online: true };
    vi.stubGlobal('fetch', async (url: URL) => {
        if (!network.online) throw new TypeError('Failed to fetch');
        return new Response(await readFile(fileURLToPath(url)));
    });
    return network;
}
afterEach(() => { vi.unstubAllGlobals(); });

it.skipIf(!assetDirectory)('makes a separate Word copy with old revisions and the new deletion and insertion', { timeout: 60_000 }, async () => {
    const before = await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url));
    const parts = unzipSync(before);
    parts[documentPart] = strToU8(strFromU8(parts[documentPart]!).replace('>before<', '>after<'));
    const after = zipSync(parts);
    const originalBefore = Uint8Array.from(before);
    const originalAfter = Uint8Array.from(after);
    const trackedCopy = await copyWith(pathToFileURL(`${assetDirectory}/wasm/`));

    const network = serveRuntime();
    const make = () => trackedCopy({ before: originalBefore.buffer, after: originalAfter.buffer, author: 'Change author' }, options);
    // The first try has no connection. Trying again on the same page makes the copy.
    network.online = false;
    expect(await make()).toEqual({ code: 'could_not_load' });
    network.online = true;
    const output = await make();
    expect(output).toHaveProperty('bytes');
    if (!('bytes' in output)) throw new Error(output.code);

    const document = parseXml(strFromU8(unzipSync(new Uint8Array(output.bytes))[documentPart]!));
    const changes = ['del', 'ins'].flatMap(kind => [...descendants(document, kind)].map(mark => ({
        kind, text: textContent(mark), id: attribute(mark, 'id'), author: attribute(mark, 'author'),
        date: attribute(mark, 'date'),
    })));
    expect(changes).toEqual([
        { kind: 'del', text: 'before', id: expect.any(String), author: 'Change author', date: expect.any(String) },
        { kind: 'ins', text: 'after', id: expect.any(String), author: 'Change author', date: expect.any(String) },
    ]);
    const old = [...descendants(document, 'sectPrChange')].map(mark => ({
        id: attribute(mark, 'id'), author: attribute(mark, 'author'), date: attribute(mark, 'date'),
    }));
    expect(old).toEqual([
        { id: '65', author: 'Paragraph author', date: '2024-02-03T04:05:06Z' },
        { id: '64', author: 'Final author', date: '2024-06-07T08:09:10Z' },
    ]);
    expect(new Set([...changes, ...old].map(change => change.id)).size).toBe(4);
    // Somebody whose Account has no name still gets a copy that says where its changes come from.
    const unnamed = await trackedCopy({ before: originalBefore.buffer, after: originalAfter.buffer, author: undefined }, options);
    if (!('bytes' in unnamed)) throw new Error(unnamed.code);
    const inserted = [...descendants(parseXml(strFromU8(unzipSync(new Uint8Array(unnamed.bytes))[documentPart]!)), 'ins')];
    expect(inserted.map(mark => attribute(mark, 'author'))).toEqual(['Happier']);
    expect(Uint8Array.from(before)).toEqual(originalBefore);
    expect(after).toEqual(originalAfter);
});

it('reports when the page cannot load the comparison', async () => {
    vi.resetModules();
    serveRuntime();
    const copy = await copyWith(new URL('./fixtures/absent-copy-runtime/', import.meta.url));
    await expect(copy({ before: new ArrayBuffer(0), after: new ArrayBuffer(0), author: undefined }, options))
        .resolves.toEqual({ code: 'could_not_load' });
});

it.skipIf(!assetDirectory)('reports when the loaded runtime cannot compare the supplied bytes', { timeout: 60_000 }, async () => {
    serveRuntime();
    const copy = await copyWith(pathToFileURL(`${assetDirectory}/wasm/`));
    await expect(copy({ before: new ArrayBuffer(0), after: new ArrayBuffer(0), author: undefined }, options))
        .resolves.toEqual({ code: 'could_not_compare' });
});

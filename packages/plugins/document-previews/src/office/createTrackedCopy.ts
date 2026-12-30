import { docxDiffCompare, initialize } from 'docxodus/core';

import runtimeFiles from './docxodus.assets.json';
import type { TrackedCopy } from './trackedCopy.js';

/** The two calls used of the .NET loader that Docxodus ships. */
export type RuntimeLoader = Readonly<{
    dotnet: { withResourceLoader(load: (type: string, name: string) => Promise<Response> | undefined): unknown };
}>;

let started: Promise<void> | undefined;

/**
 * Fetches the whole runtime before it starts. Its own loader never recovers from a download that broke off,
 * so it only ever gets files that are here, and a later try begins anew.
 */
async function start(runtime: URL, importLoader: () => Promise<RuntimeLoader>, signal: AbortSignal): Promise<void> {
    const files = new Map(await Promise.all(runtimeFiles.files.filter(file => file.endsWith('.wasm')).map(async file => {
        const response = await fetch(new URL(file.slice('wasm/'.length), runtime), { signal });
        if (!response.ok) throw new Error(`Couldn't load ${file}`);
        return [file.slice(file.lastIndexOf('/') + 1), await response.arrayBuffer()] as const;
    })));
    const { dotnet } = await importLoader();
    dotnet.withResourceLoader((_type, name) => {
        const bytes = files.get(name);
        return bytes && Promise.resolve(new Response(bytes, { headers: { 'content-type': 'application/wasm' } }));
    });
    await initialize(runtime.href);
    files.clear();
}

/** Compares two Word files on this device. Its runtime is fetched with the first copy. */
export function createTrackedCopy(runtime: URL, importLoader: () => Promise<RuntimeLoader>): TrackedCopy {
    return async ({ before, after, author }, { signal }) => {
        try {
            await (started ??= start(runtime, importLoader, signal));
        } catch {
            started = undefined;
            return { code: 'could_not_load' };
        }
        try {
            const bytes = await docxDiffCompare(new Uint8Array(before), new Uint8Array(after), {
                preserveInputRevisions: true,
                dateTimeForRevisions: new Date().toISOString(),
                // Without a name the library would sign the changes with its own.
                authorForRevisions: author ?? 'Happier',
            });
            return { bytes: Uint8Array.from(bytes).buffer };
        } catch {
            return { code: 'could_not_compare' };
        }
    };
}

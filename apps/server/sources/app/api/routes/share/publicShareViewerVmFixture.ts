import { build } from 'esbuild';

import { loadPublicShareViewerAssets } from './registerPublicShareViewerRoutes';

/** Execute the emitted browser assets in a VM without a native ESM linker. */
export async function bundlePublicShareViewerForVm(): Promise<string> {
    const { publicShareViewerEntryId, readPublicShareViewerAsset } = await loadPublicShareViewerAssets();
    const result = await build({
        entryPoints: [publicShareViewerEntryId],
        bundle: true, write: false, format: 'iife',
        plugins: [{
            name: 'public-share-vm-assets',
            setup({ onResolve, onLoad }) {
                onResolve({ filter: /.*/ }, ({ path }) => ({
                    path: path.replace(/^\.\//u, '').replace(/\.js$/u, ''), namespace: 'public-share',
                }));
                onLoad({ filter: /.*/, namespace: 'public-share' }, ({ path }) => ({ contents: readPublicShareViewerAsset(path) }));
            },
        }],
    });
    // Keep cloned DTOs in the VM's realm, just as a browser does.
    return `globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));\n${result.outputFiles[0].text}`;
}

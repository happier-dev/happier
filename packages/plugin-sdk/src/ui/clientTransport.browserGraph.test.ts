import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import { build, normalizePath } from 'vite';
import { describe, expect, it } from 'vitest';

const hostedWebGuestClientEntry = normalizePath(resolve(import.meta.dirname, './client.ts'));
const protocolUiClientEntry = normalizePath(resolve(
    import.meta.dirname,
    '../../../protocol/src/plugins/ui/client.ts',
));

async function bundleHostedWebGuestClient(): Promise<Readonly<{
    moduleIds: readonly string[];
    code: string;
    imports: readonly string[];
}>> {
    const moduleIds = new Set<string>();
    const virtualEntry = 'virtual:hosted-web-guest-client';
    const resolvedVirtualEntry = `\0${virtualEntry}`;
    const result = await build({
        configFile: resolve(import.meta.dirname, '../../vitest.source.config.ts'),
        logLevel: 'silent',
        plugins: [{
            name: 'hosted-web-guest-client-browser-entry',
            resolveId(id) {
                return id === virtualEntry ? resolvedVirtualEntry : null;
            },
            load(id) {
                if (id !== resolvedVirtualEntry) return null;
                return [
                    `export { createPluginUiHostApiClient, createPluginUiRenderContext } from ${JSON.stringify(hostedWebGuestClientEntry)};`,
                ].join('\n');
            },
            generateBundle() {
                for (const id of this.getModuleIds()) moduleIds.add(id);
            },
        }],
        build: {
            minify: false,
            target: 'es2022',
            write: false,
            rollupOptions: {
                input: virtualEntry,
                preserveEntrySignatures: 'strict',
                output: {
                    format: 'iife',
                    name: 'HostedWebGuestClient',
                    inlineDynamicImports: true,
                },
            },
        },
    });
    const outputs = (Array.isArray(result) ? result : [result])
        .flatMap((item) => ('output' in item ? item.output : []));
    const entry = outputs.find((item) => item.type === 'chunk' && item.isEntry);
    if (!entry || entry.type !== 'chunk') {
        throw new Error('Vite did not emit the hosted-web guest client entry');
    }
    return { moduleIds: [...moduleIds], code: entry.code, imports: [...entry.imports, ...entry.dynamicImports] };
}

describe('hosted-web guest client browser graph', () => {
    it('bundles canonical per-range negotiation without host admission or Node dependencies', async () => {
        const { moduleIds, code, imports } = await bundleHostedWebGuestClient();
        const browserModule: unknown = runInNewContext(`${code}\nHostedWebGuestClient;`, {
            URL, URLSearchParams, TextEncoder, TextDecoder, AbortController,
            self: { crypto: { getRandomValues: (array: Uint8Array) => array } },
        });
        expect(browserModule).toMatchObject({
            createPluginUiHostApiClient: expect.any(Function),
            createPluginUiRenderContext: expect.any(Function),
        });

        expect(moduleIds).toContain(hostedWebGuestClientEntry);
        expect(moduleIds).toContain(protocolUiClientEntry);
        // Both peers validate the selected generation; N2's 1.0/1.1 contract
        // therefore consumes the shared range owner in the guest too without
        // dragging host module admission into the browser bundle.
        expect(moduleIds).toContain(normalizePath(resolve(
            import.meta.dirname, '../../../protocol/src/plugins/ui/hostApiVersion.ts',
        )));
        expect(moduleIds).not.toContain(normalizePath(resolve(
            import.meta.dirname, '../../../protocol/src/plugins/ui/hostModuleAdmission.ts',
        )));
        // TweetNaCl declares crypto/buffer as browser:false. Vite's empty
        // placeholders are not Node dependencies; emitted imports and actual
        // execution in a browser-only realm establish the runtime boundary.
        expect(imports).toEqual([]);
        expect(moduleIds.filter((id) => /(?:\/plugins\/artifacts\/|\/node:)/u.test(id))).toEqual([]);
        expect(code).not.toMatch(/(?:from\s*|import\s*\(|require\()\s*['"]semver['"]/u);
    }, 60_000);
});

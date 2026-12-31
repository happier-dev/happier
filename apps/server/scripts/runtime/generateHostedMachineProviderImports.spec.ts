import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

async function createProviderImportFixture(dependencies: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), 'happier-hosted-provider-imports-'));
    const generator = join(root, 'apps/server/scripts/runtime/generateHostedMachineProviderImports.mjs');
    const generated = join(root, 'apps/server/sources/app/workers/hostedMachineProviderImports.ts');
    const broker = join(root, 'apps/server/sources/app/plugins/hostedBrokerPluginImports.ts');
    const declarations = join(root, 'packages/protocol/src/broker/hostedBrokerPluginDeclarations.generated.ts');
    try {
        await mkdir(dirname(declarations), { recursive: true });
        await mkdir(dirname(generator), { recursive: true });
        await mkdir(dirname(generated), { recursive: true });
        await mkdir(dirname(broker), { recursive: true });
        await copyFile(new URL('./generateHostedMachineProviderImports.mjs', import.meta.url), generator);
        await writeFile(join(root, 'apps/server/package.json'), JSON.stringify({ dependencies }));
        for (const [id, happier] of [
            ['machine-hosted', { hostedMachineProvisioners: { example: { networkAccess: 'native-api' } } }],
            ['machine-local', {}],
            ['broker', { hostedBroker: { pluginId: 'test.broker', entry: './hosted',
                actions: { describe: { effect: 'read', authenticationModeIds: { fixture: ['oauth'] } } }, oauth: { fixture: ['oauth'] } } }],
        ] as const) {
            const directory = join(root, 'packages/plugins', id);
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, 'package.json'), JSON.stringify({ name: `@happier-dev/plugins-${id}`, happier, exports: { './hosted': './hosted.mjs' } }));
        }
        await writeFile(join(root, 'packages/plugins/broker/hosted.mjs'), `
            export const hostedBrokerContribution = {
                pluginId: 'test.broker',
                readCredentialLifecycle(service, mode) {
                    if (service === 'fixture' && mode === 'oauth') return { refresh: async () => ({}) };
                },
            };
        `);
    } catch (error) {
        await rm(root, { force: true, recursive: true });
        throw error;
    }
    return {
        generate: () => execFileSync(process.execPath, [generator], { stdio: 'pipe' }),
        readImports: () => readFile(generated, 'utf8'),
        readBrokerImports: () => readFile(broker, 'utf8'),
        readBrokerDeclarations: () => readFile(declarations, 'utf8'),
        dispose: () => rm(root, { force: true, recursive: true }),
    };
}

it('registers a newly declared hosted plugin without importing machine dependencies that have no hosted declaration', async () => {
    const fixture = await createProviderImportFixture({
        '@happier-dev/plugins-machine-hosted': '0.0.0',
        '@happier-dev/plugins-machine-local': '0.0.0',
        '@happier-dev/plugins-broker': '0.0.0',
    });
    try {
        fixture.generate();
        const imports = await fixture.readImports();
        expect(imports).toContain("load: () => import('@happier-dev/plugins-machine-hosted')");
        expect(imports).not.toContain('@happier-dev/plugins-machine-local');
        expect(await fixture.readBrokerImports()).toContain('load: () => import("@happier-dev/plugins-broker/hosted")');
        expect(await fixture.readBrokerDeclarations()).toContain(
            '"test.broker": {"actions":{"describe":{"effect":"read","authenticationModeIds":{"fixture":["oauth"]}}},"oauth":{"fixture":["oauth"]}',
        );
        expect(await fixture.readBrokerDeclarations()).toContain('"refresh":{"fixture":["oauth"]}');
    } finally {
        await fixture.dispose();
    }
});

it('rejects a hosted declaration whose package is missing from server dependencies', async () => {
    const fixture = await createProviderImportFixture({ '@happier-dev/plugins-broker': '0.0.0' });
    try {
        expect(fixture.generate).toThrow(/machine-hosted\/package\.json declares hosted targets but is missing from server dependencies/u);
    } finally {
        await fixture.dispose();
    }
});

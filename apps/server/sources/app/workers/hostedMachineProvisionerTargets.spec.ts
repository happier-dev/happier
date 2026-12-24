import { describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets,
    readHostedMachineNetworkPolicy, readHostedMachineProvisionerSizes, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import { createManagedMachineProviderEffectContext } from './hostedMachineProviderEffectHost';

describe('hosted machine provisioner discovery', () => {
    it('fails bundle startup when a bundled provider has malformed or missing hosted package metadata', async () => {
        for (const metadata of [{}, { hostedMachineProvisioners: { fly: { credential: { kind: 'token' } } } }]) {
            const { outputFiles } = await build({ stdin: {
                contents: `export { hostedMachineProvisionerTargets } from './hostedMachineProvisionerTargets.ts';`,
                resolveDir: fileURLToPath(new URL('.', import.meta.url)),
            }, bundle: true, platform: 'node', format: 'esm', write: false,
            conditions: ['happier-source'],
            external: ['@happier-dev/plugins-machine-*'], plugins: [{
                name: 'invalid-metadata',
                setup(build) {
                    build.onLoad({ filter: /machine-fly[/\\]package\.json$/ }, () => ({
                        loader: 'json', contents: JSON.stringify({ name: '@happier-dev/plugins-machine-fly', happier: metadata }),
                    }));
                },
            }] });
            const bundle = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
            await expect(import(bundle)).rejects.toThrow('@happier-dev/plugins-machine-fly');
        }
    });

    it('bundles discovery without an installed manifest directory and isolates a broken provider', async () => {
        const { outputFiles } = await build({ stdin: {
            contents: `export { hostedMachineProvisionerTargets } from './hostedMachineProvisionerTargets.ts';`,
            resolveDir: fileURLToPath(new URL('.', import.meta.url)),
        }, bundle: true, platform: 'node', format: 'esm', write: false,
        conditions: ['happier-source'],
        banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' }, plugins: [{
            name: 'vendor-modules',
            setup(build) {
                build.onResolve({ filter: /^@happier-dev\/plugins-machine-/ }, args => ({
                    path: args.path, namespace: 'vendor-modules',
                }));
                build.onLoad({ filter: /.*/, namespace: 'vendor-modules' }, args => ({
                    contents: args.path.endsWith('machine-e2b') ? 'throw new Error("Broken provider")'
                        : args.path.endsWith('machine-railway')
                            ? 'export const PLUGIN = { manifest: { id: "happier.machine.railway", contributes: { machineProvisioners: [{ id: "railway" }] } } };'
                            : 'export const PLUGIN = { manifest: { id: "happier.machine.fly", contributes: { machineProvisioners: [{ id: "fly" }] } } }; export const ACCOUNT_ID = "fly"; export const connectedAccountRuntime = { materialize() {} };',
                }));
            },
        }] });
        const directory = await mkdtemp(join(tmpdir(), 'hosted-discovery-'));
        try {
            const bundle = join(directory, 'targets.mjs');
            await writeFile(bundle, outputFiles[0].contents);
            const { hostedMachineProvisionerTargets: targets } = await import(pathToFileURL(bundle).href);
            expect(Object.keys(targets).sort()).toEqual(Object.keys(hostedMachineProvisionerTargets).sort());
            await expect(targets['happier.machine.e2b/e2b'].load()).rejects.toMatchObject({ code: 'provider_unavailable' });
            await expect(targets['happier.machine.railway/railway'].load()).rejects.toMatchObject({ code: 'provider_unavailable' });
            await expect(targets['happier.machine.fly/fly'].load()).resolves.toMatchObject({ PLUGIN: { manifest: { id: 'happier.machine.fly' } } });
        } finally { await rm(directory, { recursive: true, force: true }); }
    });
    it('discovers bundled HTTP sandbox providers and never admits local or external plugins', async () => {
        for (const [pluginId, localId] of [
            ['happier.machine.e2b', 'e2b'],
            ['happier.machine.vercel', 'vercel'],
            ['happier.machine.fly', 'fly'],
            ['happier.machine.daytona', 'daytona'],
            ['happier.machine.freestyle', 'freestyle'],
            ['happier.machine.upstash-box', 'upstash-box'],
            ['happier.machine.agent37', 'agent37'],
            ['happier.machine.superserve', 'superserve'],
            ['happier.machine.railway', 'railway'],
            ['happier.machine.maritime', 'maritime-sandbox'],
            ['happier.machine.boat', 'boat'],
        ]) {
            const key = readHostedMachineProvisionerTargetKey(pluginId, localId);
            expect(key).not.toBeNull();
            const target = hostedMachineProvisionerTargets[key!];
            const { PLUGIN: plugin } = await target.load();
            expect(plugin.manifest.id).toBe(pluginId);
            const provisioner = plugin.manifest.contributes.machineProvisioners?.find(item => item.id === localId);
            expect(provisioner?.bootstrapTransport?.kind).toBe('native');
            expect(provisioner?.actions?.acquire).toBeTruthy();
            expect(provisioner?.reconciliation?.action).toBeTruthy();
            expect(provisioner?.bootstrapTransport?.exec).toBeTruthy();
            const policy = readHostedMachineNetworkPolicy(target, plugin);
            expect(policy.allowedOrigins.length).toBeGreaterThan(0);

        }
        expect(readHostedMachineProvisionerTargetKey('happier.machine.e2b', 'sandbox')).not.toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.vercel', 'sandbox')).not.toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.lima', 'lima')).toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.ssh', 'ssh')).toBeNull();
        expect(readHostedMachineProvisionerTargetKey('happier.machine.docker-sandboxes', 'docker-sandboxes')).toBeNull();
        expect(readHostedMachineProvisionerTargetKey('example.external', 'sandbox')).toBeNull();
    });

    it('declares only sizes the provider itself accepts', async () => {
        const sized: string[] = [];
        for (const target of new Set(Object.values(hostedMachineProvisionerTargets))) {
            const sizes = readHostedMachineProvisionerSizes(target.pluginId, target.localId);
            if (!sizes) continue;
            sized.push(target.pluginId);
            const { PLUGIN: plugin } = await target.load();
            const { launchSchema } = plugin.manifest.contributes.machineProvisioners!.find(item => item.id === target.localId)!;
            const schema = createPluginJsonSchemaZodValueAdapter(launchSchema!);
            for (const [size, choices] of Object.entries(sizes)) {
                expect(schema.safeParse(choices).success, `${target.pluginId} ${size}`).toBe(true);
            }
        }
        expect(sized).toContain('happier.machine.boat');
    });

    it.each([
        ['hetzner', 'https://api.hetzner.cloud', 'POST', 'authorization', 'Bearer fixture-token'],
        ['digitalocean', 'https://api.digitalocean.com', 'POST', 'authorization', 'Bearer fixture-token'],
        ['daytona', 'https://app.daytona.io', 'POST', 'authorization', 'Bearer fixture-token'],
        ['boat', 'https://boat.dev', 'POST', 'authorization', 'Bearer fixture-token'],
        ['fly', 'https://api.machines.dev', 'POST', 'authorization', 'FlyV1 fixture-token'],
        ['freestyle', 'https://api.freestyle.sh', 'POST', 'authorization', 'Bearer fixture-token'],
        ['railway', 'https://backboard.railway.com', 'POST', 'authorization', 'Bearer fixture-token'],
        ['upstash-box', 'https://us-east-1.box.upstash.com', 'POST', 'x-box-api-key', 'fixture-token'],
    ] as const)('uses the %s account materializer through hosted purpose HTTP', async (id, origin, method, header, expected) => {
        const pluginId = `happier.machine.${id}`;
        const key = readHostedMachineProvisionerTargetKey(pluginId, id);
        expect(key).not.toBeNull();
        const target = hostedMachineProvisionerTargets[key!];
        const provider = await target.load();
        const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
        const signal = new AbortController().signal;
        const context = createManagedMachineProviderEffectContext({ pluginId, localId: target.localId,
            ...readHostedMachineNetworkPolicy(target, provider.PLUGIN), signal, fetch,
            materialize: (...args) => materialize(...args),
        });
        const materialize = createHostedMachineMaterializer(target, provider, id === 'fly'
            ? JSON.stringify({ token: 'FlyV1 fixture-token', organizationSlug: 'my-org' }) : 'fixture-token',
        context, { resourceId: 'fixture-secret', resourceRevision: 1 });
        await expect(context.services.http.request({ url: origin + '/', method, redirect: 'error',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: target.purpose, origin,
                method, headerNames: [header] },
        })).resolves.toMatchObject({ status: 204 });
        expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get(header)).toBe(expected);
        if (id === 'fly') {
            await expect(materialize(target.purpose, { kind: 'environment', keys: ['FLY_ORGANIZATION'] }))
                .resolves.toEqual({ kind: 'environment', env: { FLY_ORGANIZATION: 'my-org' } });
        }
    });
});

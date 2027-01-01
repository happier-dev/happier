import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { setImmediate as nextIoTurn } from 'node:timers/promises';
import { join } from 'node:path';
import * as undici from 'undici/index.js';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createHostedMachineMaterializer, hostedMachineProvisionerTargets,
    readHostedMachineNetworkPolicy, readHostedMachineProvisionerSizes, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import { createManagedMachineProviderEffectContext, openManagedMachineProviderEffectHost, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';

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

vi.mock('undici/index.js', async importOriginal => {
    const runtime = await importOriginal<typeof undici>();
    return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

const hostedHttpClock: { tick(delay?: number): void } = createRequire(import.meta.url)('undici/lib/util/timers.js');

it('settles a hung hosted provider control request at the existing transport limit', async () => {
    const target = hostedMachineProvisionerTargets['happier.machine.maritime/maritime-sandbox'];
    const { PLUGIN: plugin } = await target.load();
    const arrived = Promise.withResolvers<ServerResponse>();
    const server = createServer((request, response) => {
        request.resume();
        request.on('end', () => arrived.resolve(response));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
    const native = await vi.importActual<typeof undici>('undici/index.js');
    const dispatcher = new native.Agent();
    const requestControl: typeof undici.fetch = async (input, init) => {
        expect(String(input)).toBe('https://api.maritime.sh/v1/sandboxes/guest');
        const response = await native.fetch(`http://127.0.0.1:${address.port}/sandbox`, {
            ...init, dispatcher: init?.dispatcher ?? dispatcher,
        });
        return new native.Response(response.body, { status: response.status, headers: response.headers });
    };
    vi.mocked(undici.fetch).mockImplementation(requestControl);
    const ambient = vi.spyOn(globalThis, 'fetch').mockImplementation(requestControl as unknown as typeof fetch);
    const signal = new AbortController();
    const context = createManagedMachineProviderEffectContext({
        ...target, ...readHostedMachineNetworkPolicy(target, plugin),
        signal: signal.signal, fetch: globalThis.fetch, materialize: async () => ({ kind: 'httpHeaders', headers: {} }),
    });
    const pending = context.services.http.request({ url: 'https://api.maritime.sh/v1/sandboxes/guest', method: 'DELETE', redirect: 'error' });
    const settled = pending.then(value => ({ value }), error => ({ error }));
    try {
        const response = await Promise.race([arrived.promise, settled]);
        expect(response).toBeInstanceOf(ServerResponse);
        if (!(response instanceof ServerResponse)) throw new Error('Control request did not reach provider');
        await nextIoTurn();
        await nextIoTurn();
        hostedHttpClock.tick();
        hostedHttpClock.tick(301_000);
        await nextIoTurn();
        // A transport without its idle limit would still accept this late reply.
        if (!response.destroyed) response.end('late reply');
        expect(await settled).toMatchObject({ error: { code: 'outcome_unknown' } });
        expect(signal.signal.aborted).toBe(false);
    } finally {
        signal.abort();
        await settled;
        ambient.mockRestore();
        vi.mocked(undici.fetch).mockReset();
        await dispatcher.destroy();
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

describe('Maritime preparation through hosted HTTP', () => {
    it.each(['headers', 'body', 'cancel'] as const)('handles a quiet command waiting on %s', async phase => {
        const target = hostedMachineProvisionerTargets['happier.machine.maritime/maritime-sandbox'];
        const { PLUGIN: plugin } = await target.load();
        const signal = new AbortController();
        const launch = { from: 'base', vcpu: 1, memoryMib: 1024, diskGib: 5 };
        const name = 'happier-prepared-hosted-test';
        const guestHost = 'api-builder.sb.mtm.sh';
        const arrived = Promise.withResolvers<void>();
        const command = JSON.stringify({ state: 'exited', exitCode: 0, stdout: 'Linux\nx86_64\n/home/user\n', stderr: '', truncated: false });
        const snapshot = { name, sourceSandboxId: 'builder', resources: { vcpu: 1, memoryMib: 1024, diskGib: 5 },
            storedBytes: 100, screen: 'none', createdAt: '2026-11-16T08:00:00Z' };
        let saved = false;
        let builderExists = false;
        let guestReply: ServerResponse | undefined;
        const server = createServer((request, response) => {
            request.resume();
            request.on('end', () => {
                guestReply = response;
                if (phase === 'body') response.write(command.slice(0, 5));
                arrived.resolve();
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
        const native = await vi.importActual<typeof undici>('undici/index.js');
        const ambientDispatcher = new native.Agent();
        const builder = {
            id: 'builder', name: name + '-builder', state: 'running', forEndUser: true,
            dataPlaneUrl: 'https://' + guestHost + '/v1', secret: 'sandbox-token',
        };
        const fetchProvider: typeof undici.fetch = async (input, init) => {
            const url = new URL(String(input));
            const headers = new native.Headers(init?.headers);
            if (url.hostname === guestHost) {
                expect(url.pathname).toBe('/v1/commands');
                expect(headers.get('authorization')).toBeNull();
                expect(headers.get('x-maritime-token')).toBe('sandbox-token');
                const response = await native.fetch(`http://127.0.0.1:${address.port}${url.pathname}`, {
                    ...init, dispatcher: init?.dispatcher ?? ambientDispatcher,
                });
                // Keep the advertised sandbox URL at the HTTP boundary while the
                // controlled loopback endpoint exercises the real transport.
                return new native.Response(response.body, { status: response.status, headers: response.headers });
            }
            expect(url.origin).toBe('https://api.maritime.sh');
            expect(headers.get('authorization')).toBe('Bearer account-key');
            if (url.pathname === '/v1/sandboxes' && init?.method === 'POST') {
                builderExists = true;
                return native.Response.json(builder);
            }
            if (url.pathname.endsWith('/save')) { saved = true; return native.Response.json(snapshot); }
            if (init?.method === 'DELETE') {
                builderExists = false;
                return native.Response.json({ deleted: true });
            }
            if (url.pathname.includes('/snapshots/')) return saved ? native.Response.json(snapshot)
                : native.Response.json({ code: 'snapshot_not_found' }, { status: 404 });
            if (url.pathname === '/v1/sandboxes/builder' && builderExists) return native.Response.json(builder);
            return native.Response.json({ code: 'sandbox_not_found' }, { status: 404 });
        };
        const { invoke } = openManagedMachineProviderEffectHost({
            ...target, ...readHostedMachineNetworkPolicy(target, plugin), plugin, signal: signal.signal, fetch: fetchProvider as unknown as typeof fetch,
            bindMaterializer: () => async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer account-key' } }),
        });
        const pending = invoke('prepare-build', { operationId: 'hosted-test', input: {
            launch: { provider: { pluginId: target.pluginId, localId: target.localId }, schemaVersion: 1, choices: launch },
            cli: { identity: 'release:0.3', versionId: '0.3', binaryPath: '/opt/happier/cli/happier', installScript: 'printf install', files: [] },
            setupScript: 'printf setup',
        } });
        const settled = pending.then(value => ({ value }), error => ({ error }));
        try {
            expect(await Promise.race([arrived.promise.then(() => 'waiting for command'), settled]))
                .toBe('waiting for command');
            expect(saved).toBe(false);
            await nextIoTurn();
            await nextIoTurn();
            hostedHttpClock.tick();
            hostedHttpClock.tick(270_000);
            await nextIoTurn();
            if (phase === 'cancel') {
                const disconnected = new Promise<void>(resolve => guestReply!.once('close', resolve));
                signal.abort();
                expect(await settled).toMatchObject({ value: { kind: 'unknown', code: 'maritime_preparation_unconfirmed' } });
                await disconnected;
                expect(saved).toBe(false);
            } else {
                guestReply!.end(phase === 'body' ? command.slice(5) : command);
                expect(await settled).toMatchObject({ value: { kind: 'ready' } });
                expect(saved).toBe(true);
            }
        } finally {
            signal.abort();
            await settled;
            await ambientDispatcher.destroy();
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });
});

describe('Maritime ordinary-user hosted startup', () => {
    it.each(['prepared', 'cold'] as const)('uses the guest home from its %s image', async image => {
        const target = hostedMachineProvisionerTargets['happier.machine.maritime/maritime-sandbox'];
        const { PLUGIN: plugin } = await target.load();
        const signal = new AbortController().signal;
        const preparedBinary = '/opt/happier/cli-dev/current/happier';
        const installedBinary = '/home/user/.happier/cli-dev/current/happier';
        const launch = { name: 'Sandbox', provider: { pluginId: target.pluginId, localId: target.localId }, schemaVersion: 1,
            choices: { from: 'base', vcpu: 1, memoryMib: 1024, diskGib: 5 } };
        let acquiredFrom: string | undefined;
        let installed = false;
        const native = {
            id: 'guest', name: 'happier-ordinary-user', state: 'running', forEndUser: true,
            dataPlaneUrl: 'https://api-guest.sb.mtm.sh/v1', secret: 'sandbox-token',
        };
        const key = installationKeyPairFixture(new Uint8Array(32).fill(5)).publicKey;
        const facts = JSON.stringify({ installationId: 'native-installation', installationMlDsa65Pk: encodeBase64(key, 'base64url'),
            installationXWingPk: encodeBase64(new Uint8Array(1216).fill(7), 'base64url') });
        const command = (stdout: string, exitCode = 0) => Response.json({
            state: 'exited', exitCode, stdout, stderr: '', truncated: false,
        });
        const fetchProvider: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/cli.tar.gz') return new Response('archive');
            if (url.pathname === '/v1/sandboxes' && init?.method === 'POST') {
                const body = await new Response(init.body).json();
                if (!body || typeof body !== 'object' || !('from' in body) || typeof body.from !== 'string') {
                    throw new Error('Expected a sandbox acquisition image');
                }
                acquiredFrom = body.from;
                return Response.json(native);
            }
            if (url.pathname === '/v1/sandboxes/guest') return Response.json(native);
            if (url.pathname === '/v1/files') return new Response(null, { status: 204 });
            if (url.pathname !== '/v1/commands') throw new Error('Unexpected simulated provider request: ' + url.pathname);
            const { cmd } = await new Response(init?.body).json() as { cmd: string[] };
            if (cmd[0] === 'chmod') return command('');
            const shell = (cmd[2] ?? '').replaceAll("'\\''", "'");
            const shellAnswer = (stdout: string, exitCode = 0) => command(JSON.stringify({
                exitCode, stdoutBase64: encodeBase64(Buffer.from(stdout)), stderrBase64: '',
            }));
            if (shell.includes('uname -s; uname -m;') && !shell.includes('/opt/happier/.happier')) {
                return shellAnswer('Linux\nx86_64\n/home/user\n');
            }
            // The ordinary user can read the baked binary but can create state only under its own home.
            if (!shell.includes("HAPPIER_HOME_DIR='/home/user/.happier'")) return shellAnswer('', 13);
            const stage = shell.match(/(\/home\/user\/[^'\s]+)\/bootstrap-upload\.XXXXXXXX/u);
            if (stage && !shell.includes('sha256')) return shellAnswer(stage[1] + '/bootstrap-upload.one\nversions_absent\n');
            if (shell.includes('installation-public-key')) {
                const expected = acquiredFrom === 'prepared-image' ? preparedBinary : installed ? installedBinary : '';
                return expected && shell.replaceAll("'", '').includes(expected) ? shellAnswer(facts) : shellAnswer('', 127);
            }
            if (shell.includes('/home/user/.happier/cli-dev/current')) installed = true;
            return shellAnswer('');
        };
        const execution = image === 'prepared' ? { launch: { ...launch, choices: { ...launch.choices, from: 'prepared-image' } },
            binaryPath: preparedBinary } : undefined;
        const result = await runManagedMachineProviderSandboxProvision({
            ...target, ...readHostedMachineNetworkPolicy(target, plugin), plugin, signal, fetch: fetchProvider,
            managedId: 'ordinary-user', choices: launch.choices, retention: { kind: 'until-delete' },
            reportResult: async () => {},
            bindMaterializer: () => async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer account-key' } }),
            guest: { preset: { v: 1, name: 'Sandbox', launch, ...(execution ? { preparationExecution: execution } : {}) },
                guestCli: { source: 'home-payload', line: '0.3', channel: 'publicdev',
                    payloads: [{ target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: '/v1/cli.tar.gz' }] },
                readHomeUrl: async () => 'https://home.example.test' },
        });
        expect(result.installationMlDsa65PublicKey).toEqual(key);
        expect(acquiredFrom).toBe(image === 'prepared' ? 'prepared-image' : 'base');
        expect(installed).toBe(image === 'cold');
    });
});

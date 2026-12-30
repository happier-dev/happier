import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { machineSetup } from '@happier-dev/cli-common';
import { MachineEffectInternalRequestSchema } from '@/machines/setup/effectInternalProtocol';
import type { MachineElevationSpawn } from '@/machines/adminAccess/runElevatedEffect';
import { expect, it, onTestFinished, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveInstalledMachineEffectCli } from '@/machines/adminAccess/runElevatedEffect';
import { getMachineSetupDesiredV1 } from '@happier-dev/protocol';
import { resolveMachineRecipeStepInputsV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { PLUGIN_MANIFEST as MACHINE_RECIPES_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { createOwnServerDeploymentRuntimeForHost } from './ownServerDeploymentHostRuntime';
import { createNativeCaddyRoutes } from '@/machines/reachability/nativeCaddyRoutes';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { materializeCaddyInitialConfigV1 } from './caddyRouteMaterialization';

it('names the missing deployed routing fact before native Caddy setup', () => {
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('No native acquisition for missing routing facts'); } });
    const request = { domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment,
        replicas: [], privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001 };
    expect(runtime.prepareDomainCaddy!(request)).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable',
        details: { requiredFact: 'deployed_replicas' } });
    expect(runtime.prepareDomainCaddy!({ ...request, replicas: [{ containerName: 'web-1', networkNames: [] }] }))
        .toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable', details: { requiredFact: 'replica_networks' } });
    expect(runtime.prepareDomainCaddy!({ ...request, domain: { hostname: 'collector.example.test', target: { kind: 'telemetry' } } }))
        .toMatchObject({ status: 'ready', input: { routedNetworks: [machineSetup.nativeCaddyTelemetryNetwork] } });
    const retainedCaddy = { status: 'ready', containerName: 'happier-caddy', adminSocketPath: '/run/caddy/admin.sock', networkNames: ['bridge', 'unrelated-app'], servers: [] };
    expect(runtime.prepareDomainCaddy!({ ...request, retainedCaddy,
        domain: { hostname: 'collector.example.test', target: { kind: 'telemetry' } } } as unknown as Parameters<NonNullable<typeof runtime.prepareDomainCaddy>>[0]))
        .toMatchObject({ status: 'ready', input: { routedNetworks: [machineSetup.nativeCaddyTelemetryNetwork] } });
});

// Translate the native socket namespace at the OS/HTTP boundaries. Keep real
// filesystem notifications, Unix transport and Caddy readiness beneath setup.
const caddySocketFs = vi.hoisted(() => ({ directory: '' }));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, watch: new Proxy(actual.watch, { apply(target, receiver, args) {
        const path: unknown = args[0];
        if (caddySocketFs.directory && typeof path === 'string' && path === '/run/happier-caddy') args[0] = caddySocketFs.directory;
        return Reflect.apply(target, receiver, args);
    } }) };
});
vi.mock('node:http', async importOriginal => {
    const actual = await importOriginal<typeof import('node:http')>();
    return { ...actual, request: new Proxy(actual.request, { apply(target, receiver, args) {
        const options: unknown = args[0];
        if (caddySocketFs.directory && options && typeof options === 'object' && 'socketPath' in options
            && options.socketPath === '/run/happier-caddy/admin.sock') {
            args[0] = { ...options, socketPath: `${caddySocketFs.directory}/admin.sock` };
        }
        return Reflect.apply(target, receiver, args);
    } }) };
});

const environment: DeploymentEnvironmentContentV1 = { name: 'Staging', retainPreviousDeployments: 1, bindings: [],
    definition: { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } },
    ingress: { kind: 'cloudflareTunnel' } };

it.skipIf(process.platform === 'win32').each([
    ['new', 'private'], ['new', 'public'], ['previous', 'private'], ['previous', 'public'],
    ['edited', 'private'], ['edited', 'public'],
] as const)('handles the %s Software seed when applying a %s Domain', async (source, ingress) => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'software-domain-caddy-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await Promise.all(['etc', 'var/lib', 'run'].map(path => mkdir(join(root, path), { recursive: true })));
    const daemonGroup = 'happier';
    const gid = process.getgid!();
    const backend = machineSetup.createMachineSetupNativeBackend({ platform: 'linux', readNativeInit: async () => 'systemd',
        run: async command => {
            if (command.executable !== 'getent') throw new Error('Expected only account lookup');
            return { code: 0, stdout: command.args.includes('passwd')
                ? `root:x:${process.getuid!()}:${gid}::/root:/bin/sh\n` : `${command.args.at(-1)}:x:${gid}:\n`, stderr: '' };
        } });
    const basis = { kind: 'bootstrap' as const, managedId: 'caddy-fixture', operationId: 'setup', admittedInputDigest: 'a'.repeat(64) };
    const onHost = (steps: Parameters<typeof machineSetup.checkMachineSetupEffectPlan>[0]['steps']) =>
        steps.map(step => 'path' in step ? { ...step, path: join(root, step.path) } : step);
    const recipe = MACHINE_RECIPES_MANIFEST.contributes.machineRecipes?.find(entry => entry.id === 'caddy');
    const defaultSeed = recipe?.inputHints?.fields.find(field => field.path === 'initialConfig')?.defaultValue;
    if (!recipe || typeof defaultSeed !== 'string') throw new Error('Expected the published Caddy Software seed');
    const previousSeed = '# Apps add their sites here when you deploy them.\n';
    const softwareSteps = onHost(recipe.steps.map(step => resolveMachineRecipeStepInputsV1(step,
        { initialConfig: source === 'previous' ? previousSeed : defaultSeed }, { 'daemon.primaryGroup': daemonGroup })));
    const softwarePlan = await machineSetup.checkMachineSetupEffectPlan({ basis, steps: softwareSteps, backend });
    expect(await machineSetup.applyMachineSetupEffectPlan({ plan: softwarePlan, backend })).toMatchObject({ status: 'applied' });

    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses deployed service facts'); } });
    const request = {
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup, daemonGroupId: gid,
    };
    const privateDomain = runtime.prepareDomainCaddy!({ ...request, environment });
    const domain = ingress === 'private' ? privateDomain : runtime.prepareDomainCaddy!({ ...request, environment: { ...environment, ingress: undefined } });
    if (privateDomain.status !== 'ready' || domain.status !== 'ready') throw new Error('Expected Domain setup to be ready');
    const steps = onHost(domain.steps);
    const seed = steps.find(step => step.id === 'caddy-initial-config');
    if (seed?.kind !== 'file') throw new Error('Expected the Domain seed file');
    const installed = await readFile(seed.path, 'utf8');
    const edited = `${previousSeed}# Local edit\n`;
    if (source === 'edited') await writeFile(seed.path, edited);

    const plan = await machineSetup.checkMachineSetupEffectPlan({ basis, steps, backend });
    const outcome = await machineSetup.applyMachineSetupEffectPlan({ plan, backend });
    if (source === 'edited') {
        expect(plan.nativeFacts).toContainEqual(expect.objectContaining({ stepId: seed.id, status: 'unavailable', reason: 'foreign_effect_conflict' }));
        expect(outcome.status).not.toBe('applied');
        expect(await readFile(seed.path, 'utf8')).toBe(edited);
    } else {
        expect(outcome).toMatchObject({ status: 'applied' });
        expect(installed).toBe(source === 'new' ? privateDomain.input.initialConfig : previousSeed);
        expect(await readFile(seed.path, 'utf8')).toBe(domain.input.initialConfig);
    }
});

it('retains observed public listeners while preparing a Tunnel network reconciliation', () => {
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses the admitted deployed service'); } });
    const prepared = runtime.prepareDomainCaddy!({
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } }, environment,
        replicas: [{ containerName: 'web-1', networkNames: ['new_default'] }], privateNetworks: [],
        publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1000,
        retainedCaddy: { status: 'ready', containerId: 'caddy', containerName: 'happier-caddy',
            adminSocketPath: '/run/happier-caddy/admin.sock', networkNames: [], containerOrigins: [],
            servers: [{ serverId: 'happier_public', listen: [':443'], tls: true, automaticHttpsDisabled: false,
                endpoints: [{ hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443 }] }] },
    });
    if (prepared.status !== 'ready') throw new Error('Expected shared Caddy preparation');
    expect(prepared.input.publicBindings).toEqual(expect.arrayContaining([
        expect.objectContaining({ hostPort: 80, hostAddress: '0.0.0.0' }),
        expect.objectContaining({ hostPort: 443, hostAddress: '0.0.0.0' }),
    ]));
    expect(JSON.parse(prepared.input.initialConfig).apps.http.servers.happier_public).toBeDefined();
});

it.skipIf(process.platform === 'win32').each(['public', 'tunnel'] as const)('transitions the exact retained Happier seed to %s ingress without claiming custom seed content', async ingress => {
    // macOS's temporary directory can use a symlink ancestor. The native file owner requires a physical path.
    const root = await mkdtemp(join(await realpath(tmpdir()), 'domain-caddy-seed-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    // Captured from eadc2422, 2026-11-02 #36; SHA256 c217df0245baab3a0f36d34716b201c5bc3a5ace4f2340cd0788b495b5f66ba9.
    const privateSeed = '{"admin":{"listen":"unix//run/happier-caddy/admin.sock|0660","config":{"persist":true}},"apps":{"http":{"servers":{"happier_private":{"listen":[":8080"],"automatic_https":{"disable":true},"routes":[{"handle":[{"handler":"static_response","status_code":404}],"terminal":true}],"errors":{"routes":[]}}}}}}';
    const publicSeed = JSON.stringify(materializeCaddyInitialConfigV1({ adminSocket: '/run/happier-caddy/admin.sock',
        originListen: [':8080'], publicListen: [':443'], publicHttpListen: [':80'] }));
    // Retained #75 guest seed, observed 2026-11-06; exact writer bytes, not shape-based ownership.
    expect(Buffer.byteLength(publicSeed)).toBe(782);
    expect(createHash('sha256').update(publicSeed).digest('hex')).toBe('3f37b3a617aa0eb51a90426e099d73adbfd4a3432d5d23ea4001d72cad97b6cb');
    const retainedSeed = ingress === 'public' ? privateSeed : publicSeed;
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses deployed service facts'); } });
    const prepared = runtime.prepareDomainCaddy!({
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment: { ...environment, ingress: ingress === 'public' ? undefined : environment.ingress },
        replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: process.getgid!(),
    });
    if (prepared.status !== 'ready') throw new Error('Expected public Caddy preparation');
    const produced = prepared.steps.find(step => step.kind === 'file');
    if (!produced || produced.kind !== 'file') throw new Error('Expected Caddy seed file');
    // Only the filesystem location and getent OS boundary differ from the real host.
    const step = { ...produced, path: join(root, 'initial.json') };
    const backend = machineSetup.createMachineSetupNativeBackend({ run: async command => {
        if (command.executable !== 'getent') throw new Error('Seed upgrade must not run a native service command');
        return { code: 0, stdout: command.args.includes('passwd')
            ? `root:x:${process.getuid!()}:${process.getgid!()}::/root:/bin/sh\n`
            : `happier:x:${process.getgid!()}:\n`, stderr: '' };
    } });
    const basis = { kind: 'bootstrap' as const, managedId: 'seed-fixture', operationId: 'seed-upgrade', admittedInputDigest: 'a'.repeat(64) };
    const autosave = join(root, 'config', 'caddy', 'autosave.json');
    await mkdir(join(root, 'config', 'caddy'), { recursive: true });
    await writeFile(autosave, 'retained live routes and certificate state');
    await writeFile(step.path, retainedSeed);
    await chmod(step.path, 0o600);
    const plan = await machineSetup.checkMachineSetupEffectPlan({ basis, steps: [step], backend });
    expect(plan.nativeFacts).toMatchObject([{ stepId: 'caddy-initial-config', status: 'drifted' }]);
    expect(await machineSetup.applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'applied' });
    expect(await readFile(step.path, 'utf8')).toBe(prepared.input.initialConfig);
    expect(await backend.observe(step)).toMatchObject({ status: 'satisfied' });
    expect(await readFile(autosave, 'utf8')).toBe('retained live routes and certificate state');
    const repeat = await machineSetup.checkMachineSetupEffectPlan({ basis, steps: [step], backend });
    expect(repeat.nativeFacts).toMatchObject([{ status: 'satisfied' }]);
    expect(await machineSetup.applyMachineSetupEffectPlan({ plan: repeat, backend })).toMatchObject({ status: 'applied' });

    const customSeed = retainedSeed.replace('404', '200');
    await writeFile(step.path, customSeed);
    expect(await backend.observe(step)).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    await expect(backend.apply(step)).rejects.toMatchObject({ reasonCode: 'foreign_effect_conflict' });
    expect(await readFile(step.path, 'utf8')).toBe(customSeed);
});

it('prepares a public address beside several private networks and keeps the one Caddy already serves', () => {
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses the admitted deployed service'); } });
    const network = (networkIdentity: string, address: string) => ({ provider: { kind: 'builtin' as const, id: 'tailscale' as const },
        networkIdentity, displayName: null, dnsName: null, state: 'ready' as const, addresses: [address],
        interfaceName: networkIdentity, sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null });
    const { ingress: _ingress, ...publicEnvironment } = environment;
    const request = { domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment: publicEnvironment, replicas: [{ containerName: 'web-1', networkNames: ['new_default'] }],
        privateNetworks: [network('tailnet-a', '100.70.80.90'), network('tailnet-b', '100.70.80.91')],
        publicAddress: '203.0.113.7', daemonGroup: 'happier', daemonGroupId: 1000 };
    const prepared = runtime.prepareDomainCaddy!(request);
    if (prepared.status !== 'ready') throw new Error(`Expected a public address, got ${prepared.reason}`);
    expect(prepared.input.publicBindings).toHaveLength(2);
    expect(prepared.input.privateBinding).toBeUndefined();
    expect(runtime.prepareDomainCaddy!({ ...request, retainedCaddy: { status: 'ready', containerId: 'caddy', containerName: 'happier-caddy',
        adminSocketPath: '/run/happier-caddy/admin.sock', networkNames: [], containerOrigins: [],
        servers: [{ serverId: 'happier_private', listen: [':8080'], tls: false, automaticHttpsDisabled: true,
            endpoints: [{ hostAddress: '100.70.80.91', hostPort: 8080, containerPort: 8080 }] }] } }))
        .toMatchObject({ status: 'ready', input: { privateBinding: { interfaceName: 'tailnet-b' } } });
    // Another Machine's Caddy reaches this one over a private network, so which one has to be chosen.
    expect(runtime.prepareDomainCaddy!({ ...request, environment: { ...environment,
        ingress: { kind: 'edgeCaddy', edgeMachineId: 'edge' } } }))
        .toMatchObject({ status: 'unavailable', reason: 'private_scope_unenforceable' });
});

it('assembles the Machine Caddy origin independently of the unpublished workload port', async () => {
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Domain setup must borrow the already acquired service facts'); } });
    const prepared = runtime.prepareDomainCaddy!({
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment: { ...environment, ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: [{ key: 'web', service: 'web', containerPort: 80,
            scheme: 'http', exposure: 'privateNetwork', privateNetwork: 'tailnet-a' }] } },
        replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [{ provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'tailnet-a',
            displayName: null, dnsName: null, state: 'ready', addresses: ['100.70.80.90'],
            interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null },
            { provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'tailnet-b',
                displayName: null, dnsName: null, state: 'ready', addresses: ['100.70.80.91'],
                interfaceName: 'tailscale1', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null }],
        publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001,
    });
    expect(prepared.status).toBe('ready');
    if (prepared.status !== 'ready') throw new Error('Caddy profile unavailable');
    expect(prepared.input).toMatchObject({ containerName: 'happier-caddy', originPort: 8080,
        routedNetworks: ['deployed_default'], publicBindings: [], privateBinding: {
            interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], exposure: {
                hostAddress: '100.70.80.90', hostPort: 8080, containerPort: 8080, exposure: 'privateNetwork' } } });
    const seed = JSON.parse(prepared.input.initialConfig);
    const [nativeServer, server] = Object.entries(seed.apps.http.servers)[0]!;
    const routes = createNativeCaddyRoutes({ machineId: 'machine', installationId: 'installation',
        privateKey: new Uint8Array(64), async exchange() { return { status: 200, value: structuredClone(server), etag: 'seed' }; } });
    expect(await routes.observe({ placement: { serverId: 'home', accountId: 'owner', environmentId: 'environment',
        targetLinkId: 'link', domainId: 'domain', machineId: 'machine', installationId: 'installation',
        actionOperationId: 'operation', requestId: 'request', nativeServer },
        route: { domainId: 'domain', domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 },
            healthCheck: { path: '/healthz', expectStatus: 200 } },
            listener: 'privateOrigin' } })).toEqual({ kind: 'absent' });
    expect(JSON.parse(prepared.input.initialConfig)).toEqual({
        admin: { listen: 'unix//run/happier-caddy/admin.sock|0660', config: { persist: true } },
        apps: { http: { servers: { happier_private: { listen: [':8080'], automatic_https: { disable: true },
            routes: [{ handle: [{ handler: 'static_response', status_code: 404 }], terminal: true }], errors: { routes: [] } } } } },
    });
    expect(prepared.steps).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'directory', path: '/var/lib/happier/caddy/data' }),
        expect.objectContaining({ kind: 'directory', path: '/var/lib/happier/caddy/config' }),
        expect.objectContaining({ kind: 'directory', path: '/run/happier-caddy', group: 'happier', mode: 0o750 }),
        expect.objectContaining({ kind: 'file', path: '/var/lib/happier/caddy/initial.json' }),
    ]));
    const containerOnly = runtime.prepareDomainCaddy!({ domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment: environment, replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001 });
    expect(containerOnly).toMatchObject({ status: 'ready', input: { originPort: 8080, publicBindings: [] } });
    if (containerOnly.status === 'ready') expect(containerOnly.input.privateBinding).toBeUndefined();
    const offlinePrivate = runtime.prepareDomainCaddy!({ domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment: { ...environment, ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: [{ key: 'web', service: 'web', containerPort: 80,
            scheme: 'http', exposure: 'privateNetwork', privateNetwork: 'tailnet-a' }] } },
        replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001 });
    expect(offlinePrivate).toMatchObject({ status: 'ready', input: { originPort: 8080, publicBindings: [] } });
    if (offlinePrivate.status === 'ready') expect(offlinePrivate.input.privateBinding).toBeUndefined();

});

it.each(['none', 'preauthorized'] as const)('preserves the Caddy administrator refusal and Machine guidance for %s', async mode => {
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses the deployed service facts'); } });
    const prepared = runtime.prepareDomainCaddy!({
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment: { ...environment, ingress: undefined }, replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001,
    });
    expect(prepared.status).toBe('ready');
    if (prepared.status !== 'ready') throw new Error('No ingress is required for the native Caddy origin');
    let nativeEffects = 0;
    await expect(prepared.ensure({
        setup: {
            readDesired: () => getMachineSetupDesiredV1({
                read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
                compareAndSwap: async () => { throw new Error('Setup discovery cannot change desired policy'); },
            }),
            elevation: {
                readPolicy: async () => ({ version: 1, mode }),
                observe: async () => {
                    if (mode === 'none') throw new Error('Off refuses before native privilege observation');
                    return { version: 1, observedAt: 0, daemonUid: 1001, daemonUsername: 'fixture',
                        daemonIdentity: 'nonRoot', passwordlessSudoToRoot: 'denied', managedDropIn: 'absent',
                        rootEquivalentGroups: [], tailscaledOperator: { authorization: 'unknown' } };
                },
                spawn: () => { nativeEffects++; throw new Error('The refused operation cannot elevate'); },
            },
        },
        context: { actionRequestId: 'no-ingress-admin-none' }, actionId: 'deployments.domains.add',
        installationId: 'installation', dockerEngineId: 'engine', signal: new AbortController().signal,
        async run() { nativeEffects++; throw new Error('None cannot mutate Docker'); },
    })).rejects.toMatchObject(mode === 'none' ? { code: 'mode_none', details: {} } : {
        code: 'not_preauthorized',
        details: { preauthorizationIssue: { cause: 'sudo_denied',
            remedy: { kind: 'console', where: 'target_machine_console',
                command: expect.any(String), sudoersRule: expect.any(String) } } },
    });
    expect(nativeEffects).toBe(0);
});


it.skipIf(process.platform === 'win32').each(['preauthorized', 'ask', 'failed-setup'] as const)('runs the canonical Caddy setup and native container leaf with %s administrator access', async mode => {
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: `machine-${mode}`,
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses deployed service facts'); } });
    const prepared = runtime.prepareDomainCaddy!({
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment, replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001,
    });
    if (prepared.status !== 'ready') throw new Error('Expected the container Caddy leaf');
    const socketDirectory = await mkdtemp('/tmp/hcr-');
    caddySocketFs.directory = socketDirectory;
    const server = createServer((_request, response) => response.end(prepared.input.initialConfig));
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(join(socketDirectory, 'admin.sock'), resolve); });
    onTestFinished(async () => {
        caddySocketFs.directory = '';
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await rm(socketDirectory, { recursive: true, force: true });
    });
    let prompts = 0;
    const failures: unknown[] = [];
    const dockerCommands: string[][] = [];
    // Sudo streams and native filesystem state are OS boundaries. Both setup
    // interpreters, plan matching, admission and Caddy container effects are real.
    const backend: machineSetup.MachineSetupBackend = {
        async observe(step) { return { stepId: step.id, status: 'satisfied', facts: { installed: true } }; },
        async apply() { throw new Error('The native setup directories are already satisfied'); },
    };
    const spawn: MachineElevationSpawn = () => {
        const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
        const settled = (async () => {
            const lines = createInterface({ input: stdin });
            const frames = lines[Symbol.asyncIterator]();
            try {
                if (mode === 'ask') {
                    stderr.write('[happier-sudo-password:operator]\n');
                    const password = await frames.next();
                    expect(password.value).toBe('one-use-password');
                }
                stdout.write(JSON.stringify({ type: 'ready' }) + '\n');
                const frame = await frames.next();
                const request = MachineEffectInternalRequestSchema.parse(JSON.parse(frame.value!));
                if (request.mode !== 'check' || !('steps' in request)) throw new Error('Expected setup CHECK');
                const plan = await machineSetup.checkMachineSetupEffectPlan({ basis: request.basis, steps: request.steps, backend });
                stdout.write(JSON.stringify({ type: 'result', result: { status: 'checked', plan } }) + '\n');
                const next = await frames.next();
                const apply = MachineEffectInternalRequestSchema.parse(JSON.parse(next.value!));
                if (apply.mode !== 'apply' || !('plans' in apply)) throw new Error('Expected setup APPLY');
                if (mode === 'failed-setup') {
                    stdout.write(JSON.stringify({ type: 'progress', stepId: 'caddy-state-directory', phase: 'apply', status: 'started' }) + '\n');
                    stdout.write(JSON.stringify({ type: 'result', result: { status: 'failed', reason: 'required_fact_unavailable',
                        requiredFact: 'administratorIdentity',
                        completedStepIds: [], daemonRestartRequired: false } }) + '\n');
                    return { code: 1, signal: null };
                }
                const result = await machineSetup.applyMachineSetupEffectPlans({ plans: apply.plans, backend });
                stdout.write(JSON.stringify({ type: 'result', result }) + '\n');
                return { code: 0, signal: null };
            } catch (error) { failures.push(error); return { code: 1, signal: null }; }
            finally { lines.close(); stdout.end(); stderr.end(); }
        })();
        return { stdin, stdout, stderr, settled, terminate: async () => { stdin.destroy(); await settled; } };
    };
    const result = prepared.ensure({
        setup: { readDesired: () => getMachineSetupDesiredV1({
            read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
            compareAndSwap: async () => { throw new Error('Discovery cannot change desired policy'); },
        }), elevation: {
            readPolicy: async () => mode === 'ask' ? { version: 1, mode, administratorUsername: 'operator' } : { version: 1, mode: 'preauthorized' },
            observe: async () => ({ version: 1, observedAt: 0, daemonUid: 1001, daemonUsername: 'happier',
                daemonIdentity: 'nonRoot', rootEquivalentGroups: [], passwordlessSudoToRoot: 'allowed',
                managedDropIn: 'valid', tailscaledOperator: { authorization: 'unknown' } }),
            prompt: async () => { prompts++; return { password: 'one-use-password' }; }, spawn,
        } },
        context: { actionRequestId: `domain-${mode}` }, actionId: 'deployments.domains.add',
        installationId: 'installation', dockerEngineId: `engine-${mode}`, signal: new AbortController().signal,
        async run(command) {
            dockerCommands.push([...command.args]);
            if (command.args[0] === 'container' && command.args[1] === 'ls') return { code: 0, stdout: '', stderr: '' };
            if (command.args[0] === 'container' && command.args[1] === 'create') return { code: 0, stdout: 'owned-caddy', stderr: '' };
            if (command.args[0] === 'container' && command.args[1] === 'start') return { code: 0, stdout: 'owned-caddy', stderr: '' };
            if (command.args[0] === 'container' && command.args[1] === 'wait') return new Promise(resolve => {
                const abort = () => resolve({ code: 1, stdout: '', stderr: '' });
                if (command.signal?.aborted) abort();
                else command.signal?.addEventListener('abort', abort, { once: true });
            });
            throw new Error('Unexpected Docker command');
        },
    });
    if (mode === 'failed-setup') {
        await expect(result).rejects.toMatchObject({ code: 'native_effect_failed', details: {
            failure: { kind: 'native_effect_failed', reason: 'required_fact_unavailable', requiredFact: 'administratorIdentity',
                remedy: expect.stringContaining('administratorIdentity') }, remedy: expect.stringContaining('administratorIdentity'),
        } });
        expect(dockerCommands).toEqual([]);
        return;
    }
    expect(failures).toEqual([]);
    expect(await result).toEqual({ status: 'ready', containerId: 'owned-caddy' });
    expect(prompts).toBe(mode === 'ask' ? 1 : 0);
    expect(dockerCommands.find(args => args[1] === 'create')).toEqual(expect.arrayContaining([
        '--restart', 'unless-stopped', 'caddy', 'run', '--resume',
    ]));
    expect(dockerCommands.flat()).not.toContain('--publish');
});


it('retains the managed CLI install recovery when preauthorization has no usable native executable', async () => {
    const installHome = await mkdtemp(join(tmpdir(), 'domain-caddy-no-cli-'));
    vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', installHome);
    onTestFinished(async () => { vi.unstubAllEnvs(); await rm(installHome, { recursive: true, force: true }); });
    const runtime = createOwnServerDeploymentRuntimeForHost({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine-missing-cli',
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        async acquirePluginRuntimeRegistryLease() { throw new Error('Uses deployed service facts'); } });
    const prepared = runtime.prepareDomainCaddy!({
        domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 80 } },
        environment, replicas: [{ containerName: 'deployed-web-1', networkNames: ['deployed_default'] }],
        privateNetworks: [], publicAddress: '0.0.0.0', daemonGroup: 'happier', daemonGroupId: 1001,
    });
    if (prepared.status !== 'ready') throw new Error('Expected the container Caddy leaf');
    await expect(prepared.ensure({
        setup: { readDesired: () => getMachineSetupDesiredV1({
            read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 0 }),
            compareAndSwap: async () => { throw new Error('Discovery cannot change desired policy'); },
        }), elevation: {
            readPolicy: async () => ({ version: 1, mode: 'preauthorized' }),
            observe: async () => ({ version: 1, observedAt: 0, daemonUid: 1001, daemonUsername: 'happier',
                daemonIdentity: 'nonRoot', rootEquivalentGroups: [], passwordlessSudoToRoot: 'allowed',
                managedDropIn: 'valid', tailscaledOperator: { authorization: 'unknown' } }),
        } },
        context: { actionRequestId: 'domain-missing-cli' }, actionId: 'deployments.domains.add',
        installationId: 'installation', dockerEngineId: 'engine-missing-cli', signal: new AbortController().signal,
        async run() { throw new Error('No Docker mutation without a usable native executable'); },
    })).rejects.toMatchObject({ code: 'managed_cli_unavailable', details: {
        recovery: { kind: 'install_managed_cli', executablePath: resolveInstalledMachineEffectCli() },
    } });
});

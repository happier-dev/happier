import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { createNativeComposeLifecycle, removeWitnessedContainers } from './nativeComposeLifecycle';
import { readColdNativeComposeTargetsForHost } from './nativeComposeDiscovery';
import { readNativeComposeEngine } from './nativeComposeEngine';
import { createNativeComposeImageIdentity } from './nativeComposeImageIdentity';
import { createMachineServicesRuntime } from './machineServices';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';

const target = { deploymentRoot: '/deployments', environmentId: 'environment', environmentInstanceId: 'instance',
    projectName: 'project', composeService: 'web' };
const malformed = '{"PRIVATE_VALUE":"private-container-secret",';

describe('native Compose local failure diagnostics', () => {
    afterEach(() => vi.restoreAllMocks());

    it('withholds arbitrary native error codes while retaining a safe engine refusal cause', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        await expect(readNativeComposeEngine({ command: '/docker', prefix: [], cwd: '/release', env: {}, io: {
            async run() { throw Object.assign(new Error('private engine text'), { code: 'private_engine_secret' }); },
        } })).rejects.toMatchObject({ code: 'native_tool_unavailable' });
        expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            phase: 'native_compose.engine.read', errorClass: 'Error', errorCode: null, httpStatus: null,
        }));
        expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private_engine_secret');
    });

    it('retains the native engine IO cause before projecting its existing prerequisite refusal', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        await expect(readNativeComposeEngine({ command: '/docker', prefix: [], cwd: '/release', env: {}, io: {
            async run() { throw Object.assign(new Error('private engine text'), { code: 'ECONNREFUSED' }); },
        } })).rejects.toMatchObject({ code: 'native_tool_unavailable' });
        expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            phase: 'native_compose.engine.read', errorClass: 'Error', errorCode: 'ECONNREFUSED', httpStatus: null,
        }));
        expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private engine text');
    });

    it('retains invalid native image JSON causes before the existing identity refusal', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const images = createNativeComposeImageIdentity({ directory: async () => '/unused',
            async run() { return { exitCode: 0, stdout: malformed }; } });
        await expect(images.readLocalImage('image')).rejects.toMatchObject({ code: 'native_failed' });
        expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            phase: 'native_compose.image.parse', errorClass: 'SyntaxError', errorCode: null, httpStatus: null,
        }));
        expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-container-secret');
    });

    it('refuses a malformed watch candidate without mutating a watch or logging its content', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const target = { serverId: 'home', machineId: 'machine' };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => ({ status: 'unavailable' }),
            captureMetadataPort: () => ({ read: async () => ({ status: 'unavailable' }),
                compareAndSwap: async () => { throw new Error('Malformed watch must not reach metadata mutation'); } }) });
        try {
            expect(await runtime.execute({ actionId: 'machines.services.watch', context: { surface: 'cli', authority: 'present_user' },
                input: { ...target, candidateId: malformed, expectedRevision: 'a'.repeat(64), lifecyclePurpose: 'deployment' } }))
                .toEqual({ kind: 'unavailable', reason: 'unavailable' });
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-container-secret');
        } finally { await runtime.dispose(); await fixture.dispose(); }
    });

    it('decodes one inspection for all services while preserving each retained source', async () => {
        const deploymentRoot = resolve('deployments');
        const specs = Array.from({ length: 5 }, (_, index) => {
            const deploymentId = `release-${index}`;
            return { service: `service-${index}`, deploymentId, id: (index + 1).toString().repeat(64),
                sourcePath: join(deploymentRoot, 'instance', 'releases', deploymentId) };
        });
        const inspection = JSON.stringify(specs.map(spec => ({ Id: spec.id, Config: { Labels: {
            'com.docker.compose.project': 'project', 'com.docker.compose.service': spec.service,
            'com.docker.compose.project.working_dir': spec.sourcePath,
        } }, State: { Status: 'running' }, NetworkSettings: { Ports: {} } })));
        const decode = vi.spyOn(JSON, 'parse');
        const targets = await readColdNativeComposeTargetsForHost({ ...target, deploymentRoot,
            composeServices: [...specs.map(spec => spec.service), 'retired'],
            async run(args) { return { exitCode: 0, stdout: args[0] === 'ps' ? specs.map(spec => spec.id).join('\n') : inspection }; },
        });
        expect(targets).toMatchObject([...specs.map(spec => ({ environmentId: 'environment', deploymentId: spec.deploymentId,
            sourcePath: spec.sourcePath, project: 'project', containerIds: [spec.id], configuration: undefined })), null]);
        expect(decode.mock.calls.filter(([value]) => value === inspection)).toHaveLength(1);
    });

    it('keeps scaling restrictions visible in a cold observation without exposing mount paths', async () => {
        const deploymentRoot = resolve('deployments');
        const sourcePath = join(deploymentRoot, 'instance', 'releases', 'release');
        const specs = [
            { name: 'host', host: { NetworkMode: 'host' }, mounts: [], refusal: 'host_network' },
            { name: 'fixed', host: { PortBindings: { '80/tcp': [{ HostPort: '8080' }] } }, mounts: [], refusal: 'fixed_host_port' },
            { name: 'dynamic', host: { PortBindings: { '80/tcp': [{ HostPort: '' }] } }, mounts: [], refusal: undefined },
            { name: 'disk', host: {}, mounts: [{ Type: 'volume', Destination: '/private-data', RW: true }], refusal: 'writable_volume' },
        ].map((spec, index) => ({ ...spec, id: (index + 1).toString().repeat(64) }));
        const inspection = JSON.stringify(specs.map(spec => ({
            Id: spec.id, HostConfig: spec.host, Mounts: spec.mounts, NetworkSettings: { Ports: {} },
            State: { Status: 'running' }, Config: { Labels: { 'com.docker.compose.project': 'project',
                'com.docker.compose.service': spec.name, 'com.docker.compose.project.working_dir': sourcePath } },
        })));
        const results = await readColdNativeComposeTargetsForHost({ ...target, deploymentRoot, composeServices: specs.map(spec => spec.name),
            async run(args) { return { exitCode: 0, stdout: args[0] === 'ps' ? specs.map(spec => spec.id).join('\n') : inspection }; },
        });
        expect(results?.map(result => result?.configuration?.copiesUnavailable)).toEqual(specs.map(spec => spec.refusal));
        expect(JSON.stringify(results)).not.toContain('/private-data');
    });

    it('recovers and reads logs for the regular replica while cleanup still sees one-offs', async () => {
        const deploymentRoot = resolve('deployments');
        const sourcePath = join(deploymentRoot, 'instance', 'releases', 'release');
        const specs = [
            { id: 'a'.repeat(64), status: 'running', oneOff: 'False', text: 'replica output' },
            { id: 'b'.repeat(64), status: 'exited', oneOff: 'True', text: 'finished one-off output' },
            { id: 'c'.repeat(64), status: 'running', oneOff: 'True', text: 'running one-off output' },
        ];
        let inventory = specs;
        const run = async (args: readonly string[]) => {
            if (args[0] === 'container' && args[1] === 'rm') {
                inventory = inventory.filter(row => !args.includes(row.id));
            }
            const stdout = args[0] === 'ps' ? inventory.map(row => row.id).join('\n')
                : args[0] === 'inspect' ? JSON.stringify(inventory.filter(row => args.includes(row.id)).map(row => ({
                    Id: row.id, Config: { Labels: { 'com.docker.compose.project': 'project',
                        'com.docker.compose.service': 'web', 'com.docker.compose.oneoff': row.oneOff,
                        'com.docker.compose.project.working_dir': sourcePath } },
                    State: { Status: row.status, ...(row.status === 'running' ? { Health: { Status: 'healthy' } } : {}) },
                    NetworkSettings: { Ports: {} },
                }))) : '';
            return { exitCode: 0, stdout };
        };
        const [recovered] = await readColdNativeComposeTargetsForHost({ ...target, deploymentRoot, composeServices: ['web'], run }) ?? [];
        if (!recovered) throw new Error('Expected a retained replica');
        const args = ['compose', '--project-name', recovered.project, 'up', 'web'];
        const capture = createNativeComposeLifecycle({ args, engineId: 'engine', environment: { composeService: 'web', containerIds: recovered.containerIds },
            io: { async run(request) {
                if (request.args[0] === 'info') return { exitCode: 0, stdout: JSON.stringify({ ID: 'engine', OSType: 'linux', Architecture: 'x86_64' }) };
                if (request.args[0] === 'logs') {
                    const row = specs.find(row => row.id === request.args.at(-1));
                    if (!row) throw new Error('Unexpected log target');
                    request.output?.onChunk('stdout', Buffer.from(row.text));
                    return { exitCode: 0, stdout: '' };
                }
                return run(request.args);
            } } });
        const redaction = createProviderRedactionLease({ values: [] });
        capture.bindLaunch({ command: '/docker', args, cwd: sourcePath, env: {}, secretRedactionLease: redaction, release() {} });
        try {
            expect(await capture.lifecycle.inspect()).toMatchObject({ phase: 'running', readiness: 'ready' });
            expect(await capture.lifecycle.logs?.({ kind: 'read', maxBytes: 100 })).toMatchObject({
                kind: 'page', page: { text: 'replica output' },
            });
            expect(await removeWitnessedContainers({ ids: specs.slice(1).map(row => row.id), project: 'project', services: ['web'], run })).toBe(true);
            expect(inventory.map(row => row.id)).toEqual([specs[0]!.id]);
            inventory = specs;
            expect(await capture.lifecycle.remove?.()).toMatchObject({ status: 'stopped' });
            expect(inventory).toEqual([]);
        } finally { redaction.close(); }
    });

    it('retains malformed cold inspection causes while keeping observation unavailable and output private', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        expect(await readColdNativeComposeTargetsForHost({ ...target, composeServices: ['web'],
            async run(args) { return { exitCode: 0, stdout: args[0] === 'ps' ? 'a'.repeat(64) : malformed }; } })).toBeNull();
        expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            phase: 'native_compose.discovery.parse', errorClass: 'SyntaxError', errorCode: null, httpStatus: null,
        }));
        expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-container-secret');
    });

    it('retains native inspection transport causes without turning an unknown observation into success', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const capture = createNativeComposeLifecycle({ args: ['compose', '--project-name', 'project', 'up', 'web'], io: {
            async run() { throw Object.assign(new Error('private inspection text'), { code: 'ECONNREFUSED' }); },
        } });
        capture.bindLaunch({ command: '/docker', args: ['compose', '--project-name', 'project', 'up', 'web'], cwd: '/release', env: {}, release() {} });
        expect(await capture.lifecycle.inspect()).toMatchObject({ phase: 'unknown' });
        expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            phase: 'native_compose.inspect', errorClass: 'Error', errorCode: 'ECONNREFUSED', httpStatus: null,
        }));
        expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private inspection text');
    });

    it('retains accounting parse and transport causes after observing the native generation', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const id = 'a'.repeat(64);
        const args = ['compose', '--project-name', 'project', 'up', 'web'];
        const row = { Id: id, Config: { Labels: { 'com.docker.compose.project': 'project', 'com.docker.compose.service': 'web' } },
            State: { Status: 'running' }, NetworkSettings: { Ports: {} } };
        let failure: Error | undefined;
        const capture = createNativeComposeLifecycle({ args, engineId: 'engine', environment: { composeService: 'web', containerIds: [id] }, io: {
            async events() { return { async dispose() {} }; },
            async run(request) {
                if (request.args.includes('stats')) {
                    if (failure) throw failure;
                    return { exitCode: 0, stdout: malformed };
                }
                return { exitCode: 0, stdout: JSON.stringify([row]) };
            },
        } });
        capture.bindLaunch({ command: '/docker', args, cwd: '/release', env: {}, release() {} });
        const subscription = await capture.lifecycle.observe!(() => {});
        try {
            expect(await capture.lifecycle.readAccounting!()).toEqual({ kind: 'unavailable', reason: 'unavailable' });
            expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                phase: 'native_compose.accounting.parse', errorClass: 'SyntaxError', errorCode: null, httpStatus: null,
            }));
            diagnostic.mockClear();
            failure = Object.assign(new Error('private accounting text'), { code: 'EIO' });
            expect(await capture.lifecycle.readAccounting!()).toEqual({ kind: 'unavailable', reason: 'unavailable' });
            expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                phase: 'native_compose.accounting', errorClass: 'Error', errorCode: 'EIO', httpStatus: null,
            }));
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private accounting text');
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-container-secret');
        } finally { await subscription.dispose(); }
    });
});

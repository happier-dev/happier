import { dockerLogFrame, dockerLogHeaders } from './dockerLogBoundary.testkit';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MachineServicesDiscoveryResultV1Schema, MachineServicesListResultV1Schema,
    type MachineMetadataFieldReadV1, type MachineMetadataFieldPortV1 } from '@happier-dev/protocol';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createDeploymentSourceMaterializationPort } from '@/deployments/targets/ownServer/exactCommitRelease';
import { createScmBackendRegistry } from '@/scm/registry';
import { createMachineServicesRuntime } from './machineServices';

describe('bundled Compose Machine services', () => {
    it.skipIf(process.platform === 'win32')('discovers, watches and controls only existing native project members through installed admission and real Exec', async ({ onTestFailed }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-bundled-compose-'));
        const callsPath = join(root, 'calls.jsonl');
        let stage = 'fixture setup';
        let lastCalls: string[] = [];
        async function readCalls(): Promise<string[]> {
            return (await readFile(callsPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
        }
        onTestFailed(async () => {
            const currentCalls = await readCalls();
            console.error('Bundled Compose fixture stage', stage, currentCalls.length ? currentCalls : lastCalls);
        });
        const statePath = join(root, 'native-state.json');
        const executablePath = join(root, 'docker');
        const containerIds = ['a'.repeat(64), 'b'.repeat(64)];
        const native = { engineId: 'engine-a', project: 'existing-production', state: 'running' };
        await writeFile(statePath, JSON.stringify(native));
        // Genuine OS/Docker boundary only. The installed tool resolver, plugin
        // activation, Exec admission, subprocess settlement and watch owner are real.
        await writeFile(executablePath, `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
const state=JSON.parse(fs.readFileSync(${JSON.stringify(statePath)},'utf8'));
fs.appendFileSync(${JSON.stringify(callsPath)},JSON.stringify(args)+'\\n');
const ids=${JSON.stringify(containerIds)};
if(args.includes('info')) process.stdout.write(args.includes('{{.ID}}')?state.engineId:JSON.stringify({ID:state.engineId,OSType:'linux',Architecture:'x86_64'}));
else if(args[0]==='ps') process.stdout.write(ids.join('\\n')+'\\n');
else if(args[0]==='inspect') process.stdout.write(JSON.stringify(ids.map((id,index)=>({Id:id,Image:'sha256:'+'c'.repeat(64),Config:{Labels:{'com.docker.compose.project':state.project,'com.docker.compose.service':index?'worker':'web','com.docker.compose.oneoff':'False'}},State:{Status:state.state,Health:{Status:'healthy'}},NetworkSettings:{Ports:{}},Mounts:[]}))));
else if(args[0]==='system'&&args[1]==='dial-stdio') {
    const frame = ${dockerLogFrame.toString()};
    process.stdin.once('data', request => {
        const url = new URL(request.toString().split(' ')[1], 'http://docker');
        const id = url.pathname.split('/')[2];
        if (!ids.includes(id) || !url.pathname.endsWith('/logs') || url.searchParams.get('stdout') !== '1'
            || url.searchParams.get('stderr') !== '1') { process.exitCode = 20; return; }
        fs.appendFileSync(${JSON.stringify(callsPath)},JSON.stringify([url.pathname, url.searchParams.get('tail'), url.searchParams.get('follow')])+'\\n');
        process.stdout.write(${JSON.stringify(dockerLogHeaders)});
        process.stdout.write(frame('stdout','native '+id.slice(0,1)+' log\\n'));
        process.stdout.write(frame('stderr','native '+id.slice(0,1)+' stderr\\n'));
        process.stdout.end(frame('stdout','native '+id.slice(0,1)+' tail\\n'));
        process.stdin.destroy();
    });
}
else if(['start','stop','restart'].includes(args[0])) fs.writeFileSync(${JSON.stringify(statePath)},JSON.stringify({...state,state:args[0]==='stop'?'exited':'running'}));
else if(['up','down','run','build','pull'].some(verb=>args.includes(verb))){fs.writeFileSync(${JSON.stringify(statePath)},JSON.stringify({...state,state:'MUTATED'}));process.exitCode=18;}
else process.exitCode=19;
`, { mode: 0o700 });
        await chmod(executablePath, 0o700);
        vi.stubEnv('PATH', `${root}:${process.env.PATH ?? ''}`);
        const target = { serverId: 'home', machineId: 'machine' };
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        const adapter = { pluginId: 'happier.machine.services', localId: 'compose' };
        let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1, metadata: { displayName: 'Original' } };
        const port: MachineMetadataFieldPortV1 = { read: async () => metadata, compareAndSwap: async input => {
            if (metadata.status !== 'ready') return metadata;
            if (metadata.metadataVersion !== input.expectedMetadataVersion) return { ...metadata, status: 'conflict' };
            metadata = { status: 'ready', metadataVersion: metadata.metadataVersion + 1, metadata: input.metadata };
            return { ...metadata, status: 'applied' };
        } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata, captureMetadataPort: () => port });
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        let environmentHandle: Readonly<{ dispose(): Promise<void> }> | undefined;
        try {
            stage = 'plugin admission';
            fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'] } });
            stage = 'Compose discovery';
            const discovered = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
                actionId: 'machines.services.discovery', input: { ...target, adapter }, context,
            }));
            expect(discovered).toMatchObject({ kind: 'snapshot', failures: [], candidates: [{
                adapter, name: native.project, nativeResourceId: JSON.stringify([native.engineId, native.project]),
                observation: { phase: 'running', readiness: 'ready' },
            }] });
            if (process.platform === 'linux') {
                stage = 'partial discovery';
                const originalPath = process.env.PATH;
                vi.stubEnv('PATH', root);
                try {
                    const partial = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
                        actionId: 'machines.services.discovery', input: target, context,
                    }));
                    expect(partial).toMatchObject({ kind: 'snapshot', candidates: [{ adapter, name: native.project }],
                        failures: [{ adapter: { pluginId: adapter.pluginId, localId: 'systemd' }, code: 'systemd_tool_unavailable' }],
                    });
                } finally {
                    vi.stubEnv('PATH', originalPath);
                }
            }
            if (discovered.kind !== 'snapshot' || discovered.candidates.length !== 1) throw new Error('Expected one native Compose project');
            const candidate = discovered.candidates[0]!;
            stage = 'watch and list';
            const beforeWatch = (await readFile(callsPath, 'utf8')).length;
            expect(await runtime.execute({ actionId: 'machines.services.watch', context, input: { ...target,
                candidateId: candidate.candidateId, expectedRevision: candidate.revision, lifecyclePurpose: 'deployment',
            } })).toMatchObject({ kind: 'applied' });
            const watchCalls = (await readFile(callsPath, 'utf8')).slice(beforeWatch).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
            // One admission scan supplies establishment; no second per-watch engine/container scan.
            expect(watchCalls.filter(args => args[0] === 'info')).toHaveLength(1);
            expect(watchCalls.filter(args => args[0] === 'ps')).toHaveLength(1);
            expect(watchCalls.filter(args => args[0] === 'inspect')).toHaveLength(1);
            const listed = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
            expect(listed).toMatchObject({ kind: 'snapshot', services: [{ authority: 'machine',
                capabilities: { start: true, stop: true, restart: true, logs: true }, native: { phase: 'running', displayName: native.project },
            }] });
            const selected = await fixture.registry.resolveProjectNativeAdapter(adapter, 'nativeServiceLifecycle');
            if (selected.kind !== 'ready') throw new Error('Compose lifecycle did not activate');
            const captured = selected.lease.captureNativeServiceLifecycle(candidate, { machine: target });
            if (captured.kind !== 'ready') throw new Error('Compose lifecycle did not capture');
            try {
                stage = 'stop, start and restart';
                const handle = fixture.registry.projectManagedServices.listMachineServices()[0]!;
                expect(await handle.controlNative('stop', { operation: { operationId: 'native-stop', kind: 'serviceControl' } }))
                    .toMatchObject({ kind: 'observed', state: 'stopped' });
                expect(await handle.controlNative('start', { operation: { operationId: 'native-start', kind: 'serviceControl' } }))
                    .toMatchObject({ kind: 'observed', state: 'healthy' });
                expect(await handle.controlNative('restart', { operation: { operationId: 'native-restart', kind: 'serviceControl' } }))
                    .toMatchObject({ kind: 'observed', state: 'healthy' });
                stage = 'bounded log reads';
                expect(await captured.lifecycle.logs!(candidate, { kind: 'read', maxBytes: 128 }))
                    .toMatchObject({ kind: 'page', page: { text: expect.stringContaining('native a log\nnative a stderr\nnative a tail\n') } });
                const bounded = await captured.lifecycle.logs!(candidate, { kind: 'read', maxBytes: 5 });
                expect(bounded).toMatchObject({ kind: 'page', page: { truncated: true } });
                if (bounded.kind !== 'page') throw new Error('Expected a bounded native log page');
                expect(Buffer.byteLength(bounded.page.text)).toBeLessThanOrEqual(5);
                const callsBeforeFollow = await readFile(callsPath, 'utf8');
                const follow: unknown[] = [];
                const ended = Promise.withResolvers<void>();
                stage = 'log follow admission';
                const subscription = await captured.lifecycle.logs!(candidate, { kind: 'watch', maxBytes: 128,
                    emit: value => { follow.push(value); if (value.kind === 'unavailable') ended.resolve(); } });
                try {
                    stage = 'log follow settlement';
                    await ended.promise;
                    expect(follow).toContainEqual(expect.objectContaining({ kind: 'page', page: expect.objectContaining({
                        sourceRevision: JSON.stringify(containerIds), text: expect.stringMatching(/native [ab] log/),
                        nextCursor: null, truncated: false,
                    }) }));
                    expect(follow.at(-1)).toEqual({ kind: 'unavailable', reason: 'unavailable' });
                } finally { await subscription.dispose(); }
                const followedCalls = (await readFile(callsPath, 'utf8')).slice(callsBeforeFollow.length)
                    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
                expect(followedCalls.filter(args => args[0]?.endsWith('/logs')).sort())
                    .toEqual(containerIds.map(id => [`/containers/${id}/logs`, '0', '1']).sort());
                stage = 'foreign engine refusal';
                await writeFile(statePath, JSON.stringify({ ...native, engineId: 'other-engine' }));
                const callsBeforeForeignEngine = await readFile(callsPath, 'utf8');
                for (const verb of ['start', 'stop'] as const) {
                    await expect(handle.controlNative(verb, { operation: { operationId: `foreign-engine-${verb}`, kind: 'serviceControl' } }))
                        .rejects.toMatchObject({ code: 'compose_service_unavailable' });
                }
                const foreignEngineCalls = (await readFile(callsPath, 'utf8')).slice(callsBeforeForeignEngine.length)
                    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
                expect(foreignEngineCalls.some(args => ['start', 'stop', 'restart'].includes(args[0]!))).toBe(false);
                expect(await captured.lifecycle.inspect(candidate)).toMatchObject({ phase: 'unknown' });
                expect(await captured.lifecycle.logs!(candidate, { kind: 'read', maxBytes: 128 }))
                    .toMatchObject({ kind: 'unavailable' });
                await writeFile(statePath, JSON.stringify(native));
            } finally { await captured.release(); }
            if (listed.kind !== 'snapshot') throw new Error('Expected watched service');
            const row = listed.services[0]!;
            stage = 'unwatch and materialize stored source';
            expect(await runtime.execute({ actionId: 'machines.services.unwatch', context, input: { ...target,
                watchId: row.watchId!, expectedRevision: row.watchRevision!,
            } })).toMatchObject({ kind: 'applied' });
            const document = JSON.stringify({ name: native.project, services: { web: { image: 'example/web:1' } } });
            const materializer = createDeploymentSourceMaterializationPort({ registry: createScmBackendRegistry([]), async admit() {
                return { environmentId: 'production', environmentInstanceId: 'production-machine', deploymentId: 'deploy-a',
                    machineId: target.machineId, installationId: 'installation', deploymentRoot: join(root, 'deployments'),
                    artifactDirectory: join(root, 'artifacts'), definition: { kind: 'stored' as const, contentRevision: 1,
                        document, composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`,
                        profiles: [], services: ['web'] }, async assertCurrent() {} };
            } });
            const release = await materializer.materialize({ environmentId: 'production', deploymentId: 'deploy-a' });
            await release.commit();
            const managedCapture = selected.lease.captureNativeServiceLifecycle(candidate, { machine: target });
            if (managedCapture.kind !== 'ready') throw new Error('Managed native observation did not capture');
            // Real stored materialization and semantic owner, observing through
            // the actual installed adapter and the same external Docker process.
            const coldRuntime = createMachineServicesRuntime({ target, readMetadata: () => metadata, captureMetadataPort: () => port,
                async restoreEnvironmentServices(owner) {
                    environmentHandle = await owner.superviseProject({ kind: 'environment', ...target,
                        environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId,
                        deploymentId: release.deploymentId, release, composeService: 'web', serviceId: 'production-machine/web',
                        specIdentity: 'deploy-a', isCurrent: () => true, nativeInstances: [candidate,
                            { adapter, nativeResourceId: JSON.stringify([native.engineId, native.project, 'web']) }],
                        nativeEffects: { keys: [{ kind: 'composeProject', dockerEndpoint: native.engineId, projectName: native.project }] },
                        releaseObservation: managedCapture.release,
                        processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                            inspect: options => managedCapture.lifecycle.inspect(candidate, options),
                            stop: options => managedCapture.lifecycle.stop(candidate, options),
                        } } },
                    });
                },
            });
            try {
                stage = 'cold ownership restore';
                // Discovery must restore the same ownership facts as list/detail,
                // even when the picker is the first read after daemon startup.
                expect(await coldRuntime.execute({ actionId: 'machines.services.discovery', input: { ...target, adapter }, context }))
                    .toMatchObject({ kind: 'snapshot', candidates: [], failures: [] });
                expect(await coldRuntime.execute({ actionId: 'machines.services.list', input: target, context,
                    canReadEnvironments: async ids => new Set(ids) }))
                    .toMatchObject({ kind: 'snapshot', services: [{ authority: 'project', environmentId: 'production',
                        native: { displayName: native.project } }] });
                // A similar name is not ownership. Retain the human Compose name
                // separately from its opaque engine/project identity.
                const unownedProject = 'happier-unowned';
                await writeFile(statePath, JSON.stringify({ ...native, project: unownedProject }));
                expect(await coldRuntime.execute({ actionId: 'machines.services.discovery', input: { ...target, adapter }, context }))
                    .toMatchObject({ kind: 'snapshot', failures: [], candidates: [{ name: unownedProject,
                        nativeResourceId: JSON.stringify([native.engineId, unownedProject]) }] });
                await writeFile(statePath, JSON.stringify(native));
            } finally {
                await coldRuntime.dispose();
                if (!environmentHandle) await managedCapture.release();
            }
            expect(JSON.parse(await readFile(statePath, 'utf8'))).toEqual(native);
            const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
            expect(calls.filter(args => ['start', 'stop', 'restart'].includes(args[0]!))).toEqual(
                ['stop', 'start', 'restart'].map(verb => [verb, ...containerIds]));
            expect(calls.filter(args => args.some(arg => ['up', 'down', 'run', 'build', 'pull'].includes(arg)))).toEqual([]);
            expect(metadata).toMatchObject({ metadata: { displayName: 'Original', serviceWatchesV1: { watches: [] } } });
        } finally {
            try { await environmentHandle?.dispose(); }
            finally {
                lastCalls = await readCalls();
                await runtime.dispose(); await fixture?.dispose(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true });
            }
        }
    });
});

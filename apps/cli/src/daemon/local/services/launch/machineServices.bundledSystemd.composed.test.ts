import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, ActionExecuteFailureSchema, MachineServicesDiscoveryResultV1Schema, MachineServicesListResultV1Schema,
    type MachineMetadataFieldReadV1, type MachineMetadataFieldPortV1 } from '@happier-dev/protocol';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineServicesRuntime } from './machineServices';
import { listenerResourceId, type ListenerInventory } from '@happier-dev/plugins-machine-services/manifest';
import { controlNativeServiceForHost } from './nativeServiceControl';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machine/services';

import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';

async function createSystemdHostFixture(unitCount = 1, listenerInventory?: ListenerInventory) {
    const root = await mkdtemp(join(tmpdir(), 'happier-bundled-systemd-'));
    const callsPath = join(root, 'calls.jsonl');
    const statePath = join(root, 'state');
    const loadPath = join(root, 'load');
    const subPath = join(root, 'sub');
    const factsPath = join(root, 'facts');
    const denySystemPath = join(root, 'deny-system');
    const executablePath = join(root, 'systemctl');
    // Genuine OS/systemd boundary: the normal declared-tool resolver and Exec
    // launch real children; only the external systemctl executable is replaced.
    await writeFile(statePath, 'active');
    await writeFile(loadPath, 'loaded');
    await writeFile(subPath, 'running');
    const sourceFacts = { mainPid: listenerInventory ? 12_345 : undefined, memoryBytes: 4096, startedAt: 'Mon 2026-11-02 13:00:00 UTC', activeSince: 'Mon 2026-11-02 13:00:02 UTC' };
    await writeFile(factsPath, JSON.stringify(sourceFacts));
    await writeFile(executablePath, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args)+'\\n');
const user = args.includes('--user');
const unit = user ? 'worker.service' : 'system-worker.service';
const facts = JSON.parse(fs.readFileSync(${JSON.stringify(factsPath)}, 'utf8'));
if (!user && fs.existsSync(${JSON.stringify(denySystemPath)})) process.exit(5);
if (args.includes('list-units')) process.stdout.write(Array.from({length:${unitCount}},(_,index)=>(index?'extra-'+index+'-'+unit:unit)+' loaded '+(user?fs.readFileSync(${JSON.stringify(statePath)},'utf8'):'active')+' running Worker\\n').join(''));
else if (args.includes('show')) process.stdout.write((args.includes('*.service')?Array.from({length:${unitCount}},(_,index)=>index?'extra-'+index+'-'+unit:unit):args.slice(args.indexOf('--')+1)).map(selected=>'Id='+selected+'\\nLoadState='+fs.readFileSync(${JSON.stringify(loadPath)},'utf8')+'\\nMainPID='+(user?facts.mainPid??0:facts.systemMainPid??0)+(args.some(arg=>arg.startsWith('--property=')&&arg.split(',').includes('ControlGroup'))?'\\nControlGroup='+(user?'':facts.systemControlGroup??''):'')+'\\nActiveState='+(user?fs.readFileSync(${JSON.stringify(statePath)},'utf8'):'active')+'\\nSubState='+fs.readFileSync(${JSON.stringify(subPath)},'utf8')+'\\nMemoryCurrent='+(facts.memoryBytes??'[not set]')+'\\nExecMainStartTimestamp='+(facts.startedAt??'')+'\\nActiveEnterTimestamp='+(facts.activeSince??'')+'\\n').join('\\n'));
else if (user && args.includes('stop')) { fs.writeFileSync(${JSON.stringify(statePath)},'inactive'); fs.writeFileSync(${JSON.stringify(loadPath)},'not-found'); fs.writeFileSync(${JSON.stringify(subPath)},'dead'); }
else if (user && (args.includes('start') || args.includes('restart'))) { fs.writeFileSync(${JSON.stringify(statePath)},'active'); fs.writeFileSync(${JSON.stringify(loadPath)},'loaded'); fs.writeFileSync(${JSON.stringify(subPath)},'running'); }
else process.exitCode=17;
`, { mode: 0o700 });
    await chmod(executablePath, 0o700);
    vi.stubEnv('PATH', `${root}:${process.env.PATH ?? ''}`);
    const target = { serverId: 'home', machineId: 'machine' };
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1, metadata: { displayName: 'Original' } };
    let metadataWrites = 0;
    const port: MachineMetadataFieldPortV1 = { read: async () => metadata, compareAndSwap: async input => {
        metadataWrites++;
        if (metadata.status !== 'ready') return metadata;
        if (metadata.metadataVersion !== input.expectedMetadataVersion) return { ...metadata, status: 'conflict' };
        metadata = { status: 'ready', metadataVersion: metadata.metadataVersion + 1, metadata: input.metadata };
        return { ...metadata, status: 'applied' };
    } };
    const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata, captureMetadataPort: () => port,
        readListenerInventory: () => listenerInventory });
    return { root, callsPath, statePath, loadPath, subPath, factsPath, denySystemPath, sourceFacts,
        target, context, runtime, readMetadata: () => metadata, readMetadataWrites: () => metadataWrites };
}

describe('bundled systemd Machine services', () => {
    it.skipIf(process.platform !== 'linux')('offers the admitted unit in place of its proven listener', async () => {
        const owned = { protocol: 'tcp', address: '127.0.0.1', port: 43210, pid: 12_345 } as const;
        const unowned = { ...owned, port: 43211, pid: 23_456 };
        const { root, runtime, target, context } = await createSystemdHostFixture(1, {
            read: async () => ({ complete: true, sockets: new Map([owned, unowned].map(socket => [listenerResourceId(socket), socket])) }),
            observe: () => () => {},
        });
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'] } });
            vi.stubEnv('PATH', root);
            const discover = async (localId?: string) => {
                const result = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
                    actionId: 'machines.services.discovery', context, machineAdmission: { isCustodian: true },
                    input: { ...target, ...(localId ? { adapter: { pluginId: 'happier.machine.services', localId } } : {}) },
                }));
                if (result.kind !== 'snapshot') throw new Error('Expected native discovery');
                return result.candidates;
            };
            const candidates = await discover();
            expect(candidates).toEqual(expect.arrayContaining([
                expect.objectContaining({ nativeResourceId: 'user/worker.service' }),
                expect.objectContaining({ nativeResourceId: listenerResourceId(unowned) }),
            ]));
            expect(candidates.some(candidate => candidate.nativeResourceId === listenerResourceId(owned))).toBe(false);
            expect((await discover('listener')).map(candidate => candidate.nativeResourceId)).toEqual([listenerResourceId(unowned)]);
        } finally {
            await runtime.dispose();
            await fixture?.dispose();
            vi.unstubAllEnvs();
            await rm(root, { force: true, recursive: true });
        }
    });

    it.skipIf(process.platform !== 'linux')('joins sockets with hidden owners only when their cgroup proves the running unit', async () => {
        const socket = (address: string, port: number) => ({ protocol: 'tcp' as const, address, port });
        const bound = [socket('127.0.0.1', 43210), socket('192.0.2.1', 43210), socket('::1', 43210)];
        const ambiguous = socket('127.0.0.1', 43211);
        const unknown = socket('127.0.0.1', 43212);
        const different = socket('127.0.0.1', 43213);
        const retained = [ambiguous, unknown, different];
        const { root, runtime, target, context, factsPath, sourceFacts } = await createSystemdHostFixture(1, {
            read: async () => ({
                complete: true,
                sockets: new Map([...bound, ...retained].map(listener => [listenerResourceId(listener), listener])),
            }),
            observe: () => () => {},
        });
        const systemControlGroup = '/system.slice/system-services.slice/system-worker.service';
        const rows = [
            ...bound.map(listener => [listener.address, listener.port, systemControlGroup]),
            [ambiguous.address, ambiguous.port, systemControlGroup],
            [ambiguous.address, ambiguous.port, '/system.slice/another.service'],
            [unknown.address, unknown.port, null],
            [different.address, different.port, `${systemControlGroup}-other`],
        ].map(([address, port, group]) => {
            const local = address === '::1' ? '[::1]' : address;
            return `LISTEN 0 1000 ${local}:${port} 0.0.0.0:*${group ? ` cgroup:${group}` : ''}`;
        });
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            await writeFile(factsPath, JSON.stringify({ ...sourceFacts, systemMainPid: 54_321, systemControlGroup }));
            const ssPath = join(root, 'ss');
            await writeFile(ssPath, `#!${process.execPath}
if (process.argv.slice(2).join(' ') !== '-H -O -ltn --cgroup') process.exit(17);
process.stdout.write(${JSON.stringify(rows.join('\n') + '\n')});
`, { mode: 0o700 });
            fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'] } });
            vi.stubEnv('PATH', root);
            const discover = async (adapter?: { pluginId: string; localId: string }) => {
                const result = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
                    actionId: 'machines.services.discovery', context, machineAdmission: { isCustodian: true },
                    input: { ...target, ...(adapter ? { adapter } : {}) },
                }));
                if (result.kind !== 'snapshot') throw new Error('Expected native discovery');
                return result.candidates.map(candidate => candidate.nativeResourceId).sort();
            };
            expect(await discover()).toEqual([
                'system/system-worker.service', 'user/worker.service', ...retained.map(listenerResourceId),
            ].sort());
            expect(await discover({ pluginId: 'happier.machine.services', localId: 'listener' }))
                .toEqual(retained.map(listenerResourceId).sort());

            await rm(ssPath);
            expect(await discover({ pluginId: 'happier.machine.services', localId: 'listener' }))
                .toEqual([...bound, ...retained].map(listenerResourceId).sort());
        } finally {
            await runtime.dispose();
            await fixture?.dispose();
            vi.unstubAllEnvs();
            await rm(root, { force: true, recursive: true });
        }
    });

    it.skipIf(process.platform !== 'linux').each([2, 20])('watches one reviewed selection with one native scan and policy update for %i rows per manager', async unitCount => {
        const { root, callsPath, target, context, runtime, readMetadata, readMetadataWrites, sourceFacts } = await createSystemdHostFixture(unitCount);
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'] } });
            vi.stubEnv('PATH', root);
            const adapter = { pluginId: 'happier.machine.services', localId: 'systemd' };
            const discovered = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
                actionId: 'machines.services.discovery', input: { ...target, adapter }, context,
            }));
            if (discovered.kind !== 'snapshot') throw new Error('Expected native discovery');
            expect(discovered.candidates).toHaveLength(unitCount * 2);
            const choices = discovered.candidates.map(candidate => ({ candidateId: candidate.candidateId, expectedRevision: candidate.revision }));
            const stale = choices.at(-1)!;
            const selection = choices.map(choice => choice === stale ? { ...choice, expectedRevision: 'stale-revision' } : choice);
            const before = (await readFile(callsPath, 'utf8')).length;
            const result = await runtime.execute({ actionId: 'machines.services.watch', context,
                input: { ...target, selection, lifecyclePurpose: 'development' } });
            expect(result).toMatchObject({ kind: 'selection', outcomes: selection.map(choice => ({ candidateId: choice.candidateId,
                result: { kind: choice === selection.at(-1) ? 'conflict' : 'applied' } })) });
            const parsed = MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS['machines.services.watch'].parse(result);
            if (parsed.kind !== 'selection') throw new Error('Expected selection outcomes');
            expect(parsed.outcomes.at(-1)).toMatchObject({ result: { kind: 'conflict', revision: stale.expectedRevision } });
            expect(readMetadataWrites()).toBe(1);
            const calls = (await readFile(callsPath, 'utf8')).slice(before).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
            const nativeCalls = calls.filter(args => args.includes('--no-ask-password'));
            expect(nativeCalls.filter(args => args.includes('list-units'))).toHaveLength(2);
            expect(nativeCalls.filter(args => args.includes('show'))).toHaveLength(2);
            const beforeList = await readFile(callsPath, 'utf8');
            const listed = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
            expect(listed).toMatchObject({ kind: 'snapshot', services: Array.from({ length: choices.length - 1 }, () => ({ authority: 'machine', state: 'running',
                accounting: { memoryBytes: sourceFacts.memoryBytes }, health: { since: Date.parse(sourceFacts.activeSince) } })) });
            expect(await readFile(callsPath, 'utf8')).toBe(beforeList);
            expect(readMetadata()).toMatchObject({ metadata: { displayName: 'Original', serviceWatchesV1: { watches: expect.arrayContaining(
                parsed.outcomes.flatMap(outcome => 'watch' in outcome.result && outcome.result.watch ? [outcome.result.watch] : [])),
            } } });
            const replay = MACHINE_SERVICE_ACTION_OUTPUT_SCHEMAS['machines.services.watch'].parse(await runtime.execute({ actionId: 'machines.services.watch', context,
                input: { ...target, selection, lifecyclePurpose: 'development' } }));
            if (replay.kind !== 'selection') throw new Error('Expected selection outcomes');
            expect(replay.outcomes.map(outcome => outcome.result.kind)).toEqual(selection.map((_, index) => index === selection.length - 1 ? 'conflict' : 'unchanged'));
            expect(readMetadataWrites()).toBe(1);
        } finally {
            await runtime.dispose(); await fixture?.dispose(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true });
        }
    });
    it.skipIf(process.platform !== 'linux')('activates the actual bundle, watches passively and controls only its daemon-user unit', async ({ onTestFailed }) => {
        const { root, callsPath, statePath, loadPath, subPath, factsPath, denySystemPath, sourceFacts,
            target, context, runtime, readMetadata } = await createSystemdHostFixture();
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        let stage = 'admit';
        onTestFailed(async () => {
            const calls = await readFile(callsPath, 'utf8').catch(() => '');
            console.error('Bundled systemd fixture stage', stage, calls.trim().split('\n').slice(-14));
        });
        try {
            fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'], agentIsolation: {
                    read: () => ({ enabled: true, status: { kind: 'applying', phase: 'runtime_replacement' }, workspaceRoots: [] }),
                    prepareLaunch: async () => { throw new Error('A native Machine service cannot prepare Agent material'); },
                } } });
            // The daemon sees systemctl, but no Docker executable on its PATH.
            stage = 'discover';
            vi.stubEnv('PATH', root);
            const discovery = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.discovery',
                input: target, context }));
            expect(discovery).toMatchObject({ kind: 'snapshot', failures: [
                { adapter: { pluginId: 'happier.machine.services', localId: 'compose' }, code: 'compose_docker_tool_unavailable' },
                { adapter: { pluginId: 'happier.machine.services', localId: 'docker-container' }, code: 'plugin_exec_system_tool_unavailable' },
            ], candidates: [
                { adapter: { pluginId: 'happier.machine.services', localId: 'systemd' }, nativeResourceId: 'user/worker.service', observation: { phase: 'running' } },
                { nativeResourceId: 'system/system-worker.service' },
            ] });
            if (discovery.kind !== 'snapshot') throw new Error('Expected native discovery');
            const candidate = discovery.candidates.find(value => value.nativeResourceId === 'user/worker.service')!;
            stage = 'watch and project retained facts';
            expect(await runtime.execute({ actionId: 'machines.services.watch', context, input: { ...target,
                candidateId: candidate.candidateId, expectedRevision: candidate.revision, lifecyclePurpose: 'infrastructure' } })).toMatchObject({ kind: 'applied' });
            const listed = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
            expect(listed).toMatchObject({ kind: 'snapshot', services: [{ authority: 'machine', state: 'running',
                native: { displayName: 'worker.service' },
                accounting: { memoryBytes: sourceFacts.memoryBytes, startedAtMs: Date.parse(sourceFacts.startedAt) },
                health: { since: Date.parse(sourceFacts.activeSince) },
                capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false, exec: false } }] });
            if (listed.kind !== 'snapshot') throw new Error('Expected watched service');
            expect(await runtime.execute({ actionId: 'machines.services.detail', input: { ...target, serviceId: listed.services[0]!.serviceId }, context }))
                .toMatchObject({ kind: 'service', runtimeFacts: { configuration: null, freshness: 'current',
                    accounting: { memoryBytes: sourceFacts.memoryBytes, startedAtMs: Date.parse(sourceFacts.startedAt) },
                    healthSince: Date.parse(sourceFacts.activeSince) } });
            const callsBeforeRepeatedList = await readFile(callsPath, 'utf8');
            stage = 'repeat list';
            await runtime.execute({ actionId: 'machines.services.list', input: target, context });
            expect(await readFile(callsPath, 'utf8')).toBe(callsBeforeRepeatedList);
            const adopted = fixture.registry.projectManagedServices.listMachineServices()[0]!;
            const changedFacts = { ...sourceFacts, memoryBytes: 0, activeSince: 'Mon 2026-11-02 13:00:03 UTC' };
            stage = 'explicit inspect and list';
            await writeFile(factsPath, JSON.stringify(changedFacts));
            await adopted.inspectCurrentOccurrence();
            expect(MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context })))
                .toMatchObject({ kind: 'snapshot', services: [{ accounting: { memoryBytes: 0 }, health: { since: Date.parse(changedFacts.activeSince) } }] });
            // Linux Exec may inspect its user manager and resource governor before
            // launching the adapter's one unit query. Only the latter reads the
            // watched service. The standalone repeated List above issues no commands.
            const inspectCalls = (await readFile(callsPath, 'utf8')).slice(callsBeforeRepeatedList.length)
                .trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
            expect(inspectCalls.filter(args => args.includes('--no-ask-password')), JSON.stringify(inspectCalls)).toEqual([[
                '--user', '--no-ask-password', 'show', '--no-pager',
                '--property=Id,LoadState,ActiveState,SubState,MemoryCurrent,ExecMainStartTimestamp,ActiveEnterTimestamp', '--', 'worker.service',
            ]]);
            stage = 'unavailable and recovered native facts';
            await writeFile(loadPath, 'not-found');
            await adopted.inspectCurrentOccurrence();
            expect(adopted.readNativeRuntimeFacts()).toEqual({ configuration: null, freshness: 'unavailable', observedAt: null });
            const unknown = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
            expect(unknown).toMatchObject({ kind: 'snapshot', services: [{ native: { phase: 'unknown' },
                health: { status: 'unknown', freshness: 'unavailable', observedAtMs: null, reason: 'coverage_unavailable' } }] });
            if (unknown.kind !== 'snapshot') throw new Error('Expected unknown native service observation');
            expect(unknown.services[0]).not.toHaveProperty('accounting');
            expect(unknown.services[0]!.health).not.toHaveProperty('since');
            await writeFile(loadPath, 'loaded');
            await adopted.inspectCurrentOccurrence();
            expect(adopted.readNativeRuntimeFacts()).toMatchObject({ freshness: 'current',
                accounting: { memoryBytes: 0 }, healthSince: Date.parse(changedFacts.activeSince) });
            expect(await readFile(statePath, 'utf8')).toBe('active');
            const selected = await fixture.registry.resolveProjectNativeAdapter(candidate.adapter, 'nativeServiceLifecycle');
            if (selected.kind !== 'ready') throw new Error('Bundled adapter did not activate');
            const captured = selected.lease.captureNativeServiceLifecycle(candidate, { machine: target });
            if (captured.kind !== 'ready') throw new Error('Bundled lifecycle did not capture');
            try {
                stage = 'admitted stop and owner settlement';
                const store = createActionOperationStore();
                const spec = getActionSpec('machines.services.control');
                const scope = { accountId: 'account', machineId: target.machineId };
                const runner = createActionOperationRunner({ store, generateOperationId: () => 'fixture-stop',
                    resolveAction: () => ({ actionId: spec.id, title: spec.title, operation: spec.operation }) });
                expect(await runner.observe({ actionId: spec.id, scope, requestId: 'native-stop',
                    input: { ...target, serviceId: adopted.serviceId, expectedGeneration: adopted.instanceId, operation: 'stop' },
                    async execute(execution) {
                        return { ok: true, result: await controlNativeServiceForHost({ handle: adopted, operation: 'stop',
                            operationId: execution.operationAcceptance!.operationId,
                            context: { ...context, operationOwnerUpdate: { update: execution.publishOwnerUpdate } }, signal: execution.signal }) };
                    },
                })).toMatchObject({ ok: true, result: { kind: 'observed', state: 'stopped' } });
                expect(store.get(scope, 'fixture-stop')).toMatchObject({ state: 'succeeded' });
                stage = 'stopped projection';
                expect(await readFile(statePath, 'utf8')).toBe('inactive');
                expect(adopted.readNativeRuntimeFacts()).toEqual({ configuration: null, freshness: 'current', observedAt: expect.any(Number) });
                expect(await runtime.execute({ actionId: 'machines.services.list', input: target, context }))
                    .toMatchObject({ kind: 'snapshot', services: [{ state: 'stopped', health: { expectedDown: 'stop' } }] });
                // External restart: no managed Start/Restart clears intent for us.
                stage = 'external restart observation';
                await Promise.all([writeFile(loadPath, 'loaded'), writeFile(statePath, 'active'), writeFile(subPath, 'running')]);
                await adopted.inspectCurrentOccurrence();
                const recovered = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
                expect(recovered).toMatchObject({ kind: 'snapshot', services: [{ state: 'running' }] });
                if (recovered.kind !== 'snapshot') throw new Error('Expected recovered service');
                expect(recovered.services[0]!.health).not.toHaveProperty('expectedDown');
                stage = 'explicit Start and native health';
                expect(await adopted.controlNative('start', { operation: { operationId: 'fixture-start', kind: 'machine-services-control' } }))
                    .toMatchObject({ kind: 'observed' });
                expect(adopted.readNativeRuntimeFacts()).toMatchObject({ accounting: { memoryBytes: 0 }, healthSince: Date.parse(changedFacts.activeSince) });
                await writeFile(factsPath, '{}');
                stage = 'native readiness matrix';
                for (const [load, active, sub, phase, readiness] of [
                    ['loaded', 'inactive', 'dead', 'stopped', 'not_ready'],
                    ['loaded', 'failed', 'failed', 'stopped', 'not_ready'],
                    ['not-found', 'active', 'running', 'unknown', 'not_ready'],
                    ['loaded', 'activating', 'start', 'unknown', 'not_ready'],
                    ['loaded', 'active', 'exited', 'running', 'not_reported'],
                ]) {
                    await Promise.all([writeFile(loadPath, load!), writeFile(statePath, active!), writeFile(subPath, sub!)]);
                    expect(await captured.lifecycle.inspect(candidate)).toEqual({ phase, readiness, endpoint: null, displayName: candidate.name });
                }
                await Promise.all([writeFile(loadPath, 'loaded'), writeFile(statePath, 'active'), writeFile(subPath, 'running')]);
            } finally { await captured.release(); }
            const systemCandidate = discovery.candidates.find(value => value.nativeResourceId === 'system/system-worker.service')!;
            const systemCapture = selected.lease.captureNativeServiceLifecycle(systemCandidate, { machine: target });
            if (systemCapture.kind !== 'ready') throw new Error('System lifecycle did not capture');
            try { expect(await systemCapture.lifecycle.stop(systemCandidate)).toEqual({ kind: 'unsupported', code: 'systemd_control_unsupported' }); }
            finally { await systemCapture.release(); }
            if (listed.kind !== 'snapshot') throw new Error('Expected watched service');
            const row = listed.services[0]!;
            expect(await runtime.execute({ actionId: 'machines.services.unwatch', context, input: { ...target,
                watchId: row.watchId!, expectedRevision: row.watchRevision! } })).toMatchObject({ kind: 'applied' });
            expect(await readFile(statePath, 'utf8')).toBe('active');
            // A system unit is observed but not controlled by the daemon user, so the
            // listed row must not offer the controls its adapter will refuse.
            expect(await runtime.execute({ actionId: 'machines.services.watch', context, input: { ...target,
                candidateId: systemCandidate.candidateId, expectedRevision: systemCandidate.revision, lifecyclePurpose: 'infrastructure' } })).toMatchObject({ kind: 'applied' });
            const systemListed = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
            if (systemListed.kind !== 'snapshot') throw new Error('Expected watched system service');
            expect(systemListed.services).toMatchObject([{ native: { displayName: 'system-worker.service' },
                capabilities: { start: false, stop: false, restart: false } }]);
            expect(await runtime.execute({ actionId: 'machines.services.unwatch', context, input: { ...target,
                watchId: systemListed.services[0]!.watchId!, expectedRevision: systemListed.services[0]!.watchRevision! } })).toMatchObject({ kind: 'applied' });
            await writeFile(denySystemPath, 'denied');
            expect(await runtime.execute({ actionId: 'machines.services.discovery',
                input: { ...target, adapter: { pluginId: 'happier.machine.services', localId: 'systemd' } }, context })).toMatchObject({
                kind: 'snapshot', candidates: [{ nativeResourceId: 'user/worker.service' }],
                failures: [{ code: 'systemd_system_discovery_unavailable' }],
            });
            const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
            expect(calls.filter(args => args.some(arg => ['start', 'stop', 'restart'].includes(arg))))
                .toEqual([['--user', '--no-ask-password', 'stop', '--', 'worker.service'], ['--user', '--no-ask-password', 'start', '--', 'worker.service']]);
            expect(readMetadata()).toMatchObject({ metadata: { displayName: 'Original', serviceWatchesV1: { watches: [] } } });
        } finally {
            await runtime.dispose();
            await fixture?.dispose();
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    });
    it.skipIf(process.platform !== 'linux')('admits adopted service control from Machine policy before native effects', async () => {
        const { root, callsPath, statePath, loadPath, subPath, target, context, runtime } = await createSystemdHostFixture();
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'] } });
            const discovered = MachineServicesDiscoveryResultV1Schema.parse(await runtime.execute({
                actionId: 'machines.services.discovery', input: { ...target, adapter: { pluginId: 'happier.machine.services', localId: 'systemd' } }, context,
            }));
            if (discovered.kind !== 'snapshot') throw new Error('Expected native discovery');
            const candidate = discovered.candidates.find(value => value.nativeResourceId === 'user/worker.service');
            if (!candidate) throw new Error('Expected the daemon user unit');
            const watchResult = await runtime.execute({ actionId: 'machines.services.watch', context, input: { ...target,
                candidateId: candidate.candidateId, expectedRevision: candidate.revision, lifecyclePurpose: 'infrastructure',
            } });
            expect(watchResult, JSON.stringify(watchResult)).toMatchObject({ kind: 'applied' });
            const handle = fixture.registry.projectManagedServices.listMachineServices()[0]!;
            const restore = async () => {
                await Promise.all([writeFile(loadPath, 'loaded'), writeFile(statePath, 'active'), writeFile(subPath, 'running')]);
                await handle.inspectCurrentOccurrence();
            };
            const credentialsFor = (accountId: string) => ({ token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null });
            const credentials = credentialsFor('member');
            const createDeps = (accountId: string, savedSecretOperationContext?: SavedSecretOperationContextV1) => createCliActionDeps({
                token: credentialsFor(accountId).token, credentials: credentialsFor(accountId), serverId: target.serverId,
                sessionId: 'cli-global', mode: 'plain', ctx: null,
                serverHttpBaseUrl: 'https://home.example.test', serverIdentityId: target.serverId,
                ...(savedSecretOperationContext ? { savedSecretOperationContext } : {}),
                machineActionDirectTargetTransport: { machineId: target.machineId,
                    machineServiceAction: request => runtime.execute(request),
                    async invoke() { throw new Error('Service control must use the mounted owner'); } } });
            const serviceContext: RpcActionExecutorContext = { ...context, runtimeAccountId: 'member',
                machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', machineId: target.machineId,
                    installationId: 'installation', role: 'use', encryptionMode: 'plain' } };
            const control = async (actionContext: RpcActionExecutorContext, savedSecretOperationContext?: SavedSecretOperationContextV1) => {
                const accountId = actionContext.runtimeAccountId!;
                const deps = createDeps(accountId, savedSecretOperationContext);
                const operations = createHostActionOperationRuntime({ machineId: target.machineId, resolveAccountId: async () => accountId });
                const request = { ...target, serviceId: handle.serviceId, expectedGeneration: handle.instanceId, operation: 'stop' as const };
                const observed = await operations.observeExecution({ actionId: 'machines.services.control', input: request,
                    execute: async operation => {
                        const result = await deps.machineServiceControl!({ input: request,
                            context: { ...actionContext, ...operation }, approvalScope: { kind: 'machine', machineId: target.machineId } });
                        const failure = ActionExecuteFailureSchema.safeParse(result);
                        return failure.success ? failure.data : { ok: true, result };
                    } });
                return observed.ok ? observed.result : observed;
            };
            const callsBeforeDeniedControl = await readFile(callsPath, 'utf8');
            const memberDeps = createDeps('member');
            const watched = MachineServicesListResultV1Schema.parse(await runtime.execute({ actionId: 'machines.services.list', input: target, context }));
            if (watched.kind !== 'snapshot') throw new Error('Expected watched service');
            const row = watched.services[0]!;
            const watchInput = { ...target, candidateId: candidate.candidateId, expectedRevision: candidate.revision, lifecyclePurpose: 'infrastructure' as const };
            const unwatchInput = { ...target, watchId: row.watchId!, expectedRevision: row.watchRevision! };
            expect(await memberDeps.machineServiceAction!({ actionId: 'machines.services.watch', input: watchInput, context: serviceContext }))
                .toMatchObject({ ok: false, errorCode: 'access_denied' });
            expect(await memberDeps.machineServiceAction!({ actionId: 'machines.services.unwatch', input: unwatchInput, context: serviceContext }))
                .toMatchObject({ ok: false, errorCode: 'access_denied' });
            expect(await control(serviceContext)).toMatchObject({ ok: false, errorCode: 'access_denied' });
            expect(await readFile(callsPath, 'utf8')).toBe(callsBeforeDeniedControl);
            expect(await readFile(statePath, 'utf8')).toBe('active');
            expect(await control({ ...serviceContext, machineAdmission: { ...serviceContext.machineAdmission!, role: 'manage' } }))
                .toMatchObject({ kind: 'observed', state: 'stopped' });
            expect(await readFile(statePath, 'utf8')).toBe('inactive');
            await restore();
            expect(await control({ ...serviceContext, runtimeAccountId: 'owner', machineAdmission: { ...serviceContext.machineAdmission!, actorAccountId: 'owner' } }))
                .toMatchObject({ kind: 'observed', state: 'stopped' });
            expect(await readFile(statePath, 'utf8')).toBe('inactive');
            await restore();
            const capture = (role?: 'use' | 'manage') => createInvocationSavedSecretOperationContextV1({ credentials,
                machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', ...(role ? { role } : {}) },
                serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true,
                snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
                    loadedAtMs: 0, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) } });
            const capturedContext = { ...serviceContext, machineAdmission: undefined };
            for (const role of ['use', undefined] as const) {
                const callsBeforeDeniedCapturedControl = await readFile(callsPath, 'utf8');
                expect(await control(capturedContext, capture(role))).toMatchObject({ ok: false, errorCode: 'access_denied' });
                expect(await readFile(callsPath, 'utf8')).toBe(callsBeforeDeniedCapturedControl);
            }
            expect(await control(capturedContext, capture('manage'))).toMatchObject({ kind: 'observed', state: 'stopped' });
            expect(await readFile(statePath, 'utf8')).toBe('inactive');
            await restore();
            expect(await control({ ...capturedContext, runtimeAccountId: 'owner', authenticatedLocalRootCustody: { serverIdentityId: target.serverId,
                accountId: 'owner', machineId: target.machineId, installationId: 'installation' } }))
                .toMatchObject({ kind: 'observed', state: 'stopped' });
            expect(await readFile(statePath, 'utf8')).toBe('inactive');
            await restore();
            expect(await memberDeps.machineServiceAction!({ actionId: 'machines.services.unwatch', input: unwatchInput,
                context: { ...serviceContext, machineAdmission: { ...serviceContext.machineAdmission!, role: 'manage' } } }))
                .toMatchObject({ kind: 'applied' });
        } finally {
            await runtime.dispose();
            await fixture?.dispose();
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    });

});

import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { PluginServiceLaunchEnvironmentInputV1 } from '@happier-dev/plugin-sdk';
import * as workbench from '@happier-dev/plugins-database-workbench';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { activatePluginRuntimeRegistry } from '../manager';
import { prepareServiceLaunchEnvironments } from './targetServiceLaunchEnvironments';
import { createWorktreePortsOwner } from '@/workspaces/execution/worktreePorts';

const originalEnvironment = { DATABASE_URL: 'postgres://localhost/original', PRIVATE_TOKEN: 'excluded' };
const input = {
    workspace: { id: 'checkout', serverId: 'home', machineId: 'machine', rootPath: '/work/project', createdAtMs: 1 },
    project: { serverId: 'home', projectId: 'project' }, serviceId: 'web',
    executionPlacement: { mode: 'spawn', machineId: 'machine' },
    physicalRootIdentity: '/work/project',
    async readEnvironment(names: readonly string[]) {
        return {
            projectedEnvironment: Object.fromEntries(names.flatMap(name => name === 'DATABASE_URL' ? [[name, originalEnvironment.DATABASE_URL]] : [])),
            provenance: { DATABASE_URL: { source: 'dotenv' as const, file: '.env' as const } },
        };
    },
    assignedPorts: { database: 15432 },
} satisfies Omit<PluginServiceLaunchEnvironmentInputV1, 'readEnvironment'> & {
    readEnvironment(names: readonly string[]): ReturnType<PluginServiceLaunchEnvironmentInputV1['readEnvironment']>;
};

describe('service launch environment contribution activation', () => {
    it.each(['daemon', 'foreground'] as const)('uses real declarations and activation, projects names, and preserves original inputs (%s)', async mode => {
        const rootPath = await mkdtemp(join(tmpdir(), 'service-listener-demand-'));
        const statePath = join(rootPath, 'host', 'ports.json');
        const ports = createWorktreePortsOwner({ statePath });
        const received: Awaited<ReturnType<PluginServiceLaunchEnvironmentInputV1['readEnvironment']>>[] = [];
        let databaseMembers: unknown;
        const demandedNames: string[][] = [];
        let allocatedPort: number | undefined;
        let allocatedOtlpPort: number | undefined;
        let existingDatabasePort: number | undefined;
        const listenerDemands: string[][] = [];
        const hostInput = { ...input, workspace: { ...input.workspace, projectKey: 'accepted-project' },
            requester: { accountId: 'alice', installationId: 'installation' },
            readDeclaredEnvironment: () => input.readEnvironment(['DATABASE_URL']),
            async requestListenerPorts(keys: readonly string[]) {
            listenerDemands.push([...keys]);
            return ports.assign({ rootPath, listenerKeys: keys });
        }, async readEnvironment(names: readonly string[]) {
            demandedNames.push([...names]);
            return input.readEnvironment(names);
        } };
        let releases = 0;
        const plugin = definePlugin({ id: 'acme.capture', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, serviceLaunchEnvironments: {
            capture: { declaration: { environmentNames: ['DATABASE_URL', 'OTEL_SERVICE_NAME'] }, runtime: {
                async prepare(request) {
                    expect(request.assignedPorts).toEqual({ database: existingDatabasePort });
                    received.push(await request.readEnvironment());
                    databaseMembers = await request.readWorktreeDatabaseMembers?.();
                    const assigned = await request.requestListenerPorts?.(['database', 'otlp']);
                    if (assigned?.kind !== 'ready') throw new Error('Expected named listener assignment');
                    allocatedPort = assigned.assignment.listenerPorts.database;
                    allocatedOtlpPort = assigned.assignment.listenerPorts.otlp;
                    return { kind: 'replace', replacements: { DATABASE_URL: `postgres://localhost:${allocatedPort}/original` },
                        defaults: { OTEL_SERVICE_NAME: 'project/web' }, release: async () => { releases++; } };
                },
            } },
            broken: { declaration: { environmentNames: ['DATABASE_URL'] }, runtime: {
                async prepare(request) { received.push(await request.readEnvironment()); throw new Error('private upstream value'); },
            } },
            off: { declaration: { environmentNames: ['PRIVATE_TOKEN'] }, runtime: {
                async prepare() { return { kind: 'unchanged' }; },
            } },
        } });
        const ingested = ingestCanonicalPluginManifest(plugin.manifest, { sourceProvenance: 'registryCustodied' });
        const admittedWorkbench = ingestCanonicalPluginManifest(workbench.manifest, {
            sourceProvenance: 'registryCustodied', manifestAuthority: 'bundled_first_party', purpose: 'admission',
        });
        expect(ingested).toMatchObject({ ok: true });
        if (!ingested.ok) throw new Error('Expected admitted service environment declaration');
        expect(admittedWorkbench.ok, admittedWorkbench.diagnostics?.map(diagnostic => diagnostic.code).join(', ')).toBe(true);
        if (!admittedWorkbench.ok) throw new Error('Expected admitted Worktree database discovery');
        const contributes = createResolvedContributionRegistry({ activationTargets: [{
            provenance: 'first_party', source: { kind: 'bundled' }, pluginId: plugin.manifest.id,
            manifestPath: '/virtual/capture/plugin.json', daemonEntryPath: '/virtual/capture/daemon.mjs',
            sourceSpec: { kind: 'package', locator: '@acme/capture', trustPolicy: 'local_trusted', installPolicy: 'copy' },
            activationEvents: [], manifest: ingested.manifest,
        }, {
            provenance: 'first_party', source: { kind: 'bundled' }, pluginId: workbench.manifest.id,
            manifestPath: '/virtual/workbench/plugin.json', daemonEntryPath: '/virtual/workbench/daemon.mjs',
            sourceSpec: { kind: 'package', locator: '@happier-dev/plugins-database-workbench', trustPolicy: 'local_trusted', installPolicy: 'copy' },
            activationEvents: [], manifest: admittedWorkbench.manifest,
        }] });
        const registry = await activatePluginRuntimeRegistry({ contributes, generation: mode === 'foreground' ? 2 : 1,
            ...(mode === 'foreground' ? { initialActivation: mode } : {}),
            resolveActivationSource: target => target.pluginId === workbench.manifest.id
                ? { kind: 'bundled', moduleId: '@happier-dev/plugins-database-workbench', load: async () => workbench }
                : { kind: 'bundled', moduleId: '@acme/capture/daemon', load: async () => ({ manifest: plugin.manifest, activate: plugin.activate }) },
        });
        try {
            if (mode === 'foreground') {
                expect(registry.activatedPluginIds.has(workbench.manifest.id)).toBe(false);
            } else {
                // Workbench's eager contributions already activate it. Capture remains dormant;
                // launch preparation itself must never acquire plugin readiness.
                expect(await prepareServiceLaunchEnvironments({ targets: contributes.activationTargets, registry, input: hostInput })).toMatchObject([
                    { result: { kind: 'unavailable', code: 'service_launch_environment_unavailable' } },
                    { result: { kind: 'unavailable', code: 'service_launch_environment_unavailable' } },
                    { result: { kind: 'unavailable', code: 'service_launch_environment_unavailable' } },
                    { result: { kind: 'unchanged' } },
                ]);
                expect(received).toHaveLength(0);
                expect(demandedNames).toEqual([]);
                expect(listenerDemands).toEqual([]);
                await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
            }
            const ordinaryPorts = await ports.assign({ rootPath, slots: 1,
                listenerKeys: ['acme.capture/capture/database', 'acme.capture/other/database'] });
            if (ordinaryPorts.kind !== 'ready') throw new Error('Expected ordinary worktree assignment');
            existingDatabasePort = ordinaryPorts.assignment.listenerPorts['acme.capture/capture/database'];
            if (mode === 'daemon') await registry.activateContributionsOnDemand([
                { pluginId: 'acme.capture', family: 'serviceLaunchEnvironments', localId: 'capture' },
                { pluginId: workbench.manifest.id, family: 'serviceLaunchEnvironments', localId: 'database-discovery' },
            ]);
            const results = await prepareServiceLaunchEnvironments({ targets: contributes.activationTargets, registry,
                ...(mode === 'foreground' ? { activateContributionsOnDemand: registry.activateContributionsOnDemand } : {}),
                input: { ...hostInput, assignedPorts: ordinaryPorts.assignment.listenerPorts } });
            expect(received).toHaveLength(2);
            expect(databaseMembers).toEqual([{ kind: 'worktree', accountId: 'alice', installationId: 'installation', projectKey: 'accepted-project',
                workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/work/project' },
                source: { kind: 'service', serviceId: 'web', variable: 'DATABASE_URL' } }]);
            expect(listenerDemands).toEqual([['acme.capture/capture/database', 'acme.capture/capture/otlp']]);
            expect(received[0]?.projectedEnvironment).toEqual({ DATABASE_URL: 'postgres://localhost/original' });
            expect(received[1]?.projectedEnvironment).toEqual({ DATABASE_URL: 'postgres://localhost/original' });
            expect(received[0]?.provenance).toEqual({ DATABASE_URL: { source: 'dotenv', file: '.env' } });
            expect(demandedNames).toEqual([['DATABASE_URL', 'OTEL_SERVICE_NAME'], ['DATABASE_URL']]);
            expect(allocatedPort).toBeGreaterThan(0);
            expect(allocatedPort).toBe(existingDatabasePort);
            expect(allocatedOtlpPort).toBeGreaterThan(0);
            expect(allocatedOtlpPort).not.toBe(allocatedPort);
            expect(await ports.read({ rootPath })).toEqual({ kind: 'ready', assignment: {
                ports: ordinaryPorts.assignment.ports,
                listenerPorts: { ...ordinaryPorts.assignment.listenerPorts, 'acme.capture/capture/otlp': allocatedOtlpPort },
            } });
            expect(results).toMatchObject([
                { contribution: { pluginId: 'acme.capture', localId: 'capture' }, result: { kind: 'replace', defaults: { OTEL_SERVICE_NAME: 'project/web' } } },
                { contribution: { pluginId: 'acme.capture', localId: 'broken' }, result: { kind: 'unavailable', code: 'service_launch_environment_failed' } },
                { contribution: { pluginId: 'acme.capture', localId: 'off' }, result: { kind: 'unchanged' } },
                { contribution: { pluginId: workbench.manifest.id, localId: 'database-discovery' }, result: { kind: 'unchanged' } },
            ]);
            const replacement = results[0]?.result;
            if (replacement?.kind !== 'replace') throw new Error('Expected retained service contribution');
            expect(releases).toBe(0);
            await replacement.release();
            const discovery = results[3]?.result;
            if (discovery?.kind === 'unchanged') await discovery.release?.();
            expect(releases).toBe(1);
            expect(originalEnvironment.DATABASE_URL).toBe('postgres://localhost/original');
            // Adoption restores database membership, without reopening capture listeners or rewriting the running process.
            const restored = await prepareServiceLaunchEnvironments({ targets: contributes.activationTargets, registry,
                input: { ...hostInput, restoreDatabaseMembersOnly: true } });
            expect(restored).toMatchObject([
                { contribution: { pluginId: workbench.manifest.id, localId: 'database-discovery' }, result: { kind: 'unchanged' } },
            ]);
            expect(received).toHaveLength(2);
            expect(listenerDemands).toHaveLength(1);
            for (const { result } of restored) if (result.kind === 'unchanged') await result.release?.();
        } finally { await registry.dispose(); await rm(rootPath, { recursive: true, force: true }); }
    });
});

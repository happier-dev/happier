import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import type { ManagedServiceSpec } from '@happier-dev/plugin-sdk/managed-services';

import { readAgentIsolationSnapshot } from '@/daemon/agentIsolation/agentIsolationPolicy';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createStableManagedExecutableResolver } from './managedExecutableResolver';
import { createManagedServiceProcessSupervisorHost } from './managedProcessSupervisor';
import { createUnavailableManagedServices } from './managedServicesAdapter';
import { createManagedServicesOwner } from './managedServicesOwner';
import { createProductionPluginInvocationServiceOwners } from './production';

describe('production Agent isolation composition', () => {
    it.skipIf(process.platform !== 'linux')('starts a root-free managed Provider with Separate-users while workspace and requester launches stay confined', async () => {
        await withTempDir('happier-provider-separate-users-', async root => {
            const memberRoot = join(root, 'member');
            const otherMemberRoot = join(root, 'other-member');
            await Promise.all([mkdir(memberRoot), mkdir(otherMemberRoot)]);
            const managedServices = createManagedServicesOwner({
                processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
                dependencies: createUnavailableManagedServices().dependencies,
                resolveScope: scope => scope,
            });
            let enabled = false;
            let workspaceRoots: readonly string[] = [];
            const qualifyNativeReadiness = vi.fn(async () => {});
            const owners = createProductionPluginInvocationServiceOwners({
                loggerSink: { write() {} }, managedServices,
                exec: {
                    agentIsolation: {
                        qualifyNativeReadiness,
                        read: () => ({
                            enabled, memberProvisioning: 'linuxUsersV1', workspaceRoots,
                            status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
                        }),
                    },
                    resolveExecutable: async () => ({ command: process.execPath }),
                    resolvePath: async () => memberRoot,
                },
            });
            const controller = new AbortController();
            const createInvocation = (operationClaimId: string, requesterIdentity?: Parameters<typeof owners.createOperationServices>[1]['requesterIdentity']) => (
                owners.createManagedProviderRuntimeInvocationServices({
                    plugin: { id: 'fixture.provider', version: '1' },
                    contribution: { id: 'gateway', qualifiedId: 'fixture.provider/providers/gateway' },
                    occurrenceId: 'provider-isolation', correlationId: operationClaimId,
                    surface: 'cli', signal: controller.signal, isOccurrenceCurrent: () => true,
                }, {
                    ...(requesterIdentity ? { requesterIdentity } : {}),
                    filesystemRoots: { pluginData: root, workspace: memberRoot, projects: new Map() },
                    hostAccessRequests: [],
                    managedProviderRuntime: {
                        realm: 'managedProviderStart', providerLocalId: 'gateway',
                        operationClaimId, requestAuth: null, isCurrent: () => true,
                    },
                })!.managedServices
            );
            const spec = {
                id: 'provider-gateway',
                mode: {
                    kind: 'spawn',
                    launch: {
                        executable: { kind: 'packaged-runtime-binary', directorySegments: ['tools'], executableBaseName: 'gateway' },
                        args: ['-e', `require('node:http').createServer((_request, response) => {
                            response.end(JSON.stringify({ uid: process.getuid(), cwd: process.cwd() }));
                        }).listen(Number(process.env.PORT), '127.0.0.1')`],
                    },
                    endpoint: { kind: 'assignAndInject', host: '127.0.0.1', port: { kind: 'allocated' }, inject: { portEnvironmentKey: 'PORT' } },
                },
                healthCheck: { kind: 'http', target: { kind: 'servicePath', path: '/healthz' } },
            } satisfies ManagedServiceSpec;
            const withCwd = (cwd: string) => ({ ...spec, mode: { ...spec.mode, launch: { ...spec.mode.launch, cwd } } });
            const refuses = (errorCode: string) => ({ data: { failureCause: { errorCode } } });
            const expectHostGateway = async (gateway: ReturnType<typeof createInvocation>) => {
                const service = await gateway.supervise(spec);
                try {
                    const snapshot = await service.waitUntilHealthy();
                    expect(snapshot.state).toBe('healthy');
                    expect(snapshot.baseUrl).not.toBeNull();
                    const response = await fetch(new URL('/process', snapshot.baseUrl!));
                    expect(await response.json()).toEqual({ uid: process.getuid?.(), cwd: process.cwd() });
                } finally { await service.dispose(); }
            };
            const readinessCalls: number[] = [];
            const recordReadiness = () => {
                readinessCalls.push(qualifyNativeReadiness.mock.calls.length);
                qualifyNativeReadiness.mockClear();
            };
            try {
                await expectHostGateway(createInvocation('control'));
                recordReadiness();
                enabled = true;
                const gateway = createInvocation('host');
                await expect(gateway.supervise(withCwd(otherMemberRoot))).rejects.toMatchObject(refuses('workspace_exec_isolation_unavailable'));
                recordReadiness();
                const requesterGateway = createInvocation('member', { kind: 'isolated', separationRequired: true,
                    requester: { serverId: 'home', accountId: 'member', machineId: 'machine', installationId: 'installation' },
                });
                await expect(requesterGateway.supervise(spec)).rejects.toMatchObject({
                    code: 'agent_isolation_unavailable', data: { execLaunch: 'notStarted' },
                });
                recordReadiness();

                await expectHostGateway(gateway);
                recordReadiness();
                workspaceRoots = [memberRoot];
                await expect(gateway.supervise(withCwd(otherMemberRoot))).rejects.toMatchObject(refuses('workspace_exec_isolation_unavailable'));
                recordReadiness();
                // Disabled and enabled root-free host launches surround the two workspace
                // refusals and the requester-qualified launch, each of which needs admission.
                expect(readinessCalls).toEqual([0, 1, 1, 0, 1]);
            } finally {
                controller.abort();
                await managedServices.dispose();
                await owners.dispose();
            }
        });
    });

    it.each([true, false])('keeps root-free Machine-native execution tied to declared system tools (declared: %s)', async declared => {
        let prepared = 0;
        const executable = { kind: 'systemTool' as const, id: 'fixture.node' };
        const resolveExecutable = createStableManagedExecutableResolver({
            systemTools: declared ? [{
                pluginId: 'fixture.native', provenance: 'external', source: { kind: 'bundled' },
                definition: { id: executable.id, title: 'Fixture runtime', executableNames: ['fixture-node'] },
            }] : [],
            managedDependencies: { resolveExecutable: async () => { throw new Error('Unexpected dependency lookup'); } },
            resolveSystemTool: async ({ toolId }) => ({ toolId, command: process.execPath }),
        });
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
            exec: {
                agentIsolation: {
                    read: () => ({ enabled: true, status: { kind: 'applying', phase: 'runtime_replacement' }, workspaceRoots: [] }),
                    prepareLaunch: async () => { prepared++; throw new Error('Machine administration cannot prepare Agent material'); },
                },
                resolveExecutable,
                resolvePath: async () => { throw new Error('Machine administration has no Workspace path'); },
            },
        });
        const controller = new AbortController();
        const services = owners.createOperationServices({
            plugin: { id: 'fixture.native', version: '1.0.0' },
            contribution: { id: 'systemd', qualifiedId: 'fixture.native/projectNativeAdapters/systemd' },
            occurrenceId: 'machine-native', correlationId: 'machine-native',
            surface: 'cli', signal: controller.signal, isOccurrenceCurrent: () => true,
        }, {
            executionKind: 'machine_native',
            filesystemRoots: { pluginData: process.cwd(), projects: new Map() },
            hostAccessRequests: [{ required: true, request: {
                id: 'process', capability: 'process', reason: 'Observe the admitted Machine service',
                scope: { executables: declared ? [executable] : [] },
            } }],
        });
        try {
            const request = { executable,
                args: ['-e', 'process.stdout.write(JSON.stringify({uid:process.getuid?.()??null}))'] };
            if (!declared) {
                const refused = { code: 'plugin_system_tool_undeclared', execLaunch: 'notStarted' };
                await expect(services.exec.run(request)).rejects.toMatchObject(refused);
                await expect(services.exec.spawn(request)).rejects.toMatchObject(refused);
                expect(prepared).toBe(0);
                return;
            }
            const result = await services.exec.run(request);
            expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
            expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual({ uid: process.getuid?.() ?? null });
            expect(prepared).toBe(0);
        } finally { controller.abort(); await owners.dispose(); }
    });

    it('refuses unqualified workspace admin access before run or spawn reaches the endpoint', async () => {
        let connections = 0;
        const endpoint = createServer((_request, response) => response.end('host-admin-positive-control'));
        endpoint.on('connection', () => { connections += 1; });
        const executable = { kind: 'systemTool' as const, id: 'fixture.node' };
        let enabled = false;
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write() {} },
            exec: {
                agentIsolation: { read: () => ({
                    ...readAgentIsolationSnapshot({
                        metadata: { status: 'ready', metadata: { agentIsolation: { enabled } }, metadataVersion: 1 },
                        // Observation boundary fixture: no installed-endpoint protection
                        // producer or native OS denial is claimed by this test.
                        daemonState: { runtimeId: 'current', agentIsolation: {
                            kind: 'unavailable', code: 'local_admin_api_accessible',
                        } },
                        runtimeId: 'current', platform: process.platform,
                    }),
                    workspaceRoots: [process.cwd()],
                }) },
                resolveExecutable: async () => ({ command: process.execPath }),
                resolvePath: async () => process.cwd(),
            },
        });
        const controller = new AbortController();
        const services = owners.createOperationServices({
            plugin: { id: 'fixture.isolation', version: '1.0.0' },
            contribution: { id: 'run', qualifiedId: 'fixture.isolation/actions/run' },
            occurrenceId: 'isolation-composition', correlationId: 'isolation-composition',
            surface: 'cli', signal: controller.signal, isOccurrenceCurrent: () => true,
        }, {
            filesystemRoots: { pluginData: process.cwd(), workspace: process.cwd(), projects: new Map() },
            environment: {},
            hostAccessRequests: [{ required: true, request: {
                id: 'process', capability: 'process', reason: 'Run the admitted workspace command',
                scope: { executables: [executable] },
            } }],
        });
        try {
            await new Promise<void>((resolve, reject) => {
                endpoint.once('error', reject);
                endpoint.listen(0, '127.0.0.1', resolve);
            });
            const address = endpoint.address();
            if (!address || typeof address === 'string') throw new Error('Expected a TCP endpoint');
            const url = `http://127.0.0.1:${address.port}/admin`;
            const request = { executable, cwd: { root: 'workspace' as const, relativePath: '' },
                args: ['-e', 'require("node:http").get(process.argv[1], response => { response.pipe(process.stdout); }).on("error", error => { console.error(error.message); process.exitCode = 1; });', url] };
            const result = await services.exec.run(request);
            expect(new TextDecoder().decode(result.stdout)).toBe('host-admin-positive-control');
            expect(connections).toBe(1);
            enabled = true;
            const refusal = { code: 'workspace_exec_isolation_unavailable', retryable: false, execLaunch: 'notStarted',
                details: { reason: process.platform === 'linux' ? 'local_admin_api_accessible' : 'unsupported_platform' } };
            await expect(services.exec.run(request)).rejects.toMatchObject(refusal);
            await expect(services.exec.spawn(request)).rejects.toMatchObject(refusal);
            expect(connections).toBe(1);
        } finally {
            controller.abort();
            if (endpoint.listening) {
                await new Promise<void>((resolve, reject) => endpoint.close(error => error ? reject(error) : resolve()));
            }
        }
    });
});

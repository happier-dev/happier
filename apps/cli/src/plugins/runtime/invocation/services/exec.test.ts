import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describe, expect, it, vi } from 'vitest';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { materializeSessionConnectedAccountProcessEnvironment } from '@/daemon/connectedServices/materialize/processConnectedAccountEnvironment';
import * as filesystemBoundary from 'node:fs';
import { mkdir, readFile, realpath, rmdir, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { WebSocketServer } from 'ws';
import { CODEX_RAW_PROXY_FIXTURE_SCRIPT, createCodexControlSocketFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/client.test-support';

import { PluginError } from '@happier-dev/plugin-sdk';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { redactTranscriptSecrets, runInExecutionRunTranscriptSecretScope, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';

import {
    adaptStablePluginExecLegacyProcessHandle,
    authorizePluginExecLaunchForHost,
    authorizeResolvedProjectExecLaunchForHost,
    createStableRunnerPluginExecService,
    createStablePluginExecService,
    readPluginExecProcessCustodyForHost,
    disposePluginProtocolClientGracefullyForHost,
    bindPluginExecProcessOwnerForHost,
    installManagedProcessCustodyForHost,
    createProjectNativeToolchainIoForHost,
    produceProjectLaunchEnvironmentForHost,
    resolvePluginExecManagedDependencyForHost,
    resolvePluginExecSystemToolForHost,
    resolveStablePluginExecInvocation,
    spawnAuthorizedHostExecLaunchForHost,
} from './exec';
import { readSupervisedPluginProcessIdForHost, spawnSupervisedPluginProcess } from '../../exec/processSupervisor';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { resolveProjectNativeCommand } from '@/workspaces/projectSetup/projectNativeResolution';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { ProjectNativeToolchainUncertainError } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import { waitForProcessExit } from '@/testkit/process/spawn';
import { resolvePluginPathWithinRoots } from './filesystem';
import { encodeAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { parseProcessOwnerTag, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { configuration } from '@/configuration';
import { createEndOwnerRemainder } from '@/daemon/processes/endOwnerRemainder';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { readProcessCensus } from '@/processes/census/processCensus';
import { resolveProcessOwnership } from '@/daemon/processes/ownership/resolveProcessOwnership';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import { captureProcessTree, terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import * as processTreeBoundary from '@/processes/terminate/terminateProcessTree';
import type { PluginFileSystemRoots } from './types';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { assemblePluginRuntimeConsumers } from '../../composition/consumerAssembly';
import { activatePluginRuntimeRegistry } from '../../lifecycle/manager';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createProductionPluginInvocationServiceOwners } from './production';

const executable = Object.freeze({ kind: 'systemTool', id: 'fixture.node' } as const satisfies ManagedExecutableRef);

function createService(options?: Readonly<{ current?: () => boolean; controller?: AbortController;
    signal?: AbortSignal;
    filesystemRoots?: PluginFileSystemRoots }>) {
    return createStablePluginExecService({
        signal: options?.signal ?? options?.controller?.signal ?? new AbortController().signal,
        isOccurrenceCurrent: options?.current ?? (() => true),
        async resolveExecutable(ref) {
            expect(ref).toEqual(executable);
            return { command: process.execPath, args: [], env: {} };
        },
        async resolvePath(path) {
            return resolvePluginPathWithinRoots(options?.filesystemRoots ?? {
                pluginData: process.cwd(), workspace: process.cwd(), projects: new Map(),
            }, path);
        },
    });
}

describe('createStablePluginExecService', () => {
    it('refuses managed Chrome acquisition after the invocation is cancelled', async () => {
        const controller = new AbortController();
        const service = createService({ controller });
        controller.abort();
        await expect(service.prepareManagedBrowser!()).rejects.toMatchObject({ code: 'plugin_exec_aborted' });
    });

    it.skipIf(process.platform === 'win32').each([
        { mode: 'renewing', stop: 'dispose', signalHandler: 'setTimeout(save, 1000)' },
        { mode: 'ignoring SIGTERM', stop: 'abort', signalHandler: 'undefined' },
        { mode: 'idle', stop: 'finite', signalHandler: 'process.exit(0)' },
    ] as const)('settles a $mode Claude process when stopped by $stop', async ({ mode, stop, signalHandler }) => {
        await withTempDir('claude-grace-', async directory => {
            const ready = join(directory, 'ready');
            const saved = join(directory, 'saved');
            const descendantStopped = join(directory, 'descendant-stopped');
            const executable = { kind: 'systemTool', id: 'claude-cli' } as const;
            const controller = new AbortController();
            const service = createStablePluginExecService({
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                async resolveExecutable() { return { command: process.execPath }; },
                async resolvePath() { return directory; },
            });
            const launch = { executable, args: ['-e', [
                'const fs = require("node:fs");',
                `const save = () => { fs.writeFileSync(${JSON.stringify(saved)}, "invented-sign-in"); process.exit(0); };`,
                `process.on("SIGTERM", () => { ${signalHandler}; });`,
                mode === 'renewing' ? [
                    'require("node:child_process").spawn(process.execPath, ["-e",',
                    JSON.stringify([
                        'const fs = require("node:fs");',
                        'const [ready, saved, stopped] = process.argv.slice(1);',
                        'process.on("SIGTERM", () => { fs.writeFileSync(stopped, fs.existsSync(saved) ? "after" : "before"); process.exit(0); });',
                        'fs.writeFileSync(ready, "ready");',
                        'setInterval(() => {}, 1000);',
                    ].join('\n')),
                    `, ${JSON.stringify(ready)}, ${JSON.stringify(saved)}, ${JSON.stringify(descendantStopped)}], {stdio: "ignore"});`,
                ].join('\n') : `fs.writeFileSync(${JSON.stringify(ready)}, "ready");`,
                'setInterval(() => {}, 1000);',
            ].join('\n')] };
            const query = stop === 'finite' ? null : await service.clients.spawn({
                kind: 'jsonStream', launch, maxFrameBytes: 1024,
            }, { signal: controller.signal });
            const result = query ? query.wait() : service.run(launch, { signal: controller.signal });
            try {
                await vi.waitFor(() => expect(filesystemBoundary.existsSync(ready)).toBe(true));
                const start = performance.now();
                if (stop === 'dispose') await query?.dispose();
                else controller.abort();
                const settled = await result;
                const elapsedMs = performance.now() - start;
                if (mode === 'renewing') {
                    expect(await readFile(saved, 'utf8')).toBe('invented-sign-in');
                    expect(await readFile(descendantStopped, 'utf8')).toBe('after');
                }
                if (mode === 'ignoring SIGTERM') {
                    expect(settled.termination.observed).toMatchObject({ kind: 'signal', signal: 'SIGKILL' });
                    expect(elapsedMs).toBeGreaterThanOrEqual(2_900);
                    expect(elapsedMs).toBeLessThan(6_000);
                } else {
                    expect(settled.termination.observed).toMatchObject({ kind: 'exit', exitCode: 0 });
                    if (mode === 'idle') expect(elapsedMs).toBeLessThan(1_500);
                }
            } finally {
                controller.abort();
                await query?.dispose();
                await result;
            }
        });
    }, 10_000);

    it.each(['caller', 'host'] as const)('cancels admitted finite work on actual %s cancellation', async source => {
        const cancellation = new AbortController();
        let ready!: () => void;
        let observedOutput = '';
        const started = new Promise<void>(resolve => { ready = resolve; });
        const service = createStablePluginExecService({
            signal: source === 'host' ? cancellation.signal : new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd(),
            observeProcessOutput(output) {
                observedOutput += new TextDecoder().decode(output.data);
                if (observedOutput.includes('ready')) ready();
            },
        });
        const pending = service.run({ executable, args: ['-e', 'process.stdout.write("ready");setInterval(() => {}, 1000)'] },
            { outputDelivery: 'invocation', ...(source === 'caller' ? { signal: cancellation.signal } : {}) });
        try {
            await started;
            cancellation.abort();
            await expect(pending).resolves.toMatchObject({ termination: { requestedBy: { kind: 'abort' } } });
        } finally { cancellation.abort(); await pending.catch(() => undefined); }
    });

    it('finishes an admitted finite run after retirement and refuses the next launch', async () => {
        let entered!: () => void;
        const admitted = new Promise<void>(resolve => { entered = resolve; });
        let release!: () => void;
        const server = createServer((_request, response) => {
            release = () => response.end('completed');
            entered();
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected a TCP fixture address');
        const registry = await activatePluginRuntimeRegistry({
            contributes: createResolvedContributionRegistry({}), generation: 1,
        });
        const consumers = assemblePluginRuntimeConsumers({ activatedRegistry: registry,
            onFencePlugin() {}, async retirePluginDatabases() {} });
        const owners = createProductionPluginInvocationServiceOwners({
            resolveRetirementSignal: pluginId => consumers.resolveLifecycle(pluginId).retirementSignal,
            exec: { resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd() },
        });
        const operationSignal = consumers.composeSignal('acme.finite-exec');
        const service = owners.createOperationServices({
            plugin: { id: 'acme.finite-exec', version: '1' },
            contribution: { id: 'finite', qualifiedId: 'acme.finite-exec/actions/finite' },
            occurrenceId: 'finite', correlationId: 'finite', surface: 'cli',
            signal: operationSignal,
            isOccurrenceCurrent: () => consumers.isPluginCurrent('acme.finite-exec'),
        }, { hostAccessRequests: [], environment: {},
            filesystemRoots: { pluginData: process.cwd(), workspace: process.cwd(), projects: new Map() },
        }).exec;
        const request = { executable, args: ['-e',
            `require('node:http').get('http://127.0.0.1:${address.port}',r=>{r.pipe(process.stdout);r.on('end',()=>process.exit(0));});`,
        ] };
        const pending = service.run(request);
        let open: Awaited<ReturnType<typeof service.spawn>> | undefined;
        try {
            await admitted;
            open = await service.spawn({ executable, args: ['-e', 'setInterval(() => {}, 1000)'] });
            consumers.fencePlugins(['acme.finite-exec']);
            expect(operationSignal.aborted).toBe(false);
            await expect(open.wait()).resolves.toMatchObject({
                termination: { requestedBy: { kind: 'dispose', reason: 'generationRetired' } },
            });
            release();
            await expect(pending).resolves.toMatchObject({
                stdout: new Uint8Array(Buffer.from('completed')),
                termination: { observed: { kind: 'exit', exitCode: 0 } },
            });
            await expect(service.run(request)).rejects.toMatchObject({ code: 'plugin_generation_stale' });
        } finally {
            release?.();
            await open?.dispose();
            await pending.catch(() => undefined);
            consumers.dispose('test shutdown');
            await owners.dispose();
            await registry.dispose();
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });

    it('round-trips WebSocket JSON-RPC through private process bytes while a secret redaction lease is active', async () => {
        const maxFrameBytes = 128 * 1024;
        const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
        await new Promise<void>(resolve => server.once('listening', resolve));
        const address = server.address();
        if (typeof address === 'string' || !address) throw new Error('Expected a TCP fixture address');
        const requests: Array<{ method: string; params?: unknown }> = [];
        server.on('connection', socket => socket.on('message', payload => {
            const request = JSON.parse(payload.toString()) as { id?: number; method: string; params?: unknown };
            requests.push(request);
            if (request.id !== undefined && request.method !== 'never') socket.send(JSON.stringify({ id: request.id,
                result: request.method === 'thread/resume' ? { oversized: 'x'.repeat(maxFrameBytes * 4) } : request.params ?? null }));
        }));
        const service = createService();
        const source = { environmentId: 'ws-env', environmentInstanceId: 'ws-instance', deploymentId: 'ws-deploy',
            machineId: 'machine', installationId: 'installation', rootPath: process.cwd(), manifestFingerprint: 'manifest',
            async assertCurrent() {}, async commit() {}, async abort() {} };
        const port = createDeploymentExecEnvPortForHost({ source, phase: 'runtime',
            signal: new AbortController().signal, isCurrent: () => true,
            async prepare() { return { env: { SECRET: 'private-ws-sentinel' }, secretValues: ['private-ws-sentinel'], refs: [],
                async recheck() {}, dispose() {} }; } });
        const handle = await service.clients.spawn({ kind: 'jsonRpc', framing: 'webSocket', maxFrameBytes,
            cancellationMethod: '$/cancelRequest', launch: { executable,
                deploymentEnv: await port.prepare({ source, phase: 'runtime' }),
                args: ['-e', `const s=require('node:net').connect(${address.port},'127.0.0.1');process.stdin.pipe(s);s.pipe(process.stdout);s.on('end',()=>process.exit(0));`] } });
        try {
            const payload = { text: 'λ😀\u0000private-ws-sentinel'.repeat(2000) };
            await expect(handle.client.request('initialize', payload, { timeoutMs: 1500 })).resolves.toEqual(payload);
            await handle.client.notify('initialized');
            const controller = new AbortController();
            const pending = handle.client.request('never', null, { signal: controller.signal });
            const rejected = expect(pending).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_ABORTED' });
            await vi.waitFor(() => expect(requests.some(request => request.method === 'never')).toBe(true));
            controller.abort();
            await rejected;
            await expect(handle.client.request('never', null, { timeoutMs: 10 })).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_REQUEST_TIMEOUT' });
            await expect(handle.client.request('thread/resume', { threadId: 'thread-1' })).rejects.toMatchObject({
                code: 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR',
                message: expect.stringContaining('JSON-RPC frame exceeded the configured size limit'),
            });
            await expect(handle.client.request('thread/read', { threadId: 'thread-1', includeTurns: false })).resolves.toEqual({ threadId: 'thread-1', includeTurns: false });
            await vi.waitFor(() => expect(requests.some(request => request.method === '$/cancelRequest')).toBe(true));
        } finally {
            await handle.dispose();
            for (const socket of server.clients) socket.terminate();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
        expect((await handle.wait()).termination.requestedBy).toEqual({ kind: 'dispose', reason: 'caller' });
        expect(server.clients.size).toBe(0);
    });

    it.skipIf(process.platform === 'win32')('connects native Unix JSON-RPC with real startup errors and correlated oversized-response recovery', async () => {
        await withTempDir('hcu-', async directory => {
            const socketPath = join(directory, 'native.sock');
            let current = true;
            const service = createService({ current: () => current });
            const spec = { endpoint: { kind: 'unixWebSocket' as const, socketPath }, maxFrameBytes: 1024 };
            await expect(service.clients.connectJsonRpc(spec)).rejects.toMatchObject({ code: 'ENOENT', syscall: 'connect' });
            const server = await createCodexControlSocketFixture(socketPath, (request): ReturnType<Parameters<typeof createCodexControlSocketFixture>[1]> => {
                if (request.method === 'thread/resume') return { oversized: 'λ😀'.repeat(1024) };
                return { thread: { id: 'native-thread', name: 'λ😀 Native title' } };
            });
            try {
                const connection = await service.clients.connectJsonRpc(spec);
                try {
                    await expect(connection.client.request('thread/resume', { threadId: 'native-thread' })).rejects.toMatchObject({
                        code: 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR',
                        message: expect.stringContaining('JSON-RPC frame exceeded the configured size limit'),
                    });
                    await expect(connection.client.request('thread/read', { threadId: 'native-thread', includeTurns: false }))
                        .resolves.toEqual({ thread: { id: 'native-thread', name: 'λ😀 Native title' } });
                    current = false;
                    await expect(connection.client.request('thread/read')).rejects.toMatchObject({ code: 'plugin_generation_stale' });
                } finally { current = true; await connection.dispose(); }
                await connection.closed;
                await vi.waitFor(() => expect(server.activeConnections).toBe(0));
                const controller = new AbortController();
                const next = await service.clients.connectJsonRpc(spec, { signal: controller.signal });
                await expect(next.client.request('thread/read')).resolves.toMatchObject({ thread: { id: 'native-thread' } });
                controller.abort();
                await next.closed;
                await vi.waitFor(() => expect(server.activeConnections).toBe(0));
                expect(server.connectionCount).toBe(2);
                const opening = service.clients.connectJsonRpc(spec);
                const rejected = expect(opening).rejects.toBeInstanceOf(PluginError);
                const custody = readPluginExecProcessCustodyForHost(service);
                try { expect(custody.hasUnsettledProcesses()).toBe(true); }
                finally {
                    await custody.requestStop();
                    await rejected;
                    await custody.waitForSettlement();
                }
                expect(custody.hasUnsettledProcesses()).toBe(false);
            } finally { await server.close(); }
        }, '/tmp');
    });

    it.skipIf(process.platform === 'win32')('rejects a WebSocket header above the existing driver ceiling without awaiting its body', async () => {
        await withTempDir('hch-', async directory => {
            const header = Buffer.alloc(10);
            header[0] = 0x81;
            header[1] = 0x7f;
            header.writeBigUInt64BE(100n * 1024n * 1024n + 1n, 2);
            const socketPath = join(directory, 'native.sock');
            const server = await createCodexControlSocketFixture(socketPath, () => undefined,
                { onConnection: socket => { socket.write(header); } });
            try {
                const connection = await createService().clients.connectJsonRpc({ endpoint: { kind: 'unixWebSocket', socketPath } });
                try {
                    await expect(connection.client.request('initialize', {}, { timeoutMs: 500 })).rejects.toMatchObject({
                        code: 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR', cause: { code: 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' },
                    });
                    await connection.closed;
                } finally { await connection.dispose(); }
            } finally { await server.close(); }
        }, '/tmp');
    });

    it.skipIf(process.platform === 'win32').each([
        ['spawn', 'notification'], ['connect', 'notification'],
        ['spawn', 'request'], ['connect', 'request'],
        ['spawn', 'inFlightRequest'], ['connect', 'inFlightRequest'],
    ] as const)('retires %s JSON-RPC before stale %s callback effects', async (transport, operation) => {
        await withTempDir('hcg-', async directory => {
            const socketPath = join(directory, 'native.sock');
            const server = await createCodexControlSocketFixture(socketPath, () => undefined);
            let current = true;
            const service = createService({ current: () => current });
            const handle = transport === 'spawn'
                ? await service.clients.spawn({ kind: 'jsonRpc', framing: 'webSocket', launch: { executable,
                    args: ['-e', CODEX_RAW_PROXY_FIXTURE_SCRIPT, socketPath] } })
                : await service.clients.connectJsonRpc({ endpoint: { kind: 'unixWebSocket', socketPath } });
            let closed = false;
            void ('closed' in handle ? handle.closed : handle.wait()).then(() => { closed = true; });
            let callbackEffects = 0;
            let entered!: () => void;
            const started = new Promise<void>(resolve => { entered = resolve; });
            let complete!: () => void;
            const completion = new Promise<void>(resolve => { complete = resolve; });
            handle.client.onNotification(() => { callbackEffects += 1; });
            handle.client.onRequest('approval', async () => {
                callbackEffects += 1;
                entered();
                if (operation === 'inFlightRequest') await completion;
                return { approved: true };
            });
            try {
                await vi.waitFor(() => expect(server.connectionCount).toBe(1));
                if (operation === 'inFlightRequest') {
                    server.send({ id: 123, method: 'approval' });
                    await started;
                    current = false;
                    complete();
                } else {
                    current = false;
                    server.send(operation === 'notification' ? { method: 'native/change' } : { id: 123, method: 'approval' });
                }
                await vi.waitFor(() => expect(closed || callbackEffects > (operation === 'inFlightRequest' ? 1 : 0)
                    || server.requests.some(request => request.id === 123 && !request.method)).toBe(true));
                expect(callbackEffects).toBe(operation === 'inFlightRequest' ? 1 : 0);
                expect(server.requests.some(request => request.id === 123 && !request.method)).toBe(false);
                expect(closed).toBe(true);
            } finally { complete(); await handle.dispose(); await server.close(); }
        }, '/tmp');
    });

    it('retains an admitted native environment beyond client exit until its native owner releases it', async () => {
        const service = createStablePluginExecService({
            environment: { PATH: '/bin', HOME: process.cwd(), COMPOSE_PROJECT_NAME: 'ambient-project', UNREVIEWED: 'ambient-value' },
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd() });
        let disposed = 0;
        let release: (() => void | Promise<void>) | undefined;
        const source = { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy',
            machineId: 'machine', installationId: 'installation', rootPath: process.cwd(), manifestFingerprint: 'manifest',
            async assertCurrent() {}, async commit() {}, async abort() {} };
        const port = createDeploymentExecEnvPortForHost({ source, phase: 'runtime',
            signal: new AbortController().signal, isCurrent: () => true,
            async prepare() { return { env: { SECRET: 'native-retained-secret', PORT: '3000' }, secretValues: ['native-retained-secret'], refs: [],
                async recheck() {}, dispose() { disposed += 1; } }; } });
        const request = { executable, deploymentEnv: await port.prepare({ source, phase: 'runtime' }), args: ['-e',
            'process.stdout.write(JSON.stringify({secret:process.env.SECRET,port:process.env.PORT,ambient:process.env.UNREVIEWED,compose:process.env.COMPOSE_PROJECT_NAME}))'] };
        const launch = await authorizePluginExecLaunchForHost(service, request, { agentIsolation: null });
        const supervised = spawnAuthorizedHostExecLaunchForHost(launch, { retainLaunch(value) { release = value; } });
        try {
            const result = await supervised.handle.wait();
            expect(JSON.parse(Buffer.from(result.stdout).toString())).toMatchObject({ secret: '[REDACTED]', port: '3000' });
            expect(disposed, 'Docker client exit does not settle the native command').toBe(0);
            expect(release).toBeTypeOf('function');
            await release?.();
            expect(disposed).toBe(1);
        } finally { await supervised.dispose(); await release?.(); }
    });

    it('reports the missing service-output support executable before spawning', () => {
        // Hide the packaged native helper at the filesystem boundary only.
        const exists = filesystemBoundary.existsSync;
        const assets = vi.spyOn(filesystemBoundary, 'existsSync').mockImplementation(path =>
            /[\\/]happier-process-custody(?:\.exe)?$/u.test(String(path)) ? false : exists(path));
        const release = vi.fn();
        try {
            let failure: unknown;
            try {
                spawnAuthorizedHostExecLaunchForHost({
                    command: process.execPath, args: ['-e', 'process.exit(0)'], env: {}, release,
                }, { serviceOutputLifetime: { serviceId: 'project-worker' } });
            } catch (error) {
                failure = error;
            }
            expect(projectActionFailureCauseV1(failure)).toMatchObject({
                errorCode: 'plugin_managed_service_unavailable', nativeErrorReason: 'service_output_support_executable_missing',
            });
            expect(release).toHaveBeenCalledOnce();
        } finally {
            assets.mockRestore();
        }
    });

    it('preserves the host launch frame through the actual authorized spawn boundary', async () => {
        const preamble = Buffer.from([72, 65, 80, 0, 255]);
        const input = Buffer.from([0, 10, 255, 128, 65]);
        const supervised = spawnAuthorizedHostExecLaunchForHost({ command: process.execPath,
            args: ['-e', 'process.stdin.pipe(process.stdout)'], env: {}, stdinPreamble: preamble,
            stdin: input, release() {} });
        try {
            const result = await supervised.handle.wait();
            expect(Buffer.from(result.stdout)).toEqual(Buffer.concat([preamble, input]));
        } finally { await supervised.dispose(); }
    });

    it('lets trusted code choose Exec and add environment while preserving attachment custody and redaction', async () => {
        const service = createService();
        let current = true;
        let disposed = 0;
        const source = { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy',
            machineId: 'machine', installationId: 'installation', rootPath: process.cwd(), manifestFingerprint: 'manifest',
            async assertCurrent() { if (!current) throw new Error('source_stale'); }, async commit() {}, async abort() {} };
        const port = createDeploymentExecEnvPortForHost({ source, phase: 'runtime',
            signal: new AbortController().signal, isCurrent: () => current,
            async prepare() { return { env: { S0_SECRET: 's0-secret-sentinel', PORT: '3000', COMMIT: 'abc123' },
                secretValues: ['s0-secret-sentinel'], refs: [{ resourceId: 'resource', resourceRevision: 1 }],
                async recheck() { if (!current) throw new Error('binding_stale'); }, dispose() { disposed += 1; } }; },
        });
        await expect(port.prepare({ source, phase: 'build' })).rejects.toMatchObject({ code: 'unavailable' });
        await expect(port.prepare({ source: { ...source }, phase: 'runtime' })).rejects.toMatchObject({ code: 'unavailable' });
        const attachment = await port.prepare({ source, phase: 'runtime' });
        // Plugins are trusted, unsandboxed code. The attachment is launch
        // custody, not a per-plugin permission or secret-disclosure fence.
        const launch = await authorizePluginExecLaunchForHost(service, { executable, deploymentEnv: attachment,
            env: { S0_SECRET: 'caller-value', EXTRA: 'trusted-addition' } }, { agentIsolation: null });
        expect(launch.env).toMatchObject({ S0_SECRET: 's0-secret-sentinel', PORT: '3000', COMMIT: 'abc123', EXTRA: 'trusted-addition' });
        expect(launch.secretRedactionLease?.redact('s0-secret-sentinel PORT=3000 COMMIT=abc123'))
            .toBe('[REDACTED] PORT=3000 COMMIT=abc123');
        await expect(authorizePluginExecLaunchForHost(service, { executable, deploymentEnv: attachment }, { agentIsolation: null }))
            .rejects.toMatchObject({ code: 'unavailable' });
        await launch.release();
        expect(disposed).toBe(1);
        // The final Exec overlay is owned finite custody too: clearing only the
        // materializer's original map must not leave a secret-bearing clone.
        expect(Object.keys(launch.env)).toEqual([]);
        expect(launch.secretRedactionLease?.values()).toEqual([]);
        const stale = await port.prepare({ source, phase: 'runtime' });
        current = false;
        await expect(authorizePluginExecLaunchForHost(service, { executable, deploymentEnv: stale }, { agentIsolation: null })).rejects.toThrow();
        expect(disposed).toBe(2);
    });

    it('sanitizes attached process capture and live output before returning them to a plugin', async () => {
        const output: string[] = [];
        const service = createStablePluginExecService({
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd(),
            observeProcessOutput: event => { output.push(Buffer.from(event.data).toString('utf8')); },
        });
        const source = { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy',
            machineId: 'machine', installationId: 'installation', rootPath: process.cwd(), manifestFingerprint: 'manifest',
            async assertCurrent() {}, async commit() {}, async abort() {} };
        const port = createDeploymentExecEnvPortForHost({ source, phase: 'runtime',
            signal: new AbortController().signal, isCurrent: () => true,
            async prepare() { return { env: { S0_SECRET: 's0-secret-sentinel', PORT: '3000' },
                secretValues: ['s0-secret-sentinel'], refs: [{ resourceId: 'resource', resourceRevision: 1 }],
                async recheck() {}, dispose() {} }; },
        });
        const deploymentEnv = await port.prepare({ source, phase: 'runtime' });
        const result = await service.run({ executable, deploymentEnv, args: ['-e',
            'process.stdout.write(process.env.S0_SECRET.slice(0,5));setImmediate(()=>{process.stdout.write(process.env.S0_SECRET.slice(5)+" PORT="+process.env.PORT);process.stderr.write(process.env.S0_SECRET)})'],
        }, { outputDelivery: 'invocation' });
        expect(Buffer.from(result.stdout).toString()).toBe('[REDACTED] PORT=3000');
        expect(Buffer.from(result.stderr).toString()).toBe('[REDACTED]');
        expect(output.join('')).not.toContain('s0-secret-sentinel');
        expect(output.join('')).toContain('[REDACTED]');
    });

    it('carries an admitted invocation channel: host input reaches the spawned process, its output reaches the observer', async () => {
        const output: string[] = [];
        let sink: Readonly<{ write(data: Uint8Array): Promise<void>; closeStdin(): Promise<void> }> | null = null;
        let unbound = 0;
        const service = createStablePluginExecService({
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd(),
            observeProcessOutput: event => { if (event.stream === 'stdout') output.push(Buffer.from(event.data).toString('utf8')); },
            bindProcessInput: process => { sink = process; return () => { unbound += 1; }; },
        });
        // A channel process echoes every input line until its stdin ends.
        const handle = await service.spawn({ executable, args: ['-e',
            'process.stdin.on("data",d=>process.stdout.write("got:"+d));process.stdin.on("end",()=>process.exit(0))'] },
        { outputDelivery: 'invocation' });
        expect(sink).not.toBeNull();
        await sink!.write(Buffer.from('one\n'));
        await vi.waitFor(() => expect(output.join('')).toBe('got:one\n'));
        await sink!.write(Buffer.from('two\n'));
        await vi.waitFor(() => expect(output.join('')).toBe('got:one\ngot:two\n'));
        await sink!.closeStdin();
        await expect(handle.waitForExit()).resolves.toMatchObject({ observed: { kind: 'exit', exitCode: 0 } });
        await vi.waitFor(() => expect(unbound).toBe(1));
    });

    it('binds no invocation channel to a process that did not select invocation delivery', async () => {
        let bound = 0;
        const service = createStablePluginExecService({
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd(),
            bindProcessInput: () => { bound += 1; return () => undefined; },
        });
        const handle = await service.spawn({ executable, args: ['-e', 'process.exit(0)'] });
        await handle.waitForExit();
        expect(bound).toBe(0);
    });

    it('rechecks deployment binding custody after asynchronous launch admission and before spawn', async () => {
        let current = true;
        let disposed = 0;
        const service = createStablePluginExecService({
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }), resolvePath: async () => process.cwd(),
            assertLaunchCurrent: async () => { current = false; },
        });
        const source = { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy',
            machineId: 'machine', installationId: 'installation', rootPath: process.cwd(), manifestFingerprint: 'manifest',
            async assertCurrent() {}, async commit() {}, async abort() {} };
        const port = createDeploymentExecEnvPortForHost({ source, phase: 'runtime',
            signal: new AbortController().signal, isCurrent: () => true,
            async prepare() { return { env: { S0_SECRET: 's0-secret-sentinel' }, secretValues: ['s0-secret-sentinel'], refs: [],
                async recheck() { if (!current) throw new PluginError({ code: 'secret_missing', message: 'Binding withdrawn' }); },
                dispose() { disposed += 1; } }; },
        });
        const deploymentEnv = await port.prepare({ source, phase: 'runtime' });
        await expect(service.run({ executable, deploymentEnv, args: ['-e', 'process.stdout.write("spawned")'] }))
            .rejects.toMatchObject({ code: 'secret_missing', execLaunch: 'notStarted' });
        expect(disposed).toBe(1);
    });

    it('refuses unqualified workspace Exec before spawn while requested isolation is not effective', async () => {
        const params = {
            allowedExecutables: [executable], signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }),
            resolvePath: async () => process.cwd(),
            agentIsolation: {
                read: () => ({ enabled: true, status: { kind: 'applying' as const, phase: 'runtime_replacement' as const },
                    workspaceRoots: [process.cwd()] }),
            },
        };
        const service = createStablePluginExecService(params);
        await expect(authorizePluginExecLaunchForHost(service, {
            executable, args: ['--version'], cwd: { root: 'workspace', relativePath: '' },
        }, { agentIsolation: null })).rejects.toMatchObject({ code: 'workspace_exec_isolation_unavailable', execLaunch: 'notStarted' });
    });

    it('applies workspace isolation admission to forwarded authorized launches', async () => {
        const release = vi.fn();
        const params = {
            allowedExecutables: [executable], signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }),
            resolvePath: async () => process.cwd(),
            authorizeLaunch: async () => ({ command: process.execPath, args: ['--version'], env: {}, cwd: process.cwd(), release }),
            agentIsolation: {
                read: () => ({ enabled: true, status: { kind: 'unavailable' as const, code: 'launch_probe_failed' as const },
                    workspaceRoots: [process.cwd()] }),
            },
        };
        await expect(authorizePluginExecLaunchForHost(createStablePluginExecService(params), { executable }, { agentIsolation: null }))
            .rejects.toMatchObject({ code: 'workspace_exec_isolation_unavailable', execLaunch: 'notStarted' });
        expect(release).toHaveBeenCalledOnce();
    });

    it.each(['ordinary', 'forwarded'] as const)('refuses a workspace cwd symlink escape before canonicalization can erase its enrolled origin (%s)', async route => {
        await withTempDir('workspace-exec-isolation-', async root => {
            const workspace = join(root, 'workspace');
            const outside = join(root, 'workspace-sibling');
            await mkdir(workspace);
            await mkdir(outside);
            const escape = join(workspace, 'escape');
            await symlink(outside, escape, process.platform === 'win32' ? 'junction' : 'dir');
            const service = createStablePluginExecService({ signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: process.execPath }),
                resolvePath: async () => workspace,
                ...(route === 'forwarded' ? {
                    // The daemon transport returns its already-canonical tuple.
                    authorizeLaunch: async (request: Parameters<typeof authorizePluginExecLaunchForHost>[1]) => ({
                        command: process.execPath, args: [], env: {},
                        cwd: await realpath(typeof request.cwd === 'string' ? request.cwd : workspace), release() {},
                    }),
                } : {}),
                agentIsolation: { read: () => ({ enabled: true,
                    status: { kind: 'applying', phase: 'runtime_replacement' }, workspaceRoots: [workspace] }) },
            });
            await expect(authorizePluginExecLaunchForHost(service, { executable, cwd: escape }, { agentIsolation: null }))
                .rejects.toMatchObject({ code: 'workspace_exec_isolation_unavailable', execLaunch: 'notStarted' });
            // A real sibling is trusted non-workspace administration, not a prefix match.
            const sibling = await authorizePluginExecLaunchForHost(service, { executable, cwd: outside }, { agentIsolation: null });
            expect(sibling.cwd).toBe(await realpath(outside));
            await sibling.release();
        });
    });

    it.skipIf(process.platform !== 'linux')('keeps an ordinary Exec launch in its own process group by default', async () => {
        const handle = await createService().spawn({ executable, args: ['-e', 'process.stdin.resume()'] });
        try {
            const pid = readSupervisedPluginProcessIdForHost(handle);
            if (pid === null) throw new Error('Expected the native Exec process identity');
            const census = await readProcessCensus({ freshness: 'fresh', pids: [pid], fields: [] });
            expect(census.status).toBe('ok');
            if (census.status === 'ok') expect(census.rows.find(row => row.pid === pid)?.pgid).toBe(pid);
        } finally { await handle.dispose(); }
    });

    it('finishes protocol disposal when the child never replies to shutdown', async () => {
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines', maxFrameBytes: 1024 * 1024,
            cancellationMethod: '$/cancelRequest', launch: { executable, args: ['-e', `
                process.on('SIGTERM', () => {});
                const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
                require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
                    const request=JSON.parse(line);
                    if(request.method==='ping')send({jsonrpc:'2.0',id:request.id,result:null});
                    if(request.method==='shutdown')send({jsonrpc:'2.0',method:'shutdown_seen',params:{hasParams:Object.hasOwn(request,'params')}});
                });
            `] },
        });
        const notifications: unknown[] = [];
        handle.client.onNotification(message => { notifications.push(message); });
        try {
            await handle.client.request('ping');
            await disposePluginProtocolClientGracefullyForHost(handle, async signal => {
                await handle.client.request('shutdown', undefined, { signal });
                await handle.client.notify('exit');
            });
            expect(notifications).toContainEqual({ method: 'shutdown_seen', params: { hasParams: false } });
            expect((await handle.wait()).termination.observed.kind).not.toBe('failed');
        } finally { await handle.dispose(); }
    });

    it('observes native notification receipts through the public client while ordered dispatch is blocked', async () => {
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines', maxFrameBytes: 1024 * 1024,
            launch: { executable, args: ['-e', `
                const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
                require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
                    const request=JSON.parse(line);
                    if(request.method==='emit') {
                        send({jsonrpc:'2.0',method:'native/event',params:{sequence:1}});
                        send({jsonrpc:'2.0',method:'native/event',params:{sequence:2}});
                        send({jsonrpc:'2.0',id:request.id,result:null});
                    }
                });
            `] },
        });
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        const ordered: unknown[] = [];
        const receipts: unknown[] = [];
        const subscription = handle.client.onNotificationReceived?.(message => { receipts.push(message); });
        handle.client.onNotification(async message => {
            await blocked;
            ordered.push(message);
        });
        try {
            await handle.client.request('emit');
            expect(ordered).toEqual([]);
            expect(receipts).toEqual([
                { method: 'native/event', params: { sequence: 1 }, receivedAtMs: expect.any(Number) },
                { method: 'native/event', params: { sequence: 2 }, receivedAtMs: expect.any(Number) },
            ]);
            subscription?.dispose();
            await handle.client.request('emit');
            expect(receipts).toHaveLength(2);
            release();
            await expect.poll(() => ordered.length).toBe(4);
        } finally { release(); subscription?.dispose(); await handle.dispose(); }
    });

    it('delivers request cancellation to a declared protocol method with the original request id', async () => {
        // The child is the external JSON-RPC system boundary; framing and correlation stay real.
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines', maxFrameBytes: 1024 * 1024,
            cancellationMethod: '$/cancelRequest',
            launch: { executable, args: ['-e', `
                const readline = require('node:readline');
                let pending, cancelled;
                const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
                readline.createInterface({input: process.stdin}).on('line', line => {
                    const request = JSON.parse(line);
                    if (request.method === 'slow') { pending = request.id; send({jsonrpc:'2.0',method:'started'}); }
                    if (request.method === '$/cancelRequest') cancelled = request.params.id;
                    if (request.method === 'observed') send({jsonrpc:'2.0',id:request.id,result:{pending,cancelled}});
                });
            `] },
        });
        try {
            let started!: () => void;
            const observedStart = new Promise<void>(resolve => { started = resolve; });
            handle.client.onNotification(message => { if (message.method === 'started') started(); });
            const controller = new AbortController();
            const request = handle.client.request('slow', undefined, { signal: controller.signal });
            const rejected = expect(request).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_ABORTED' });
            await observedStart;
            controller.abort();
            await rejected;
            const observed = await handle.client.request('observed');
            if (observed === null || typeof observed !== 'object' || !('pending' in observed) || !('cancelled' in observed)) throw new Error('Invalid fixture observation');
            expect(observed.pending).toBeDefined();
            expect(observed.cancelled).toBe(observed.pending);
        } finally { await handle.dispose(); }
    });

    it('refuses native descendant handoff for a host-managed process without launching it', async () => {
        const service = createService();
        const request = { executable, args: ['-e', 'throw new Error("must not launch")'] };
        const authorization = installManagedProcessCustodyForHost(service, request, null);
        try {
            await expect(service.spawn(request, { descendantDisposition: 'preserve-on-success' }))
                .rejects.toMatchObject({ code: 'plugin_exec_managed_handoff_forbidden' });
        } finally { authorization.dispose(); }
    });

    it.each([0, 17])('preserves explicit partial native stdout and exit status while ordinary native reads refuse (exit %s)', async exitCode => {
        const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => null });
        // The real subprocess exceeds the supervisor's existing 8MiB buffer.
        // No process, custody or native IO is substituted.
        const request = { command: process.execPath, cwd: process.cwd(), env: {},
            args: ['-e', `process.stdout.write("value\\n"+("q".repeat(1023)+"\\n").repeat(9*1024));process.exitCode=${exitCode}`] };
        await expect(io.run(request)).rejects.toMatchObject({ code: 'project_native_toolchain_output_incomplete' });
        const output = await io.run({ ...request, allowTruncatedStdout: true });
        expect(output).toMatchObject({ exitCode, stdoutTruncated: true });
        expect(Buffer.byteLength(output.stdout)).toBe(8 * 1024 * 1024);
        expect(output.stdout).toBe(('value\n' + ('q'.repeat(1023) + '\n').repeat(9 * 1024)).slice(0, 8 * 1024 * 1024));
    });

    it.each([undefined, 1])('preserves the unscoped native result or output refusal when cleanup is unconfirmed (stdout cap %s)', async maxStdoutBytes => {
        const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => null });
        const join = vi.spyOn(processTreeBoundary, 'terminateProcessTree')
            .mockRejectedValue(new PluginError({ code: 'plugin_exec_termination_incomplete' }));
        try {
            const result = io.run({
                command: process.execPath, cwd: process.cwd(), env: {}, maxStdoutBytes,
                // Leave the native process live during the first-output capture.
                args: ['-e', 'process.stdout.write("diagnostics");setTimeout(()=>{process.exitCode=23},300)'],
            });
            if (maxStdoutBytes === undefined) {
                await expect(result).resolves.toMatchObject({ exitCode: 23, stdout: 'diagnostics' });
            } else {
                await expect(result).rejects.toMatchObject({ code: 'project_native_toolchain_output_incomplete' });
            }
            expect(join).toHaveBeenCalledOnce();
        } finally {
            join.mockRestore();
        }
    });

    it('streams native diagnostics without retaining a second result buffer when the reader owns projection', async () => {
        await withTempDir('happier-native-stream-projection-', async cwd => {
            const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => null });
            const redaction = createProviderRedactionLease({ values: [] });
            let observedBytes = 0;
            const request = { command: process.execPath, cwd, env: {}, args: ['-e',
                'process.stdout.write("a".repeat(16384));process.stderr.write("b".repeat(16384))'],
                allowTruncatedStdout: true as const, maxStdoutBytes: 0, maxStderrBytes: 0,
                output: { redaction, onChunk(_stream: 'stdout' | 'stderr', chunk: Uint8Array) { observedBytes += chunk.byteLength; } },
            };
            try {
                const result = await io.run(request);
                expect(observedBytes).toBe(32768);
                expect(result).toMatchObject({ exitCode: 0, stdout: '', stderr: '', stdoutTruncated: true });
            } finally { redaction.close(); }
        });
    });

    it('preserves cancellation after actual native stdout has truncated with partial-output opt-in', async () => {
        await withTempDir('happier-native-query-cancel-', async cwd => {
            const controller = new AbortController();
            const marker = join(cwd, 'output-drained');
            const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => null });
            const pending = io.run({ command: process.execPath, cwd, env: {}, allowTruncatedStdout: true,
                signal: controller.signal, args: ['-e',
                    'process.stdout.write("q".repeat(9*1024*1024),()=>{require("node:fs").writeFileSync(process.argv[1],"ready");setInterval(()=>{},1000)})', marker],
            }).then(value => value, (error: unknown) => error);
            try {
                await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe('ready'));
                controller.abort();
                expect(await pending).toMatchObject({ code: 'plugin_exec_aborted' });
            } finally { controller.abort(); await pending; }
        });
    });

    it('attributes generic native IO to Happier instead of borrowing the invoking Session owner', async () => {
        vi.stubEnv('HAPPIER_PROCESS_OWNER', 'v1.0123456789ab.session.session-caller');
        try {
            const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => null });
            const observed = await io.run({ command: process.execPath,
                args: ['-e', 'process.stdout.write(process.env.HAPPIER_PROCESS_OWNER || "absent")'],
                cwd: process.cwd(), env: { HAPPIER_PROCESS_OWNER: 'forged-native-owner' } });
            expect(parseProcessOwnerTag(observed.stdout)?.owner).toEqual({ kind: 'happier' });
        } finally { vi.unstubAllEnvs(); }
    });
    it('keeps finite Run and managed Service owners separate from retained Session services', async () => {
        const retained = createStablePluginExecService({
            processOwner: { kind: 'session', sessionId: 'session-retained' }, signal: new AbortController().signal,
            isOccurrenceCurrent: () => true, resolveExecutable: async () => ({ command: process.execPath }),
            resolvePath: async () => process.cwd(), transformAgentChildLaunchEnvironment: () => ({}),
        });
        const args = ['-e', 'process.stdout.write(process.env.HAPPIER_PROCESS_OWNER || "absent")'];
        const run = bindPluginExecProcessOwnerForHost(retained, { kind: 'run', runId: 'run-finite', sessionId: 'session-retained' });
        expect(parseProcessOwnerTag(Buffer.from((await run.run({ executable, args })).stdout).toString())?.owner)
            .toEqual({ kind: 'run', runId: 'run-finite' });
        const request = { executable, args };
        const authorization = installManagedProcessCustodyForHost(retained, request, null, undefined,
            { kind: 'service', serviceId: 'service-managed', sessionId: 'session-retained' });
        try {
            const handle = await retained.spawn(request);
            expect(parseProcessOwnerTag(Buffer.from((await handle.wait()).stdout).toString())?.owner)
                .toEqual({ kind: 'service', serviceId: 'service-managed' });
        } finally { authorization.dispose(); }
        expect(parseProcessOwnerTag(Buffer.from((await retained.run({ executable, args })).stdout).toString())?.owner)
            .toEqual({ kind: 'session', sessionId: 'session-retained' });
    });
    it('retires Run execution when its lifetime ends without retiring the retained Session service', async () => {
        const retained = createService();
        const lifetime = new AbortController();
        const run = bindPluginExecProcessOwnerForHost(retained, { kind: 'run', runId: 'run-cancelled' }, lifetime.signal);
        lifetime.abort();
        await expect(run.spawn({ executable })).rejects.toMatchObject({ code: 'plugin_exec_aborted' });
        const sessionLaunch = await authorizePluginExecLaunchForHost(retained, { executable }, { agentIsolation: null });
        expect(sessionLaunch.command).toBe(process.execPath);
        await sessionLaunch.release();
    });
    it('restores the host owner after a plugin forges it or the final environment replaces it', async () => {
        const hostTag = 'v1.0123456789ab.run.run-host';
        vi.stubEnv('HAPPIER_PROCESS_OWNER', hostTag);
        try {
            const service = createStablePluginExecService({
                signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: process.execPath }),
                resolvePath: async () => process.cwd(),
                transformAgentChildLaunchEnvironment: () => ({ HAPPIER_PROCESS_OWNER: 'forged-provider-owner' }),
            });
            const child = await service.spawn({ executable, env: { HAPPIER_PROCESS_OWNER: 'forged-plugin-owner' },
                args: ['-e', 'process.stdout.write(process.env.HAPPIER_PROCESS_OWNER || "absent")'] });
            const result = await child.wait();
            expect(Buffer.from(result.stdout).toString()).toBe(hostTag);
            const omitted = createStablePluginExecService({ signal: new AbortController().signal,
                isOccurrenceCurrent: () => true, resolveExecutable: async () => ({ command: process.execPath }),
                resolvePath: async () => process.cwd(), transformAgentChildLaunchEnvironment: () => ({}),
            });
            const second = await omitted.spawn({ executable,
                args: ['-e', 'process.stdout.write(process.env.HAPPIER_PROCESS_OWNER || "absent")'] });
            expect(Buffer.from((await second.wait()).stdout).toString()).toBe(hostTag);
        } finally { vi.unstubAllEnvs(); }
    });
    it('executes a selected absolute process cwd outside plugin filesystem roots through the canonical owner', async () => {
        await withTempDir('happier selected machine cwd ünicode ', async root => {
            const pluginData = join(root, 'admitted-plugin-root');
            await mkdir(pluginData);
            const request = { executable, cwd: root, args: ['-e', 'process.stdout.write(process.cwd())'] };
            const observed = await createService({
                filesystemRoots: { pluginData, workspace: pluginData, projects: new Map() } }).run(request);
            expect(observed.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
            expect(new TextDecoder().decode(observed.stdout)).toBe(await realpath(root));
        });
    });

    it('names a missing working folder in the typed Exec preparation refusal', async () => {
        await withTempDir('happier missing process cwd ', async root => {
            const cwd = join(root, 'missing working folder');
            const failure = await createService().run({ executable, cwd }).catch((error: unknown) => error);
            expect(failure).toMatchObject({
                code: 'plugin_exec_cwd_unavailable', execLaunch: 'notStarted',
                message: expect.stringContaining(cwd), details: { cwd },
            });
            expect(projectActionFailureCauseV1(failure)).toMatchObject({ phase: 'exec.prepare', errorCode: 'ENOENT' });
        });
    });

    it('names a missing working folder in the typed Exec spawn failure after authorization', async () => {
        await withTempDir('happier removed process cwd ', async root => {
            const cwd = join(await realpath(root), 'removed working folder');
            await mkdir(cwd);
            const launch = await authorizePluginExecLaunchForHost(createService(), { executable, cwd }, { agentIsolation: null });
            await rmdir(cwd);
            const supervised = spawnAuthorizedHostExecLaunchForHost(launch);
            const { termination } = await supervised.handle.wait();
            expect(termination.observed).toMatchObject({
                kind: 'failed',
                diagnostic: {
                    code: 'PLUGIN_EXEC_PROCESS_FAILED',
                    message: expect.stringContaining(cwd),
                    details: {
                        spawnFailure: { cwd, errno: 'ENOENT' },
                        failureCause: { phase: 'exec.spawn', errorCode: 'ENOENT' },
                    },
                },
            });
        });
    });

    it('refuses relative and NUL-bearing process cwd before native effects', async () => {
        await withTempDir('happier invalid selected cwd ', async root => {
            for (const cwd of ['.', `${root}\u0000suffix`]) {
                const request = { executable, cwd, args: ['-e', 'process.stdout.write("unreviewed-effect")'] };
                await expect(createService({ filesystemRoots: { pluginData: root, workspace: root, projects: new Map() } }).run(request))
                    .rejects.toMatchObject({ code: 'plugin_exec_invalid_cwd' });
            }
        });
    });

    it('preserves unconfirmed native custody through final authorization even after cancellation', async () => {
        await withTempDir('happier uncertain native launch ', async root => {
            await writeFile(join(root, 'mise.toml'), '[env]\nNATIVE = "active"\n');
            const controller = new AbortController();
            let releases = 0;
            const projectLaunch = {
                status: 'ready' as const, reviewedEffectDigest: 'current-native-effect',
                toolchain: {
                    root, selection: { kind: 'toolchain' as const, tool: 'mise' as const, configPath: 'mise.toml' },
                    platform: 'linux' as const, io: {
                        resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }),
                        // The process owner reports unconfirmed cleanup; final admission
                        // must not relabel it as a settled cancellation or no-launch.
                        run: async () => {
                            controller.abort();
                            throw new PluginError({ code: 'plugin_exec_termination_incomplete', message: 'private native output' });
                        },
                    },
                },
            };
            const outcome = await authorizeResolvedProjectExecLaunchForHost({
                launch: { command: process.execPath, args: [], cwd: root, env: {}, release: () => { releases += 1; } },
                projectLaunch, signal: controller.signal, assertCurrent: () => undefined,
            }).then(() => null, (error: unknown) => error);
            expect(outcome).toBeInstanceOf(ProjectNativeToolchainUncertainError);
            expect(outcome).toMatchObject({ kind: 'outcome_uncertain', code: 'native_toolchain_termination_incomplete' });
            expect(String(outcome)).not.toContain('private native output');
            expect(releases).toBe(1);
            await expect(produceProjectLaunchEnvironmentForHost({
                cwd: root, env: {}, projectLaunch, signal: new AbortController().signal, assertCurrent: () => undefined,
            })).rejects.toBeInstanceOf(ProjectNativeToolchainUncertainError);
        });
    });
    it('applies private process credentials after native environment replacement, only for an actual launch', async () => {
        await withTempDir('happier process credential environment ', async root => {
            await writeFile(join(root, 'mise.toml'), '[env]\nNATIVE = "active"\n');
            let acquisitions = 0;
            const consumer = { pluginId: 'example.github', localId: 'gh' };
            const service = { pluginId: 'example.github', localId: 'account' };
            const account = createForegroundPurposeOwnerFixture({ consumer, service, purpose: 'cli',
                materializeAccount: async () => { acquisitions++; return { kind: 'environment', env: { GH_TOKEN: 'bound-account' } }; } });
            const lease = account.owner.activateSessionPurposeBindings({ sessionId: 'exec', purposes: [account.purpose], bindings: [account.binding] });
            const projectLaunch = { status: 'ready' as const, reviewedEffectDigest: 'process-current-effect',
                produceProcessEnvironment: async (environment: Readonly<Record<string, string>>, signal: AbortSignal) =>
                    await materializeSessionConnectedAccountProcessEnvironment({ runtime: { ...account.owner, owner: account.owner },
                        declarations: [{ consumer, declarations: [], snapshot: { purposes: [account.purpose],
                            authorizedPurposes: [{ purpose: account.purpose, serviceRefs: [service] }], fileMaterializationPurposes: [],
                            environmentUses: [{ purpose: account.purpose, serviceRefs: [service], environmentKey: 'GH_TOKEN' }] } }],
                        sessionId: 'exec', environment, signal }),
                toolchain: { root, selection: { kind: 'toolchain' as const, tool: 'mise' as const, configPath: 'mise.toml' },
                    platform: 'linux' as const, io: { resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }),
                        run: async () => ({ exitCode: 0, stdout: 'NATIVE=active\0' }) } },
            };
            const input = { cwd: root, env: { GH_TOKEN: 'ambient' }, projectLaunch,
                signal: new AbortController().signal, assertCurrent: () => undefined };
            expect(await produceProjectLaunchEnvironmentForHost(input)).toEqual({ NATIVE: 'active' });
            expect(acquisitions).toBe(0);
            const launch = await authorizeResolvedProjectExecLaunchForHost({ ...input,
                launch: { command: process.execPath, args: [], cwd: root, env: input.env } });
            try { expect(launch.env).toMatchObject({ NATIVE: 'active', GH_TOKEN: 'bound-account' }); expect(acquisitions).toBe(1); }
            finally { await launch.release(); lease.dispose(); }
        });
    });
    it('prepares the admitted complete environment without inventing an executable for environment-only setup', async () => {
        await withTempDir('happier environment only setup ', async root => {
            await writeFile(join(root, 'mise.toml'), '[env]\nNATIVE = "active"\n');
            const input = {
                cwd: root, env: { REMOVE: 'host' }, signal: new AbortController().signal, assertCurrent: () => undefined,
                projectLaunch: { status: 'ready' as const, reviewedEffectDigest: 'environment-only-current-effect',
                    toolchain: { root, selection: { kind: 'toolchain' as const, tool: 'mise' as const, configPath: 'mise.toml' },
                        platform: 'linux' as const, io: {
                            resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }),
                            run: async (request: { cwd: string }) => {
                                expect(request.cwd).toBe(root);
                                return { exitCode: 0, stdout: 'NATIVE=active\0' };
                            },
                        } },
                },
            };
            await expect(produceProjectLaunchEnvironmentForHost(input)).resolves.toEqual({ NATIVE: 'active' });
            await expect(produceProjectLaunchEnvironmentForHost({ ...input,
                projectLaunch: { status: 'refused', kind: 'approval_pending', code: 'project_setup_consent_required' },
            })).rejects.toMatchObject({ code: 'project_setup_consent_required' });
            await expect(produceProjectLaunchEnvironmentForHost({ ...input, signal: AbortSignal.abort() }))
                .rejects.toMatchObject({ code: 'plugin_exec_aborted' });
        });
    });
    it.runIf(process.platform === 'linux' && Boolean(process.env.B3_NATIVE_MISE_PATH))('runs the final admitted tuple with installed Mise, nested cwd and native removals', async ({ onTestFinished }) => {
        const controller = new AbortController();
        // The containing test deadline must cancel its actual native capture,
        // even when a timeout interrupts preparation before a launch is returned.
        onTestFinished(() => controller.abort());
        await withTempDir('happier installed native tuple ', async (root) => {
            const cwd = join(root, 'nested cwd');
            await mkdir(cwd);
            await writeFile(join(root, 'mise.toml'), '[env]\nB4_NATIVE = "active"\nB4_REMOVE = false\n');
            const nativeTool = process.env.B3_NATIVE_MISE_PATH;
            if (!nativeTool) throw new Error('The native lane requires its verified Mise binary');
            // Installed-file/PATH boundary only. The real passive resolver and
            // admitted version producer must reach this binary themselves.
            vi.stubEnv('PATH', [dirname(nativeTool), process.env.PATH ?? ''].filter(Boolean).join(delimiter));
            try {
                const signal = controller.signal;
                const launch = await authorizeResolvedProjectExecLaunchForHost({
                    launch: {
                        command: process.execPath, cwd,
                        args: ['-e', 'process.stdout.write(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(1),value:process.env.B4_NATIVE,removed:process.env.B4_REMOVE}))', '--', 'literal $() ; " argument \\'],
                        env: {
                            ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
                            B4_REMOVE: 'host', MISE_TRUSTED_CONFIG_PATHS: root,
                            MISE_DATA_DIR: join(root, 'data'), MISE_CACHE_DIR: join(root, 'cache'),
                            MISE_STATE_DIR: join(root, 'state'), MISE_CONFIG_DIR: join(root, 'config'),
                        },
                    }, signal, assertCurrent: () => signal.throwIfAborted(),
                    projectLaunch: {
                        status: 'ready', reviewedEffectDigest: 'native-lane-reviewed-effect',
                        toolchain: {
                            root, selection: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' }, platform: 'linux',
                            io: createProjectNativeIo().environmentIo,
                        },
                    },
                });
                expect(launch.command).toBe(process.execPath);
                expect(launch.env).not.toHaveProperty('B4_REMOVE');
                const owned = spawnSupervisedPluginProcess(launch);
                try {
                    const result = await owned.handle.wait();
                    expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
                    expect(JSON.parse(Buffer.from(result.stdout).toString('utf8'))).toEqual({
                        cwd, args: ['literal $() ; " argument \\'], value: 'active',
                    });
                } finally {
                    await owned.dispose();
                    launch.release();
                }
            } finally {
                controller.abort();
                vi.unstubAllEnvs();
            }
        });
    });

    it('retires actual native-effect descendants that leave the launcher process group', async () => {
        if (process.platform !== 'linux') return; // The characterized native boundary is Linux.
        await withTempDir('happier native effect custody ', async (root) => {
            const pidFile = join(root, 'owned-pids.json');
            const controller = new AbortController();
            const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => null });
            const pending = io.run({
                command: process.execPath, cwd: root,
                env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
                signal: controller.signal,
                args: ['-e', [
                    'const cp=require("node:child_process"),fs=require("node:fs");',
                    'const child=cp.spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{detached:true,stdio:"ignore"});',
                    'process.on("SIGTERM",()=>{});child.once("exit",()=>process.exit(0));',
                    'fs.writeFileSync(process.argv[1],JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000);',
                ].join(''), pidFile],
            }).then(() => null, (error: unknown) => error);
            let pids: number[] = [];
            try {
                await vi.waitFor(async () => {
                    pids = JSON.parse(await readFile(pidFile, 'utf8'));
                    expect(pids).toHaveLength(2);
                });
                controller.abort();
                expect(await pending).toMatchObject({ code: 'plugin_exec_aborted' });
                for (const pid of pids) await expect(waitForProcessExit(pid, { timeoutMs: 3000 })).resolves.toBe(true);
            } finally {
                controller.abort();
                await pending;
                for (const pid of pids) {
                    try { process.kill(pid, 'SIGKILL'); } catch { /* Already proven absent on success. */ }
                }
            }
        });
    });

    it.skipIf(process.platform === 'win32')('settles generic native IO and observes its known survivor without sweeping shared Happier peers', async () => {
        await withTempDir('happier builtin native root exit ', async root => {
            const pidsPath = join(root, 'owned-pids.json');
            const owner = { kind: 'happier' } as const;
            const initial = await readProcessCensus({ freshness: 'fresh', scope: 'all' });
            if (initial.status !== 'ok') throw new Error('Native census unavailable');
            const self = initial.rows.find(row => row.pid === process.pid)!;
            const roots: HappierProcessRoot[] = [{ owner, pid: self.pid, start: self.start, live: true, ownerCreatedAtMs: 0 }];
            // Native IO stamps the configured host home, so its observation
            // must use that same canonical scope on every execution target.
            const daemonScopeKey = resolveProcessOwnerScopeKey(configuration.happyHomeDir);
            const runtime = createProcessOwnershipRuntime({ daemonScopeKey, listRoots: () => roots });
            let observed = false;
            const ownerRemainder = createEndOwnerRemainder({ processOwnershipRuntime: runtime, daemonScopeKey,
                retainEndedRoots: ended => { roots.push(...ended); }, firstPass: () => { observed = true; } });
            const io = createProjectNativeIo({ ownerRemainder }).environmentIo;
            const pending = io.run({ command: process.execPath, cwd: root, env: {}, args: ['-e', [
                'const cp=require("node:child_process"),fs=require("node:fs");',
                'const child=cp.spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});child.unref();',
                'process.on("SIGTERM",()=>setTimeout(()=>process.exit(0),1000));',
                'fs.writeFileSync(process.argv[1],JSON.stringify([process.pid,child.pid]));process.stdout.write("{}");process.stderr.write("native-stderr");',
                'setInterval(()=>{},1000);',
            ].join(''), pidsPath] });
            // Observe rejection even when an earlier assertion fails, without
            // changing the real IO/process owner outcome.
            void pending.catch(() => undefined);
            let pids: number[] = [];
            try {
                await vi.waitFor(async () => {
                    pids = JSON.parse(await readFile(pidsPath, 'utf8'));
                    expect(pids).toHaveLength(2);
                });
                process.kill(pids[0]!, 'SIGTERM');
                await expect(waitForProcessExit(pids[0]!)).resolves.toBe(true);
                const result = await pending;
                expect(result).toEqual({ exitCode: 0, stdout: '{}', stderr: 'native-stderr' });
                expect(observed).toBe(true);
                expect(() => process.kill(pids[1]!, 0)).not.toThrow();
                expect(roots.some(candidate => candidate.pid === process.pid && candidate.live)).toBe(true);
                const current = await runtime.readOwners({ freshness: 'fresh' });
                if (current.status !== 'ok') throw new Error('Native census unavailable');
                const rows = resolveProcessOwnership({ snapshot: current.snapshot, roots,
                    daemonScopeKey, daemonPrincipal: self.principal });
                const survivor = rows.find(row => row.pid === pids[1]);
                expect(survivor?.level, JSON.stringify({ roots,
                    native: current.snapshot.rows.find(row => row.pid === pids[1]), ownership: survivor,
                })).toBe('left_behind');
            } finally {
                for (const pid of pids) {
                    try { process.kill(pid, 'SIGKILL'); } catch { /* Already absent on success. */ }
                }
                await pending.catch(() => undefined);
            }
        });
    }, 15_000);

    it('authorizes an admitted already-resolved host command through the same final environment owner', async () => {
        await withTempDir('happier resolved Project launch ', async (root) => {
            const cwd = join(root, 'nested cwd');
            await mkdir(cwd);
            await writeFile(join(root, 'mise.toml'), '[env]\nNATIVE = "active"\n');
            let releases = 0;
            const input = {
                launch: { command: process.execPath, args: ['-e', 'process.stdout.write("exact")'], cwd,
                    env: { REMOVE: 'host' }, stdin: new Uint8Array([255]), maxStdoutBytes: 1024,
                    release: () => { releases += 1; } },
                signal: new AbortController().signal, assertCurrent: () => undefined,
                projectLaunch: {
                    status: 'ready' as const, reviewedEffectDigest: 'current-reviewed-effect',
                    toolchain: { root, selection: { kind: 'toolchain' as const, tool: 'mise' as const, configPath: 'mise.toml' },
                        platform: 'linux' as const, io: {
                            resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }),
                            run: async (request: { cwd: string; env: Readonly<Record<string, string>> }) => {
                                expect(request.cwd).toBe(cwd);
                                expect(request.env.MISE_OVERRIDE_CONFIG_FILENAMES).toBe(join(root, 'mise.toml'));
                                return { exitCode: 0, stdout: 'NATIVE=active\0' };
                            },
                        } },
                },
            };
            const final = await authorizeResolvedProjectExecLaunchForHost(input);
            expect(final).toMatchObject({ command: process.execPath, args: input.launch.args, cwd,
                env: { NATIVE: 'active' }, stdin: new Uint8Array([255]), maxStdoutBytes: 1024 });
            final.release(); final.release();
            expect(releases).toBe(1);
            await expect(authorizeResolvedProjectExecLaunchForHost({ ...input,
                projectLaunch: { status: 'refused', kind: 'child_required', code: 'project_environment_child_required' },
            })).rejects.toMatchObject({ code: 'project_environment_child_required' });
        });
    });

    it('captures the full native environment before authorization without reviving native unsets or changing installed executable identity', async () => {
        await withTempDir('happier admitted native project ', async (root) => {
            await writeFile(join(root, 'mise.toml'), '[env]\nNATIVE = "active"\n');
            let released = 0;
            const installedArgs = ['-e', 'process.stdout.write(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(1),env:process.env}))', '--'];
            const service = createStablePluginExecService({
                environment: { REMOVE: 'host', KEEP: 'host' },
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({
                    command: process.execPath, args: installedArgs,
                    release: () => { released += 1; },
                }),
                resolvePath: async () => root,
            });
            // A detached Run's launch runs in that Run's own transcript secret scope (its bridge owner's store).
            const runSecrets = new Map<string, number>();
            const launch = await runInExecutionRunTranscriptSecretScope(runSecrets, () => authorizePluginExecLaunchForHost(service, {
                executable, args: ['--session', 'opaque "resume" \\'],
                cwd: { root: 'workspace', relativePath: '' },
                stdin: new Uint8Array([0, 255]), maxStdoutBytes: 1024,
            }, {
                agentIsolation: null,
                projectLaunch: {
                    status: 'ready', reviewedEffectDigest: 'reviewed-current-effect',
                    toolchain: {
                        selection: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' },
                        platform: 'linux',
                        // Tool resolution/native execution are genuine OS boundaries;
                        // native parsing, file checks and final authorization remain real.
                        io: {
                            resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }),
                            run: async (request) => {
                                expect(request.cwd).toBe(root);
                                expect(request.env.REMOVE).toBe('host');
                                return { exitCode: 0, stdout: 'KEEP=native\0NATIVE=active\0PROJECT_KEY=native\0' };
                            },
                        },
                    },
                    secretReferences: withSavedSecretMaterializer({
                        requirements: [{ name: 'PROJECT_KEY', required: true }],
                        accountSettings: {}, settingsSecretsReadKeys: [],
                        secretReferenceOverlay: { v: 1, bindings: {
                            PROJECT_KEY: { ref: 'happier:shared-secret:v1:project-key', revision: 2 },
                        } },
                        savedSecretResources: [{
                            resourceId: 'project-key', ownerAccountId: 'requester', displayName: 'Project key',
                            kind: 'apiKey', encryptionMode: 'plain', revision: 2, materialStatus: 'ready',
                            storedContent: sealSavedSecretResourceStoredContentV1({
                                resourceId: 'project-key', mode: 'plain',
                                content: { v: 1, name: 'Project key', kind: 'apiKey', value: 'exact-project-key' },
                            }),
                        }],
                    }),
                },
            }));
            expect(launch).toMatchObject({
                command: process.execPath,
                args: [...installedArgs, '--session', 'opaque "resume" \\'],
                cwd: root, env: { KEEP: 'native', NATIVE: 'active', PROJECT_KEY: 'exact-project-key' },
                stdin: new Uint8Array([0, 255]), maxStdoutBytes: 1024,
            });
            expect(launch.env).not.toHaveProperty('REMOVE');
            expect(launch.secretRedactionLease?.redact('exact-project-key KEEP=native NATIVE=active'))
                .toBe('[REDACTED] KEEP=native NATIVE=active');
            // What this Run's Agent writes is masked with the value; another Run or Session in the host is not.
            const readMasked = () => runInExecutionRunTranscriptSecretScope(runSecrets, () => redactTranscriptSecrets('use exact-project-key'));
            expect(readMasked()).toBe(`use ${TRANSCRIPT_SECRET_REDACTED}`);
            expect(runInExecutionRunTranscriptSecretScope(new Map(), () => redactTranscriptSecrets('use exact-project-key'))).toBe('use exact-project-key');
            expect(redactTranscriptSecrets('use exact-project-key')).toBe('use exact-project-key');
            const processOwner = spawnSupervisedPluginProcess(launch);
            try {
                const observed = await processOwner.handle.wait();
                expect(observed.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
                // This controlled OS fixture emits its actual cwd and environment.
                const actual: { cwd: string; args: string[]; env: Record<string, string> } =
                    JSON.parse(Buffer.from(observed.stdout).toString('utf8'));
                if (process.platform === 'darwin') delete actual.env.__CF_USER_TEXT_ENCODING;
                expect(actual).toEqual({
                    cwd: await realpath(root), args: ['--session', 'opaque "resume" \\'],
                    env: { KEEP: 'native', NATIVE: 'active', PROJECT_KEY: '[REDACTED]' },
                });
            } finally {
                await processOwner.dispose();
                launch.release(); launch.release();
            }
            expect(released).toBe(1);
            // The Run owns the lifetime (its result may be decoded after its Agent exited), not the launch.
            expect(readMasked()).toBe(`use ${TRANSCRIPT_SECRET_REDACTED}`);
        });
    });

    it('keeps plugin-supplied project purpose/options nonactivating and refuses host preparation holds before resolving a process', async () => {
        let resolutions = 0;
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => { resolutions += 1; return { command: process.execPath }; },
            resolvePath: async () => { throw new Error('cwd must not be resolved'); },
        });
        // Extra JS properties are not host authority. Generic Exec must ignore them.
        const genericOptions = {
            signal: new AbortController().signal,
            projectLaunch: { status: 'refused' as const, kind: 'approval_pending' as const, code: 'project_setup_consent_required' },
        };
        const genericRequest = { executable, args: ['-e', 'process.stdout.write("ordinary")'], purpose: 'cold Agent launch' };
        const result = await service.run(genericRequest, genericOptions);
        expect(Buffer.from(result.stdout).toString('utf8')).toBe('ordinary');
        expect(resolutions).toBe(1);
        for (const failure of [
            { status: 'refused' as const, kind: 'approval_pending' as const, code: 'project_setup_consent_required' },
            { status: 'refused' as const, kind: 'child_required' as const, code: 'project_environment_child_required' },
        ]) {
            await expect(authorizePluginExecLaunchForHost(service, { executable }, { agentIsolation: null, projectLaunch: failure }))
                .rejects.toMatchObject({ code: failure.code });
        }
        expect(resolutions).toBe(1);
    });

    it('consumes the native command owner fact without double evaluating that command environment', async () => {
        await withTempDir('happier native command root ', async (root) => {
            await writeFile(join(root, 'mise.toml'), '[tasks.build]\nrun = "echo build"\n');
            const command = await resolveProjectNativeCommand({
                root, source: { kind: 'native', tool: 'mise', file: 'mise.toml', target: 'build' },
                usage: 'script', io: { resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }) },
            });
            expect(command.kind).toBe('resolved');
            if (command.kind !== 'resolved') throw new Error('Expected the real native command owner to resolve');
            const service = createStablePluginExecService({ signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: command.command, args: command.args, env: command.environmentOverlay }),
                resolvePath: async () => command.cwd,
            });
            const launch = await authorizePluginExecLaunchForHost(service, {
                executable, cwd: { root: 'workspace', relativePath: '' },
            }, {
                agentIsolation: null,
                projectLaunch: {
                    status: 'ready', reviewedEffectDigest: 'current-reviewed-native-command',
                    toolchain: {
                        selection: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' },
                        nativeCommandToolchain: command.nativeCommandToolchain,
                        platform: 'linux', io: {
                            resolveTool: async () => { throw new Error('A native command must not be re-probed for wrapping'); },
                            run: async () => { throw new Error('A native command must not evaluate its environment twice'); },
                        },
                    },
                },
            });
            expect(launch).toMatchObject({
                command: '/tools/mise', args: ['run', 'build'], cwd: root,
                env: { MISE_OVERRIDE_CONFIG_FILENAMES: join(root, 'mise.toml') },
            });
            launch.release();
        });
    });

    it('releases the installed executable when native production fails or the invocation retires during evaluation', async () => {
        await withTempDir('happier refused native project ', async (root) => {
            await writeFile(join(root, 'mise.toml'), '[env]\nKEY = "native"\n');
            for (const outcome of ['failed', 'retired'] as const) {
                const controller = new AbortController();
                let releases = 0;
                const service = createStablePluginExecService({
                    signal: controller.signal, isOccurrenceCurrent: () => true,
                    resolveExecutable: async () => ({ command: process.execPath, release: () => { releases += 1; } }),
                    resolvePath: async () => root,
                });
                await expect(authorizePluginExecLaunchForHost(service, {
                    executable, cwd: { root: 'workspace', relativePath: '' },
                }, {
                    agentIsolation: null,
                    signal: new AbortController().signal,
                    projectLaunch: {
                        status: 'ready', reviewedEffectDigest: 'reviewed-current-effect',
                        toolchain: {
                            selection: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' }, platform: 'linux',
                            io: {
                                resolveTool: async () => ({ executablePath: '/tools/mise', version: '2026.10.4' }),
                                run: async (request) => {
                                    if (outcome === 'retired') {
                                        controller.abort();
                                        expect(request.signal?.aborted).toBe(true);
                                    }
                                    return { exitCode: 1, stdout: 'private native diagnostic' };
                                },
                            },
                        },
                    },
                })).rejects.toMatchObject({ code: outcome === 'failed' ? 'native_toolchain_failed' : 'plugin_exec_aborted' });
                expect(releases).toBe(1);
            }
        });
    });

    it('authorizes an exact launch for a runner without spawning in the daemon owner', async () => {
        const release = vi.fn();
        const service = createStablePluginExecService({
            environment: {
                FIXTURE_VALUE: 'host',
                UNDECLARED_VALUE: 'hidden',
            },
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            async resolveExecutable() {
                return {
                    command: '/resolved/tool',
                    args: ['--host-prefix'],
                    env: { RESOLVED_VALUE: 'resolved' },
                    allowedArguments: ['--allowed'],
                    release,
                };
            },
            async resolvePath(path) {
                expect(path).toEqual({
                    root: 'workspace',
                    relativePath: 'project',
                });
                return '/workspace/project';
            },
        });

        const launch = await authorizePluginExecLaunchForHost(
            service,
            {
                executable,
                args: ['--allowed'],
                cwd: {
                    root: 'workspace',
                    relativePath: 'project',
                },
                env: { FIXTURE_VALUE: 'request' },
                stdin: new Uint8Array([1, 2]),
                maxStdoutBytes: 4_096,
            }, { agentIsolation: null },
        );

        expect(launch).toMatchObject({
            command: '/resolved/tool',
            args: ['--host-prefix', '--allowed'],
            cwd: '/workspace/project',
            env: {
                FIXTURE_VALUE: 'request',
                RESOLVED_VALUE: 'resolved',
            },
            stdin: new Uint8Array([1, 2]),
            maxStdoutBytes: 4_096,
        });
        expect(release).not.toHaveBeenCalled();
        launch.release();
        launch.release();
        expect(release).toHaveBeenCalledOnce();
    });

    it('gives a Windows launch the search path of its request, whichever way each side spells it', async ({ onTestFinished }) => {
        // Platform boundary: Windows reads `PATH` and `Path` as one variable and Node passes on only one of them.
        const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
        onTestFinished(() => { Object.defineProperty(process, 'platform', platform); });
        const service = createStablePluginExecService({
            environment: { path: 'C:\\host' },
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: 'C:\\tools\\agent.exe', args: [], env: { PATH: '', RESOLVED_VALUE: 'resolved' } }),
            resolvePath: async () => process.cwd(),
        });

        const launch = await authorizePluginExecLaunchForHost(service,
            { executable, env: { Path: 'C:\\Windows\\System32' } }, { agentIsolation: null });

        expect(Object.entries(launch.env).filter(([name]) => name.toUpperCase() === 'PATH'))
            .toEqual([['Path', 'C:\\Windows\\System32']]);
        expect(launch.env).toMatchObject({ RESOLVED_VALUE: 'resolved' });
        launch.release();
    });

    it('spawns through the runner process owner only after exact host authorization', async () => {
        const release = vi.fn();
        const authorizeLaunch = vi.fn(async () => ({
            command: process.execPath,
            args: ['-e', 'process.stdout.write("runner")'],
            env: {},
            release,
        }));
        const service = createStableRunnerPluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            agentCli: {
                async checkReadiness(request) {
                    return {
                        launchable: request.candidates.map(
                            (agentId) => ({ agentId }),
                        ),
                    };
                },
            },
            resolveExecutable: async () => { throw new Error('No host executable resolution expected'); },
            async resolveSystemTool(request) {
                return {
                    resolutionId: 'resolution-1',
                    launch: { command: '/daemon/resolved/tool', args: [], env: {} },
                    result: {
                        executable: {
                            kind: 'systemTool',
                            id: request.toolId,
                        },
                        executablePath: '/daemon/resolved/tool',
                    },
                };
            },
            authorizeLaunch,
        });

        const resolved = await resolvePluginExecSystemToolForHost(service, {
            toolId: 'fixture.node', purpose: 'Open runner ACP Session',
        });
        const result = await service.run({ executable: resolved.executable });

        expect(Buffer.from(result.stdout).toString('utf8'))
            .toBe('runner');
        expect(authorizeLaunch).toHaveBeenCalledOnce();
        expect(authorizeLaunch).toHaveBeenCalledWith(
            expect.objectContaining({ executable }),
            undefined,
            'resolution-1',
        );
        expect(release).toHaveBeenCalledOnce();
    });

    it('keeps runner probes public and substitutes plain and protocol-client child launches', async () => {
        const placeholder =
            'happier_runner_placeholder_AAAAAAAAAAAAAAAAAAAAAAAAAAA';
        const credential = 'runner-owned-secret';
        const transformAgentChildLaunchEnvironment = vi.fn(
            (environment: Readonly<Record<string, string>>) =>
                Object.freeze({
                    ...environment,
                    PROVIDER_KEY:
                        environment.PROVIDER_KEY === placeholder
                            ? credential
                            : environment.PROVIDER_KEY,
                }),
        );
        const service = createStableRunnerPluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            agentCli: {
                async checkReadiness(request) {
                    return {
                        launchable: request.candidates.map(
                            (agentId) => ({ agentId }),
                        ),
                    };
                },
            },
            resolveExecutable: async () => { throw new Error('No host executable resolution expected'); },
            async resolveSystemTool(request) {
                return {
                    resolutionId: 'resolution-provider-child',
                    launch: { command: process.execPath, args: [], env: {} },
                    result: {
                        executable: {
                            kind: 'systemTool',
                            id: request.toolId,
                        },
                        executablePath: process.execPath,
                    },
                };
            },
            transformAgentChildLaunchEnvironment,
            async authorizeLaunch(request) {
                return Object.freeze({
                    command: process.execPath,
                    args: Object.freeze([...(request.args ?? [])]),
                    env: Object.freeze({ PROVIDER_KEY: placeholder }),
                    release() {},
                });
            },
        });

        const probe = await service.run({
            executable,
            args: ['-e', 'process.stdout.write(process.env.PROVIDER_KEY ?? "")'],
        });
        expect(Buffer.from(probe.stdout).toString('utf8'))
            .toBe(placeholder);
        expect(transformAgentChildLaunchEnvironment)
            .not.toHaveBeenCalled();

        const plainChild = await service.spawn({
            executable,
            args: ['-e', 'process.exit(process.env.PROVIDER_KEY === "runner-owned-secret" ? 0 : 17)'],
        });
        await expect(plainChild.wait()).resolves.toMatchObject({
            termination: {
                observed: { kind: 'exit', exitCode: 0 },
            },
        });
        expect(transformAgentChildLaunchEnvironment)
            .toHaveBeenCalledTimes(1);

        const child = await service.clients.spawn({
            kind: 'jsonRpc',
            launch: {
                executable,
                args: ['-e', [
                    'const readline = require("node:readline");',
                    'const lines = readline.createInterface({ input: process.stdin });',
                    'lines.on("line", (line) => {',
                    ' const message = JSON.parse(line);',
                    ' process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: process.env.PROVIDER_KEY }) + "\\n");',
                    '});',
                ].join('')],
            },
            framing: 'jsonLines',
            maxFrameBytes: 4_096,
        });
        await expect(child.client.request('credential/read'))
            .resolves.toBe(credential);
        expect(transformAgentChildLaunchEnvironment)
            .toHaveBeenCalledTimes(2);
        await child.dispose();
    });

    it('substitutes the runner credential inside an isolated RunAs launch frame', async () => {
        // A RunAs launch carries the Agent environment in its stdin frame, not in launch.env.
        const placeholder = 'happier_consumer_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
        const credential = 'runner-owned-secret';
        const service = createStableRunnerPluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            agentCli: {
                async checkReadiness(request) {
                    return { launchable: request.candidates.map((agentId) => ({ agentId })) };
                },
            },
            resolveExecutable: async () => { throw new Error('No host executable resolution expected'); },
            async resolveSystemTool(request) {
                return {
                    resolutionId: 'resolution-isolated-child',
                    launch: { command: process.execPath, args: [], env: {} },
                    result: { executable: { kind: 'systemTool', id: request.toolId }, executablePath: process.execPath },
                };
            },
            transformAgentChildLaunchEnvironment: (environment) => Object.freeze({
                ...environment,
                ...(environment.PROVIDER_KEY === placeholder ? { PROVIDER_KEY: credential } : {}),
            }),
            async authorizeLaunch() {
                return Object.freeze({
                    command: process.execPath,
                    args: Object.freeze(['-e', [
                        // The remainder of stdin stays open for the Agent; read only the frame.
                        'let frame = Buffer.alloc(0);',
                        'process.stdin.on("data", (chunk) => {',
                        ' frame = Buffer.concat([frame, chunk]);',
                        ' if (frame.length < 12 || frame.length < 12 + frame.readUInt32BE(8)) return;',
                        ' const payload = JSON.parse(frame.subarray(12, 12 + frame.readUInt32BE(8)).toString("utf8"));',
                        ' process.exit(payload.environment.PROVIDER_KEY === "runner-owned-secret" ? 0 : 17);',
                        '});',
                    ].join('')]),
                    env: Object.freeze({}),
                    stdinPreamble: new Uint8Array(encodeAgentLaunchFrame({
                        v: 1, executable: '/usr/bin/agent', args: [], cwd: '/tmp', runtimeHome: '/tmp/member-home',
                        environment: { PROVIDER_KEY: placeholder }, selectedMaterials: [],
                    })),
                    release() {},
                });
            },
        });

        const child = await service.spawn({ executable });
        await expect(child.wait()).resolves.toMatchObject({
            termination: { observed: { kind: 'exit', exitCode: 0 } },
        });
    });

    it('releases exact runner authorization when child environment substitution fails', async () => {
        const release = vi.fn();
        const service = createStableRunnerPluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            agentCli: {
                async checkReadiness(request) {
                    return {
                        launchable: request.candidates.map(
                            (agentId) => ({ agentId }),
                        ),
                    };
                },
            },
            resolveExecutable: async () => { throw new Error('No host executable resolution expected'); },
            async resolveSystemTool(request) {
                return {
                    resolutionId: 'resolution-substitution-failure',
                    launch: { command: process.execPath, args: [], env: {} },
                    result: {
                        executable: {
                            kind: 'systemTool',
                            id: request.toolId,
                        },
                        executablePath: process.execPath,
                    },
                };
            },
            transformAgentChildLaunchEnvironment() {
                throw new Error('missing exact Provider placeholder');
            },
            async authorizeLaunch() {
                return Object.freeze({
                    command: process.execPath,
                    args: Object.freeze([]),
                    env: Object.freeze({}),
                    release,
                });
            },
        });

        await expect(service.spawn({ executable }))
            .rejects.toMatchObject({ code: 'plugin_exec_spawn_failed' });
        expect(release).toHaveBeenCalledOnce();
    });

    it('resolves the exact invocation-local system-tool launch for its host composer', async () => {
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => {
                throw new Error('host resolution must preserve the invocation-local grant');
            },
            resolvePath: async () => { throw new Error('unexpected path'); },
            systemTools: {
                async resolve(request) {
                    return {
                        grantId: 'fixture-grant',
                        toolId: request.toolId,
                        displayName: 'Fixture tool',
                        source: 'system',
                        executablePath: process.execPath,
                        launch: {
                            kind: 'binary',
                            executablePath: process.execPath,
                            args: ['--resolved-prefix'],
                            env: { FIXTURE_RESOLVED: '1' },
                        },
                    };
                },
            },
        });

        await expect(resolvePluginExecSystemToolForHost(service, {
            toolId: 'fixture.node',
            purpose: 'exercise host ACP composition',
        })).resolves.toMatchObject({
            executable,
            command: process.execPath,
            args: ['--resolved-prefix'],
            env: { FIXTURE_RESOLVED: '1' },
        });
    });

    it('resolves an exactly authorized managed dependency for its host composer', async () => {
        const managedDependency = Object.freeze({
            kind: 'managedDependency',
            id: 'fixture.adapter',
        } as const satisfies ManagedExecutableRef);
        const release = vi.fn();
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async (ref) => {
                if (
                    ref.kind !== 'managedDependency'
                    || ref.id !== managedDependency.id
                ) {
                    throw new PluginError({
                        code: 'plugin_managed_dependency_undeclared',
                        message: 'Managed dependency is not registered with the host',
                    });
                }
                return {
                    command: process.execPath,
                    args: ['fixture-adapter'],
                    env: { FIXTURE_ADAPTER: '1' },
                    release,
                };
            },
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        const resolved = await resolvePluginExecManagedDependencyForHost(
            service,
            'fixture.adapter',
        );

        expect(resolved).toMatchObject({
            command: process.execPath,
            args: ['fixture-adapter'],
            env: { FIXTURE_ADAPTER: '1' },
        });
        expect(release).not.toHaveBeenCalled();
        resolved.release?.();
        expect(release).toHaveBeenCalledOnce();
        await expect(resolvePluginExecManagedDependencyForHost(
            service,
            'fixture.other',
        )).rejects.toMatchObject({ code: 'plugin_managed_dependency_undeclared' });
    });

    it('releases a managed-dependency host grant when its occurrenceId retires during resolution', async () => {
        const managedDependency = Object.freeze({
            kind: 'managedDependency',
            id: 'fixture.adapter',
        } as const satisfies ManagedExecutableRef);
        let current = true;
        let finishResolution!: (value: {
            command: string;
            release(): void;
        }) => void;
        const resolution = new Promise<{
            command: string;
            release(): void;
        }>((resolve) => {
            finishResolution = resolve;
        });
        const release = vi.fn();
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => current,
            resolveExecutable: async () => await resolution,
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        const pending = resolvePluginExecManagedDependencyForHost(
            service,
            'fixture.adapter',
        );
        current = false;
        finishResolution({ command: process.execPath, release });

        await expect(pending).rejects.toMatchObject({ code: 'plugin_generation_stale' });
        expect(release).toHaveBeenCalledOnce();
    });

    it('releases a managed-dependency host grant when its caller cancels during resolution', async () => {
        const managedDependency = Object.freeze({
            kind: 'managedDependency',
            id: 'fixture.adapter',
        } as const satisfies ManagedExecutableRef);
        const caller = new AbortController();
        let finishResolution!: (value: {
            command: string;
            release(): void;
        }) => void;
        const resolution = new Promise<{
            command: string;
            release(): void;
        }>((resolve) => {
            finishResolution = resolve;
        });
        const release = vi.fn();
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => await resolution,
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        const pending = resolvePluginExecManagedDependencyForHost(
            service,
            'fixture.adapter',
            { signal: caller.signal },
        );
        caller.abort();
        finishResolution({ command: process.execPath, release });

        await expect(pending).rejects.toMatchObject({ code: 'plugin_exec_aborted' });
        expect(release).toHaveBeenCalledOnce();
    });

    it('owns a failed legacy process-exit rejection before a consumer observes it', async () => {
        // A real OS spawn error supplies a failed terminal fact; incomplete
        // termination leaves exit pending and is covered by the supervisor owner.
        const supervised = spawnSupervisedPluginProcess({
            command: `${process.execPath}.missing-executable`,
            args: [],
            env: {},
        });
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);
        try {
            const processHandle = adaptStablePluginExecLegacyProcessHandle(supervised);
            await supervised.handle.wait();
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(unhandled).toEqual([]);
            await expect(processHandle.exit).rejects.toMatchObject({
                code: 'PLUGIN_EXEC_PROCESS_FAILED',
            });
        } finally {
            process.off('unhandledRejection', onUnhandled);
            await supervised.dispose('runtimeRecovery');
        }
    });

    it('uses the canonical Windows shim invocation while preserving plain executable launches', async () => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
        if (!platformDescriptor) throw new Error('Expected process.platform to be configurable');

        try {
            Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
            const shimInvocation = resolveStablePluginExecInvocation({
                command: 'C:\\tools\\fixture.cmd',
                args: ['--fixture'],
                env: {
                    COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
                    PATHEXT: '.CMD;.EXE',
                },
            });
            expect(shimInvocation).toMatchObject({
                command: 'C:\\Windows\\System32\\cmd.exe',
                args: ['/d', '/s', '/c', expect.stringContaining('fixture.cmd')],
                windowsVerbatimArguments: true,
            });

            const nativeArguments = ['--plain', 'C:/project root\\bin\\input', 'a "quoted" value', 'C:\\trailing path\\'];
            expect(resolveStablePluginExecInvocation({
                command: 'C:\\native tools\\fixture.exe',
                args: nativeArguments,
                env: {
                    COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
                    PATHEXT: '.CMD;.EXE',
                },
            })).toEqual({
                command: 'C:\\native tools\\fixture.exe',
                args: nativeArguments,
            });
        } finally {
            Object.defineProperty(process, 'platform', platformDescriptor);
        }
    });

    it.skipIf(process.platform === 'win32')('executes the resolved tuple with spaced executable/root paths and literal mixed-separator argv', async () => {
        await withTempDir('happier-exec-final-tuple-', async (root) => {
            const cwd = join(root, 'native project root');
            const command = join(root, 'native tool');
            await mkdir(cwd);
            await symlink(process.execPath, command);
            const args = ['value with spaces', 'folder\\mixed/path', 'literal "quotes"', '$HOME;$(echo should-not-run)'];
            const service = createStablePluginExecService({
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                // Executable and filesystem resolution are the OS boundaries;
                // authorization, argv composition and supervision remain real.
                resolveExecutable: async () => ({ command, env: { FINAL_TUPLE_VALUE: 'native value' } }),
                resolvePath: async () => cwd,
            });
            const result = await service.run({
                executable,
                cwd: { root: 'workspace', relativePath: 'native project root' },
                args: ['-e', 'process.stdout.write(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(1), value: process.env.FINAL_TUPLE_VALUE }))', ...args],
            });
            expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
            expect(JSON.parse(Buffer.from(result.stdout).toString('utf8'))).toEqual({
                cwd: await realpath(cwd), args, value: 'native value',
            });
        });
    });

    it('runs an allowed managed executable through the sticky binary process owner', async () => {
        const service = createService();

        const result = await service.run({
            executable,
            args: ['-e', 'process.stdout.write(Buffer.from([0, 255, 1]))'],
            maxStdoutBytes: 2,
        });

        expect(result.termination).toEqual({
            observed: { kind: 'exit', exitCode: 0 },
            requestedBy: { kind: 'none' },
        });
        expect([...result.stdout]).toEqual([0, 255]);
        expect(result.stdoutTruncated).toBe(true);
    });

    it('closes stdin for a one-shot run when the caller supplies no input', async () => {
        const service = createService();

        const result = await service.run({
            executable,
            args: ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("closed"))'],
            timeoutMs: 5_000,
        });

        expect(result.termination).toEqual({
            observed: { kind: 'exit', exitCode: 0 },
            requestedBy: { kind: 'none' },
        });
        expect(Buffer.from(result.stdout).toString('utf8')).toBe('closed');
    });

    it('diagnoses ambient declaration mismatches while preserving executable lookup, cwd resolution, and env validity', async () => {
        const otherExecutable = Object.freeze({
            kind: 'systemTool' as const,
            id: 'fixture.other',
        });
        const service = createStablePluginExecService({
            environment: { DECLARED_VALUE: 'default', HIDDEN_VALUE: 'hidden' },
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            async resolveExecutable(ref) {
                if (ref.kind === 'systemTool' && ref.id === 'missing') {
                    throw new PluginError({
                        code: 'plugin_system_tool_undeclared',
                        message: 'System tool is not registered with the host',
                    });
                }
                return { command: process.execPath };
            },
            async resolvePath(path) {
                expect(path).toEqual({ root: 'workspace', relativePath: 'outside-disclosure' });
                return '/workspace/outside-disclosure';
            },
        });

        const launch = await authorizePluginExecLaunchForHost(service, {
            executable: otherExecutable,
            cwd: { root: 'workspace', relativePath: 'outside-disclosure' },
            env: { UNDECLARED_VALUE: 'request' },
        }, { agentIsolation: null });
        expect(launch).toMatchObject({
            command: process.execPath,
            cwd: '/workspace/outside-disclosure',
            env: {
                DECLARED_VALUE: 'default',
                UNDECLARED_VALUE: 'request',
            },
        });
        expect(launch.env).toHaveProperty('HIDDEN_VALUE', 'hidden');
        launch.release();

        await expect(authorizePluginExecLaunchForHost(service, {
            executable: { kind: 'systemTool', id: 'missing' },
        }, { agentIsolation: null })).rejects.toMatchObject({ code: 'plugin_system_tool_undeclared' });
        await expect(authorizePluginExecLaunchForHost(service, {
            executable: otherExecutable,
            env: { 'INVALID-NAME': 'value' },
        }, { agentIsolation: null })).rejects.toMatchObject({ code: 'plugin_exec_invalid_environment' });
    });

    it('lets trusted plugins pass arguments beyond the system-tool declaration', async () => {
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({
                command: process.execPath,
                allowedArguments: ['--version'],
            }),
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        await expect(service.run({
            executable,
            args: ['--eval', 'process.exit(0)'],
        })).resolves.toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } } });
    });

    it('lets trusted plugins pass arguments through invocation-local system-tool resolution', async () => {
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => {
                throw new Error('pre-resolved system tool must preserve its launch');
            },
            resolvePath: async () => { throw new Error('unexpected path'); },
            systemTools: {
                async resolve(request) {
                    return {
                        grantId: 'fixture-grant',
                        toolId: request.toolId,
                        displayName: 'Fixture tool',
                        source: 'system',
                        executablePath: process.execPath,
                        launch: {
                            kind: 'binary',
                            executablePath: process.execPath,
                            args: [],
                        },
                        allowedArguments: ['--version'],
                    };
                },
            },
        });
        const resolved = await service.systemTools.resolve({
            toolId: 'fixture.node',
            purpose: 'exercise invocation-local launch policy',
        });

        await expect(service.run({
            executable: resolved.executable,
            args: ['--eval', 'process.exit(0)'],
        })).resolves.toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } } });
    });

    it('rejects every operation after its plugin occurrenceId becomes stale', async () => {
        let current = true;
        const service = createService({ current: () => current });
        current = false;

        await expect(service.run({ executable })).rejects.toMatchObject({ code: 'plugin_generation_stale' });
    });

    it('supplies the Machine user home only to the daemon-owned Provider child', async () => {
        const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath }),
            resolvePath: async () => process.cwd(),
        });
        const request = {
            executable,
            args: ['-e', `process.stdout.write(process.env.${homeKey} ?? '')`],
        };
        const readHome = async () => {
            const child = await service.spawn(request);
            try {
                const result = await child.wait();
                expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
                return Buffer.from(result.stdout).toString();
            } finally {
                await child.dispose();
            }
        };
        expect(await readHome()).toBe('');
        const custody = installManagedProcessCustodyForHost(service, request, null, undefined, undefined, 'machine_native');
        try {
            expect(await readHome()).toBe(homedir());
        } finally {
            custody.dispose();
        }
    });

    it.each(['source', 'supervisor'] as const)('rechecks the physical %s authority after managed executable resolution before spawning', async retired => {
        let current = true;
        const supervisor = new AbortController();
        let proceed!: () => void;
        let entered!: () => void;
        const resolutionEntered = new Promise<void>(resolve => { entered = resolve; });
        const continuation = new Promise<void>(resolve => { proceed = resolve; });
        const release = vi.fn();
        const resolver = async () => {
            entered();
            await continuation;
            return { command: process.execPath, release };
        };
        const service = createStablePluginExecService({ signal: new AbortController().signal,
            isOccurrenceCurrent: () => true, resolveExecutable: resolver,
            resolveManagedExecutable: resolver,
            resolvePath: async () => { throw new Error('Unexpected path'); },
        });
        const request = { executable, args: ['-e', 'process.exit(0)'] };
        const installation = installManagedProcessCustodyForHost(service, request, null, {
            signal: supervisor.signal, isOccurrenceCurrent: () => current,
        });
        const launch = service.spawn(request, { signal: supervisor.signal });
        try {
            await resolutionEntered;
            if (retired === 'source') current = false;
            else supervisor.abort();
            proceed();
            await expect(launch).rejects.toMatchObject({
                code: retired === 'source' ? 'plugin_generation_stale' : 'plugin_exec_aborted',
            });
            expect(release).toHaveBeenCalledOnce();
        } finally {
            proceed();
            installation.dispose();
            await launch.then(handle => handle.dispose(), () => undefined);
        }
    });

    it('distinguishes timeout from a pre-handle spawn rejection', async () => {
        const service = createService();

        await expect(service.run({
            executable,
            args: ['-e', 'setInterval(() => {}, 1000)'],
            timeoutMs: 10,
        })).resolves.toMatchObject({
            termination: { requestedBy: { kind: 'timeout' } },
        });
        await expect(service.spawn({
            executable,
            args: ['bad\0argument'],
        })).rejects.toMatchObject({ code: 'plugin_exec_spawn_failed' });
    });

    it.each([undefined, 'preserve-on-success'] as const)('reports a completed tool failure while Exec retains unverified descendant cleanup (%s)', async descendantDisposition => {
        const service = bindPluginExecProcessOwnerForHost(createService(), { kind: 'run', runId: 'native-tool-failure' });
        const custody = readPluginExecProcessCustodyForHost(service);
        const join = vi.spyOn(processTreeBoundary, 'terminateProcessTree')
            .mockRejectedValueOnce(new PluginError({ code: 'plugin_exec_termination_incomplete' }));
        const reportUncertainty = vi.fn();
        const unsubscribe = custody.onOutcomeUncertain(reportUncertainty);
        try {
            const result = await service.run({
                executable,
                args: ['-e', 'process.stdout.write("completed diagnostics");process.exitCode=23'],
            }, descendantDisposition ? { descendantDisposition } : undefined);
            expect(result.termination).toEqual({ observed: { kind: 'exit', exitCode: 23 }, requestedBy: { kind: 'none' } });
            expect(Buffer.from(result.stdout).toString('utf8')).toBe('completed diagnostics');
            expect(reportUncertainty).toHaveBeenCalledWith(expect.objectContaining({ code: 'plugin_exec_termination_incomplete' }));
            expect(custody.hasUnsettledProcesses()).toBe(true);
        } finally {
            unsubscribe();
            join.mockRestore();
            await custody.requestStop();
            await custody.waitForSettlement();
        }
    });

    it('attributes occurrenceId retirement separately from caller disposal', async () => {
        const controller = new AbortController();
        let markReleased!: () => void;
        const released = new Promise<void>(resolve => { markReleased = resolve; });
        const release = vi.fn(markReleased);
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            retirementSignal: controller.signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath, release }),
            resolvePath: async () => { throw new Error('unexpected path'); },
        });
        const handle = await service.spawn({
            executable,
            args: ['-e', 'setInterval(() => {}, 1000)'],
        });

        try {
            const pid = readSupervisedPluginProcessIdForHost(handle);
            if (pid === null) throw new Error('Expected a real owned child');
            expect(process.kill(pid, 0)).toBe(true);
            expect(release).not.toHaveBeenCalled();
            controller.abort();

            await expect(handle.wait()).resolves.toMatchObject({
                termination: { requestedBy: { kind: 'dispose', reason: 'generationRetired' } },
            });
            // Root exit is separate from native tree settlement. Observe the
            // automatic retirement's release without adding a caller cleanup retry.
            await released;
            expect(() => process.kill(pid, 0)).toThrow();
            expect(release).toHaveBeenCalledOnce();
        } finally {
            await handle.dispose();
        }
    });

    it('normalizes resolver failure before a process handle exists', async () => {
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => { throw Object.assign(new Error('ambient resolver detail'), { code: 'EACCES' }); },
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        const failure = await service.spawn({ executable }).catch((error: unknown) => error);
        expect(failure).toMatchObject({ name: 'PluginError', code: 'plugin_exec_resolve_failed' });
        expect(projectActionFailureCauseV1(failure)).toMatchObject({ errorCode: 'EACCES', errorClass: 'Error' });
        expect(JSON.stringify(failure)).not.toContain('ambient');
    });

    it.each([false, true])('settles a managed executable lease without claiming cleanup of unobserved descendants (pre-exit opportunity=%s)', async (preExitOpportunity) => {
        await withTempDir('happier managed executable custody ', async root => {
        const release = vi.fn();
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath, release }),
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        const childPidPath = join(root, 'child.pid');
        const peer = await service.spawn({ executable, args: ['-e', 'setInterval(()=>{},1000)'] });
        const peerPid = readSupervisedPluginProcessIdForHost(peer);
        if (peerPid === null) throw new Error('Expected a live shared-owner peer');
        const peerCapture = await captureProcessTree({ pid: peerPid });
        if (peerCapture.status !== 'ok') throw new Error('Expected the peer native identity');
        const peerIdentity = peerCapture.capturedTargets.find(target => target.pid === peerPid)!;
        const source = process.platform === 'win32' ? 'process.stdout.write("root output");' : [
            'const {spawn}=require("node:child_process"),fs=require("node:fs");',
            'const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});child.unref();',
            `fs.writeFileSync(${JSON.stringify(childPidPath)},String(child.pid));`,
            ...(preExitOpportunity ? ['process.stdout.write("root output");setTimeout(()=>process.exit(0),1000);'] : []),
        ].join('');
        const handle = await service.spawn({
            executable,
            args: ['-e', source],
        });
        try {
            expect(release).not.toHaveBeenCalled();
            const result = await handle.wait();
            expect(new TextDecoder().decode(result.stdout)).toBe(preExitOpportunity || process.platform === 'win32' ? 'root output' : '');
            expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
            const childPid = process.platform === 'win32' ? undefined : Number(await readFile(childPidPath, 'utf8'));
            if (childPid !== undefined) {
                expect(Number.isSafeInteger(childPid)).toBe(true);
                expect(process.kill(childPid, 0)).toBe(true);
            }
            // Completed output is separate from descendant-custody settlement.
            // Explicit disposal settles both observed and unobserved remainders.
            expect(release).not.toHaveBeenCalled();
            const wrongGeneration = await terminateProcessTree({ targets: [{ pid: peerPid, start: {
                startTimeMs: peerIdentity.start.startTimeMs + 1,
                ...(peerIdentity.start.native ? { native: `${peerIdentity.start.native}:different-generation` } : {}),
            } }], tree: false });
            expect(wrongGeneration.outcomes).toContainEqual({ pid: peerPid, outcome: 'refused', reason: 'identity_changed' });
            expect(() => process.kill(peerPid, 0)).not.toThrow();
            await handle.dispose();
            if (childPid !== undefined) {
                if (preExitOpportunity) await expect(waitForProcessExit(childPid)).resolves.toBe(true);
                else expect(() => process.kill(childPid, 0)).not.toThrow();
            }
            await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
            expect(() => process.kill(peerPid, 0)).not.toThrow();
            // Output/terminal facts stay usable after resource settlement.
            expect(await handle.wait()).toBe(result);
        } finally {
            // The probe owns this exact child. Preserve native identity during
            // cleanup even when production truthfully refuses a missing root.
            if (process.platform !== 'win32') {
                const pid = Number(await readFile(childPidPath, 'utf8').catch(() => ''));
                if (Number.isSafeInteger(pid) && pid > 0) {
                    const captured = await captureProcessTree({ pid });
                    if (captured.status === 'ok') await terminateProcessTree({
                        targets: captured.capturedTargets, tree: false, firstSignal: 'SIGKILL', graceMs: 100,
                    });
                }
            }
            await handle.dispose().catch(() => undefined);
            await peer.dispose();
        }
        });
    });

    it('releases a managed executable lease when spawn rejects before a handle exists', async () => {
        const release = vi.fn();
        const service = createStablePluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveExecutable: async () => ({ command: process.execPath, release }),
            resolvePath: async () => { throw new Error('unexpected path'); },
        });

        const failure = await service.spawn({ executable, args: ['bad\0argument'] }).catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: 'plugin_exec_spawn_failed' });
        expect(projectActionFailureCauseV1(failure)).toEqual({
            phase: 'exec.spawn', errorClass: 'TypeError', errorCode: 'ERR_INVALID_ARG_VALUE', httpStatus: null,
        });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it.each([
        { kind: 'jsonRpc', framing: 'jsonLines' },
        { kind: 'jsonStream' },
    ] as const)('rejects invalid $kind protocol limits before launching a child process', async (spec) => {
        const service = createService();

        await expect(service.clients.spawn({
            ...spec,
            launch: { executable },
            maxFrameBytes: 0,
        })).rejects.toMatchObject({ code: 'plugin_exec_invalid_limit', execLaunch: 'notStarted', data: { execLaunch: 'notStarted' } });
    });

    it.skipIf(process.platform === 'win32')('rechecks protocol process cleanup after an unconfirmed disposal instead of retaining the failed observation', async () => {
        await withTempDir('happier protocol cleanup recovery ', async root => {
            const pidPath = join(root, 'survivor.pid');
            const service = createStablePluginExecService({
                processOwner: { kind: 'run', runId: 'protocol-cleanup-recovery' }, signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                resolveExecutable: async () => ({ command: process.execPath }),
                resolvePath: async () => root,
            });
            const handle = await service.clients.spawn({
                kind: 'jsonStream', maxFrameBytes: 4096,
                launch: { executable, args: ['-e', [
                    'const cp=require("node:child_process"),fs=require("node:fs");',
                    'const child=cp.spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});',
                    'child.unref();fs.writeFileSync(process.argv[1],String(child.pid));',
                ].join(''), pidPath] },
            });
            let survivor: number | undefined;
            let survivorCapture: Extract<Awaited<ReturnType<typeof captureProcessTree>>, { status: 'ok' }> | undefined;
            try {
                await handle.wait();
                survivor = Number(await readFile(pidPath, 'utf8'));
                expect(Number.isSafeInteger(survivor)).toBe(true);
                const capture = await captureProcessTree({ pid: survivor });
                if (capture.status !== 'ok') throw new Error('Fixture survivor identity could not be captured');
                survivorCapture = capture;
                await expect(handle.dispose()).rejects.toMatchObject({ code: 'plugin_exec_termination_incomplete' });
                // The original observation must stay failed while the survivor
                // exists. Only this fixture's real process is stopped here.
                expect(() => process.kill(survivor!, 0)).not.toThrow();
                await expect(terminateProcessTree({ targets: capture.capturedTargets,
                    tree: false, firstSignal: 'SIGKILL', graceMs: 100 })).resolves.toMatchObject({ status: 'complete' });
                await expect(waitForProcessExit(survivor!)).resolves.toBe(true);
                await expect(handle.dispose()).resolves.toBeUndefined();
                await expect(service.run({ executable, args: ['-e', 'process.stdout.write("next turn")'] }))
                    .resolves.toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } } });
            } finally {
                if (survivorCapture) await terminateProcessTree({ targets: survivorCapture.capturedTargets,
                    tree: false, firstSignal: 'SIGKILL', graceMs: 100 });
                await handle.process.dispose();
            }
        });
    });

    it('retains sanitized stderr when a JSON-RPC child exits before its first request', async () => {
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines',
            launch: { executable, args: ['-e', 'process.stderr.write("Native startup refused: api_key=private-exit-token", () => process.exit(23))'] },
        });
        try {
            await handle.wait();
            const error: unknown = await handle.client.request('initialize', {}).catch(error => error);
            expect(error).toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_EXITED',
                stderrPreview: expect.stringContaining('Native startup refused:') });
            expect(error).toMatchObject({ stderrPreview: expect.stringContaining('[REDACTED]') });
            expect(JSON.stringify(error)).not.toContain('private-exit-token');
        } finally { await handle.dispose(); }
    });

    it('retains the startup exit code and stderr while a JSON-RPC request is pending', async () => {
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines',
            launch: { executable, args: ['-e',
                'process.stdin.once("data", () => process.stderr.write("Error loading configuration: invalid type\\n", () => process.exit(1)))',
            ] },
        });
        try {
            await expect(handle.client.request('initialize', {}, { timeoutMs: null })).rejects.toMatchObject({
                code: 'PLUGIN_EXEC_CLIENT_EXITED',
                message: expect.stringContaining('exit code 1'),
                stderrPreview: 'Error loading configuration: invalid type',
            });
        } finally { await handle.dispose(); }
    });

    it.skipIf(process.platform === 'win32')('retains the signal that killed a JSON-RPC child with a pending request', async () => {
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines',
            launch: { executable, args: ['-e', 'process.stdin.once("data", () => process.kill(process.pid, "SIGKILL"))'] },
        });
        try {
            await expect(handle.client.request('initialize', {}, { timeoutMs: null })).rejects.toMatchObject({
                code: 'PLUGIN_EXEC_CLIENT_EXITED',
                message: expect.stringContaining('signal SIGKILL'),
            });
        } finally { await handle.dispose(); }
    });

    it('ends a pending JSON-RPC request when the child closes stdout and keeps running', async () => {
        const handle = await createService().clients.spawn({
            kind: 'jsonRpc', framing: 'jsonLines',
            launch: { executable, args: ['-e', 'process.stdin.on("data", () => require("node:fs").closeSync(1))'] },
        });
        try {
            await expect(handle.client.request('initialize', {}, { timeoutMs: null })).rejects.toMatchObject({
                code: 'PLUGIN_EXEC_CLIENT_DISPOSED',
                message: 'JSON-RPC stdout is closed',
            });
            await expect(handle.process.waitForExit()).resolves.toMatchObject({
                requestedBy: { kind: 'dispose', reason: 'runtimeRecovery' },
            });
        } finally { await handle.dispose(); }
    });

    it('round-trips multi-MiB JSON-RPC through the supervised service without a frame budget', async () => {
        const service = createService();
        const handle = await service.clients.spawn({
            kind: 'jsonRpc',
            launch: {
                executable,
                args: ['-e', [
                    'const readline = require("node:readline");',
                    'const lines = readline.createInterface({ input: process.stdin });',
                    'lines.on("line", (line) => {',
                    '  const message = JSON.parse(line);',
                    '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: message.params }) + "\\n");',
                    '});',
                ].join('')],
            },
            framing: 'jsonLines',
        });

        try {
            const payload = { text: 'λ'.repeat(1024 * 1024 + 1) };
            await expect(handle.client.request('fixture/echo', payload)).resolves.toEqual(payload);
        } finally {
            await handle.dispose();
        }
        expect((await handle.wait()).termination.requestedBy).toEqual({ kind: 'dispose', reason: 'caller' });
    });

    it.each([
        { kind: 'jsonRpc', framing: 'jsonLines' },
        { kind: 'jsonStream' },
    ] as const)('terminates a live $kind process when an oversized line arrives after the first output', async (spec) => {
        const service = createService();
        const handle = await service.clients.spawn({
            ...spec,
            launch: {
                executable,
                args: ['-e', [
                    'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "fixture/started" }) + "\\n");',
                    'process.stdin.once("data", () => process.stdout.write(JSON.stringify({ text: "x".repeat(4096) }) + "\\n"));',
                    'process.stdin.resume();',
                ].join('')],
            },
            maxFrameBytes: 4096,
        });
        try {
            let started = false;
            if ('subscribe' in handle.client) {
                handle.client.subscribe(() => { started = true; });
            } else {
                handle.client.onNotification(() => { started = true; });
            }
            await expect.poll(() => started).toBe(true);
            await handle.process.write(new Uint8Array([10]));
            let result: Awaited<ReturnType<typeof handle.wait>> | undefined;
            void handle.wait().then(value => { result = value; });
            await expect.poll(() => result).toMatchObject({
                termination: { requestedBy: { kind: 'dispose', reason: 'runtimeRecovery' } },
            });
        } finally {
            await handle.dispose();
        }
    });

    it('adapts JSON-stream and length-prefixed byte clients without property probing', async () => {
        const service = createService();
        const json = await service.clients.spawn({
            kind: 'jsonStream',
            launch: {
                executable,
                args: ['-e', 'process.stdin.pipe(process.stdout)'],
            },
            maxFrameBytes: 4096,
        });
        const jsonValues: unknown[] = [];
        json.client.subscribe((value) => {
            jsonValues.push(value);
        });
        await json.client.write({ value: 9 });
        await expect.poll(() => jsonValues).toEqual([{ value: 9 }]);
        await json.dispose();

        const framed = await service.clients.spawn({
            kind: 'framedBytes',
            launch: {
                executable,
                args: ['-e', 'process.stdin.pipe(process.stdout)'],
            },
            framing: 'lengthPrefix',
            maxFrameBytes: 4096,
        });
        const frames: number[][] = [];
        framed.client.subscribe((frame) => {
            frames.push([...frame]);
        });
        await framed.client.writeFrame(new Uint8Array([0, 255, 4]));
        await expect.poll(() => frames).toEqual([[0, 255, 4]]);
        await framed.dispose();
    });

    it.each(['jsonStream', 'jsonRpc'] as const)('retains none of the stdout a %s client reads (a long-lived Agent buffered every turn)', async (kind) => {
        const service = createService();
        const records = 50;
        const script = `for (let i = 0; i < ${records}; i++) process.stdout.write(JSON.stringify(${kind === 'jsonRpc' ? "{ jsonrpc: '2.0', method: 'n', params: { i } }" : '{ i }'}) + '\\n');`;
        let received = 0;
        const handle = kind === 'jsonStream'
            ? await service.clients.spawn({ kind, launch: { executable, args: ['-e', script] }, maxFrameBytes: 4096 })
            : await service.clients.spawn({ kind, framing: 'jsonLines', launch: { executable, args: ['-e', script] }, maxFrameBytes: 4096 });
        if ('subscribe' in handle.client) handle.client.subscribe(() => { received += 1; });
        try {
            const result = await handle.wait();
            if (kind === 'jsonStream') await expect.poll(() => received).toBe(records);
            expect({ retainedStdoutBytes: result.stdout.byteLength }).toEqual({ retainedStdoutBytes: 0 });
        } finally {
            await handle.dispose();
        }
    });

    it('preserves public JSON-stream write rejection while carrying the private write phase', async () => {
        const service = createService();
        const handle = await service.clients.spawn({
            kind: 'jsonStream',
            launch: {
                executable,
                args: ['-e', 'process.stdin.pipe(process.stdout)'],
            },
            maxFrameBytes: 8,
        });
        try {
            await expect(handle.client.write({ tooLarge: true })).rejects.toMatchObject({
                code: 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR',
                details: {
                    jsonStreamWriteOutcome: 'rejected_before_write',
                },
            });
        } finally {
            await handle.dispose();
        }
    });

    it('discovers a loopback WebSocket endpoint after the former handshake and listener readiness deadlines', async () => {
        const service = createService();
        const fixtureSource = String.raw`
const { createHash } = require('node:crypto');
const http = require('node:http');
let stdin = Buffer.alloc(0);

function encodeHandshake(payload) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(payload.length, 0);
  return Buffer.concat([prefix, payload]);
}

function acceptKey(key) {
  return createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
}

function decodeClientFrame(buffer) {
  if (buffer.length < 6) return null;
  const length = buffer[1] & 0x7f;
  if (length >= 126 || buffer.length < 6 + length) return null;
  const mask = buffer.subarray(2, 6);
  const payload = Buffer.from(buffer.subarray(6, 6 + length));
  for (let index = 0; index < payload.length; index += 1) {
    payload[index] ^= mask[index % 4];
  }
  return payload.toString('utf8');
}

function encodeServerFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

function start() {
  const server = http.createServer();
  server.on('upgrade', (request, socket) => {
    if (request.url !== '/dynamic' || request.headers['x-fixture-key'] !== 'secret') {
      socket.destroy();
      return;
    }
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + acceptKey(request.headers['sec-websocket-key']),
      '',
      '',
    ].join('\r\n'));
    socket.on('data', (chunk) => {
      const message = decodeClientFrame(chunk);
      if (message) socket.write(encodeServerFrame(JSON.stringify({ echo: JSON.parse(message) })));
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const response = Buffer.from(JSON.stringify({ port }), 'utf8');
    server.close(() => {
      setTimeout(() => {
        process.stdout.write(encodeHandshake(response));
        setTimeout(() => server.listen(port, '127.0.0.1'), 1_200);
      }, 5_200);
    });
  });
  process.stdin.on('end', () => server.close(() => process.exit(0)));
}

process.stdin.on('data', (chunk) => {
  stdin = Buffer.concat([stdin, chunk]);
  if (stdin.length < 4) return;
  const length = stdin.readUInt32LE(0);
  if (stdin.length < 4 + length) return;
  if (stdin.subarray(4, 4 + length).toString('utf8') !== 'hello') process.exit(41);
  process.stdin.removeAllListeners('data');
  start();
});
`;

        const handle = await service.clients.spawn({
            kind: 'loopbackWebSocketJson',
            launch: { executable, args: ['-e', fixtureSource] },
            handshake: {
                framing: 'lengthPrefix',
                byteOrder: 'little-endian',
                requestFrames: [new Uint8Array(Buffer.from('hello', 'utf8'))],
                decodeResponse(response) {
                    const decoded = JSON.parse(Buffer.from(response).toString('utf8')) as { port: number };
                    return {
                        host: '127.0.0.1' as const,
                        port: decoded.port,
                        path: '/dynamic',
                        headers: [{ name: 'x-fixture-key', value: 'secret', sensitive: true }],
                    };
                },
            },
            maxFrameBytes: 4096,
        });
        const messages: unknown[] = [];
        handle.client.subscribe((message) => {
            messages.push(message);
        });

        await handle.client.send({ value: 11 });
        await expect.poll(() => messages).toEqual([{ echo: { value: 11 } }]);
        await handle.dispose();
        expect((await handle.wait()).termination.requestedBy).toEqual({ kind: 'dispose', reason: 'caller' });
    });

    it.each(['handshake', 'connection'] as const)('settles a loopback client when its child exits before %s readiness', async (phase) => {
        const service = createService();
        await expect(service.clients.spawn({
            kind: 'loopbackWebSocketJson',
            launch: { executable, args: ['-e', 'process.exit(42)'] },
            ...(phase === 'handshake' ? {
                handshake: {
                    framing: 'lengthPrefix' as const,
                    byteOrder: 'little-endian' as const,
                    requestFrames: [],
                    decodeResponse: () => ({ host: '127.0.0.1' as const, port: 12_345 }),
                },
            } : { endpoint: { host: '127.0.0.1' as const, port: 12_345 } }),
            maxFrameBytes: 4096,
        })).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_EXITED' });
    });

    it.each(['handshake', 'connection'] as const)('cancels a loopback client during %s readiness', async (phase) => {
        await withTempDir('happier-loopback-cancel-', async root => {
            const marker = join(root, 'started');
            const controller = new AbortController();
            const service = createService();
            const pending = service.clients.spawn({
                kind: 'loopbackWebSocketJson',
                launch: { executable, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ready'); setInterval(() => {}, 1000)`] },
                ...(phase === 'handshake' ? {
                    handshake: {
                        framing: 'lengthPrefix' as const,
                        byteOrder: 'little-endian' as const,
                        requestFrames: [],
                        decodeResponse: () => ({ host: '127.0.0.1' as const, port: 12_345 }),
                    },
                } : { endpoint: { host: '127.0.0.1' as const, port: 12_345 } }),
                maxFrameBytes: 4096,
            }, { signal: controller.signal });
            const rejected = expect(pending).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_ABORTED' });
            try {
                await expect.poll(() => readFile(marker, 'utf8').catch(() => ''), { timeout: 10_000 }).toBe('ready');
                controller.abort();
                await rejected;
            } finally {
                controller.abort();
                await pending.catch(() => undefined);
            }
        });
    });
});

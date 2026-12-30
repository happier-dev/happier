import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createPublicAcpSession } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { createStablePluginExecService, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isPidAlive } from '@/testkit/process/spawn';

import { createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { settleExecutionRunController } from './settleExecutionRunController';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';

it.skipIf(process.platform === 'win32')('retires a held ACP Run and its child while permission persistence is pending', async () => {
    await withTempDir('happier-acp-run-stop-', async directory => {
        const pidFile = join(directory, 'pids.json');
        const script = writeAcpTestAgentScript({ dir: directory, fileName: 'agent.mjs', source: `
          import { spawn } from 'node:child_process';
          import { writeFileSync } from 'node:fs';
          import { createInterface } from 'node:readline';
          const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
          process.on('SIGTERM', () => {});
          writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify([process.pid, worker.pid]));
          createInterface({ input: process.stdin }).on('line', line => {
            const { id, method } = JSON.parse(line);
            if (id == null || method === 'session/close') return;
            const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } }
              : method === 'session/new' ? { sessionId: 'native-run' }
              : method === 'session/prompt' ? { stopReason: 'end_turn' } : {};
            process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
          });
        ` });
        const pendingHomeWrite = Promise.withResolvers<void>();
        const permissionRetirement = vi.fn(() => pendingHomeWrite.promise);
        const fixture = {
            pluginId: 'test.acp', pluginVersion: '1.0.0', agentId: 'test.acp/default',
            localAgentId: 'default', occurrenceId: 'held-run', isCurrent: () => true,
        };
        const unavailable = async () => { throw new Error('Unexpected external service'); };
        const backend = createNativeAgentSessionInteractionHostRuntime({
            lease: fixture,
            options: { cwd: directory, runId: 'held-run', scope: 'session_owned', backendId: fixture.agentId, permissionMode: 'default' },
            sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            runtime: { sessions: { async open(request, context) {
                return await createPublicAcpSession(request, {
                    transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
                }, {
                    ...fixture, signal: context.signal, exec: context.services.exec,
                    nativeLaunch: context.session.services.nativeLaunch, executionRunId: context.session.executionRunId,
                    resolveHostLaunch: () => ({ command: process.execPath, args: [script], env: {}, unsetEnv: [], timeouts: {}, release() {} }),
                    systemTools: { resolve: unavailable }, interactions: { request: unavailable },
                    media: { registerSourceRoot: unavailable },
                    models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
                });
            } } },
            createSessionContext: Object.assign<Parameters<typeof createNativeAgentSessionInteractionHostRuntime>[0]['createSessionContext'], object>(
                ({ services, signal }) => {
                    const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: fixture.isCurrent,
                        resolveExecutable: unavailable, resolvePath: async () => directory, prepareAgentNativeLaunch: async () => {} });
                    const lease = createVoiceSessionContextLease({ services: { ...services, exec }, signal, async dispose() {} });
                    const { context } = lease;
                    return { ...lease, context: { ...context, session: { ...context.session, services: {
                        ...context.session.services, nativeLaunch: issueAgentNativeLaunchQualifierForHost(exec),
                    } } } };
                },
                { abortPendingPermissionRequests: permissionRetirement },
            ),
        });
        const resolveTerminal = vi.fn();
        // The controller's turn is already cancelled. Only its retirement inputs are exercised here.
        const controller: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: 'held-run', backend, backendSupportsResume: false, runtimeId: null,
            buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null, cancelled: true,
            turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            pendingHostBarrier: Promise.resolve(), terminalPromise: Promise.resolve(), resolveTerminal,
        };
        const controllers = new Map([['held-run', controller]]);
        let settlement: Promise<void> | undefined;
        try {
            await backend.provisionRuntime({ initialPrompt: 'Open the retained conversation' });
            const pids = JSON.parse(await readFile(pidFile, 'utf8')) as [number, number];
            expect(pids.map(isPidAlive)).toEqual([true, true]);

            settlement = settleExecutionRunController({ runId: 'held-run', controller, controllers });
            await vi.waitFor(() => expect(permissionRetirement).toHaveBeenCalledOnce());
            await vi.waitFor(() => {
                expect(pids.map(isPidAlive)).toEqual([false, false]);
                expect(resolveTerminal).toHaveBeenCalledOnce();
                expect(controllers.has('held-run')).toBe(false);
            }, { timeout: 4_000 });
            await settlement;
        } finally {
            pendingHomeWrite.resolve();
            await settlement;
            await backend.dispose();
        }
    });
}, 15_000);

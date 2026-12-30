import { createServer, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import type { PluginProcessHandle, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';

import { associateSupervisedPluginProcessHandleForHost } from '@/plugins/runtime/exec/processSupervisor';
import { createPluginInvocationSecretRedactor } from '@/plugins/runtime/invocation/services/logger';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createDeferred } from '@/testkit/async/deferred';
import { withUnsetAccountSettings } from '../../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';

export async function createOpenCodeManagedCustodyFixture(requester: RequesterWorkAttributionV1, options?: Readonly<{
    giveNativeInputId?: boolean;
    /** Leave the prompt POST unanswered until released, so the process can exit while it waits. */
    holdPromptResponse?: boolean;
    /** Drop the prompt connection after OpenCode has read the prompt, without answering it. */
    resetPromptConnection?: boolean;
    cwd?: string;
    childMessages?: Readonly<Record<string, readonly unknown[]>>;
}>) {
    const lifetime = new AbortController();
    // Named so the exported fixture type can refer to the global AbortSignal.
    const signal: AbortSignal = lifetime.signal;
    const cwd = options?.cwd ?? await mkdtemp(join(tmpdir(), 'open-code-managed-custody-'));
    const nativeSessionId = 'native-open-code';
    const submissions: unknown[] = [];
    const inventoryRequested = createDeferred();
    const inventoryResponse = createDeferred();
    const promptReceived = createDeferred();
    const promptResponse = createDeferred();
    const exit = createDeferred<PluginProcessResult['termination']>();
    const observedExit = createDeferred();
    const observedProcessReadFailure = createDeferred();
    const requestsAfterExit: string[] = [];
    let processExited = false;
    const eventStreams = new Set<ServerResponse>();
    const eventStreamReady = createDeferred();
    const childMessagesRead: string[] = [];
    const server = createServer(async (request, response) => {
        const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
        const childId = /^\/session\/([^/]+)\/message$/.exec(path)?.[1];
        const childMessages = childId ? options?.childMessages?.[childId] : undefined;
        const json = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
        if (path === '/event' || path === '/global/event') {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.write('data: {"type":"server.connected","properties":{}}\n\n');
            eventStreams.add(response);
            response.once('close', () => eventStreams.delete(response));
            eventStreamReady.resolve();
        } else if (path === '/global/health' || path === '/health') {
            json({ healthy: true, version: '1.18.25' });
        } else if (path === '/session' || path === `/session/${nativeSessionId}`) {
            json({ id: nativeSessionId, directory: cwd });
        } else if (path === `/session/${nativeSessionId}/message` && request.method === 'POST') {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const body: { parts: unknown } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            submissions.push(body.parts);
            promptReceived.resolve();
            if (options?.holdPromptResponse) await promptResponse.promise;
            if (options?.resetPromptConnection) {
                request.socket.destroy();
                return;
            }
            if (options?.giveNativeInputId) json({ id: 'native-user-input' });
            else response.writeHead(204).end();
        } else if (path === `/session/${nativeSessionId}/message`) {
            if (submissions.length === 0) {
                json([]);
            } else {
                inventoryRequested.resolve();
                await inventoryResponse.promise;
                json({ message: 'PRIVATE_NATIVE_INVENTORY_FAILURE' }, 503);
            }
        } else if (childId && childMessages && request.method === 'GET') {
            childMessagesRead.push(childId);
            json(childMessages);
        } else if (path === '/session/status') {
            json({});
        } else {
            json([]);
        }
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback OpenCode fixture address');

    // The test owns process exit at the OS exec boundary. Readiness, supervision,
    // managed handle observation and provider HTTP all run their production paths.
    const exitResult = async (): Promise<PluginProcessResult> => ({ termination: await exit.promise,
        stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false });
    const nativeProcess: PluginProcessHandle = {
        write: async () => {}, closeStdin: async () => {}, onOutput: () => ({ dispose() {} }),
        waitForExit: () => exit.promise, wait: exitResult,
        dispose: async () => exit.resolve({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'dispose' } }),
    };
    associateSupervisedPluginProcessHandleForHost(nativeProcess, { pid: 90_001 });
    const unavailable = withUnsetAccountSettings(createUnavailablePluginServices());
    const exec: typeof unavailable.exec = {
        ...unavailable.exec,
        systemTools: { ...unavailable.exec.systemTools, async resolve({ toolId }) {
            return { executable: { kind: 'systemTool', id: toolId }, executablePath: join(cwd, 'opencode') };
        } },
        async run() {
            return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
                stdout: new TextEncoder().encode('1.18.25'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
        },
        async spawn() { return nativeProcess; },
    };
    const redactionScope = {
        pluginId: 'happier.agent.opencode',
        occurrenceId: 'native-open-code-custody',
        correlationId: 'execution-run',
    };
    const redactor = createPluginInvocationSecretRedactor();
    redactor.beginInvocation(redactionScope, lifetime.signal);
    const owner = createManagedServicesOwner({
        processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon',
            reservePort: async host => ({ host, port: address.port, async release() {} }) }),
        dependencies: unavailable.managedServices.dependencies,
        registerRawForRedaction: (_scope, value) => redactor.registerRaw(redactionScope, value),
        fetch(input, init) {
            // HTTP can arrive after exit even when the owner already dispatched it.
            if (processExited) {
                const url = input instanceof Request ? input.url : input;
                const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
                requestsAfterExit.push(`${method} ${new URL(url).pathname}`);
            }
            return globalThis.fetch(input, init);
        },
        resolveScope: seed => seed,
    });
    const managedServices = owner.bindScope({ occurrenceId: redactionScope.occurrenceId, pluginId: redactionScope.pluginId,
        contributionQualifiedId: 'happier.agent.opencode/agents/opencode', operationId: redactionScope.correlationId,
        requesterWorkAttributionV1: requester, signal: lifetime.signal, isOccurrenceCurrent: () => !lifetime.signal.aborted,
    }, exec);
    const services: typeof unavailable = {
        ...unavailable,
        exec,
        logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
        connectedAccounts: { ...unavailable.connectedAccounts, async getBinding() { return null; },
            watch(_purpose, receive) { receive({ kind: 'resync', authorityChanged: false }); return { dispose() {} }; } },
        managedServices: { ...managedServices, async supervise(spec, options) {
            const handle = await managedServices.supervise(spec, options);
            handle.observe(snapshot => {
                if (snapshot.diagnostics.some(diagnostic => diagnostic.code === 'plugin_managed_server_process_exited')) {
                    processExited = true;
                    observedExit.resolve();
                }
                if (snapshot.diagnostics.some(diagnostic => diagnostic.code === 'plugin_managed_server_process_failed')) {
                    observedProcessReadFailure.resolve();
                }
            });
            return handle;
        } },
    };
    return { cwd, nativeSessionId, services, signal, submissions, requestsAfterExit,
        inventoryRequested: inventoryRequested.promise,
        childMessagesRead,
        async emitEvents(events: readonly Readonly<{ type: string; properties: object }>[]) {
            await eventStreamReady.promise;
            for (const stream of eventStreams) {
                for (const event of events) stream.write(`data: ${JSON.stringify(event)}\n\n`);
            }
        },
        releaseInventory: () => inventoryResponse.resolve(),
        promptReceived: promptReceived.promise,
        async failProcessObservation() {
            exit.reject(new Error('The OS process observation failed'));
            await observedProcessReadFailure.promise;
        },
        async exitProcess() {
            exit.resolve({ observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } });
            await observedExit.promise;
        },
        async dispose() {
            inventoryResponse.resolve();
            promptResponse.resolve();
            lifetime.abort();
            try { await owner.dispose(); } finally {
                server.closeAllConnections();
                await new Promise<void>(resolve => server.close(() => resolve()));
                if (!options?.cwd) await rm(cwd, { force: true, recursive: true });
            }
        } };
}

import { chmod } from 'node:fs/promises';
import { request } from 'node:http';
import fastify from 'fastify';
import { z } from 'zod/mini';
import {
    AutomationReplyHandoffDispatchRequestV1Schema,
    AutomationReplyHandoffDispatchResultV1Schema,
    type AutomationReplyHandoffDispatchResultV1,
} from '@happier-dev/protocol/automations/event';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import {
    ManagedPluginWebhookRequestV1Schema,
    ManagedPluginWebhookResultV1Schema,
    type ManagedPluginWebhookResultV1,
} from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import {
    getMachineDaemonPresenceInventory,
    type ReadMachineDaemonPresence,
} from '@/app/machines/machineDaemonPresence';
import type { Fastify } from '@/app/api/types';
import type { AutomationReplyHandoffDispatcher } from '@/app/automations/automationReplyHandoffWorker';
import type { ForwardManagedPluginWebhookOperation } from './managedPluginWebhookDispatcher';

const id = z.string().check(z.minLength(1));
const operationSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('machinePresence'), accountId: id, machineIds: z.optional(z.array(id)) }),
    z.strictObject({ kind: z.literal('replyHandoff'), input: AutomationReplyHandoffDispatchRequestV1Schema }),
    z.strictObject({
        kind: z.literal('renewManagedWebhook'),
        target: z.strictObject({ accountId: id, machineId: id, installationId: id }),
        operation: z.intersection(z.looseObject({ kind: z.literal('subscribeSep3415') }), ManagedPluginWebhookRequestV1Schema),
    }),
    z.strictObject({ kind: z.literal('voiceReady') }),
]);
type WorkerSocketOperation = z.infer<typeof operationSchema>;
const presenceReplySchema = z.union([
    z.strictObject({ state: z.literal('unavailable') }),
    z.strictObject({ state: z.enum(['known', 'partial']), machineIds: z.array(id) }),
]);
type WorkerSocketResults = {
    machinePresence: z.infer<typeof presenceReplySchema>;
    replyHandoff: AutomationReplyHandoffDispatchResultV1;
    renewManagedWebhook: ManagedPluginWebhookResultV1;
    voiceReady: boolean;
};
type WorkerSocketHandlers = {
    [Kind in keyof WorkerSocketResults]:
        (operation: Extract<WorkerSocketOperation, { kind: Kind }>) => WorkerSocketResults[Kind] | Promise<WorkerSocketResults[Kind]>;
};
type SocketReply =
    | { kind: 'reply'; value: unknown }
    | { kind: 'outcome_uncertain' }
    | { kind: 'unavailable' };

export interface AutomationWorkerRuntime {
    readMachinePresence: ReadMachineDaemonPresence;
    dispatchReplyHandoff: AutomationReplyHandoffDispatcher;
    forwardManagedPluginWebhook?: ForwardManagedPluginWebhookOperation;
}

export function automationWorkerRuntimeFromApi(api: Pick<Fastify,
    'machineDaemonPresence' | 'forwardAutomationReplyHandoffToMachine' | 'forwardManagedPluginWebhookToMachine'>) {
    return {
        readMachinePresence: ((input) => getMachineDaemonPresenceInventory({ ...input, io: api.machineDaemonPresence })) satisfies ReadMachineDaemonPresence,
        dispatchReplyHandoff: api.forwardAutomationReplyHandoffToMachine,
        forwardManagedPluginWebhook: api.forwardManagedPluginWebhookToMachine,
    };
}

/** The supervised processes share a private directory. Only its worker group can connect. */
export async function startWorkerSocket(path: string, handlers: Partial<WorkerSocketHandlers>): Promise<() => Promise<void>> {
    const app = fastify({ bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1, forceCloseConnections: 'idle' });
    app.post('/', async (incoming, reply) => {
        const parsed = operationSchema.safeParse(incoming.body);
        if (!parsed.success) return reply.code(400).send();
        const operation = parsed.data;
        switch (operation.kind) {
            case 'machinePresence':
                if (handlers.machinePresence) return reply.send(await handlers.machinePresence(operation));
                break;
            case 'replyHandoff':
                if (handlers.replyHandoff) return reply.send(await handlers.replyHandoff(operation));
                break;
            case 'renewManagedWebhook':
                if (handlers.renewManagedWebhook) return reply.send(await handlers.renewManagedWebhook(operation));
                break;
            case 'voiceReady':
                if (handlers.voiceReady) return reply.send(await handlers.voiceReady(operation));
                break;
        }
        return reply.code(404).send();
    });
    try {
        await app.listen({ path });
        await chmod(path, 0o660);
    } catch (error) {
        await app.close().catch(() => undefined);
        throw error;
    }
    return () => app.close();
}

function sendToSocket(socketPath: string, body: string, signal?: AbortSignal): Promise<SocketReply> {
    return new Promise(resolve => {
        let sent = false;
        const fail = () => resolve({ kind: sent ? 'outcome_uncertain' : 'unavailable' });
        const outgoing = request({ socketPath, path: '/', method: 'POST', agent: false, signal,
            headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
            const chunks: Buffer[] = [];
            let bytes = 0;
            response.on('data', (chunk: Buffer) => {
                bytes += chunk.length;
                if (bytes > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) {
                    response.destroy();
                    fail();
                    return;
                }
                chunks.push(chunk);
            });
            response.once('error', fail);
            response.once('close', fail);
            response.once('end', () => {
                if (response.statusCode !== 200 || !response.complete) return fail();
                try {
                    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    resolve({ kind: 'reply', value });
                } catch {
                    fail();
                }
            });
        });
        outgoing.once('error', fail);
        outgoing.once('close', fail);
        outgoing.once('socket', socket => {
            const send = () => {
                if (outgoing.destroyed || signal?.aborted) return;
                // After end(), even a transport failure can mean the peer applied the operation.
                sent = true;
                outgoing.end(body);
            };
            if (socket.connecting) socket.once('connect', send);
            else send();
        });
    });
}

export function createWorkerSocketClient(paths: readonly string[]) {
    return async (operation: WorkerSocketOperation, signal?: AbortSignal): Promise<SocketReply> => {
        const body = JSON.stringify(operation);
        for (const path of paths) {
            if (signal?.aborted) break;
            const result = await sendToSocket(path, body, signal);
            if (result.kind !== 'unavailable') return result;
        }
        return { kind: 'unavailable' };
    };
}

export function startAutomationWorkerSocket(
    path: string, api: Omit<AutomationWorkerRuntime, 'dispatchReplyHandoff'> & {
        dispatchReplyHandoff: (request: unknown) => Promise<AutomationReplyHandoffDispatchResultV1>;
    },
) {
    const forward = api.forwardManagedPluginWebhook;
    return startWorkerSocket(path, {
        machinePresence: async ({ accountId, machineIds }) => {
            const inventory = await api.readMachinePresence({ accountId, machineIds });
            return inventory.state === 'unavailable'
                ? inventory : { state: inventory.state, machineIds: [...inventory.machineIds] };
        },
        replyHandoff: ({ input }) => api.dispatchReplyHandoff(input),
        renewManagedWebhook: forward && (({ target, operation }) => forward({ target, operation })),
    });
}

export function connectAutomationWorkerRuntime(paths: readonly string[], signal?: AbortSignal): AutomationWorkerRuntime {
    const call = createWorkerSocketClient(paths);
    const unavailable = { kind: 'unavailable', code: 'target_unavailable' } as const;
    const forwardManagedPluginWebhook: ForwardManagedPluginWebhookOperation = async ({ target, operation }) => {
        if (operation.kind !== 'subscribeSep3415') return unavailable;
        const reply = await call({ kind: 'renewManagedWebhook', target, operation }, signal);
        const parsed = ManagedPluginWebhookResultV1Schema.safeParse(reply.kind === 'reply' ? reply.value : undefined);
        return parsed.success ? parsed.data : unavailable;
    };
    return {
        forwardManagedPluginWebhook: paths.length > 0 ? forwardManagedPluginWebhook : undefined,
        readMachinePresence: async ({ accountId, machineIds }) => {
            const reply = await call({ kind: 'machinePresence', accountId, machineIds: machineIds && [...machineIds] }, signal);
            const parsed = presenceReplySchema.safeParse(reply.kind === 'reply' ? reply.value : undefined);
            if (!parsed.success || parsed.data.state === 'unavailable') return { state: 'unavailable' };
            return { state: parsed.data.state, machineIds: new Set(parsed.data.machineIds),
                ...(machineIds === undefined ? {} : { queriedMachineIds: new Set(machineIds) }) };
        },
        dispatchReplyHandoff: async raw => {
            const input = AutomationReplyHandoffDispatchRequestV1Schema.safeParse(raw);
            if (!input.success) return { kind: 'unavailable', code: 'invalidRequest' };
            const reply = await call({ kind: 'replyHandoff', input: input.data }, signal);
            if (reply.kind === 'unavailable') return { kind: 'unavailable', code: 'targetUnavailable' };
            if (reply.kind === 'outcome_uncertain') return reply;
            const parsed = AutomationReplyHandoffDispatchResultV1Schema.safeParse(reply.value);
            return parsed.success ? parsed.data : { kind: 'unavailable', code: 'contractInvalid' };
        },
    };
}

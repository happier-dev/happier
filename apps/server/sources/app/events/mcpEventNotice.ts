import { AUTOMATION_RUN_TERMINAL_STATES_V3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { z } from 'zod';
import type { Server } from 'socket.io';

/** Server-side (cluster) notice of something a connected assistant can subscribe to; every node serves its own subscriptions. */
export const MCP_EVENT_NOTICE = 'happier:mcp-event:v1';

/** Every way a Run ends, except the occurrence that had nothing to do. */
export const RUN_FINISHED_OUTCOMES = AUTOMATION_RUN_TERMINAL_STATES_V3.filter(state => state !== 'skipped');

/** SEP-3415's typed error for a failed webhook verification. */
export const MCP_EVENT_CALLBACK_ENDPOINT_ERROR = -32027;

const id = z.string().min(1);
const McpEventNoticeSchema = z.discriminatedUnion('name', [
    z.object({ name: z.literal('session.needs_you'), accountId: id, sessionId: id, turnId: id, requestId: id, occurredAt: z.number(),
        /** Distinguishes questions or approvals that reuse a request ID in the same turn. */
        askedAt: z.number().optional(),
        /** Only for a question: the answer that names it can't reach a later one. */
        requestCreatedAt: z.number().optional() }).strict(),
    z.object({ name: z.literal('session.finished'), accountId: id, sessionId: id, turnId: id,
        outcome: z.enum(['completed', 'failed', 'stopped']), occurredAt: z.number() }).strict(),
    z.object({ name: z.literal('run.finished'), accountId: id, runId: id,
        outcome: z.enum(RUN_FINISHED_OUTCOMES), occurredAt: z.number() }).strict(),
    z.object({ name: z.literal('connections.removed'), tokenIds: z.array(id) }).strict(),
    z.object({ name: z.literal('session.deleted'), sessionId: id }).strict(),
    /** One node now holds this webhook subscription, or nobody does (null): the others let go of it. */
    z.object({ name: z.literal('subscription.held'), subscriptionId: id, holderId: id.nullable() }).strict(),
]);

export type McpEventNotice = z.infer<typeof McpEventNoticeSchema>;
export type McpEventOccurrence = Exclude<McpEventNotice, { name: 'subscription.held' | 'connections.removed' | 'session.deleted' }>;

/** Reuse the authenticated server-side adapter path; this event is never accepted from a client socket. */
export function registerMcpEventNoticeHandler(io: Pick<Server, 'on' | 'off'>, receive: (notice: McpEventNotice) => void): () => void {
    const handler = (raw: unknown) => {
        const parsed = McpEventNoticeSchema.safeParse(raw);
        if (parsed.success) receive(parsed.data);
    };
    io.on(MCP_EVENT_NOTICE, handler);
    return () => { io.off(MCP_EVENT_NOTICE, handler); };
}

import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';
import { AccountScopedWritePolicyChangedResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { TaskResourcesListQueryV1Schema, TaskResourceSelectionV1Schema, type TaskResourceSelectionV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { TaskResourceAddressV1Schema, TaskResourceV1Schema, TaskResourcesListResponseV1Schema,
    TaskPlanBatchRequestV1Schema, TaskPlanBatchSuccessV1Schema, TaskPlanBatchFailureV1Schema, TaskResourceMutateRequestV1Schema, TaskResourceDeleteRequestV1Schema, TaskResourceDeleteResponseV1Schema, TASK_RESOURCE_DELETE_SUFFIX_V1, TaskAccessGrantSetRequestV1Schema, TaskAccessGrantRemoveRequestV1Schema,
    TaskAccessGrantsListResponseV1Schema, TaskAccessGrantMutationResponseV1Schema,
    TaskAccessRecipientCensusRequestV1Schema, TaskAccessRecipientCensusResponseV1Schema,
    TaskRecipientKeyEnvelopeCommitInputV1Schema, TaskRecipientKeyEnvelopeCommitResponseV1Schema,
    TaskResourceErrorResponseV1Schema, TaskOwedRecipientCensusPageV1Schema,
    type TaskResourceAddressV1, type TaskResourceErrorV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { Fastify } from '@/app/api/types';
import { AccountScopedWritePolicyChangedError } from '@/app/encryption/accountScopedWritePolicy';
import { mutateTaskPlanBatch } from '@/app/todos/taskPlanBatch';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { createScopedHttpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { readTaskResource, listTaskResources, mutateTaskResource, deleteTaskResource, type TaskActorInput, type TaskResult } from '@/app/todos/taskResourceService';
import { listTaskGrants, setTaskGrant, removeTaskGrant, readTaskRecipientCensus,
    commitTaskRecipientKeyEnvelopes, listOwedTaskRecipientCensuses } from '@/app/todos/taskAccessService';

function failureStatus(error: TaskResourceErrorV1): 400 | 403 | 404 | 409 {
    if (error === 'task_not_found') return 404;
    if (error === 'task_access_forbidden' || error === 'team_authentication_required'
        || error === 'review_handover_recipient_access_required') return 403;
    if (error === 'task_version_conflict' || error === 'task_content_unavailable'
        || error === 'task_data_key_changed' || error === 'task_has_discussion' || error === 'task_share_required'
        || error === 'review_handover_task_owned') return 409;
    return 400;
}
function sendResult(reply: FastifyReply, result: TaskResult<unknown>) {
    return result.ok ? reply.send(result.value) : reply.code(failureStatus(result.error)).send({ error: result.error });
}
function taskRouteErrorHandler(error: FastifyError, _request: FastifyRequest, reply: FastifyReply) {
    return error.validation ? reply.code(400).send({ error: 'task_invalid_content' }) : reply.send(error);
}
const failures = { 400: TaskResourceErrorResponseV1Schema, 403: TaskResourceErrorResponseV1Schema,
    404: TaskResourceErrorResponseV1Schema, 409: TaskResourceErrorResponseV1Schema };
const taskPath = '/v1/tasks/:ownerAccountId/:taskId';

function createTaskEntityTagOnSend(namespace: string) {
    return createScopedHttpEntityTagOnSend({
        varyHeaders: ['Authorization'],
        resolveScopeKey: (request) => {
            const authRequest = request as {
                url?: string;
                userId?: string;
                authTokenKind?: string;
                authAuthority?: string;
                authMachineId?: string | null;
                apiTokenPrincipal?: { principalId?: string; credentialId?: string };
                sessionRuntimePrincipal?: { sessionId?: string; machineId?: string };
            };
            if (!authRequest.userId) return null;
            return JSON.stringify([
                namespace,
                authRequest.url ?? null,
                authRequest.userId,
                authRequest.authTokenKind ?? null,
                authRequest.authAuthority ?? null,
                authRequest.authMachineId ?? null,
                authRequest.apiTokenPrincipal?.principalId ?? null,
                authRequest.apiTokenPrincipal?.credentialId ?? null,
                authRequest.sessionRuntimePrincipal?.sessionId ?? null,
                authRequest.sessionRuntimePrincipal?.machineId ?? null,
            ]);
        },
    });
}

const taskListEntityTagOnSend = createTaskEntityTagOnSend('tasks-list:v1');
const taskOwedRecipientsEntityTagOnSend = createTaskEntityTagOnSend('tasks-recipients-owed:v1');
const taskDetailEntityTagOnSend = createTaskEntityTagOnSend('task-detail:v1');
const taskGrantsEntityTagOnSend = createTaskEntityTagOnSend('task-grants:v1');

function taskActor(request: FastifyRequest<{ Params: TaskResourceAddressV1 }>): TaskActorInput {
    return { ...request.params, actorAccountId: request.userId, authentication: readSessionAccessAuthenticationFromRequest(request) };
}

/** Account credentials locate tasks by owner; only the resource service decides grants, mode and key readiness. */
export function taskRoutes(app: Fastify): void {
    const options = { preHandler: app.authenticate, errorHandler: taskRouteErrorHandler };
    app.get('/v1/tasks', { ...options, onSend: taskListEntityTagOnSend,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'kv.list') },
        schema: { querystring: TaskResourcesListQueryV1Schema, response: { 200: TaskResourcesListResponseV1Schema, 304: z.undefined(), ...failures } },
    }, async (request, reply) => {
        let selection: TaskResourceSelectionV1 | undefined;
        if (request.query.selection !== undefined) {
            try {
                const parsed = TaskResourceSelectionV1Schema.safeParse(JSON.parse(request.query.selection));
                if (!parsed.success) return reply.code(400).send({ error: 'task_invalid_content' });
                selection = parsed.data;
            } catch { return reply.code(400).send({ error: 'task_invalid_content' }); }
        }
        return sendResult(reply, await listTaskResources(request.userId, selection, readSessionAccessAuthenticationFromRequest(request)));
    });
    // The owner repairs both their own key copies and those owed to other recipients.
    app.get('/v1/tasks/recipients/owed', { ...options, onSend: taskOwedRecipientsEntityTagOnSend,
        schema: { response: { 200: TaskOwedRecipientCensusPageV1Schema, 304: z.undefined(), ...failures } },
    }, async (request, reply) => reply.send(await listOwedTaskRecipientCensuses(request.userId)));
    app.get(taskPath, { ...options, onSend: taskDetailEntityTagOnSend,
        schema: { params: TaskResourceAddressV1Schema, response: { 200: TaskResourceV1Schema, 304: z.undefined(), ...failures } },
    }, async (request, reply) => sendResult(reply, await readTaskResource(taskActor(request))));
    app.post('/v1/tasks/batch', { ...options,
        schema: { body: TaskPlanBatchRequestV1Schema, response: {
            200: TaskPlanBatchSuccessV1Schema, 400: TaskPlanBatchFailureV1Schema, 403: TaskPlanBatchFailureV1Schema, 404: TaskPlanBatchFailureV1Schema,
            409: z.union([TaskPlanBatchFailureV1Schema, AccountScopedWritePolicyChangedResponseSchema]),
        } },
    }, async (request, reply) => {
        try {
            const result = await mutateTaskPlanBatch(request.userId, readSessionAccessAuthenticationFromRequest(request), request.body);
            return 'success' in result ? reply.send(result) : reply.code(failureStatus(result.error)).send(result);
        } catch (error) {
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            throw error;
        }
    });
    app.put(taskPath, { ...options,
        schema: { params: TaskResourceAddressV1Schema, body: TaskResourceMutateRequestV1Schema,
            response: { 200: TaskResourceV1Schema, ...failures } },
    }, async (request, reply) => sendResult(reply, await mutateTaskResource({ ...taskActor(request), request: request.body })));
    app.delete(`${taskPath}${TASK_RESOURCE_DELETE_SUFFIX_V1}`, { ...options,
        schema: { params: TaskResourceAddressV1Schema, body: TaskResourceDeleteRequestV1Schema,
            response: { 200: TaskResourceDeleteResponseV1Schema, ...failures } },
    }, async (request, reply) => sendResult(reply, await deleteTaskResource({ ...taskActor(request), request: request.body })));
    app.get(`${taskPath}/grants`, { ...options, onSend: taskGrantsEntityTagOnSend,
        schema: { params: TaskResourceAddressV1Schema, response: { 200: TaskAccessGrantsListResponseV1Schema, 304: z.undefined(), ...failures } },
    }, async (request, reply) => sendResult(reply, await listTaskGrants(taskActor(request))));
    app.put(`${taskPath}/grants`, { ...options,
        schema: { params: TaskResourceAddressV1Schema, body: TaskAccessGrantSetRequestV1Schema,
            response: { 200: TaskAccessGrantMutationResponseV1Schema, ...failures } },
    }, async (request, reply) => sendResult(reply, await setTaskGrant({ ...taskActor(request), request: request.body })));
    app.delete(`${taskPath}/grants`, { ...options,
        schema: { params: TaskResourceAddressV1Schema, body: TaskAccessGrantRemoveRequestV1Schema,
            response: { 200: TaskAccessGrantMutationResponseV1Schema, ...failures } },
    }, async (request, reply) => sendResult(reply, await removeTaskGrant({ ...taskActor(request), request: request.body })));
    app.post(`${taskPath}/recipients/census`, { ...options,
        schema: { params: TaskResourceAddressV1Schema, body: TaskAccessRecipientCensusRequestV1Schema,
            response: { 200: TaskAccessRecipientCensusResponseV1Schema, ...failures } },
    }, async (request, reply) => sendResult(reply, await readTaskRecipientCensus({ ...taskActor(request), ...request.body })));
    app.post(`${taskPath}/recipients/commit`, { ...options,
        schema: { params: TaskResourceAddressV1Schema, body: TaskRecipientKeyEnvelopeCommitInputV1Schema,
            response: { 200: TaskRecipientKeyEnvelopeCommitResponseV1Schema, ...failures } },
    }, async (request, reply) => sendResult(reply, await commitTaskRecipientKeyEnvelopes({ ...taskActor(request), request: request.body })));
}

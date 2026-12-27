import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { deleteAutomationDefinition, listAutomationDefinitions, reconcileAutomationDefinition, runAutomationNowReceipt } from './automations';
import { createWorkflowActionExecutor, normalizeWorkflowActionThrownError } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { createCliWorkflowTriggerActions } from '@/session/actions/workflowTriggers';
import { runWithServerHttpBaseUrl } from './client/serverHttpBaseUrl';
import { AutomationDefinitionListRequestSchema, AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';

describe('Automation HTTP transport', () => {
  it('reads an attached Action trigger page instead of the ordinary Account inventory', async () => {
    const server = Fastify();
    const selection = { actionId: 'projects.sources.read', phase: 'after' as const, limit: 20, cursor: 'previous-page' };
    const attachedPage = AutomationDefinitionListResponseSchema.parse({
      automations: [], attached: [], skippedNotSharedCount: 2, nextCursor: 'next-page',
    });
    const requests: string[] = [];
    server.addHook('onRequest', async request => { requests.push(`${request.method} ${request.url}`); });
    server.get('/v3/automations', async () => ({ automations: [], nextCursor: null }));
    server.post('/v3/automations/query', async request => {
      const query = AutomationDefinitionListRequestSchema.parse(request.body);
      expect(query).toEqual(selection);
      expect(request.headers.authorization).toBe('Bearer test-token');
      return attachedPage;
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      await expect(runWithServerHttpBaseUrl(address, () => listAutomationDefinitions({ token: 'test-token' })))
        .resolves.toEqual({ automations: [], nextCursor: null });
      await expect(runWithServerHttpBaseUrl(address, () => listAutomationDefinitions({ token: 'test-token', ...selection })))
        .resolves.toEqual(attachedPage);
      expect(requests).toEqual(['GET /v3/automations?limit=100', 'POST /v3/automations/query']);
    } finally { await server.close(); }
  });

  it('retains a confirmed transaction rollback instead of reporting an uncertain definition write', async () => {
    const server = Fastify();
    server.put('/v3/automations/:id', async (_request, reply) => reply.code(503).send({
      error: 'database_transaction_conflict_exhausted', statusCode: 503,
    }));
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      await expect(runWithServerHttpBaseUrl(address, () => reconcileAutomationDefinition({ token: 'test-token', automationId: 'team-schedule',
        input: { expectedTemplateVersion: 8, name: 'Team schedule', description: null, enabled: true,
          assignments: [], triggers: [], removedTriggers: [] } }))).rejects.toMatchObject({ code: 'database_transaction_conflict_exhausted' });
    } finally { await server.close(); }
  });
  it.each([
    ['a typed command', { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } }, undefined],
    ['an MCP client', { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } }, 'account_automation'],
    ['a plugin', { surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: 'acme.posts' } }, 'account_automation'],
    ['a caller nobody named', undefined, 'account_automation'],
  ] as const)('tells the Home whether %s or the person runs a trigger now', async (_name, caller, ceiling) => {
    const server = Fastify();
    const authorities: unknown[] = [];
    server.post('/v3/automations/:id/run-now', async (request, reply) => {
      authorities.push(request.headers[AUTHORITY_CEILING_HEADER_V1]);
      return reply.code(409).send({ error: 'automation_disabled' });
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const actions = createCliWorkflowTriggerActions({ credentials: { token: 'test-token', encryption: null }, serverHttpBaseUrl: address,
        resolveWorkflow: async () => { throw new Error('Run now needs no Workflow'); } });
      await expect(actions.runNow({ automationId: 'trigger-set' }, caller as Parameters<typeof actions.runNow>[1])).rejects.toBeDefined();
      expect(authorities).toEqual([ceiling]);
    } finally { await server.close(); }
  });
  it.each([
    ['action_forbidden', 403, 'verification_purpose'],
    ['credential_scope_denied', 403, 'credential_action_admission'],
    ['invalid_token', 401, 'principal'],
    ['present_user_required', 403],
  ] as const)('reports a signed Home %s refusal when running a trigger now', async (errorCode, status, authorizationRefusal) => {
    const server = Fastify();
    const token = 'execution-proof';
    server.get('/v3/automations/:id', async (_request, reply) => reply.code(404).send());
    server.post('/v3/automations/:id/run-now', async (request, reply) => {
      if (request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== token) {
        return reply.code(500).send();
      }
      return reply.code(status).send({ error: errorCode, ...(authorizationRefusal ? { authorizationRefusal } : {}) });
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const accountId = 'requester';
      const authorization = {
        v: 1, token, binding: {
          serverIdentityId: 'home', accountId, principalId: 'principal', credentialId: 'credential',
          grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine', actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
          automationId: 'trigger-set', requestId: 'request', custodianAccountId: 'installed-account',
          installationId: 'installation', requestEnvelopeDigest: 'd'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        },
        requesterHttpProjection: {
          accountId, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: address,
          isCurrent: async () => true,
          createRequestHeaders: async () => ({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: token }),
        },
      } satisfies ExternalActionExecutionAuthorizationV1;
      const actions = createCliWorkflowTriggerActions({ credentials: { token: 'daemon-token', encryption: null }, serverHttpBaseUrl: address,
        resolveWorkflow: async () => { throw new Error('Run now needs no Workflow'); } });
      const unexpectedPersistence = async (): Promise<never> => { throw new Error('Unexpected persistence operation'); };
      const definitions = createWorkflowDefinitionActions({
        artifactStore: { read: unexpectedPersistence, list: unexpectedPersistence, create: unexpectedPersistence,
          update: unexpectedPersistence, delete: unexpectedPersistence },
        encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unexpectedPersistence,
      });
      const settings = ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { [WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID]: ['cli'] },
      });
      const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        workflowAction: createWorkflowActionExecutor({
          definitions, triggers: actions, isWorkflowFeatureEnabled: () => true, runs: { execute: unexpectedPersistence },
        }),
      });
      const result = await executor.execute(WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, { automationId: 'trigger-set' }, {
        serverId: 'home', surface: 'cli', externalActionExecutionAuthorization: authorization,
      });

      expect(result).toMatchObject({ ok: false, errorCode, effectAttempted: false, failureCause: { httpStatus: status } });
      if (errorCode === 'action_forbidden' || errorCode === 'credential_scope_denied') {
        expect(result).toMatchObject({ error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.access_denied.text });
      }
    } finally { await server.close(); }
  });

  it('retains an unresolved receipt after a real HTTP handler admits an occurrence then fails its response', async () => {
    const server = Fastify();
    const admitted = new Set<string>();
    server.post('/v3/automations/:id/run-now', async request => {
      admitted.add(String(request.headers['idempotency-key']));
      throw new Error('receipt projection failed');
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const result = await runWithServerHttpBaseUrl(address, () => runAutomationNowReceipt({ token: 'test-token',
        automationId: 'trigger-set', idempotencyKey: 'same-occurrence' })).catch(normalizeWorkflowActionThrownError);
      expect(result).toMatchObject({ ok: false, errorCode: 'workflow_outcome_unresolved' });
      expect([...admitted]).toEqual(['same-occurrence']);
    } finally { await server.close(); }
  });
  it('deletes through a real JSON-parsing HTTP boundary without an empty JSON body', async () => {
    const server = Fastify();
    let deleted = false;
    server.delete('/v3/automations/:id', async () => { deleted = true; return { ok: true, removedRevision: 2 }; });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      await expect(runWithServerHttpBaseUrl(address, () => deleteAutomationDefinition({ token: 'test-token', automationId: 'empty-set' })))
        .resolves.toEqual({ ok: true, removedRevision: 2 });
      expect(deleted).toBe(true);
    } finally { await server.close(); }
  });
});

import Fastify from 'fastify';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { describe, expect, it, onTestFinished } from 'vitest';
import { deleteAutomationDefinition, listAutomationDefinitions, reconcileAutomationDefinition, runAutomationNowReceipt } from './automations';
import { createWorkflowActionExecutor, normalizeWorkflowActionThrownError } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { createCliWorkflowTriggerActions } from '@/session/actions/workflowTriggers';
import { findCompiledActionCliCommandAsync } from '@/cli/actions/compiledCommands';
import { runCompiledActionCliCommand, type ActionCliExecutionDeps } from '@/cli/actions/executeCommand';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureConsoleText, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { configuration, reloadConfiguration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import { setServerProfileEndpointsById } from '@/server/serverProfiles';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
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

  it.each(['invoke', 'workflow'] as const)('reports the selected Home when a %s trigger lookup loses its connection', async commandKind => {
    const activeHome = Fastify();
    const selectedHome = Fastify();
    onTestFinished(async () => { await Promise.all([activeHome.close(), selectedHome.close()]); });
    const requests: string[] = [];
    activeHome.addHook('onRequest', async request => { requests.push(`active ${request.method}`); });
    activeHome.post('/v3/automations/query', async () => ({ automations: [], nextCursor: null }));
    selectedHome.post('/v3/automations/query', async (request, reply) => {
      requests.push('selected POST');
      reply.hijack();
      request.raw.socket.destroy();
    });
    const activeUrl = await activeHome.listen({ host: '127.0.0.1', port: 0 });
    const selectedUrl = await selectedHome.listen({ host: '127.0.0.1', port: 0 });
    const profileId = 'selected-home';
    const homeIdentity = 'srv_selected';
    const credentials = { token: 'fixture-token', encryption: null };
    const deps = {
      readCredentialsFn: async () => null,
      readCredentialsForServerIdFn: async id => id === profileId ? credentials : null,
      getServerProfileFn: async id => {
        expect(id).toBe(profileId);
        return {
          id, name: id, serverUrl: selectedUrl, webappUrl: selectedUrl,
          createdAt: 1, updatedAt: 1, lastUsedAt: 1,
          homeConnectionDescriptorAuthority: 'exact', verifiedHomeIdentityId: homeIdentity,
          homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({
            v: 1, homeServerIdentityId: homeIdentity, revision: 1, canonicalServerUrl: selectedUrl,
            endpoints: [{ kind: 'https', url: selectedUrl }],
          }),
        };
      },
      createExecutorFn: ({ credentials: credentialsForAction, serverApiUrl }) => {
        if (serverApiUrl !== selectedUrl) throw new Error('The Action did not receive the selected Home');
        const unexpectedPersistence = async (): Promise<never> => { throw new Error('Unexpected persistence operation'); };
        const triggers = createCliWorkflowTriggerActions({ credentials: credentialsForAction,
          serverHttpBaseUrl: serverApiUrl, resolveWorkflow: unexpectedPersistence });
        const definitions = createWorkflowDefinitionActions({
          artifactStore: { read: unexpectedPersistence, list: unexpectedPersistence, create: unexpectedPersistence,
            update: unexpectedPersistence, delete: unexpectedPersistence },
          encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unexpectedPersistence,
        });
        const executor = createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          actionAutomations: createEmptyActionAutomationPort('account'),
          readActionsSettings: () => ActionsSettingsV1Schema.parse({
            v: 1, approvalWaivedSurfaces: { [WORKFLOW_TRIGGER_ADD_ACTION_ID]: ['cli'] },
          }),
          workflowAction: createWorkflowActionExecutor({
            definitions, triggers, isWorkflowFeatureEnabled: () => true, runs: { execute: unexpectedPersistence },
          }),
        });
        return { ...executor, resolveSessionTarget: unexpectedPersistence };
      },
    } satisfies Partial<ActionCliExecutionDeps>;
    const input = {
      workflow: 'd39e9177-9acf-4e20-b65c-7f7cf8c69c5a',
      project: { machineId: '23ce14cd-644e-4be6-b014-b20a6a5991df', directory: '/work' },
      trigger: { kind: 'schedule', enabled: false,
        schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: 'UTC' } },
    };
    const flags = ['--server-id', profileId, '--input-json', JSON.stringify(input), '--json'];
    const output = captureStdoutJsonOutput<unknown>();
    const previousExitCode = process.exitCode;
    try {
      await runWithServerHttpBaseUrl(activeUrl, async () => {
        if (commandKind === 'invoke') {
          await handleActionsCommand(['invoke', WORKFLOW_TRIGGER_ADD_ACTION_ID, ...flags], deps);
        } else {
          const command = await findCompiledActionCliCommandAsync(WORKFLOW_TRIGGER_ADD_ACTION_ID.split('.'));
          if (!command) throw new Error('Missing workflow trigger add command');
          await runCompiledActionCliCommand({ command, argv: [...command.path, ...flags], deps });
        }
      });
      expect(requests, output.chunks.join('')).toEqual(['selected POST']);
      expect(process.exitCode).toBe(1);
      expect(output.json()).toMatchObject({ ok: false, error: {
        code: 'server_unreachable', failureCause: { phase: 'automation.query' },
        message: expect.stringContaining(new URL(selectedUrl).host),
      } });
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  });

  it.each(['invoke', 'workflow'] as const)('reports missing certificate files for the Home used by %s', async commandKind => {
    await withConfiguredDaemonTestHome({
      prefix: 'action-home-certificate-',
      env: {
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      },
    }, async () => {
      const activeId = 'active-home';
      const selectedId = 'selected-home';
      const activeUrl = 'https://active.example.test';
      const selectedUrl = 'https://selected.example.test';
      const unsavedUrl = 'https://unsaved.example.test';
      await setServerProfileEndpointsById({ id: activeId, serverUrl: activeUrl, webappUrl: activeUrl, use: true });
      await setServerProfileEndpointsById({ id: selectedId, serverUrl: selectedUrl, webappUrl: selectedUrl, use: false });
      reloadConfiguration();
      expect(configuration.activeServerId).toBe(activeId);
      const credentials = { token: 'fixture-token', encryption: null };
      const deps = {
        readCredentialsFn: async () => credentials,
        readCredentialsForServerIdFn: async id => id === selectedId ? credentials : null,
        getServerProfileFn: async id => {
          const url = id === activeId ? activeUrl : id === selectedId ? selectedUrl : undefined;
          if (!url) throw Object.assign(new Error('No saved Home'), { code: 'invalid_arguments' });
          const homeIdentity = id === activeId ? 'srv_active' : 'srv_selected';
          return {
            id, name: id, serverUrl: url, webappUrl: url, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
            homeConnectionDescriptorAuthority: 'exact', verifiedHomeIdentityId: homeIdentity,
            homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({
              v: 1, homeServerIdentityId: homeIdentity, revision: 1, canonicalServerUrl: url,
              endpoints: [{ kind: 'https', url }],
            }),
          };
        },
        createExecutorFn: () => ({
          execute: async () => new HomeClientCertificateUnavailableError('missing'),
          resolveSessionTarget: async () => { throw new Error('Unexpected Session target'); },
        }),
      } satisfies Partial<ActionCliExecutionDeps>;
      const input = {
        workflow: 'd39e9177-9acf-4e20-b65c-7f7cf8c69c5a',
        project: { machineId: '23ce14cd-644e-4be6-b014-b20a6a5991df', directory: '/work' },
        trigger: { kind: 'schedule', enabled: false,
          schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: 'UTC' } },
      };
      const command = await findCompiledActionCliCommandAsync(WORKFLOW_TRIGGER_ADD_ACTION_ID.split('.'));
      if (!command) throw new Error('Missing workflow trigger add command');
      const run = (flags: string[]) => commandKind === 'invoke'
        ? handleActionsCommand(['invoke', WORKFLOW_TRIGGER_ADD_ACTION_ID, ...flags], deps)
        : runCompiledActionCliCommand({ command, argv: [...command.path, ...flags], deps });
      const assertOutput = async (targetFlags: string[], profileId?: string) => {
        const flags = [...targetFlags, '--input-json', JSON.stringify(input)];
        const stdout = captureStdoutJsonOutput<{ error: { message: string } }>();
        const previousExitCode = process.exitCode;
        try {
          await run([...flags, '--json']);
          const output = stdout.json();
          expect(output).toMatchObject({ ok: false, error: {
            code: 'client_certificate_unavailable',
            failureCause: { errorCode: 'client_certificate_unavailable', nativeErrorReason: 'missing' },
          } });
          expect(process.exitCode).toBe(1);
          stdout.restore();
          const terminal = captureConsoleText();
          try {
            await run(flags);
            expect(process.exitCode).toBe(1);
            const messages = [output.error.message, terminal.text()];
            for (const message of messages) {
              if (profileId) expect(message).toContain(`server set --server-id ${profileId} --client-certificate`);
              else expect(message).not.toContain('server set');
            }
          } finally {
            terminal.restore();
          }
        } finally {
          stdout.restore();
          process.exitCode = previousExitCode;
        }
      };
      await assertOutput(['--server-id', selectedId], selectedId);
      await assertOutput([], activeId);
      await applyEphemeralServerSelectionFromPrefixArgs(['--server-url', unsavedUrl]);
      await assertOutput([]);
    });
  });

  it('retains an unknown outcome when the Home receives a trigger-set write and drops the reply', async () => {
    const server = Fastify();
    let received = false;
    server.put('/v3/automations/:id', async (request, reply) => {
      received = true;
      reply.hijack();
      request.raw.socket.destroy();
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const result = await runWithServerHttpBaseUrl(address, () => reconcileAutomationDefinition({
        token: 'test-token', automationId: 'schedule',
        input: { expectedTemplateVersion: 8, name: 'Schedule', description: null, enabled: true,
          assignments: [], triggers: [], removedTriggers: [] },
      })).catch(error => normalizeWorkflowActionThrownError(error));
      expect(received).toBe(true);
      expect(result).toMatchObject({ ok: false, errorCode: 'workflow_outcome_unresolved' });
      expect(result).not.toMatchObject({ effectAttempted: false });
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
    ['present_user_required', 403, undefined],
    ['currentness_conflict', 409, undefined],
  ] as const)('reports a signed Home %s refusal when running a trigger now', async (errorCode, status, authorizationRefusal) => {
    const server = Fastify();
    const token = 'execution-proof';
    const socialTarget = errorCode === 'currentness_conflict'
      ? { scheduledSocialPostId: 'scheduled-post', scheduledSocialDraftRevision: 7 } : {};
    server.get('/v3/automations/:id', async (_request, reply) => reply.code(404).send());
    server.post('/v3/automations/:id/run-now', async (request, reply) => {
      if (request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== token) {
        return reply.code(500).send();
      }
      if (errorCode === 'currentness_conflict') expect(request.body).toEqual(socialTarget);
      return reply.code(status).send({ error: errorCode, ...(authorizationRefusal ? { authorizationRefusal } : {}) });
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const accountId = 'requester';
      const authorization = {
        v: 1, token, binding: {
          serverIdentityId: 'home', accountId, principalId: 'principal', credentialId: 'credential',
          grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine', actionId: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
          automationId: 'trigger-set', ...socialTarget, requestId: 'request', custodianAccountId: 'installed-account',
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
      const result = await executor.execute(WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, { automationId: 'trigger-set', ...socialTarget }, {
        serverId: 'home', surface: 'cli', externalActionExecutionAuthorization: authorization,
      });

      expect(result).toMatchObject({ ok: false, errorCode, failureCause: { httpStatus: status } });
      if (status !== 409) expect(result).toMatchObject({ effectAttempted: false });
      if (errorCode === 'action_forbidden' || errorCode === 'credential_scope_denied') {
        expect(result).toMatchObject({ error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.access_denied.text });
      }
      if (errorCode === 'currentness_conflict') {
        expect(result).toMatchObject({
          error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.currentness_conflict.text,
          failureCause: { phase: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, errorCode, httpStatus: 409 },
        });
      }
    } finally { await server.close(); }
  });

  it('sends Check now unchanged and leaves Home refusals raw', async () => {
    const server = Fastify();
    const bodies: unknown[] = [];
    const replies = [
      { status: 400, error: 'invalid-params' },
      { status: 409, error: 'machine_offline' },
      { status: 409, error: 'automation_disabled' },
    ];
    server.post('/v3/automations/:id/run-now', async (request, response) => {
      bodies.push(request.body);
      const reply = replies.shift();
      if (!reply) throw new Error('Unexpected Automation Run now request');
      return response.code(reply.status).send({ error: reply.error });
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    try {
      const press = { checkTriggerId: AutomationTriggerIdSchema.parse('schedule') };
      await expect(runWithServerHttpBaseUrl(address, () =>
        runAutomationNowReceipt({ token: 'test-token', automationId: 'saved-check', ...press })))
        .rejects.toMatchObject({ response: { status: 400 }, code: 'workflow_http_error', details: { status: 400 } });
      const machineOffline = await runWithServerHttpBaseUrl(address, () =>
        runAutomationNowReceipt({ token: 'test-token', automationId: 'saved-check', ...press })).catch(error => error);
      expect(machineOffline).toMatchObject({ response: { status: 409 }, code: 'workflow_http_error',
        details: { status: 409, code: 'machine_offline' } });
      expect(normalizeWorkflowActionThrownError(machineOffline, undefined, false, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID))
        .toMatchObject({ ok: false, errorCode: 'machine_offline',
          failureCause: { phase: WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, httpStatus: 409 } });
      await expect(runWithServerHttpBaseUrl(address, () =>
        runAutomationNowReceipt({ token: 'test-token', automationId: 'saved-check' })))
        .rejects.toMatchObject({ response: { status: 409 }, code: 'automation_disabled' });
      expect(bodies).toEqual([press, press, undefined]);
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

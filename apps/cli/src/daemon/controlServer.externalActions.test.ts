import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { API_TOKEN_FULL_GRANT_V1, createActionExecutor, type ActionExecuteResult } from '@happier-dev/protocol';

import type { DaemonPatVerifier } from './auth/daemonPatVerifier';
import type {
  ExternalActionExecutor,
  ResolveExternalActionTarget,
} from './externalActions/executeExternalAction';
import { createDaemonControlApp } from './controlServer';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createDaemonExternalActionTargetResolver } from './externalActions/daemonExternalActionTargetResolver';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import type { ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createDaemonPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

type ExternalActionApi = Readonly<{
  currentServerId: string;
  currentAccountId?: string;
  verifyPat: DaemonPatVerifier;
  executor: ExternalActionExecutor;
  resolveTarget: ResolveExternalActionTarget;
  executeOriginalAccountAction?: (request: unknown) => Promise<ActionExecuteResult>;
  resolveInstallationId?: () => string;
  resolvePluginExecutionOriginContext?: () => Promise<Readonly<{ serverIdentityId: string; machineId: string }>>;
}>;

function createApp(
  externalActionApi: ExternalActionApi,
  options: Readonly<{ enablePluginActionRoute?: boolean }> = {},
) {
  return createDaemonControlApp({
    getChildren: () => [],
    machineId: 'machine-local',
    stopSession: async () => ({ status: 'not_found' as const }),
    spawnSession: async () => ({ type: 'success' as const, sessionId: 'session-1' }),
    requestShutdown: () => {},
    onHappySessionWebhook: () => {},
    controlToken: 'private-control-token',
    externalActionApi: {
      receivingCustody: testAccountActionCustody,
      ...externalActionApi,
    },
    ...(options.enablePluginActionRoute
      ? {
          pluginChangeService: {
            requestPluginChange: vi.fn(),
            decidePluginChange: vi.fn(),
            statusPluginChange: async () => ({ kind: 'expired' as const }),
            listPendingPluginChanges: async () => ({ changes: [] }),
            shutdown: async () => undefined,
          },
        }
      : {}),
  } as Parameters<typeof createDaemonControlApp>[0] & Readonly<{
    externalActionApi: ExternalActionApi;
  }>);
}

describe('createDaemonControlApp external Action ingress', () => {
  it('admits authenticated terminal transition through the real coordinator', async () => {
    const accountId = 'terminal-transition-account';
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const actionId = 'session.agent.transition';
    resetServerFeaturesClientForTests();
    // Home HTTP is the boundary. Root authentication, invocation admission,
    // Action policy and the transition coordinator remain real.
    let featureRequestObserved = false;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      featureRequestObserved = true;
      return Response.json({ features: { sessions: { enabled: true, agentSwitching: { enabled: false } } }, capabilities: {} });
    });
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v2/sessions/c123456789012345678901234') return { status: 200, data: { session: {
        id: 'c123456789012345678901234', seq: 1, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-local', flavor: 'codex' }),
        metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
      } } };
      throw new Error(`Unexpected HTTP GET ${path}`);
    });
    const app = createApp({
      currentServerId: 'server-local', currentAccountId: accountId,
      verifyPat: vi.fn(), resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: createCliActionExecutor({
        token: credentials.token, credentials, serverId: 'server-local',
        serverHttpBaseUrl: 'https://terminal-transition.test', sessionId: '', mode: 'plain', ctx: null,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {},
          approvalWaivedSurfaces: { [actionId]: ['cli'] } }) },
      }),
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: { actionId, target: { kind: 'machine', machineId: 'machine-local' }, input: {
          sessionId: 'c123456789012345678901234', expectedCurrentAgentId: 'codex',
          selection: { v: 1, agentId: 'claude' }, input: { localId: 'terminal-first-input', text: 'Continue', meta: {} },
        } },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json(), JSON.stringify({ errorCode: response.json().errorCode })).toMatchObject({ ok: true, result: {
        type: 'rejected', code: 'unsupported_operation', sourceEffect: 'none',
      } });
      expect(featureRequestObserved).toBe(true);
    } finally { await app.close(); get.mockRestore(); fetch.mockRestore(); resetServerFeaturesClientForTests(); }
  });
  it('sends a narrowed terminal creation to Home without granting human authority', async () => {
    // Home admits the person's Session start and hands it to a computer; only that dispatch is substituted.
    const executeOriginalAccountAction = vi.fn(async () => ({ ok: true as const,
      result: { type: 'error', code: 'spawn_failed', retryable: true } }));
    const execute = vi.fn(async () => { throw new Error('A Session start needs Home first'); });
    const app = createApp({ currentServerId: 'server-local', currentAccountId: 'account-local', verifyPat: vi.fn(),
      executor: { execute }, resolveTarget: vi.fn(), executeOriginalAccountAction });
    const input = { creationKey: 'narrowed-terminal-create',
      executionTarget: { serverId: 'server-local', machineId: 'machine-local' }, directory: { kind: 'managed' },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
    try {
      const response = await app.inject({ method: 'POST', url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token', 'x-happier-authority-ceiling': 'account_automation' },
        payload: { actionId: 'session.spawn_new', input } });
      expect(response.json()).toMatchObject({ ok: true, result: { type: 'error', code: 'spawn_failed', retryable: true } });
      expect(executeOriginalAccountAction).toHaveBeenCalledWith(expect.objectContaining({
        actionId: 'session.spawn_new', input, surface: 'cli', authority: 'account_automation' }));
      expect(execute).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it('admits root approval decisions from the terminal as the person and keeps the agent attribution ceiling', async () => {
    const app = createApp({
      currentServerId: 'server-local', verifyPat: vi.fn(), resolveTarget: async () => ({ kind: 'machine', machineId: 'machine-local' }),
      executor: createActionExecutor(createCliActionDeps({
        token: 'test-token', sessionId: '', mode: 'plain', ctx: null,
      })),
    });
    try {
      const invoke = () => app.inject({ method: 'POST', url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: { actionId: 'approval.request.decide', input: { artifactId: 'missing', decision: 'approve' } },
      });
      expect((await invoke()).json()).not.toHaveProperty('errorCode', 'present_user_required');
      const narrowed = await app.inject({ method: 'POST', url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token', 'x-happier-authority-ceiling': 'account_automation' },
        payload: { actionId: 'approval.request.decide', input: { artifactId: 'missing', decision: 'approve' } },
      });
      expect(narrowed.json()).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    } finally { await app.close(); }
  });
  it('serves both notification option addresses for external MCP through the daemon', async () => {
    const accountId = 'notification-catalog-account';
    const channel = { value: 'happier.channel.email/alerts', label: 'Email' };
    const executor = createActionExecutor({
      notificationChannelsList: async context => ({
        items: context.runtimeAccountId === accountId ? [channel] : [],
      }),
    });
    const app = createApp({
      currentServerId: 'server-local',
      currentAccountId: accountId,
      verifyPat: vi.fn(),
      executor,
      resolveTarget: vi.fn(),
    }, { enablePluginActionRoute: true });

    try {
      const requester = createDaemonPluginActionExecutor({
        base: createActionExecutor({ notificationChannelsList: async () => ({ items: [] }) }),
        requestPluginActionExecution: async request => {
          const response = await app.inject({
            method: 'POST', url: '/plugins/actions/execute',
            headers: { 'x-happier-daemon-token': 'private-control-token' }, payload: request,
          });
          expect(response.statusCode).toBe(200);
          return response.json();
        },
      });
      for (const surface of ['mcp', 'cli'] as const) {
        for (const input of [{ optionsSourceId: 'notifications.channels.available' },
          { actionId: 'notifications.notify_me', fieldPath: 'channels' }]) {
          await expect(requester.execute('action.options.resolve', input, { surface, defaultSessionId: 'cli-global' }))
            .resolves.toMatchObject({ ok: true, result: { options: [channel] } });
        }
      }
    } finally { await app.close(); }
  });

  it('preserves the admitted request ID when a Session tool reaches the daemon-owned contributed Action', async () => {
    const actionRequestId = 'native-session-contributed-action';
    const execute: ExternalActionExecutor['execute'] = async (_actionId, _input, context) => ({
      ok: true, result: { actionRequestId: context?.actionRequestId ?? null },
    });
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: { execute },
      resolveTarget: vi.fn(),
    }, { enablePluginActionRoute: true });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/plugins/actions/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: { actionId: 'action.invoke', input: { action: { pluginId: 'acme.client', localId: 'apply' } },
          surface: 'agent', actionRequestId },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ matched: true, result: { ok: true, result: { actionRequestId } } });
    } finally { await app.close(); }
  });

  it('names the owner of this computer only for a command they typed outside a Session', async () => {
    const custody: unknown[] = [];
    const execute: ExternalActionExecutor['execute'] = async (_actionId, _input, context) => {
      custody.push(context && 'authenticatedLocalRootCustody' in context ? context.authenticatedLocalRootCustody : undefined);
      return { ok: true, result: {} };
    };
    const app = createApp({
      currentServerId: 'server-local', currentAccountId: 'account-owner',
      verifyPat: vi.fn(), executor: { execute }, resolveTarget: vi.fn(),
      resolveInstallationId: () => 'installation-local',
      resolvePluginExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'machine-local' }),
    }, { enablePluginActionRoute: true });
    try {
      for (const origin of [
        { surface: 'cli' }, { surface: 'cli', defaultSessionId: 'cli-global' },
        { surface: 'cli', defaultSessionId: 'session-1' }, { surface: 'mcp' }, { surface: 'agent' },
      ]) await app.inject({
        method: 'POST', url: '/plugins/actions/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: { actionId: 'action.invoke', input: { action: { pluginId: 'acme.client', localId: 'apply' } }, ...origin },
      });
      expect(custody).toEqual([
        { serverIdentityId: 'srv_home', accountId: 'account-owner', machineId: 'machine-local', installationId: 'installation-local' },
        { serverIdentityId: 'srv_home', accountId: 'account-owner', machineId: 'machine-local', installationId: 'installation-local' },
        undefined, undefined, undefined,
      ]);
    } finally { await app.close(); }
  });

  it('preserves contributed catalogue entries with omitted optional metadata in local discovery', async () => {
    const id = 'example.catalog/actions/read';
    const definition: ActionDefinitionV1 = {
      ...actionSpecToActionDefinitionV1(getActionSpec('action.spec.get')),
      id,
      inputHints: { fields: [{ path: 'id', title: 'Action ID', widget: 'text', unsetLabel: undefined }] },
    };
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: createActionExecutor({ listContributedActionDefinitions: () => [definition] }),
      resolveTarget: vi.fn(),
    }, { enablePluginActionRoute: true });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/plugins/actions/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'action.spec.search',
          input: { query: id },
          surface: 'cli',
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        matched: true,
        result: {
          ok: true,
          result: {
            actionSpecs: expect.arrayContaining([
              expect.objectContaining({ id, inputHints: { fields: [{ path: 'id', title: 'Action ID', widget: 'text' }] } }),
            ]),
          },
        },
      });
    } finally {
      await app.close();
    }
  });

  it('fails closed when a daemon-owned meta Action produces a non-JSON result', async () => {
    const execute = vi.fn<ExternalActionExecutor['execute']>(
      async () => ({ ok: true as const, result: 1n }),
    );
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: { execute },
      resolveTarget: vi.fn(),
    }, { enablePluginActionRoute: true });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/plugins/actions/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'action.spec.search',
          input: { query: 'review' },
          surface: 'cli',
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        matched: true,
        result: {
          ok: false,
          errorCode: 'invalid_action_output',
          error: 'The Action returned a non-JSON result',
        },
      });
    } finally {
      await app.close();
    }
  });

  it('mounts the PAT-only external Action route outside the private control-token guard', async () => {
    const pat = `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`;
    const verifyPat = vi.fn<DaemonPatVerifier>(async () => ({
      ok: true as const,
      accountId: 'account-1',
      principalId: 'principal-1',
      credentialId: 'credential-1',
      grant: API_TOKEN_FULL_GRANT_V1,
      expiresAt: null,
      parentTokenId: null,
      authority: 'account_automation' as const,
    }));
    const pending = {
      type: 'pending' as const,
      retryWithSameCreationKey: true,
      outcome: 'accepted' as const,
    };
    const execute = vi.fn(async () => ({ ok: true as const, result: pending }));
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(async ({ target, currentMachineId }) => (
      target ?? { kind: 'machine' as const, machineId: currentMachineId }
    ));
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat,
      executor: { execute },
      resolveTarget,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/actions/session.spawn_new',
        headers: { authorization: `Bearer ${pat}` },
        payload: { v: 1, input: { directory: '/workspace' } },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        v: 1,
        actionId: 'session.spawn_new',
        execution: { ok: true, result: pending },
      });
      expect(verifyPat).toHaveBeenCalledWith(pat, expect.any(AbortSignal));
      expect(execute).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledWith(
        'session.spawn_new',
        { directory: '/workspace' },
        expect.objectContaining({ serverId: 'server-local' }),
      );
    } finally {
      await app.close();
    }
  });

  it('passes the admitted CLI Session to a managed Browser HAR Action', async () => {
    const execute = vi.fn<ExternalActionExecutor['execute']>(async () => ({ ok: true, result: { ok: true } }));
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(async ({ target, onAdmittedSessionMachine }) => {
      if (target?.kind !== 'session' || target.sessionId !== 'session-local') return null;
      onAdmittedSessionMachine?.('machine-local');
      return target;
    });
    const app = createApp({ currentServerId: 'server-local', currentAccountId: 'owner',
      verifyPat: vi.fn(), executor: { execute }, resolveTarget });
    try {
      const target = { kind: 'session' as const, sessionId: 'session-local' };
      const input = { browserSessionId: 'session-local', origins: ['https://example.test'] };
      const response = await app.inject({ method: 'POST', url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: { actionId: 'browser.har.record.start', input, target } });
      expect(response.json()).toMatchObject({ ok: true, result: { ok: true } });
      expect(execute).toHaveBeenCalledWith('browser.har.record.start', input,
        expect.objectContaining({ defaultSessionId: 'session-local', externalActionTarget: target }));
    } finally { await app.close(); }
  });

  it('rejects caller-controlled signed-root context fields before execution', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { opened: true } }));
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(async ({ target }) => target ?? null);
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: { execute },
      resolveTarget,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'session.open',
          input: { sessionId: 'session-from-input' },
          target: { kind: 'machine', machineId: 'machine-local' },
          defaultSessionId: 'session-from-context',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        ok: false,
        errorCode: 'invalid_action_request',
        error: 'invalid_action_request',
      });
      expect(resolveTarget).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();

      // A request id with outer whitespace is rejected through the same
      // Protocol request-id schema the external envelope owns — never trimmed
      // into a different correlation identity.
      const paddedRequestIdResponse = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'machines.list',
          input: {},
          actionRequestId: ' padded ',
        },
      });

      expect(paddedRequestIdResponse.statusCode).toBe(400);
      expect(paddedRequestIdResponse.json()).toEqual({
        ok: false,
        errorCode: 'invalid_action_request',
        error: 'invalid_action_request',
      });
      expect(execute).not.toHaveBeenCalled();

      // Protocol-valid Unicode request ids pass through unchanged.
      const unicodeRequestIdResponse = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'machines.list',
          input: {},
          target: { kind: 'machine', machineId: 'machine-local' },
          actionRequestId: 'corrélation-☃',
        },
      });

      expect(unicodeRequestIdResponse.statusCode).toBe(200);
      expect(execute).toHaveBeenCalledWith(
        'machines.list',
        {},
        expect.objectContaining({ actionRequestId: 'corrélation-☃' }),
      );

      const splitProjectTargetResponse = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'workflow.run.start',
          input: {},
          target: { kind: 'machine', machineId: 'machine-local' },
          projectTarget: { machineId: 'machine-local', directory: '/repo' },
        },
      });
      expect(splitProjectTargetResponse.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('host-stamps API present-user authority and canonical target placement', async () => {
    const execute = vi.fn<ExternalActionExecutor['execute']>(
      async () => ({ ok: true as const, result: { machines: [] } }),
    );
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(async ({ target }) => target ?? null);
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: { execute },
      resolveTarget,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'machines.list',
          input: { limit: 10 },
          target: { kind: 'machine', machineId: 'machine-local' },
          actionRequestId: 'request-1',
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true, result: { machines: [] } });
      expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({
        target: { kind: 'machine', machineId: 'machine-local' },
        currentMachineId: 'machine-local',
      }));
      expect(execute).toHaveBeenCalledWith(
        'machines.list',
        { limit: 10 },
        expect.objectContaining({
          surface: 'cli',
          authority: 'present_user',
          actionCaller: { kind: 'host' },
          actionRequestId: 'request-1',
          externalActionTarget: { kind: 'machine', machineId: 'machine-local' },
          serverId: 'server-local',
        }),
      );
      expect(execute.mock.calls[0]?.[2]).not.toHaveProperty('externalActionCredential');
    } finally {
      await app.close();
    }
  });

  it('rejects an explicit signed-root machine that is not owned by this daemon', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { machines: [] } }));
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(
      async ({ target, currentMachineId }) => (
        target?.kind === 'machine' && target.machineId === currentMachineId ? target : null
      ),
    );
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: { execute },
      resolveTarget,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'machines.list',
          input: { limit: 10 },
          target: { kind: 'machine', machineId: 'machine-elsewhere' },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        ok: false,
        errorCode: 'target_not_local',
        error: 'target_not_local',
        effectAttempted: false,
        details: { phase: 'target_machine_locality' },
      });
      expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({
        target: { kind: 'machine', machineId: 'machine-elsewhere' },
        currentMachineId: 'machine-local',
      }));
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('reuses canonical machine selector reconciliation for signed present-user execution', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { refreshed: true } }));
    const resolveTarget = vi.fn<ResolveExternalActionTarget>(async ({ target, currentMachineId }) => (
      target ?? { kind: 'machine' as const, machineId: currentMachineId }
    ));
    const app = createApp({
      currentServerId: 'server-local',
      verifyPat: vi.fn(),
      executor: { execute },
      resolveTarget,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/actions/root/execute',
        headers: { 'x-happier-daemon-token': 'private-control-token' },
        payload: {
          actionId: 'memory.ensure_up_to_date',
          input: { machineId: 'machine-elsewhere' },
          target: { kind: 'machine', machineId: 'machine-local' },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        ok: false,
        errorCode: 'target_not_local',
        error: 'target_not_local',
        effectAttempted: false,
        details: { phase: 'target_machine_locality' },
      });
      expect(resolveTarget).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

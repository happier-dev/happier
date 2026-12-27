import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { PLANS_RESET_REDEEM_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import fastify from 'fastify';
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI } from '@/mcp/resources/registerHappierMcpResources';
import { createExternalMcpServer as createExternalMcpServerStatic } from '@/mcp/createExternalMcpServer';

import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

const publishActionSettings = (actions: Record<string, unknown>) => publishAccountActionSettings('token', { v: 1, actions });
const env = process.env;

describe('createExternalMcpServer', () => {
  beforeEach(() => {
    process.env = { ...env };
    delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    resetActiveAccountSettingsSnapshotForTests();
  });
  afterEach(() => resetActiveAccountSettingsSnapshotForTests());

  it('returns toolNames aligned with per-surface action settings', async () => {
    publishActionSettings({
      'execution.run.list': { enabled: true, disabledSurfaces: ['mcp'], disabledPlacements: [] },
    });

    const { toolNames } = createExternalMcpServerStatic({
      credentials: {
        token: 'token',
        encryption: {
          type: 'legacy',
          secret: new Uint8Array([1, 2, 3, 4]),
        },
      },
    });

    expect(toolNames).not.toContain('execution_run_list');
  });

  it('advertises server-backed Session Actions only from enabled exact-Home feature snapshots', () => {
    publishActionSettings({ 'discussion.list': { toolExposureModes: { mcp: 'direct' } }, 'session.board.get': { toolExposureModes: { mcp: 'direct' } } });
    const credentials = {
      token: 'token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array([1, 2, 3, 4]) },
    };
    const snapshot = (enabled: boolean) => ({
      status: 'ready' as const,
      provenance: 'authenticated' as const,
      features: FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, board: { enabled }, conversations: { enabled } }, sharing: { enabled: true, session: { enabled: true } } },
        capabilities: {},
      }),
    });

    // Board item reads also serve transcript visuals; only layout mutations
    // depend on Board availability.
    expect(createExternalMcpServerStatic({ credentials }).toolNames).toContain('session_board_get');
    expect(createExternalMcpServerStatic({ credentials, serverFeaturesSnapshot: snapshot(false) }).toolNames).toContain('session_board_get');
    expect(createExternalMcpServerStatic({ credentials, serverFeaturesSnapshot: snapshot(true) }).toolNames).toContain('session_board_get');
    expect(createExternalMcpServerStatic({ credentials }).toolNames).not.toContain('discussion_list');
    expect(createExternalMcpServerStatic({ credentials, serverFeaturesSnapshot: snapshot(false) }).toolNames).not.toContain('discussion_list');
    expect(createExternalMcpServerStatic({ credentials, serverFeaturesSnapshot: snapshot(true) }).toolNames).toContain('discussion_list');
  });

  it('registers action-spec resources for the mcp surface', async () => {
    const { mcp, toolNames } = createExternalMcpServerStatic({
      credentials: { token: 'token', encryption: null },
    });
    const client = new Client({ name: 'external-resource-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      expect(toolNames).toContain('watch');
      const resource = await client.readResource({ uri: HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI });
      const content = resource.contents[0];
      if (!content || !('text' in content) || typeof content.text !== 'string') throw new Error('Missing Action catalog resource');
      const catalog: { actionSpecs: Array<{ id: string }> } = JSON.parse(content.text);
      expect(catalog.actionSpecs.map(spec => spec.id)).toContain('session.target.primary.set');
    } finally {
      await client.close();
      await mcp.close();
    }
  });

  it.each([
    [404, 'reset_token_not_found'],
    [409, 'reset_meter_team_paid'],
  ])('redeems a personal plan reset through the requesting Account Home and preserves its %s refusal', async (status, error) => {
    const app = fastify();
    const origin = 'http://plan-reset-home.test';
    const restore = installAxiosFastifyAdapter({ app, origin });
    const token = 'token';
    const input = { grantId: 'personal-reset' };
    const reset = { amount: 1, meter: 'sandbox', period: '2026-12', expiresAt: '2027-01-01T00:00:00Z' };
    let redeemed = false;
    app.post('/v1/account/plan/resets/redeem', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.body).toEqual(input);
      if (redeemed) return reply.code(status).send({ error });
      redeemed = true;
      return reset;
    });
    const rawSettings = { actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { [PLANS_RESET_REDEEM_ACTION_ID]: ['mcp'] } } };
    setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKeyForToken(token), source: 'network',
      settingsVersion: 1, settings: accountSettingsParse(rawSettings), rawSettings,
      settingsSecretsReadKeys: [], approvalProfileCatalog: [], loadedAtMs: 1 });
    const { mcp } = runWithServerHttpBaseUrl(origin, () => createExternalMcpServerStatic({
      credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
      daemonControlTarget: null,
      serverFeaturesSnapshot: { status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { plans: { enabled: true } }, capabilities: {} }) },
    }));
    const client = new Client({ name: 'plan-reset-mcp-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const call = async () => {
        const result = await client.callTool({ name: 'action_execute', arguments: { actionId: PLANS_RESET_REDEEM_ACTION_ID, input } });
        if (!Array.isArray(result.content) || result.content[0]?.type !== 'text') throw new Error('Missing MCP text payload');
        return { isError: result.isError ?? false, payload: JSON.parse(result.content[0].text) as unknown };
      };
      expect(await call()).toEqual({ isError: false, payload: reset });
      expect(await call()).toMatchObject({ isError: true, payload: { errorCode: error } });
    } finally {
      await client.close();
      await mcp.close();
      restore();
      await app.close();
    }
  });

  it('uses the canonical plain Session crypto context for token-only credentials', async () => {
    vi.resetModules();

    let capturedHarnessParams: Record<string, unknown> | null = null;
    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (params: Record<string, unknown>) => {
        capturedHarnessParams = params;
        return {
          executor: {
            execute: async () => ({ ok: false, errorCode: 'not_implemented' }),
          },
        };
      },
    }));

    const { createExternalMcpServer } = await import('@/mcp/createExternalMcpServer');
    const credentials = {
      token: 'plain-token',
      encryption: null,
    } as const;

    createExternalMcpServer({ credentials });

    expect(capturedHarnessParams).toMatchObject({
      credentials,
      token: 'plain-token',
      mode: 'plain',
      ctx: null,
    });
  });

  it('gives the shared Account server adapter the exact E2EE credential for public-link materialization', async () => {
    vi.resetModules();

    let capturedAccountServerInput: Record<string, unknown> | null = null;
    let capturedDiscussionInput: Record<string, unknown> | null = null;
    let capturedFollowInput: Record<string, unknown> | null = null;
    let capturedHarnessParams: Record<string, unknown> | null = null;
    vi.doMock('@/api/accountServerActionDeps', () => ({
      createAccountServerActionDeps: (input: Record<string, unknown>) => {
        capturedAccountServerInput = input;
        return {};
      },
    }));
    vi.doMock('@/discussions/discussionActionDeps', () => ({
      createDiscussionActionDeps: (input: Record<string, unknown>) => {
        capturedDiscussionInput = input;
        return { discussionAction: vi.fn() };
      },
    }));
    vi.doMock('@/api/sessionFollowActionDeps', () => ({
      createSessionFollowActionDeps: (input: Record<string, unknown>) => {
        capturedFollowInput = input;
        return { sessionFollowAction: vi.fn() };
      },
    }));
    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (params: Record<string, unknown>) => {
        capturedHarnessParams = params;
        return {
          executor: { execute: async () => ({ ok: false, errorCode: 'not_implemented' }) },
        };
      },
    }));

    const { createExternalMcpServer } = await import('@/mcp/createExternalMcpServer');
    const credentials = {
      token: 'e2ee-token',
      encryption: {
        type: 'dataKey' as const,
        publicKey: new Uint8Array(32).fill(2),
        machineKey: new Uint8Array(32).fill(3),
      },
    };

    const serverFeaturesSnapshot = {
      status: 'ready' as const,
      provenance: 'authenticated' as const,
      features: FeaturesResponseSchema.parse({
        features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_stable-home-identity' } },
      }),
    };
    createExternalMcpServer({ credentials, machineId: 'machine-current', serverFeaturesSnapshot });

    expect(capturedAccountServerInput).toMatchObject({
      token: credentials.token,
      credentials,
      resolveServerFeaturesSnapshot: expect.any(Function),
      serverIdentityId: 'srv_stable-home-identity',
    });
    const { resolveServerFeaturesSnapshot } = capturedAccountServerInput as unknown as {
      resolveServerFeaturesSnapshot: () => Promise<unknown>;
    };
    expect(await resolveServerFeaturesSnapshot(), 'the supplied features are not fetched again').toBe(serverFeaturesSnapshot);
    expect(capturedDiscussionInput).toMatchObject({ credentials, serverIdentityId: 'srv_stable-home-identity' });
    expect(capturedFollowInput).toMatchObject({
      token: credentials.token,
      serverIdentityId: 'srv_stable-home-identity',
      prepareSourceKeyAfterSet: expect.any(Function),
    });
    expect(capturedHarnessParams).toMatchObject({ serverIdentityId: 'srv_stable-home-identity' });
  });

});

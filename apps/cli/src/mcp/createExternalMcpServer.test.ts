import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { randomBytes } from 'node:crypto';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PLANS_RESET_REDEEM_ACTION_ID, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import fastify from 'fastify';
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI } from '@/mcp/resources/registerHappierMcpResources';
import { createExternalMcpServer as createExternalMcpServerStatic } from '@/mcp/createExternalMcpServer';

import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeferred } from '@/testkit/async/deferred';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { applyAccountSettingsV2Update } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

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

  it.each(['plain', 'e2ee'] as const)('applies published Transcript Action settings on the same %s connection', async mode => {
    const accountId = `account-transcript-${mode}`;
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const encryption = mode === 'e2ee' ? { type: 'legacy' as const, secret: randomBytes(32) } : null;
    const credentials = { token, encryption, credentialProvenance: 'stored_session' } as const;
    const sessionId = 'c1234567890123456789012345';
    const origin = 'http://transcript-home.test';
    const app = fastify();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const updates = await createRequesterCurrentnessSocketHarness();
    const rawSettings = (enabled: boolean) => ({ actionsSettingsV1: { v: 1, actions: {
      [SESSION_TRANSCRIPT_GET_ACTION_ID_V1]: { enabled, toolExposureModes: { mcp: 'direct' } },
    } } });
    const storedSettings = (enabled: boolean, version: number) => ({ version, content: encryption
      ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
        kind: 'account_settings', payload: rawSettings(enabled), material: encryption, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      }) }
      : { t: 'plain' as const, v: rawSettings(enabled) } });
    let homeSettings = storedSettings(true, 1);
    let settingsReads = 0;
    let transcriptReads = 0;
    let settingsUnavailable = false;
    const finishUnavailableRead = createDeferred();
    app.get('/v2/account/settings', async (_request, reply) => {
      settingsReads++;
      if (settingsUnavailable) {
        await finishUnavailableRead.promise;
        return reply.code(503).send({ error: 'unavailable' });
      }
      return homeSettings;
    });
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
    app.get('/v1/account/encryption/currentness', async () => (await readCurrentness()).data);
    const session = createSessionRecordFixture({
      id: sessionId, encryptionMode: mode,
      metadata: encryption ? encodeBase64(encryptLegacy({}, encryption.secret)) : '{}',
    });
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session }));
    app.get(`/v1/sessions/${sessionId}/messages`, async () => {
      transcriptReads++;
      return { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null };
    });
    const client = new Client({ name: 'transcript-settings-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runWithServerHttpBaseUrl(origin, async () => {
        await applyAccountSettingsV2Update({ credentials, update: homeSettings });
        const { mcp } = createExternalMcpServerStatic({ credentials, defaultSessionId: sessionId,
          serverFeaturesSnapshot: { status: 'ready', provenance: 'authenticated',
            features: FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } }, capabilities: {} }) },
        });
        try {
          await mcp.connect(serverTransport);
          await client.connect(clientTransport);
          if (updates.server.sockets.sockets.size === 0) await new Promise<void>(resolve => updates.server.once('connection', () => resolve()));
          for (const socket of updates.clients) {
            if (!socket.connected) await new Promise<void>(resolve => socket.once('connect', () => resolve()));
          }
          const call = () => client.callTool({ name: 'session_transcript_get', arguments: { limit: 10 } });
          const disabled = { isError: true, content: [{ type: 'text', text: expect.stringContaining('"action_disabled"') }] };
          const expectDisabled = async () => expect(await call()).toMatchObject(disabled);
          const expectEnabled = async () => expect(await call()).toMatchObject({ isError: false });
          await vi.waitFor(() => expect(settingsReads).toBe(1));
          expect(updates.clients).toHaveLength(1);
          const initial = await call();
          expect(initial, JSON.stringify(initial)).toMatchObject({ isError: false });
          expect(transcriptReads).toBe(1);
          const baseline = settingsReads;

          const notifySettings = () => homeSettings.content.t === 'plain'
            ? updates.pushSettings(accountId, homeSettings.content.v, homeSettings.version)
            : updates.hintSettings(homeSettings.version);

          homeSettings = storedSettings(false, 2);
          await notifySettings();
          await vi.waitFor(expectDisabled);
          const readsAfterOff = transcriptReads;
          await expectDisabled();
          expect(transcriptReads).toBe(readsAfterOff);

          homeSettings = storedSettings(true, 3);
          await notifySettings();
          await vi.waitFor(expectEnabled);
          expect(transcriptReads).toBe(readsAfterOff + 1);
          const liveReadCount = mode === 'e2ee' ? 2 : 0;
          expect(settingsReads).toBe(baseline + liveReadCount);

          homeSettings = storedSettings(false, 4);
          await updates.hintSettings(homeSettings.version);
          await vi.waitFor(expectDisabled);
          expect(settingsReads).toBe(baseline + liveReadCount + 1);
          await expectDisabled();
          expect(settingsReads).toBe(baseline + liveReadCount + 1);

          await updates.disconnect();
          await expectDisabled();
          settingsUnavailable = true;
          await updates.reconnect();
          await vi.waitFor(() => expect(settingsReads).toBe(baseline + liveReadCount + 2));

          let duringRefresh: Awaited<ReturnType<typeof call>> | undefined;
          const pendingCall = call().then(result => { duringRefresh = result; });
          try {
            await vi.waitFor(() => expect(duringRefresh).toMatchObject(disabled));
          } finally {
            finishUnavailableRead.resolve();
            await pendingCall;
          }
          await expectDisabled();

          await updates.disconnect();
          settingsUnavailable = false;
          homeSettings = storedSettings(true, 5);
          await updates.reconnect();
          await vi.waitFor(expectEnabled);
          expect(settingsReads).toBe(baseline + liveReadCount + 3);
        } finally {
          await client.close();
          await mcp.close();
        }
      });
    } finally {
      finishUnavailableRead.resolve();
      await updates.close();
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

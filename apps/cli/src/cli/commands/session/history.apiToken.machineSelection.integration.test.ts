import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';

import { API_TOKEN_NEW_TOKEN_REQUIRED_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { withCliApiToken } from '@/auth/cliApiToken';
import { writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { handleSessionCommand } from './handleSessionCommand';

const apiToken = `hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`;

const sessionId = 'c123456789012345678901234';
const encryptedSessionId = 'ac932695-3527-41e6-b344-b9a2c4117252';
const credentials = { credentialProvenance: 'api_token' as const, encryption: null, token: apiToken };

describe('happier session history API Token machine selection', () => {
  const envKeys = [
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_HOME_DIR',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let grant: ApiTokenGrantV1;
  let accountEncryptionMode: 'plain' | 'e2ee';
  let actionIds: string[];
  let refusedExecution: Record<string, unknown> | null;
  let denyList: boolean;
  let actionRequest: Record<string, unknown> | null = null;
  let actionResponder: ((actionId: string, body: Record<string, unknown>) => unknown) | null = null;

  beforeEach(async () => {
    grant = API_TOKEN_FULL_GRANT_V1;
    accountEncryptionMode = 'plain';
    actionIds = [];
    refusedExecution = null;
    denyList = false;
    actionRequest = null;
    actionResponder = null;
    happyHomeDir = await createTempDir('happier-cli-session-history-pat-machine-selection-');
    server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
      if (request.method === 'GET' && url.pathname === ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({
          accountId: 'fixture-account', accountEncryptionMode, credentialId: '123e4567-e89b-42d3-a456-426614174000',
          parentTokenId: null, expiresAt: null, grant, embedConfig: null,
        }));
        return;
      }
      if (request.method === 'POST' && url.pathname.startsWith('/v1/actions/')) {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => {
          body += chunk;
        });
        request.on('end', () => {
          actionRequest = JSON.parse(body) as Record<string, unknown>;
          const actionId = decodeURIComponent(url.pathname.slice('/v1/actions/'.length));
          actionIds.push(actionId);
          const target = actionRequest.target as { kind?: string; sessionId?: string } | undefined;
          const denied = actionId === 'session.list' ? denyList
            : grant.targets !== null && (target?.kind !== 'session' || !grant.targets.sessions.includes(target.sessionId ?? ''));
          if (denied) {
            response.writeHead(403, { 'content-type': 'application/json' });
            response.end(JSON.stringify({
              error: 'credential_scope_denied',
              details: { reason: actionId === 'session.list' ? 'action_not_granted' : 'target_not_granted' },
            }));
            return;
          }
          const result = actionResponder?.(actionId, actionRequest)
            ?? (actionId === 'session.transcript.get'
              ? {
                  ok: true,
                  sessionId: target?.sessionId ?? sessionId,
                  items: [],
                  nextCursor: null,
                  hasMore: false,
                  diagnostics: {
                    rawRowsScanned: 0,
                    pagesFetched: 1,
                    scanLimitReached: false,
                    payloadTruncations: 0,
                  },
                }
              : null);
          if (result === null) {
            response.statusCode = 404;
            response.end();
            return;
          }
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({
            v: 1,
            actionId,
            ...(typeof actionRequest.requestId === 'string' ? { requestId: actionRequest.requestId } : {}),
            execution: refusedExecution ?? { ok: true, result },
          }));
        });
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve session-history API Token test server address');
    }

    envScope.patch({
      HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_WEBAPP_URL: 'http://127.0.0.1:3000',
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_HOME_DIR: happyHomeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('reads an inactive Session transcript through the explicitly selected machine', async () => {
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([
        'history',
        'c123456789012345678901234',
        '--machine-id',
        'machine-remote',
        '--tail',
        '10',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: apiToken,
          encryption: null,
          credentialProvenance: 'api_token',
        }),
      });

      expect(actionRequest).toEqual({
        v: 1,
        target: { kind: 'machine', machineId: 'machine-remote' },
        input: {
          sessionId: 'c123456789012345678901234',
          limit: 10,
          scope: 'all',
          includeTools: true,
          includeReasoning: true,
          includeEvents: true,
          includeRaw: true,
          maxRawPayloadChars: null,
        },
      });
      expect(output.json()).toEqual(expect.objectContaining({
        ok: true,
        kind: 'session_history',
        data: expect.objectContaining({
          sessionId: 'c123456789012345678901234',
          messages: [],
        }),
      }));
    } finally {
      output.restore();
    }
  });

  it.each([false, true])('uses the literal UUID through the Session route (explicit Home: %s)', async (explicit) => {
    grant = { ...grant, targets: { sessions: [encryptedSessionId], machines: [] } };
    denyList = true;
    if (explicit) {
      await seedTestServerProfile({
        id: 'selected-home',
        homeId: 'srv_selected_home',
        serverUrl: 'https://selected-home.example.test',
        localServerUrl: process.env.HAPPIER_SERVER_URL!,
      });
      await writeCredentialsTokenOnlyForServerId('selected-home', { token: 'signed-in-fixture' });
    }
    const homeArgs = explicit ? ['--server-id', 'selected-home'] : [];
    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      await withCliApiToken(apiToken, () =>
        handleSessionCommand(['history', ...homeArgs, encryptedSessionId, '--machine-id', 'machine-local', '--json']));
      expect(output.json()).toMatchObject({ ok: true, data: { sessionId: encryptedSessionId } });
      expect(actionIds).toEqual(['session.transcript.get']);
      expect(actionRequest?.target).toEqual({ kind: 'session', sessionId: encryptedSessionId });
    } finally {
      process.exitCode = previousExitCode;
      output.restore();
    }
  });

  it('tries the supplied old ID as an exact target when the token may not list Sessions', async () => {
    const oldId = 'opaque-session-id';
    grant = { ...grant, targets: { sessions: [oldId], machines: [] } };
    denyList = true;
    const { resolvePatSessionTarget } = await import('@/session/actions/patPublicActionExecutor');
    await expect(resolvePatSessionTarget({
      credentials, idOrPrefix: oldId, machineId: 'machine-local',
      serverApiUrl: process.env.HAPPIER_SERVER_URL!, allowConfiguredMachineTarget: false,
    })).resolves.toEqual({ ok: true, sessionId: oldId });
    expect(actionIds).toEqual(['session.list']);
  });

  it('sends through an explicitly selected Home with a Session-scoped token', async () => {
    grant = { ...grant, targets: { sessions: [encryptedSessionId], machines: [] } };
    denyList = true;
    actionResponder = (actionId) => actionId === 'session.message.send'
      ? { status: 'accepted', localId: 'message-accepted' }
      : null;
    const { configuration } = await import('@/configuration');
    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      await handleSessionCommand(['send', encryptedSessionId, 'Test', '--server-id', configuration.activeServerId, '--json'], {
        readCredentialsFn: async () => credentials,
      });

      expect(output.json()).toMatchObject({ ok: true, data: { localId: 'message-accepted', sessionId: encryptedSessionId } });
      expect(actionIds).toEqual(['session.message.send']);
      expect(actionRequest?.target).toEqual({ kind: 'session', sessionId: encryptedSessionId });
    } finally {
      process.exitCode = previousExitCode;
      output.restore();
    }
  });

  it('prints the Home’s reason when an encrypted Session requires a new token', async () => {
    accountEncryptionMode = 'e2ee';
    refusedExecution = {
      ok: false, errorCode: 'client_required', effectAttempted: false,
      error: API_TOKEN_NEW_TOKEN_REQUIRED_REFUSAL,
      details: { requiredFact: 'api_token_encryption_access', remedy: API_TOKEN_NEW_TOKEN_REQUIRED_REFUSAL },
    };
    await expect(handleSessionCommand(['history', sessionId, '--machine-id', 'machine-local'], {
      readCredentialsFn: async () => credentials,
    })).rejects.toThrow(API_TOKEN_NEW_TOKEN_REQUIRED_REFUSAL);
    expect(actionIds).toEqual(['session.transcript.get']);
  });

  it('follows PAT-backed history on the selected machine and releases on interruption', async () => {
    const actionIds: string[] = [];
    const actionRequests: Array<Readonly<{ actionId: string; body: Record<string, unknown> }>> = [];
    let followRead = 0;
    const controller = new AbortController();
    actionResponder = (actionId, body) => {
      actionIds.push(actionId);
      actionRequests.push({ actionId, body });
      if (actionId === 'transcript.follow') {
        followRead += 1;
        if (followRead === 2) {
          return {
            ok: true,
            leaseId: 'lease-live',
            items: [{
              id: 'row-1',
              seq: 1,
              createdAt: 123,
              role: 'assistant',
              kind: 'assistant_message',
              raw: { role: 'agent', content: { type: 'text', text: 'live message' } },
            }],
            nextCursor: '1',
            truncated: false,
          };
        }
        if (followRead === 3) controller.abort();
        return {
          ok: true,
          leaseId: 'lease-live',
          items: [],
          nextCursor: followRead === 1 ? '0' : '1',
          truncated: false,
        };
      }
      if (actionId === 'transcript.unfollow') {
        return { ok: true, released: true };
      }
      return null;
    };

    const output = captureConsoleJsonOutput();
    const previousExitCode = process.exitCode;
    try {
      await handleSessionCommand([
        'history',
        'c123456789012345678901234',
        '--machine-id',
        'machine-remote',
        '--follow',
        '--jsonl',
      ], {
        signal: controller.signal,
        readCredentialsFn: async () => ({
          token: apiToken,
          encryption: null,
          credentialProvenance: 'api_token',
        }),
      });

      expect(output.logs.map((line) => JSON.parse(line))).toEqual([{
        id: 'row-1',
        seq: 1,
        createdAt: 123,
        role: 'agent',
        kind: 'text',
        text: 'live message',
      }, {
        v: 1,
        ok: false,
        kind: 'session_history',
        error: { code: 'cancelled' },
      }]);
      expect(actionIds).toEqual([
        'transcript.follow',
        'transcript.follow',
        'transcript.follow',
        'transcript.unfollow',
      ]);
      const followRequests = actionRequests.filter(({ actionId }) => actionId === 'transcript.follow');
      const firstFollowInput = followRequests[0]?.body.input as Record<string, unknown> | undefined;
      const leaseId = firstFollowInput?.leaseId;
      expect(leaseId).toEqual(expect.any(String));
      expect(followRequests.map(({ body }) => body)).toEqual([
        {
          v: 1,
          target: { kind: 'machine', machineId: 'machine-remote' },
          input: { sessionId: 'c123456789012345678901234', cursor: 'tail', leaseId, waitForChanges: true },
        },
        {
          v: 1,
          target: { kind: 'machine', machineId: 'machine-remote' },
          input: { sessionId: 'c123456789012345678901234', cursor: '0', leaseId, waitForChanges: true },
        },
        {
          v: 1,
          target: { kind: 'machine', machineId: 'machine-remote' },
          input: { sessionId: 'c123456789012345678901234', cursor: '1', leaseId, waitForChanges: true },
        },
      ]);
      expect(actionRequests.at(-1)).toEqual({
        actionId: 'transcript.unfollow',
        body: {
          v: 1,
          requestId: expect.any(String),
          target: { kind: 'machine', machineId: 'machine-remote' },
          input: { sessionId: 'c123456789012345678901234', leaseId },
        },
      });
    } finally {
      process.exitCode = previousExitCode;
      output.restore();
    }
  });
});

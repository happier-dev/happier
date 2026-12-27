import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  createPlainSessionOwnerMetadataEnvelopeV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
  AccountApiTokenBearerV1Schema,
  accountApiTokenLabelBindingV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { MCP_PROTOCOL_VERSION_2025_11_25 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';

import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { parseToolJson, type McpToolCallResult } from '../../src/testkit/externalMcp';
import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });
const grant = getActionSpec('session.access.grant.set');
const revoke = getActionSpec('session.access.grant.remove');
const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, ...compatibilityHeaders });

let home: StartedServer | undefined;
let daemon: StartedDaemon | undefined;
let terminalHome: string | undefined;

afterEach(async () => {
  try {
    await daemon?.stop();
  } finally {
    const server = home;
    await Promise.all([
      server?.stop().then(() => rm(server.dataDir, { recursive: true, force: true })),
      terminalHome && rm(terminalHome, { recursive: true, force: true }),
    ]);
  }
});

it('holds external MCP Session grants and revocations until the signed CLI owner approves them', async () => {
  const testDir = run.testDir('sharing-session-external-mcp-approval');
  const cliHome = join(testDir, 'owner-cli');
  terminalHome = cliHome;
  const port = await reserveAvailablePort();
  const server = await startServerLight({
    testDir,
    port,
    dbProvider: 'sqlite',
    extraEnv: {
      HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
      HAPPIER_FEATURE_TEAMS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    },
  });
  home = server;
  const serverUrl = server.baseUrl;
  const createPerson = async () => createTestAccountRecoveryAuth(serverUrl, await createTestAuth(serverUrl, { allowPlain: true }));
  const owner = await createPerson();
  const recipient = await createPerson();
  const outsider = await createPerson();
  const mode = await fetchJson<{ mode: string }>(`${serverUrl}/v1/account/encryption`, { headers: bearer(owner.token) });
  expect(mode.data).toMatchObject({ mode: 'plain' });

  const ownerId = await fetchAccountId(serverUrl, owner.token);
  const recipientId = await fetchAccountId(serverUrl, recipient.token);
  await setUsername(serverUrl, owner.token, 'share_ask_owner');
  await setUsername(serverUrl, recipient.token, 'share_ask_recipient');
  await addFriend(serverUrl, owner.token, recipientId);
  await addFriend(serverUrl, recipient.token, ownerId);

  const jsonPost = <T>(path: string, token: string, body: unknown) => fetchJson<T>(`${serverUrl}${path}`, {
    method: 'POST',
    headers: { ...bearer(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const created = await jsonPost<{ session: { id: string } }>('/v1/sessions', owner.token, {
    tag: randomUUID(),
    encryptionMode: 'plain',
    metadataLayoutVersion: 1,
    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }),
    agentState: null,
    dataEncryptionKey: null,
  });
  expect(created.status).toBe(200);
  const sessionId = created.data.session.id;
  const subject = { kind: 'account', accountId: recipientId };
  const readSession = (token: string) => fetchJson<unknown>(`${serverUrl}/v2/sessions/${sessionId}`, { headers: bearer(token) });
  const readApproval = (artifactId: string, token: string) => fetchJson<unknown>(`${serverUrl}/v1/artifacts/${artifactId}`, { headers: bearer(token) });
  const expectRecipientView = async () => {
    const response = await readSession(recipient.token);
    expect(response.status).toBe(200);
    expect(V2SessionByIdResponseSchema.parse(response.data).session).toMatchObject({
      id: sessionId, share: { accessLevel: 'view', canApprovePermissions: false },
    });
  };
  expect((await readSession(recipient.token)).status).toBe(404);

  const tokenId = randomUUID();
  const issued = await jsonPost<{ token: unknown }>(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, owner.token, {
    tokenId,
    label: sealPrivateLabelV1({ mode: 'plain', binding: accountApiTokenLabelBindingV1(tokenId), value: 'Session share test' }),
    grant: {
      ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: [grant.id, revoke.id] },
      targets: { sessions: [sessionId], machines: [] },
      approve: false,
      actionPolicy: {
        [grant.id]: { approvalRequiredSurfaces: ['mcp'] },
        [revoke.id]: { approvalRequiredSurfaces: ['mcp'] },
      },
    },
  });
  expect(issued.status).toBe(200);
  const pat = AccountApiTokenBearerV1Schema.parse(issued.data.token);

  const requestApproval = async (action: typeof grant | typeof revoke, input: unknown): Promise<string> => {
    const name = action.bindings?.mcpToolName;
    if (!name) throw new Error(`Missing named MCP tool for ${action.id}`);
    const response = await fetch(`${serverUrl}/mcp`, {
      method: 'POST',
      headers: {
        ...bearer(pat), Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
        'MCP-Protocol-Version': MCP_PROTOCOL_VERSION_2025_11_25,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }),
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    const data = response.headers.get('content-type')?.startsWith('text/event-stream')
      ? body.split(/\r?\n/u).find(line => line.startsWith('data: '))?.slice('data: '.length)
      : body;
    const message = JSON.parse(data ?? 'null') as { result: McpToolCallResult } | null;
    expect(message?.result.isError).toBe(true);
    if (!message) throw new Error('Remote MCP response did not contain a result');
    const ask = parseToolJson<{ errorCode?: string; error?: string; details?: { artifactId?: string; status?: string } }>(message.result);
    expect(ask.errorCode ?? ask.error).toBe('approval_required');
    expect(ask.details?.status).toBe('open');
    if (!ask.details?.artifactId) throw new Error('Remote MCP did not return the approval Artifact ID');
    return ask.details.artifactId;
  };

  const grantInput = { sessionId, subject, accessLevel: 'view', canApprovePermissions: false };
  const grantApproval = await requestApproval(grant, grantInput);
  expect((await readSession(recipient.token)).status).toBe(404);
  expect((await readApproval(grantApproval, recipient.token)).status).toBe(404);

  const features = await fetchJson<{ capabilities?: { serverIdentity?: { serverIdentityId?: string } } }>(`${serverUrl}/v1/features`);
  const homeId = features.data.capabilities?.serverIdentity?.serverIdentityId;
  if (!homeId) throw new Error('Disposable Home did not return its identity');
  const { machineId } = await seedCliAuthForTestAccount({
    cliHome, serverUrl, auth: owner, mode: 'tokenOnly', expectedHomeServerIdentityId: homeId,
  });
  const env = { ...process.env, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: serverUrl };
  daemon = await startTestDaemon({ testDir, happyHomeDir: cliHome, env, requireMachineControlReady: true });

  const invokeApproval = (actionId: string, artifactId: string, decision?: 'approve') => runCliJson({
    testDir, cliHomeDir: cliHome, serverUrl, webappUrl: serverUrl, env, label: `${actionId}-${artifactId}`,
    acceptedExitCodes: [0, 1],
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: [
      'actions', 'invoke', actionId, '--server-id', homeId, '--machine-id', machineId,
      '--input-json', JSON.stringify({ artifactId, ...(decision && { decision }) }), '--json', ...(decision ? ['--yes'] : []),
    ],
  });
  const approve = async (artifactId: string, actionId: string, input: unknown) => {
    const opened = await invokeApproval(APPROVAL_REQUEST_GET_ACTION_ID_V1, artifactId);
    expect(opened).toMatchObject({ ok: true });
    const readback = ApprovalRequestGetResultV1Schema.parse('data' in opened ? opened.data : undefined);
    expect(readback).toMatchObject({
      artifactId,
      request: {
        status: 'open',
        actionId,
        requestedSurface: 'mcp',
        executionOriginV1: {
          authority: 'account_automation',
          surface: 'mcp',
          accountId: ownerId,
          serverIdentityId: homeId,
          actionId,
        },
      },
    });
    if (!('actionArgs' in readback.request)) throw new Error('Missing approval Action arguments');
    expect(readback.request.actionArgs).toEqual(input);
    const decision = await invokeApproval(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, artifactId, 'approve');
    expect(decision).toMatchObject({ ok: true, data: { status: 'executed', execution: { ok: true } } });
  };

  await approve(grantApproval, grant.id, grantInput);
  await expectRecipientView();
  expect((await readSession(outsider.token)).status).toBe(404);

  const revokeInput = { sessionId, subject };
  const revokeApproval = await requestApproval(revoke, revokeInput);
  await expectRecipientView();
  expect((await readApproval(revokeApproval, recipient.token)).status).toBe(404);
  await approve(revokeApproval, revoke.id, revokeInput);
  expect((await readSession(recipient.token)).status).toBe(404);
}, 240_000);

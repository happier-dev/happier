import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import tweetnacl from 'tweetnacl';
import { afterAll, describe, expect, it } from 'vitest';

import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
  AccountApiTokensCreateActionOutputV1Schema,
  AccountApiTokensServerErrorV1Schema,
  formatAccountApiTokenCredentialV1,
} from '@happier-dev/protocol';
import { accountApiTokenLabelBindingV1, type AccountApiTokenEncryptionAccess } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createApiTokenEmbedSessionRecipientV1, deriveApiTokenProofKeyPairV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { deriveApiTokenPermissionPublicKeyV1, signEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { sealSessionEmbedRecipientEnvelopeV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readOwnApiTokenComputers } from '@/sync/ops/account/readOwnApiTokenComputers';
import { connect, HappierTransportError, type HappierSessionSnapshot } from '../../../../packages/sdk/src/index.public';
import { openSessionDataKey } from '../../../../packages/sdk/src/live/openSessionDataKey';
import { createPqEnrolledTestAccount, createTestAuth, type TestSigningAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, readTestHomeServerIdentityId, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { FailureArtifacts } from '../../src/testkit/failureArtifacts';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { fetchJson } from '../../src/testkit/http';
import { startInterruptibleTcpProxy } from '../../src/testkit/network/interruptibleTcpProxy';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

function orderedTranscriptRows({ transcript }: HappierSessionSnapshot) {
  return transcript.messageIdsOldestFirst.map((id) => transcript.messagesById[id]!);
}

function durableRows(snapshot: HappierSessionSnapshot) {
  return orderedTranscriptRows(snapshot).filter((row) => row.kind === 'agent-text' && row.text.startsWith('SDK-DURABLE-'));
}

function transcriptParity(snapshot: HappierSessionSnapshot) {
  // Persisted order and identity are shared; a live tool card can retain its original
  // permission placeholder timestamps and IDs, unlike a card rebuilt from history.
  return {
    rows: orderedTranscriptRows(snapshot).map(({ realID, seq, transcriptBlockIndex, kind }) =>
      ({ realID, seq, transcriptBlockIndex, kind })),
    recovered: durableRows(snapshot).map(({ id: _viewerRowId, ...row }) => row),
  };
}

async function mintCredential(params: {
  baseUrl: string;
  homeId: string;
  auth: TestSigningAuth;
  sessionId: string;
  accountMode: 'plain' | 'e2ee';
  encryptFor?: { accountMachineKey: Uint8Array; sessionDataKey: Uint8Array };
}) {
  const { baseUrl, homeId, auth, sessionId, accountMode, encryptFor } = params;
  const tokenId = randomUUID();
  const accountId = readAccountIdFromToken(auth.token);
  if (!accountId) throw new Error('SDK fixture Account has no ID');
  const label = await prepareCliPrivateLabel({
    endpoint: baseUrl, token: auth.token, accountId, accountMode, homeId,
    recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    ...(accountMode === 'e2ee' ? { readXWingPublicKey: () => readOwnAccountXWingPublicKey({
      encryption: { type: 'legacy', secret: auth.accountSigningSeed },
    }) } : {}),
    binding: accountApiTokenLabelBindingV1(tokenId), value: 'SDK live permission fixture',
  });
  const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
    actions: { families: ['messaging'], ids: ['transcript.follow', 'transcript.unfollow', 'session.transcript.get'] },
    targets: { sessions: [sessionId], machines: [] }, approve: true,
  };
  const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
  const issue = async (access?: AccountApiTokenEncryptionAccess) => {
    const response = await fetchJson<unknown>(`${baseUrl}${ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1}`, {
      method: 'POST', headers, body: JSON.stringify({ tokenId, label, grant, ...(access ? { encryption: { access } } : {}) }),
    });
    const refusal = AccountApiTokensServerErrorV1Schema.safeParse(response.data);
    expect(response.status, refusal.success ? refusal.data.error : 'mint scoped SDK credential').toBe(200);
    return AccountApiTokensCreateActionOutputV1Schema.parse(response.data).token;
  };
  if (!encryptFor) return { tokenId, credential: await issue() };

  const wrappingSecret = randomBytes(32);
  const contentRoot = deriveAccountContentRootV2(auth.accountSigningSeed);
  const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
  const proof = deriveApiTokenProofKeyPairV1(wrappingSecret);
  try {
    const recipientPublicKey = Buffer.from(recipient.publicKey).toString('base64url');
    const contentPublicKey = Buffer.from(tweetnacl.box.keyPair.fromSecretKey(encryptFor.accountMachineKey).publicKey).toString('base64');
    const computers = await readOwnApiTokenComputers({ homeId, accountId, contentRoot,
      request: (path, init) => fetch(`${baseUrl}${path}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${auth.token}` } }) });
    const embedSessionRecipientBinding = signEmbedSessionRecipientBindingV2({ contentRoot, payload: {
      v: 2, homeId, accountId, tokenId, recipientPublicKey, proofPublicKey: Buffer.from(proof.publicKey).toString('base64url'),
      grant, expiresAt: null, computers,
    } });
    const bearer = await issue({ v: 3, serverIdentityId: homeId, contentPublicKey,
      embedSessionRecipientPublicKey: recipientPublicKey, embedSessionRecipientBinding });
    const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: tokenId, recipientPublicKey,
      serverIdentityId: homeId, accountId, sessionId, sessionDataKey: encryptFor.sessionDataKey, randomBytes });
    const delivery = await fetchJson<{ error?: string }>(`${baseUrl}/v2/sessions/${sessionId}/data-key/envelopes`, {
      method: 'PATCH', headers, body: JSON.stringify({ delivery: { kind: 'embed', embedTokenId: tokenId, recipientPublicKey }, encryptedDataKey }),
    });
    expect(delivery.status, delivery.data.error ?? 'deliver scoped SDK Session key').toBe(200);
    return { tokenId, credential: formatAccountApiTokenCredentialV1({ bearer, serverIdentityId: homeId, accountId,
      contentPublicKey, permissionPublicKey: deriveApiTokenPermissionPublicKeyV1(contentRoot), wrappingSecret: wrappingSecret.toString('base64url') }) };
  } finally {
    wrappingSecret.fill(0);
    contentRoot.fill(0);
    recipient.secretKey.fill(0);
    proof.secretKey.fill(0);
  }
}

describe('core e2e: SDK live Session permissions and durable convergence', () => {
  const homes = new Map<'plain' | 'e2ee', StartedServer>();
  afterAll(async () => {
    await Promise.all([...homes.values()].map(home => home.stop()));
  });

  async function getHome(mode: 'plain' | 'e2ee') {
    const existing = homes.get(mode);
    if (existing) return existing;
    const port = await reserveAvailablePort();
    const home = await startServerLight({
      testDir: run.testDir(`sdk-live-server-${mode}`), port,
      extraEnv: {
        // A computer keeps a Home's description only when the Home knows its own address.
        HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      },
    });
    homes.set(mode, home);
    return home;
  }

  for (const variant of ['plain-socket', 'e2ee-socket', 'e2ee-action'] as const) {
    it(`${variant}: allows and denies real prompts, repairs offline rows, and rejects revoked credentials`, async () => {
      const testDir = run.testDir(`sdk-live-session-${variant}`);
      const startedAt = performance.now();
      const step = (name: string) => console.info(`[sdk-live] ${variant}: ${name} after ${Math.round((performance.now() - startedAt) / 1000)} s`);
      const plain = variant === 'plain-socket';
      const server = await getHome(plain ? 'plain' : 'e2ee');
      const baseUrl = server.baseUrl;
      step('Home ready');
      const homeId = await readTestHomeServerIdentityId(baseUrl);
      const e2eeAuth = plain ? undefined : (await createPqEnrolledTestAccount(baseUrl, homeId)).auth;
      const auth = e2eeAuth ?? await createTestAuth(baseUrl, { allowPlain: true });
      const daemonHome = resolve(testDir, 'daemon-home');
      // Outside the run folder: that one lies in this repository, and reading all of its changes holds the first question back.
      const workspace = await createTempDirHandle({ prefix: 'sdk-live-session-' });
      if (e2eeAuth) {
        // Only pairing confirms this computer's key; without it the Home refuses to start an encrypted Session here.
        await enrollProjectDaemonHome({ testDir, homeDir: daemonHome, serverUrl: baseUrl, serverId: homeId,
          sourceOptions: withWorkspaceSourceRuntime(process.env).NODE_OPTIONS,
          account: { auth, uiCredentials: buildTestAccountCliAuthCredentials({ auth: e2eeAuth, mode: 'dataKey' }) } });
      } else {
        await seedCliAuthForTestAccount({ cliHome: daemonHome, serverUrl: baseUrl, mode: 'tokenOnly', auth });
      }
      const agentEnv = {
        HAPPIER_HOME_DIR: daemonHome, HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl,
        HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_LOG: resolve(testDir, 'fake-claude.jsonl'),
        HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'permission-prompt-write',
      };
      const daemon = await startTestDaemon({ testDir, happyHomeDir: daemonHome, requireMachineControlReady: true,
        env: { ...process.env, ...agentEnv, CI: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' },
      });
      step('computer ready');
      const artifacts = new FailureArtifacts();
      let client: ReturnType<typeof connect> | undefined;
      let proxy: Awaited<ReturnType<typeof startInterruptibleTcpProxy>> | undefined;
      let dataKey: Uint8Array | null = null;
      let passed = false;
      try {
        const spawned = await daemonControlPostJson<{ success: boolean; sessionId?: string; errorCode?: string; errorDetail?: { code?: string } }>({
          port: daemon.state.httpPort, controlToken: daemon.state.controlToken, path: '/spawn-session',
          body: { directory: workspace.path, backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            terminal: { mode: 'plain' }, environmentVariables: agentEnv },
        });
        expect(spawned.status, spawned.data.errorDetail?.code ?? spawned.data.errorCode).toBe(200);
        expect(spawned.data.success).toBe(true);
        step('Session started');
        const sessionId = spawned.data.sessionId;
        if (!sessionId) throw new Error('Daemon did not return the created Session id');
        const initial = await fetchSessionV2(baseUrl, auth.token, sessionId);
        const accountMode = e2eeAuth ? 'e2ee' : 'plain';
        if (e2eeAuth) {
          const contentRoot = deriveAccountContentRootV2(e2eeAuth.accountSigningSeed);
          try {
            dataKey = await openSessionDataKey(initial.dataEncryptionKey, { machineKey: e2eeAuth.accountMachineKey, contentRoot });
          } finally {
            contentRoot.fill(0);
          }
        }
        const mint = (encryptFor?: { accountMachineKey: Uint8Array; sessionDataKey: Uint8Array }) =>
          mintCredential({ baseUrl, homeId, auth, sessionId, accountMode, encryptFor });
        const socketKey = e2eeAuth && dataKey ? { accountMachineKey: e2eeAuth.accountMachineKey, sessionDataKey: dataKey } : undefined;
        const credential = await mint(socketKey);
        proxy = await startInterruptibleTcpProxy(baseUrl);
        if (variant === 'e2ee-action') {
          // A token without encryption access may watch, but its message can't be sealed for this Account.
          const bearerOnly = connect({ endpoint: baseUrl, token: (await mint()).credential });
          try {
            const viewer = await bearerOnly.sessions.get(sessionId).live();
            expect(viewer.transport).toBe('action');
            await expect(viewer.send('refused without encryption access')).rejects.toMatchObject({ code: 'client_required' });
          } finally {
            await bearerOnly.close();
          }
        }
        client = connect({ endpoint: proxy.baseUrl, token: credential.credential });
        const controller = await client.sessions.get(sessionId).live(variant === 'e2ee-action' ? { transport: 'action' } : {});
        artifacts.json('sdk.snapshot.json', () => controller.getSnapshot());
        artifacts.json('runtime.identity.json', () => ({ serverPid: server.proc.child.pid, daemonPid: daemon.state.pid,
          serverEntrypoint: 'apps/server/sources/main.light.ts', cliEntrypoint: 'apps/cli/src/index.ts',
          sdkEntrypoint: 'packages/sdk/src/index.public.ts', transport: controller.transport, sessionId }));
        expect(controller.transport).toBe(variant === 'e2ee-action' ? 'action' : 'socket');
        await waitFor(() => controller.getSnapshot().connection === 'online'
          && controller.getSnapshot().actions.respondToPermission, { timeoutMs: 20_000, context: 'SDK online with active agent' });
        expect(controller.getSnapshot().actions.respondToPermission).toBe(true);

        const answeredRequests: Array<{ id: string; status: 'approved' | 'denied' }> = [];
        for (const approved of [true, false]) {
          await controller.send(`SDK fixture ${approved ? 'allow' : 'deny'} file write`);
          await waitFor(() => controller.getSnapshot().pendingRequests.some((request) => request.kind === 'permission'),
            { timeoutMs: 60_000, context: 'fake agent permission is visible in SDK' }).catch(async (error: unknown) => {
            // Kinds and counts only: tells whether the Agent got the message and whether the SDK saw its answer.
            const { connection, transcript, agentState } = controller.getSnapshot();
            const agentEvents = (await readFakeClaudeLogEvents(agentEnv.HAPPIER_E2E_FAKE_CLAUDE_LOG)).map(event => event.type);
            throw new Error(`${String(error)} ${JSON.stringify({ connection, agentEvents, openRequests: Object.keys(agentState?.requests ?? {}).length,
              transcript: transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]?.kind) })}`);
          });
          step(`${approved ? 'first' : 'second'} question visible`);
          const pending = controller.getSnapshot().pendingRequests.find((request) => request.kind === 'permission');
          if (!pending) throw new Error('Expected pending permission');
          await controller.respondToPermission({ id: pending.id, approved });
          await waitFor(() => !controller.getSnapshot().pendingRequests.some((request) => request.id === pending.id),
            { timeoutMs: 20_000, context: 'agent reconciles permission decision' });
          const status = approved ? 'approved' : 'denied';
          expect(controller.getSnapshot().agentState?.completedRequests?.[pending.id]?.status).toBe(status);
          answeredRequests.push({ id: pending.id, status });
        }

        const commit = async (localId: string, text: string) => {
          // Agent transcript observations must not enqueue extra human prompts.
          const payload = { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: text } },
            localId, meta: { happierStreamKey: localId } };
          const content = dataKey ? { t: 'encrypted', c: encryptDataKeyBase64(payload, dataKey) } : { t: 'plain', v: payload };
          const result = await fetchJson<{ message: { id: string; seq: number }; didUpdate?: boolean }>(`${baseUrl}/v2/sessions/${sessionId}/messages`, {
            method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ localId, content, messageRole: 'assistant' }),
          });
          expect(result.status).toBe(200);
          return result.data;
        };
        const sentinelRows = () => durableRows(controller.getSnapshot());
        step('both questions answered');
        const revisionLocalId = randomUUID();
        const original = await commit(revisionLocalId, 'SDK-DURABLE-original');
        await waitFor(() => sentinelRows().length === 1, { timeoutMs: 20_000, context: 'durable row before disconnect' });
        // Keep a real agent turn open while its viewer's stream is interrupted.
        await controller.send('SDK fixture reconnect file write');
        await waitFor(() => controller.getSnapshot().pendingRequests.some((request) => request.kind === 'permission'),
          { timeoutMs: 60_000, context: 'agent turn remains open before network drop' });
        const interruptedPermission = controller.getSnapshot().pendingRequests.find((request) => request.kind === 'permission');
        if (!interruptedPermission) throw new Error('Expected in-flight permission before network drop');
        proxy.interrupt();
        await waitFor(() => controller.getSnapshot().connection !== 'online', { timeoutMs: 20_000, context: 'viewer network interrupted' });
        const revised = await commit(revisionLocalId, 'SDK-DURABLE-revised');
        expect(revised.didUpdate).toBe(true);
        expect(revised.message).toMatchObject(original.message);
        const missed = await Promise.all(Array.from({ length: 4 }, (_, index) => commit(randomUUID(), `SDK-DURABLE-missed-${index}`)));
        proxy.resume();
        await waitFor(() => {
          const rows = sentinelRows();
          return controller.getSnapshot().connection === 'online' && rows.length === 5
            && rows.some((message) => message.kind === 'agent-text' && message.text === 'SDK-DURABLE-revised');
        }, { timeoutMs: 30_000, context: 'SDK repairs revised row and catches up without gaps' });
        const expectedSeqs = [original.message.seq, ...missed.map((row) => row.message.seq)].sort((a, b) => a - b);
        expect(sentinelRows().map((row) => row.seq)).toEqual(expectedSeqs);
        expect(new Set(sentinelRows().map((row) => row.id)).size).toBe(5);
        expect(controller.getSnapshot().pendingRequests.some((request) => request.id === interruptedPermission.id)).toBe(true);
        await controller.respondToPermission({ id: interruptedPermission.id, approved: true });
        await waitFor(() => controller.getSnapshot().agentState?.completedRequests?.[interruptedPermission.id]?.status === 'approved',
          { timeoutMs: 20_000, context: 'resumed viewer settles the in-flight permission' });

        if (variant === 'e2ee-action') {
          // Compare persisted row order, recovered contents, and answered requests across transports.
          const socketCredential = await mint(socketKey);
          const socketClient = connect({ endpoint: baseUrl, token: socketCredential.credential });
          try {
            const reference = await socketClient.sessions.get(sessionId).live({ transport: 'socket' });
            await waitFor(() => {
              const socket = reference.getSnapshot();
              return socket.connection === 'online'
                && isDeepStrictEqual(transcriptParity(socket), transcriptParity(controller.getSnapshot()));
            }, { timeoutMs: 20_000, context: 'socket reference matches Action persisted order and recovered contents' });
            for (const { id, status } of [...answeredRequests, { id: interruptedPermission.id, status: 'approved' }]) {
              expect(reference.getSnapshot().agentState?.completedRequests?.[id]?.status).toBe(status);
            }
          } finally {
            await socketClient.close();
          }
        }

        const revoked = await fetchJson<unknown>(`${baseUrl}${ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1}`, {
          method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ tokenId: credential.tokenId }),
        });
        expect(revoked.status).toBe(200);
        await waitFor(() => ['auth_failed', 'offline'].includes(controller.getSnapshot().connection),
          { timeoutMs: 30_000, context: 'revocation disconnects the live credential' });
        await expect(controller.send('refused after revoke')).rejects.toBeInstanceOf(HappierTransportError);
        await controller.close();
        expect(controller.getSnapshot().connection).toBe('closed');
        console.info('sdk.liveSession.permission runtime', JSON.stringify({ variant, sessionId,
          serverPid: server.proc.child.pid, daemonPid: daemon.state.pid,
          serverSource: 'apps/server/sources/main.light.ts', daemonSource: 'apps/cli/src/index.ts',
          sdkSource: 'packages/sdk/src/index.public.ts', transport: controller.transport, expectedSeqs }));
        passed = true;
      } finally {
        dataKey?.fill(0);
        await artifacts.dumpAll(testDir, { onlyIf: !passed });
        await client?.close();
        await proxy?.close();
        await daemon.stop();
        await workspace.cleanup();
      }
    }, 360_000);
  }
});

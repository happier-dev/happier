import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../apps/cli/src/api/clientCompatibility/cliClientCompatibility';
import { resolveExternalSessionIdentityTag } from '../../../../apps/cli/src/api/session/external/linking/externalSessionTagLookupCandidates';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { LOCAL_HISTORY_ACTION } from '../../../../packages/protocol/src/actions/specs/localHistoryActionIdsV1';
import { RPC_METHODS } from '../../../../packages/protocol/src/rpc';
import { ExternalSessionLinkEnsureResponseSchema, ExternalSessionsCandidatesListResponseSchema } from '../../../../packages/protocol/src/sessions/external/daemonRpcV1';
import { LocalHistorySessionsListResultV1Schema } from '../../../../packages/protocol/src/storage/localHistoryV1';
import { createTestAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { enqueueSessionPromptForScenario } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { createTestAccountMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'hosted-history-link' });

describe('Storage links conversations started by Happier', () => {
  let home: Awaited<ReturnType<typeof startServerLight>> | undefined;
  let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
  let fixture: Awaited<ReturnType<typeof start>>;

  async function start() {
    const testDir = run.testDir('hosted-history-link');
    const cliHome = join(testDir, 'cli-home');
    const claudeConfig = join(testDir, 'claude');
    const codexHome = join(testDir, 'codex');
    const workspace = join(testDir, 'workspace');
    await Promise.all([cliHome, claudeConfig, codexHome, workspace].map(path => mkdir(path, { recursive: true })));
    const codex = await writeFakeCodexAppServerScript({
      dir: testDir, requestLogPath: join(testDir, 'codex-requests.jsonl'), persistThreadRollouts: true,
    });
    home = await startServerLight({ testDir, dbProvider: 'sqlite' });
    const baseUrl = home.baseUrl;
    const auth = await createTestAuth(baseUrl);
    const seeded = await seedCliAuthForTestAccount({ cliHome, serverUrl: baseUrl, auth, mode: 'dataKey' });
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
    if (!credentials) throw new Error('Expected the test Account credentials');
    const env: NodeJS.ProcessEnv = {
        ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl,
        CLAUDE_CONFIG_DIR: claudeConfig, HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        CODEX_HOME: codexHome, HAPPIER_CODEX_APP_SERVER_BIN: codex, HAPPIER_CODEX_PATH: codex,
    };
    delete env.HAPPIER_STACK_INVOKED_CWD;
    const cliLaunchSpec = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    const computer = await startTestDaemon({
      testDir, happyHomeDir: cliHome, env, cliLaunchSpec, startupTimeoutMs: 90_000, requireMachineControlReady: true,
    });
    daemon = computer;
    const client = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: baseUrl });
    const headers = { Authorization: `Bearer ${seeded.token}`, 'Content-Type': 'application/json',
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
    const list = async () => LocalHistorySessionsListResultV1Schema.parse(unwrapDataKeyRpcResult(await client.call(
      `${seeded.machineId}:${LOCAL_HISTORY_ACTION.list}`, { machineId: seeded.machineId, pageSize: 20 },
    ))).rows;
    return { baseUrl, credentials, seeded, computer, workspace, claudeConfig, client, list, headers };
  }

  beforeAll(async () => { fixture = await start(); }, 600_000);
  afterAll(async () => {
    try { await daemon?.stop(); } finally { await home?.stop(); }
  });

  it.each(['claude', 'codex'] as const)('opens the original %s Session from its native row before and after archive', async agentId => {
    const { baseUrl, credentials, seeded, computer, workspace, claudeConfig, client, list, headers } = fixture;
    const started = await daemonControlPostJson<{ success?: boolean; sessionId?: string }>({
      port: computer.state.httpPort, path: '/spawn-session', controlToken: computer.state.controlToken,
      body: { directory: workspace, spawnNonce: randomUUID(), backendTarget: { kind: 'builtInAgent', agentId }, terminal: { mode: 'plain' } },
      timeoutMs: 120_000,
    });
    expect(started.status).toBe(200);
    const sessionId = started.data.sessionId;
    if (!started.data.success || !sessionId) throw new Error('Daemon did not start the Session');
    const session = { baseUrl, token: seeded.token, sessionId, credentials };
    const initial = await readDecryptedSessionMetadataV2(session);
    if (!initial.selectedSecret) throw new Error('Expected the Session data key');
    await enqueueSessionPromptForScenario({
      ...session, secret: initial.selectedSecret, encryptionVariant: 'dataKey', text: `Hosted history probe ${agentId}`,
    });

    let remoteSessionId = '';
    await waitForApi(async () => {
      const { metadata } = await readDecryptedSessionMetadataV2(session);
      const reported = metadata[agentId === 'claude' ? 'claudeSessionId' : 'codexSessionId'];
      if (typeof reported !== 'string' || !reported) return false;
      remoteSessionId = reported;
      return true;
    }, { timeoutMs: 60_000, context: `${agentId} native identity published by the Session` });

    const row = () => list().then(rows => rows.find(candidate => candidate.remoteSessionId === remoteSessionId));
    await waitForApi(async () => Boolean(await row()), { timeoutMs: 30_000, context: `${agentId} native log visible in Storage` });
    const source = (await row())!.source;
    const rootTag = resolveExternalSessionIdentityTag({ machineId: seeded.machineId, agentId, remoteSessionId }, source.sourceKey);
    const rootClaimed = async () => {
      const response = await fetch(`${baseUrl}/v2/sessions/lookup-by-tags`, { method: 'POST', headers,
        body: JSON.stringify({ tags: [rootTag], matchExternalIdentity: true }), signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Tag lookup returned ${response.status}`);
      const result = await response.json() as { externalIdentities?: { sessionId: string; externalIdentityTag: string }[] };
      return result.externalIdentities?.some(match => match.sessionId === sessionId && match.externalIdentityTag === rootTag) === true;
    };
    await expect.poll(rootClaimed, { timeout: 15_000, interval: 500 }).toBe(true);
    await expect.poll(async () => (await row())?.linkedSessionId === sessionId, {
      timeout: 15_000, interval: 500, message: `${agentId} Storage row should link to the original Session`,
    }).toBe(true);

    const stopped = await daemonControlPostJson<{ status: string }>({
      port: computer.state.httpPort, path: '/stop-session', controlToken: computer.state.controlToken, body: { sessionId },
    });
    expect(stopped).toMatchObject({ status: 200, data: { status: 'stopped' } });
    const archived = await fetch(`${baseUrl}/v2/sessions/${sessionId}/archive`, {
      method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(60_000),
    });
    expect(archived.status).toBe(200);
    expect((await row())?.linkedSessionId).toBe(sessionId);

    if (agentId === 'claude') {
      const source = { kind: 'claudeConfig', configDir: claudeConfig } as const;
      const browse = async (browseSource: typeof source & { projectId?: string }) => {
        const reply = ExternalSessionsCandidatesListResponseSchema.parse(unwrapDataKeyRpcResult(await client.call(
          `${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST}`,
          { machineId: seeded.machineId, agentId, source: browseSource, limit: 20 },
        )));
        return reply.ok ? reply.candidates.find(candidate => candidate.remoteSessionId === remoteSessionId) : undefined;
      };
      const candidate = await browse(source);
      expect(candidate?.linkedSessionId).toBe(sessionId);
      const projectId = candidate?.linkData?.projectId;
      if (typeof projectId !== 'string') throw new Error('Expected the native Claude project selector');
      const scoped = { ...source, projectId };
      expect((await browse(scoped))?.linkedSessionId).toBe(sessionId);
      for (const linkSource of [source, scoped]) {
        const linked = ExternalSessionLinkEnsureResponseSchema.parse(unwrapDataKeyRpcResult(await client.call(
          `${seeded.machineId}:${RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE}`,
          { machineId: seeded.machineId, agentId, remoteSessionId, source: linkSource },
        )));
        expect(linked).toMatchObject({ ok: true, sessionId, created: false });
      }
      expect(await rootClaimed()).toBe(true);
    }
  }, 240_000);
});

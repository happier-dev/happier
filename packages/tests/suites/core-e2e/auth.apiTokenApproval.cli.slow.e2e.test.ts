import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
  ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1,
  AccountApiTokenSelfV1Schema,
  AccountApiTokensListActionOutputV1Schema,
  parseAccountApiTokenBearerV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { createRunDirs } from '../../src/testkit/runDir';

it.each(['approve', 'reject', 'waive'] as const)('settles an API-token create requested by the terminal (%s)', async (outcome) => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir('api-token-cli-approval');
  const bed = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
  const cliHome = await createTempDirHandle({ prefix: 'api-token-cli-home-' });
  try {
    const account = await bed.createAccount('api-token-owner');
    if (outcome === 'waive') {
      const policy = await account.executeAsPerson('actions.policy.set', {
        actionId: ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1, audience: 'cli', mode: 'allowed',
      });
      if (!policy.ok) throw new Error(`The App waiver was refused (${policy.errorCode})`);
      expect(readRecord(policy.result).mode).toBe('allowed');
    }
    await seedCliAuthForTestAccount({ cliHome: cliHome.path, serverUrl: bed.server.baseUrl,
      auth: account.terminal, mode: account.cliAuthMode });
    const env = sanitizeCliTestEnv({ ...process.env, CI: '1', NODE_OPTIONS: bed.sourceOptions,
      HAPPIER_HOME_DIR: cliHome.path, HAPPIER_SERVER_URL: bed.server.baseUrl, HAPPIER_WEBAPP_URL: bed.server.baseUrl,
      HAPPIER_TOKEN: undefined, HAPPIER_ACCOUNT_SETTINGS_MODE: 'blocking',
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' });
    const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    const child = spawn(launch.command, [...launch.args, 'auth', 'api-tokens', 'create', '--label', 'Approval replay', '--yes', '--json'],
      { cwd: launch.cwd, env: { ...env, ...launch.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    void closed.catch(() => {});
    // Keep the command's one-time output in memory. Assertions only expose typed status and IDs.
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text; });
    const stderr = createInterface({ input: child.stderr });
    async function readApprovalArtifactId(): Promise<string | null> {
      for await (const line of stderr) {
        if (!line.startsWith('{') || !line.includes('approval_request_created')) continue;
        const notice = readRecord(readRecord(JSON.parse(line)).data);
        if (notice.kind === 'approval_request_created' && notice.actionId === ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1
          && typeof notice.artifactId === 'string') return notice.artifactId;
      }
      return null;
    }
    const listTokens = async () => {
      const response = await fetchJson<unknown>(`${bed.server.baseUrl}${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}`, {
        method: 'POST', headers: { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' }, body: '{}',
      });
      expect(response.status).toBe(200);
      return AccountApiTokensListActionOutputV1Schema.parse(response.data).tokens;
    };
    try {
      const artifactId = await readApprovalArtifactId();
      if (outcome === 'waive') {
        expect(artifactId).toBeNull();
      } else {
        if (!artifactId) {
          await closed;
          const error = readRecord(readRecord(JSON.parse(stdout || '{}')).error);
          throw new Error(`Terminal settled before opening approval (${typeof error.code === 'string' ? error.code : 'no result'})`);
        }
        expect(await listTokens()).toHaveLength(0);
        const decision = await account.executeAsPerson('approval.request.decide', { artifactId, decision: outcome });
        if (!decision.ok) throw new Error(`The App decision was refused (${decision.errorCode})`);
        expect(readRecord(decision.result).status).toBe(outcome === 'approve' ? 'approved' : 'rejected');
      }
      const [exitCode] = await closed;
      const envelope = readRecord(JSON.parse(stdout || '{}'));
      if (outcome === 'reject') {
        expect(envelope.ok).toBe(false);
        expect(readRecord(envelope.error).code).toBe('approval_rejected');
        expect(await listTokens()).toHaveLength(0);
        return;
      }
      if (exitCode !== 0 || envelope.ok !== true) {
        const error = readRecord(envelope.error);
        throw new Error(`Terminal did not finish issuance (${typeof error.code === 'string' ? error.code : exitCode})`);
      }
      const data = readRecord(envelope.data);
      const parsed = typeof data.token === 'string' ? parseAccountApiTokenBearerV1(data.token) : null;
      if (!parsed) throw new Error('Terminal did not return a usable token');
      expect((await listTokens()).map((token) => token.tokenId)).toEqual([parsed.tokenId]);
      const authenticated = await fetchJson<unknown>(`${bed.server.baseUrl}${ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1}`, {
        headers: { Authorization: `Bearer ${data.token}` },
      });
      expect(authenticated.status).toBe(200);
      expect(AccountApiTokenSelfV1Schema.parse(authenticated.data)).toMatchObject({
        accountId: readAccountIdFromToken(account.auth.token), credentialId: parsed.tokenId, accountEncryptionMode: 'e2ee',
      });
    } finally {
      stderr.close();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed.catch(() => {});
      await launch.cleanup?.();
    }
  } finally {
    try { await bed.stop(); } finally { await cliHome.cleanup(); }
  }
}, 0);

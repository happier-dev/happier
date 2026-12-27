import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';

import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { readApiTokenGrantDenialMessageV1 } from '@happier-dev/protocol/auth/apiTokenGrantDenialReasonV1';

import { upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { createPlainSession } from '../../src/testkit/sessions';

const run = createRunDirs({ runLabel: 'tools-run-api-token' });
const exec = promisify(execFile);

it('runs a Session Action in a script with a sign-in, a full token, and a named token', async () => {
  const testDir = run.testDir('script');
  const home = await startProjectDaemonFixture({
    testDir,
    dbProvider: 'pglite',
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_SESSIONS_CODE_MODE__ENABLED: '1',
    },
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('script-owner', { encryptionMode: 'plain' });
  const machine = await home.enrollDaemon(owner, {
    env: { NODE_OPTIONS: `${home.sourceOptions} --conditions=happier-source` },
  });
  const cliEnv = {
    ...sanitizeCliTestEnv(machine.cliEnv),
    HAPPIER_ACTIVE_SERVER_ID: machine.cliServerId,
    HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'auto',
  };
  const cliLaunch = await resolveCliTestLaunchSpec({ testDir, env: cliEnv }, { preferSourceEntrypoint: true });
  onTestFinished(() => cliLaunch.cleanup?.());
  const baseUrl = home.actionServerApiUrl;
  const sessionId = await createPlainSession({
    baseUrl, token: owner.auth.token, tag: randomUUID(),
    metadata: { path: machine.workspaceDir, host: 'local', machineId: machine.target.machineId },
  });

  async function issueToken(grant: typeof API_TOKEN_FULL_GRANT_V1, label: string) {
    const accountId = readAccountIdFromToken(owner.auth.token);
    if (!accountId) throw new Error('Expected the Account ID');
    const tokenId = randomUUID();
    const storedLabel = await prepareCliPrivateLabel({
      endpoint: baseUrl, token: owner.auth.token, accountId, accountMode: 'plain', homeId: home.serverId,
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: label,
    });
    const response = await fetchJson<unknown>(baseUrl + ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tokenId, label: storedLabel, grant }),
    });
    expect(response.status, 'Create an API token').toBe(200);
    return AccountApiTokensCreateActionOutputV1Schema.parse(response.data).token;
  }

  async function runScript(code: string, token?: string) {
    const args = [...cliLaunch.args, 'tools', 'run', '--session-id', sessionId, '--code', code];
    const env = { ...cliEnv, ...cliLaunch.env, HAPPIER_TOKEN: token };
    const { stdout } = await exec(cliLaunch.command, args, { cwd: cliLaunch.cwd, env }).catch((error: unknown) => {
      if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string' && error.stdout.trim()) {
        return { stdout: error.stdout };
      }
      return { stdout: JSON.stringify({ startupError: error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : 'CLI startup failed' }) };
    });
    return JSON.parse(stdout.trim());
  }

  const rename = (title: string, token?: string) =>
    runScript(`return await happier.session.title.set({ title: ${JSON.stringify(title)} });`, token);
  const renamed = (title: string) => ({
    ok: true, result: { ok: true, sessionId, title, version: expect.any(Number) },
    calls: [{ operation: 'call', source: 'happier', tool: 'session.title.set', ok: true }],
  });
  const signedInResult = await rename('Signed-in title');
  expect.soft(signedInResult, JSON.stringify(signedInResult)).toMatchObject(renamed('Signed-in title'));

  const full = await issueToken(API_TOKEN_FULL_GRANT_V1, 'Full token');
  const named = await issueToken({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.title.set'] } }, 'Named token');
  const fullResult = await rename('Full token title', full);
  const namedResult = await rename('Named token title', named);
  expect.soft(fullResult, JSON.stringify(fullResult)).toMatchObject(renamed('Full token title'));
  expect.soft(namedResult, JSON.stringify(namedResult)).toMatchObject(renamed('Named token title'));
  const customResult = await runScript('return await mcp.records.lookup({});', full);
  expect.soft(customResult, JSON.stringify(customResult)).toMatchObject({
    ok: false, error: { message: expect.stringMatching(/API token.*Account.*MCP server/i) },
  });

  for (const token of [full, named]) {
    const headers = { authorization: `Bearer ${token}` };
    const [settings, catalog] = await Promise.all([
      fetchJson(baseUrl + '/v2/account/settings', { headers }),
      fetchJson(baseUrl + MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { headers }),
    ]);
    expect.soft(settings.status).toBe(403);
    expect.soft(catalog.status).toBe(403);
  }
  expect.soft(await runScript('return await happier.session.status.get({});', named)).toMatchObject({
    ok: false, error: { code: 'credential_scope_denied' },
  });
  const statusToken = await issueToken({
    ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.status.get'] },
  }, 'Status token');
  const message = readApiTokenGrantDenialMessageV1('action_not_granted', 'session.title.set');
  const refused = await rename('Out-of-scope title', statusToken);
  expect.soft(refused).toMatchObject({ ok: false, error: { code: 'credential_scope_denied', message } });

  const direct = await exec(cliLaunch.command, [
    ...cliLaunch.args, 'actions', 'invoke', 'session.title.set',
    '--session-id', sessionId, '--input-json', JSON.stringify({ title: 'Out-of-scope title' }),
  ], {
    cwd: cliLaunch.cwd,
    env: { ...cliEnv, ...cliLaunch.env, HAPPIER_TOKEN: statusToken },
  }).then(
    ({ stderr }) => ({ status: 0, stderr }),
    error => ({ status: error.code, stderr: error.stderr }),
  );
  expect.soft(direct.status).toBe(1);
  expect.soft(direct.stderr).toContain(message);
  await upsertPlainAccountSettingsV2({ baseUrl, token: owner.auth.token, settings: {
    actionsSettingsV1: { v: 1, actions: { 'session.title.set': { approvalRequiredSurfaces: ['api'] } } },
  } });
  const awaitingApproval = await rename('Needs approval', full);
  expect(awaitingApproval, JSON.stringify(awaitingApproval)).toMatchObject({
    ok: false, error: { code: 'approval_required' },
  });
});

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSessions';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';

import { createTestAuth } from '../../src/testkit/auth';
import { readTestHomeServerIdentityId, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { readDaemonState, startTestDaemon, stopDaemonFromHomeDir, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitForRegexInFile } from '../../src/testkit/waitForRegexInFile';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'daemon-refused-sign-in' });

it('keeps a computer with a verified Home descriptor up until a new sign-in takes over', async () => {
  const testDir = run.testDir('descriptor');
  const cliHome = join(testDir, 'computer');
  const port = await reserveAvailablePort();
  const server = await startServerLight({
    testDir, dbProvider: 'sqlite', port,
    extraEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
      HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
    },
  });
  const baseUrl = server.baseUrl;
  const env = {
    ...process.env, CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl,
    HAPPIER_HOME_CARRIER_POLICY: 'standard_only', HAPPIER_TOKEN: undefined,
  };
  let daemon: StartedDaemon | undefined;
  try {
    const account = await createTestAuth(baseUrl);
    const homeId = await readTestHomeServerIdentityId(baseUrl);
    const seeded = await seedCliAuthForTestAccount({
      cliHome, serverUrl: baseUrl, auth: account, mode: 'legacy', expectedHomeServerIdentityId: homeId,
    });
    const signOut = await fetchJson(`${baseUrl}${ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1}`, {
      method: 'POST', headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(signOut.status).toBe(200);
    expect((await fetchJson(`${baseUrl}/v1/auth/ping`, {
      headers: { Authorization: `Bearer ${seeded.token}` },
    })).status).toBe(401);

    const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    daemon = await startTestDaemon({ testDir: join(testDir, 'daemon'), happyHomeDir: cliHome, env, cliLaunchSpec: launch });
    expect(daemon.state).toMatchObject({
      httpPort: 0, machineControlReady: false, homeRoute: { carrier: null, waitingReason: 'sign_in_refused' },
    });
    const refusedPid = daemon.state.pid;

    const status = await promisify(execFile)(launch.command, [...launch.args, 'daemon', 'status'], {
      cwd: launch.cwd, env: { ...env, ...launch.env }, timeout: 45_000,
    });
    expect(status.stdout).toMatch(/Home connection:.*This computer must be signed in again/);
    const logPath = daemon.state.daemonLogPath;
    if (!logPath) throw new Error('Daemon did not publish its log path');
    await waitForRegexInFile({
      path: logPath, regex: /This computer must be signed in again/, timeoutMs: 10_000, context: 'waiting for a new sign-in',
    });
    const log = await readFile(logPath, 'utf8');
    expect(log.match(/This computer must be signed in again/g)).toHaveLength(1);
    expect(log).not.toContain('Machine registration unavailable; retrying');
    process.kill(refusedPid, 0);

    expect(await runCliJson({
      testDir, cliHomeDir: cliHome, serverUrl: baseUrl, webappUrl: baseUrl, env, cliLaunchSpec: launch,
      args: ['auth', 'login', '--secrets-json-stdin', '--yes', '--json'],
      label: 'replacement-sign-in', timeoutMs: 60_000,
      stdin: JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(account.accountSigningSeed) } }),
    })).toMatchObject({ ok: true });
    await expect.poll(async () => {
      const current = await readDaemonState(cliHome);
      return Boolean(current && current.pid === refusedPid && current.machineControlReady);
    }, { timeout: 60_000 }).toBe(true);
  } finally {
    await daemon?.stop().catch(() => {});
    await stopDaemonFromHomeDir(cliHome).catch(() => {});
    await server.stop();
  }
}, 300_000);

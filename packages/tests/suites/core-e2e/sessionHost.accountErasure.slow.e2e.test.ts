import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  ACCOUNT_ERASURE_CONFIRMATION_V1,
  ACCOUNT_ERASURE_HTTP_PATH_V1,
  AccountErasureResponseV1Schema,
} from '@happier-dev/protocol';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

async function readOwnedProcess(pid: number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[0] === 'Z' || fields[0] === 'X' ? null : fields[19];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

it.skipIf(process.platform !== 'linux')('ends the real Session host on its first authentication refusal after Account erasure', async () => {
  const testDir = createRunDirs({ runLabel: 'session-host-account-erasure' }).testDir('erasure-reconnect');
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
    advertiseRequestObservationEndpoint: true });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('host-account');
  const provider = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'provider'), captureEnvironmentKeys: [], logFullStdin: false });
  const machine = await fixture.enrollDaemon(account, { preserveRuntimeOnRestart: true, env: { HAPPIER_CLAUDE_PATH: provider.executablePath } });
  const session = await fixture.assertKnownGoodSessionControl(account, machine);
  const pid = session.metadata.hostPid;
  if (typeof pid !== 'number') throw new Error('Disposable Session did not publish its host PID');
  const start = await readOwnedProcess(pid);
  expect(start).toBeTruthy();
  onTestFinished(async () => {
    if (!start || await readOwnedProcess(pid) !== start) return;
    // The test intentionally stopped the daemon without its normal descendant cleanup.
    process.kill(pid, 'SIGTERM');
    await waitFor(async () => await readOwnedProcess(pid) !== start,
      { timeoutMs: 20_000, context: 'cleanup of the owned Session host' });
  });
  console.info('[erasure-witness] owned PIDs', { host: pid, daemon: machine.daemon.state.pid });

  const logs = join(machine.homeDir, 'logs');
  const readHostDiagnostic = async (test: (line: string) => boolean) => {
    for (const name of await readdir(logs)) {
      if (!name.endsWith(`-pid-${pid}.log`)) continue;
      const log = await readFile(join(logs, name), 'utf8').catch(() => '');
      if (log.split('\n').some(test)) return true;
    }
    return false;
  };
  await waitFor(() => readHostDiagnostic(line => line.includes('Session socket connection state') && line.includes('online')),
    { timeoutMs: 30_000, context: 'host had an authenticated Session socket before daemon stop' });
  const daemonStart = await readOwnedProcess(machine.daemon.state.pid);
  const stop = await fetch(`http://127.0.0.1:${machine.daemon.state.httpPort}/stop`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-happier-daemon-token': machine.daemon.state.controlToken ?? '' },
    body: JSON.stringify({ stopSessions: false }),
  });
  expect(stop.ok).toBe(true);
  await waitFor(async () => await readOwnedProcess(machine.daemon.state.pid) !== daemonStart,
    { timeoutMs: 30_000, context: 'disposable daemon exited by normal Stop' });
  expect(await readOwnedProcess(pid)).toBe(start);

  const headers = { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' };
  const erase = await fetch(`${fixture.server.baseUrl}${ACCOUNT_ERASURE_HTTP_PATH_V1}`, {
    method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
  });
  expect(erase.status).toBe(200);
  expect(AccountErasureResponseV1Schema.parse(await erase.json())).toEqual({ status: 'deleted' });
  const { status } = await fetch(`${fixture.server.baseUrl}/v1/auth/ping`, { headers });
  expect(status).toBe(401);
  console.info('[erasure-witness] erased Account readback', { status, host: pid });

  const proxy = fixture.requestProxy!;
  const refusedContact = () => proxy.entries().some(entry => entry.path === '/v1/auth/ping' && entry.statusCode === 401);
  console.info('[erasure-witness] waiting for ordinary Session host reconnect');
  const observedNaturally = await waitFor(refusedContact, { timeoutMs: 5_000, context: 'natural authentication refusal' })
    .then(() => true, () => false);
  if (!observedNaturally) {
    console.info('[erasure-witness] no host authentication ping after erasure; drop the disposable ingress connections');
    proxy.dropConnections();
  }
  await expect.poll(refusedContact, { timeout: 30_000, message: 'existing reconnect receives a real Home authentication 401' }).toBe(true);
  console.info('[erasure-witness] observed host authentication refusal', { observedNaturally });
  await expect.poll(() => readOwnedProcess(pid), {
    timeout: 20_000, message: 'auth_failed settles and exits the exact Session host after erasure',
  }).not.toBe(start);
  expect(await readHostDiagnostic(line => line.includes('account_access_revoked'))).toBe(true);
}, 0);

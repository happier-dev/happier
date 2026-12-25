import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { getAdapter } from 'axios';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';

import axios from '@/api/client/credentialAxios';
import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentialsForServerId } from '@/persistence';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { handleAuthEmailNativeCommand } from './nativeEmail';

// Stopping and starting the Happier process is the OS boundary.
const daemon = vi.hoisted(() => ({ stop: vi.fn(), restart: vi.fn() }));
vi.mock('@/daemon/controlClient', async importOriginal => ({ ...await importOriginal<typeof import('@/daemon/controlClient')>(), stopDaemon: daemon.stop }));
vi.mock('@/daemon/restartDaemonAndWait', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/restartDaemonAndWait')>(), restartDaemonAndWait: daemon.restart }));
beforeEach(() => { daemon.stop.mockReset().mockResolvedValue({ status: 'not_running' }); daemon.restart.mockReset().mockResolvedValue({ ok: true }); });

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
const originalAdapter = axios.defaults.adapter;
afterEach(() => { axios.defaults.adapter = originalAdapter; process.exitCode = undefined; vi.restoreAllMocks(); env.restore(); reloadConfiguration(); });

const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'unconfirmed-owner';

// Only this command holds the recovery key, so nothing on this computer can confirm its keys to the Home later.
it.each(['confirmed', 'refused', 'unreachable'] as const)('says whether Sessions can start here when the confirmation is %s', async outcome => {
  await withTempDir('recovery-login-unconfirmed-', async dir => {
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const home = await startReplacedRecoveryHome({ homeId, accountId, account });
    onTestFinished(async () => { await home.close(); });
    env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])) });
    reloadConfiguration();

    const confirms = (url: string) => [...home.state.machines.keys()]
      .some(machineId => new URL(url).pathname === buildMachineContentRootUpgradePathV1(machineId));
    const send = getAdapter(originalAdapter);
    let attempts = 0;
    axios.defaults.adapter = async config => {
      const url = axios.getUri(config);
      if (!confirms(url)) return send(config);
      const answer = (status: number, data: unknown) => ({ status, statusText: '', headers: {}, config, data });
      if (config.method === 'get') return answer(200, { enrollment: account.currentness.signedXWingRecipient, slot: null });
      attempts += 1;
      if (outcome === 'unreachable') throw new Error('socket hang up');
      return outcome === 'refused' ? answer(403, { error: 'forbidden' }) : answer(200, { phase: 'ready' });
    };

    const login = async (flags: readonly string[]) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const printed: string[] = [];
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, encodingOrCb, cb) => {
        printed.push(String(chunk));
        (typeof encodingOrCb === 'function' ? encodingOrCb : cb)?.();
        return true;
      }) as typeof process.stdout.write);
      try {
        await handleAuthEmailNativeCommand(['recovery-key', 'login', '--key', formatRecoveryKey(account.current, account.locator),
          '--server-url', home.origin, '--persist', ...flags]);
        return [...printed, ...log.mock.calls.map(call => call.join(' '))].join('\n');
      } finally { log.mockRestore(); write.mockRestore(); }
    };

    const said = await login([]);
    const json = JSON.parse(await login(['--force', '--keep-machine-id', '--json'])) as { ok: boolean; data: Record<string, unknown> };
    expect(attempts).toBe(2);
    // The sign-in itself is good either way, and stays.
    expect(json).toMatchObject({ ok: true, data: { accountId, machineId: expect.any(String) } });
    expect((await readStoredCredentialsForServerId(configuration.activeServerId))?.encryption?.type).toBe('rotatedContent');
    if (outcome === 'confirmed') {
      expect(said).toContain('successful');
      expect(json.data).not.toHaveProperty('warning');
      return;
    }
    expect(said).not.toContain('successful');
    expect(said).toContain('happier auth recovery-key login --force --keep-machine-id');
    expect(json.data.warning).toEqual({ code: 'session-content-root-upgrade-pending',
      message: expect.stringContaining('happier auth recovery-key login --force --keep-machine-id') });
  });
}, 120_000);

it.each([
  { before: 'running', after: 'running' },
  { before: 'running', after: 'off' },
  { before: 'off', after: 'off' },
] as const)('leaves Happier $after when it was $before before the computer paired again', async ({ before, after }) => {
  await withTempDir('recovery-login-running-', async dir => {
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const home = await startReplacedRecoveryHome({ homeId, accountId, account });
    onTestFinished(async () => { await home.close(); });
    env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])) });
    reloadConfiguration();
    const token = async () => (await readStoredCredentialsForServerId(configuration.activeServerId))?.token;
    const login = (flags: readonly string[]) => handleAuthEmailNativeCommand(['recovery-key', 'login',
      '--key', formatRecoveryKey(account.current, account.locator), '--server-url', home.origin, '--persist', '--json', ...flags]);
    const printed: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, encodingOrCb, cb) => {
      printed.push(String(chunk));
      (typeof encodingOrCb === 'function' ? encodingOrCb : cb)?.();
      return true;
    }) as typeof process.stdout.write);
    const told = vi.spyOn(console, 'error').mockImplementation(() => {});

    await login([]);
    expect(daemon.stop).not.toHaveBeenCalled();
    const firstToken = await token();
    const seen: unknown[] = [];
    daemon.stop.mockImplementation(async () => { seen.push(['stop', await token()]);
      return before === 'running' ? { status: 'stopped', method: 'graceful' } : { status: 'not_running' }; });
    daemon.restart.mockImplementation(async () => { seen.push(['start', await token()]); return { ok: after === 'running' }; });
    printed.length = 0;
    await login(['--force', '--keep-machine-id']);

    // The replaced sign-in is never used by a running Happier, and only the saved new one starts it again.
    const newToken = await token();
    expect(newToken).not.toBe(firstToken);
    expect(seen).toEqual([['stop', firstToken], ...(before === 'running' ? [['start', newToken]] : [])]);
    expect(JSON.parse(printed.join(''))).toMatchObject({ ok: true, data: { accountId } });
    expect(process.exitCode ?? 0).toBe(0);
    const said = told.mock.calls.flat().join('\n');
    if (before === 'running' && after === 'off') expect(said).toContain('happier daemon start');
    else expect(said).toBe('');
  });
}, 120_000);

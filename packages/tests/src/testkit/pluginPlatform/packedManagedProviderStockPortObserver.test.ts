import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  startPackedManagedProviderStockPortObserver,
} from '../../plugin-platform/packedManagedProviderComposedRuntime';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn), spawnSync: vi.fn(actual.spawnSync) };
});

const stops: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(stops.splice(0).map(async (stop) => await stop()));
});

describe('packed managed Provider stock-port OS boundary', () => {
  it('passively observes an owned client process without owning the listener', async () => {
    const target = createServer();
    target.listen(0, '127.0.0.1');
    await once(target, 'listening');
    stops.push(async () => {
      const closed = once(target, 'close').catch(() => undefined);
      target.close();
      await closed;
    });
    const address = target.address();
    if (!address || typeof address === 'string') {
      throw new Error('stock-port observer target did not bind');
    }
    const observer = await startPackedManagedProviderStockPortObserver({
      port: address.port,
    });
    stops.push(async () => {
      await observer.stop();
    });

    const client = spawn(process.execPath, [
      '-e',
      [
        "const { connect } = require('node:net');",
        `const socket = connect(${address.port}, '127.0.0.1');`,
        "socket.once('connect', () => process.stdout.write('connected\\n'));",
        'setInterval(() => {}, 1_000);',
      ].join(''),
    ], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    if (!client.pid || !client.stdout) {
      throw new Error('stock-port observer client did not start');
    }
    stops.push(async () => {
      if (client.exitCode === null) client.kill();
      if (client.exitCode === null) await once(client, 'exit');
    });
    observer.observeOwnedProcess(client.pid);
    await once(client.stdout, 'data');
    const observed = await observer.snapshot();

    expect(observed.ownedConnectionAttemptCount).toBeGreaterThan(0);
    expect(observed.observedOwnedPids).toContain(client.pid);
    expect(observed.observedOwnedPids).not.toContain(process.pid);
  }, 20_000);

  it('counts only the exact, owned connection in Windows netstat output', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const port = 8317;
    const clientPid = 27101;
    const listenerPid = 27102;
    const netstatOutput = [
      'Active Connections',
      '  Proto  Local Address          Foreign Address        State           PID',
      `  TCP    127.0.0.1:56000        127.0.0.1:${port}        ESTABLISHED     ${clientPid}`,
      `  TCP    127.0.0.1:${port}         127.0.0.1:56000       ESTABLISHED     ${listenerPid}`,
      `  TCP    127.0.0.1:${port}         0.0.0.0:0             LISTENING       ${clientPid}`,
      `  TCP    127.0.0.1:56001        127.0.0.1:${port}0       ESTABLISHED     ${clientPid}`,
    ].join('\r\n');
    // Only the Windows command boundary is simulated. The observer owns
    // row decoding, PID attribution, and the snapshot from those inputs.
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.mocked(spawn).mockImplementation((command, args, options) => command.endsWith('netstat.exe')
      ? actual.spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(netstatOutput)})`], options)
      : actual.spawn(command, args, options));
    vi.mocked(spawnSync).mockImplementation((command, args, options) => command === 'powershell.exe'
      ? actual.spawnSync(process.execPath, ['-e', `process.stdout.write('[]')`], options)
      : actual.spawnSync(command, args, options));
    try {
      const observer = await startPackedManagedProviderStockPortObserver({ port, initialOwnedPids: [clientPid] });
      expect(await observer.stop()).toEqual({ ownedConnectionAttemptCount: 1, observedOwnedPids: [clientPid] });
    } finally {
      vi.mocked(spawn).mockReset();
      vi.mocked(spawnSync).mockReset();
      Object.defineProperty(process, 'platform', { value: platform });
    }
  });
});

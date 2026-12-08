import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { once } from 'node:events';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { ensureExecutionHostServiceTunnel } from './service_tunnel.mjs';

// The incident was a macOS lsof observation taking 2.6s while the tunnel
// privately cut it off at 1s. Substitute only that OS command; keep the actual
// forwarder, port ownership owner and tunnel lifecycle in this test.
test('service tunnel accepts a slow successful macOS listener observation', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'service-tunnel-listener-' });
  const echo = net.createServer((socket) => socket.pipe(socket));
  echo.listen(0, '127.0.0.1');
  await once(echo, 'listening');
  t.after(() => new Promise((resolve) => echo.close(resolve)));
  const targetPort = echo.address().port;
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const listenPort = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));

  // The OS command boundary reports its candidate PID after the former
  // cutoff. The TCP round-trip below independently verifies the real forwarder.
  await writeFile(fixture.path('lsof'), `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = '-p' ]; then
    /bin/sleep 1.5
    printf '%s\\n' "$2"
    exit 0
  fi
  shift
done
exit 1
`, { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${fixture.path('')}:${previousPath}`;
  t.after(() => { process.env.PATH = previousPath; });

  const profile = {
    version: 2, mode: 'managed-lima', activation: 'active', instance: 'listener-test',
    limaHome: fixture.path('lima'),
    workspaces: [{ id: '0.3', guestDir: '/home/guest/repo', hostSourceDir: '/Users/test/repo', hostMirrorDir: '/Users/test/mirror' }],
  };
  const executor = {
    async capture() {
      return { exitCode: 0, err: '', out: [
        'stackName=listener-test', `serverPort=${listenPort}`, 'expoPort=',
        JSON.stringify({
          stackName: 'listener-test', ports: { server: listenPort },
          placement: { server: 'mac-host' },
          remoteTargets: { 'mac-host': {
            repoDir: '/Users/test/mirror', status: 'running', services: { server: true },
            servicePorts: { server: targetPort }, serviceStatus: { server: 'running' },
          } },
        }),
      ].join('\n') };
    },
  };
  const result = await ensureExecutionHostServiceTunnel({
    profile, workspaceId: '0.3', executor,
    env: { HAPPIER_STACK_HOME_DIR: fixture.path('home') },
  });
  const state = JSON.parse(await readFile(result.statePath, 'utf8'));
  t.after(() => { try { process.kill(state.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } });
  assert.equal(result.status, 'running');
  const client = net.createConnection({ host: '127.0.0.1', port: listenPort });
  t.after(() => client.destroy());
  await once(client, 'connect');
  client.write('forwarded');
  const [response] = await once(client, 'data');
  assert.equal(response.toString(), 'forwarded');
  client.destroy();
});

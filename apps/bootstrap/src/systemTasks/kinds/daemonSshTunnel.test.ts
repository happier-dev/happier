import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSystemTaskRegistry, executeSystemTask } from '@happier-dev/cli-common/systemTasks';
import { SSH_TUNNEL_SYSTEM_TASK_KINDS } from '@happier-dev/protocol/ssh/tunnels';
import { expect, it, onTestFinished, vi } from 'vitest';

import { createDaemonSshTunnelRegistryEntries } from './daemonSshTunnel.js';

it.skipIf(process.platform === 'win32').each([
  { explicit: false, fail: false },
  { explicit: false, fail: true },
  { explicit: true, fail: false },
])('passes an identity file to the CLI and cleans up a saved key ($explicit/$fail)', async ({ explicit, fail }) => {
  const directory = await mkdtemp(join(tmpdir(), 'hsetup-tunnel-test-'));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });
  const cli = join(directory, 'happier');
  const openedPath = join(directory, 'opened-path');
  const explicitFile = join(directory, 'local-identity');
  const fileMaterial = 'test-only-file-identity';
  const savedMaterial = 'test-only-saved-identity';
  await writeFile(explicitFile, fileMaterial);
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const spec = JSON.parse(fs.readFileSync(0, 'utf8'));
const ssh = spec.params.ssh;
const path = ssh.identityFile;
const expectedFile = ${JSON.stringify(explicit ? explicitFile : null)};
const expectedMaterial = ${JSON.stringify(explicit ? fileMaterial : savedMaterial)};
const taskId = 'installed-cli-task';
const fail = (code, message) => {
  process.stdout.write(JSON.stringify({ protocolVersion: 1, taskId, ok: false, error: { code, message } }));
  process.exitCode = 1;
};
if (ssh.identityPrivateKey !== undefined || !path || (expectedFile && path !== expectedFile)
    || fs.readFileSync(path, 'utf8').trim() !== expectedMaterial
    || (!expectedFile && (fs.statSync(path).mode & 0o777) !== 0o600)) {
  fail('invalid_identity', 'The CLI did not receive the expected identity file.');
} else {
  fs.writeFileSync(${JSON.stringify(openedPath)}, path);
  if (${fail}) fail('tunnel_failed', 'The local daemon could not open the tunnel.');
  else process.stdout.write(JSON.stringify({ protocolVersion: 1, taskId, ok: true, data: { ok: true } }));
}
`);
  await chmod(cli, 0o700);
  vi.stubEnv('HAPPIER_BOOTSTRAP_CLI_PATH', cli);

  const events: unknown[] = [];
  const result = await executeSystemTask({
    spec: { protocolVersion: 1, kind: SSH_TUNNEL_SYSTEM_TASK_KINDS.ensure, params: {
      ssh: { target: 'dev@host.example', auth: 'keyfile', identityPrivateKey: savedMaterial,
        ...(explicit ? { identityFile: explicitFile } : {}) },
      purpose: 'remote-host-access', remoteHost: '127.0.0.1', remotePort: 3005,
    } },
    registry: createSystemTaskRegistry(createDaemonSshTunnelRegistryEntries()),
    taskId: 'desktop-task',
    emitEvent: event => { events.push(event); },
  });
  expect(result).toMatchObject(fail ? { ok: false, error: { code: 'tunnel_failed' } } : { ok: true });
  expect(JSON.stringify({ result, events })).not.toContain(savedMaterial);
  const usedPath = await readFile(openedPath, 'utf8');
  if (explicit) {
    expect(usedPath).toBe(explicitFile);
    await expect(readFile(explicitFile, 'utf8')).resolves.toBe(fileMaterial);
  } else {
    await expect(readFile(usedPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

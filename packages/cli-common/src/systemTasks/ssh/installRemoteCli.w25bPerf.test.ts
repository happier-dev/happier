import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveHomeTarget } from '../../homeTarget/homeTarget.js';
import { installRemoteCli } from './installRemoteCli.js';
import { buildDedicatedDaemonAccountCommand } from './remoteBootstrapCommandBuilder.js';

describe('installRemoteCli W25-B dedicated-daemon preflight cost contract', () => {
  it('merges the Linux platform guard into buildDedicatedDaemonAccountCommand so dedicated install runs 1 pre-install exec instead of 2', async () => {
    const preInstallCommands: string[] = [];
    let installed = false;
    const homeTarget = await resolveHomeTarget({
      input: { kind: 'https_url', url: 'https://home.example' },
      readSavedProfile: async () => null,
    });
    const result = await installRemoteCli({
      channel: 'stable',
      bootstrap: {
        parsed: {
          relay: { relayUrl: 'https://home.example' },
          homeTarget,
          managedEnrollment: {
            homeId: 'srv_test',
            managedId: 'm1',
            expectedIntentRevision: 1,
            requestId: 'req-w25b',
            controller: { machineId: 'c1', installationId: 'i1' },
            resource: { contributionRef: { pluginId: 'test.plugin', localId: 'vm' }, schemaVersion: 1, value: {} },
          },
          enrollmentIdentity: {
            kind: 'dedicatedDaemonUser',
            username: 'happier',
            serviceMode: 'user',
            role: 'server',
            adminAccessAtCreation: 'none',
          },
          ssh: { target: 'root@server', auth: 'agent' },
        },
        context: {
          taskId: 'w25b-dedicated',
          emit: () => {},
          prompt: async () => { throw new Error('Unexpected prompt'); },
        },
        createPromptId: () => 'unused',
        prepareManagedBootstrap: async () => {},
      },
      transport: {
        install: async () => {
          installed = true;
          return { binaryPath: '/opt/happier/cli/current/happier' };
        },
        exec: async ({ command }) => {
          if (!installed) preInstallCommands.push(command);
          if (command === 'uname -s') return { status: 0, stdout: 'Linux\n', stderr: '' };
          if (command.includes('useradd')) return { status: 0, stdout: '', stderr: '' };
          return { status: 0, stdout: '', stderr: '' };
        },
      },
    });
    expect(result).toEqual({ binaryPath: '/opt/happier/cli/current/happier' });
    // Before: 2 pre-install execs ('uname -s' + buildDedicatedDaemonAccountCommand()). After: 1.
    expect(preInstallCommands).toHaveLength(1);
    expect(preInstallCommands[0]).toContain('uname -s');
    expect(preInstallCommands[0]).toContain('useradd');
  });

  it.skipIf(process.platform === 'win32')('refuses non-Linux inside buildDedicatedDaemonAccountCommand before invoking sudo', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w25b-dedicated-os-'));
    try {
      const bin = join(root, 'bin');
      await mkdir(bin);
      await writeFile(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n');
      await writeFile(join(bin, 'sudo'), '#!/bin/sh\necho sudo_should_not_run >&2\nexit 99\n');
      await writeFile(join(bin, 'id'), '#!/bin/sh\necho 1000\n');
      await chmod(join(bin, 'uname'), 0o755);
      await chmod(join(bin, 'sudo'), 0o755);
      await chmod(join(bin, 'id'), 0o755);

      const res = spawnSync('/bin/sh', ['-c', buildDedicatedDaemonAccountCommand()], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
      expect(res.status).toBe(1);
      expect(res.stdout.trim()).toBe('dedicated_identity_unsupported');
      expect(res.stderr).toBe('');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

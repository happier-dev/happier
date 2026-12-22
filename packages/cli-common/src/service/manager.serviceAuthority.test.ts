import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { planServiceAction } from './manager.js';

describe('planServiceAction (durable service authority)', () => {
  it.each([
    ['systemd-user', 'systemctl', ['--user', 'disable', '--now', 'happier-server.service']],
    ['systemd-system', 'systemctl', ['disable', '--now', 'happier-server.service']],
  ] as const)('quarantines %s by disabling and stopping the unit', (backend, cmd, args) => {
    const plan = planServiceAction({
      backend,
      action: 'quarantine',
      label: 'happier-server',
      definitionPath: '/tmp/happier-server.service',
    });

    expect(plan.commands).toEqual([expect.objectContaining({ cmd, args })]);
  });

  it('quarantines launchd by disabling and booting out the service', () => {
    const plan = planServiceAction({
      backend: 'launchd-user',
      action: 'quarantine',
      label: 'happier-server',
      definitionPath: '/Users/alice/Library/LaunchAgents/happier-server.plist',
      uid: 501,
    });

    expect(plan.commands).toEqual([
      expect.objectContaining({ cmd: 'launchctl', args: ['disable', 'gui/501/happier-server'] }),
      expect.objectContaining({ cmd: 'launchctl', args: ['bootout', 'gui/501', '/Users/alice/Library/LaunchAgents/happier-server.plist'] }),
      expect.objectContaining({ cmd: 'launchctl', args: ['remove', 'happier-server'] }),
    ]);
  });

  it('quarantines Windows by disabling the scheduled task before stopping its process tree', () => {
    const plan = planServiceAction({
      backend: 'schtasks-user',
      action: 'quarantine',
      label: 'happier-server',
      taskName: 'Happier\\happier-server',
      definitionPath: 'C:\\Users\\alice\\.happier\\services\\happier-server.ps1',
    });

    expect(plan.commands).toHaveLength(2);
    expect(plan.commands[0]).toMatchObject({ cmd: 'powershell.exe' });
    expect(plan.commands[0]?.args.at(-1)).toContain('Disable-ScheduledTask');
    expect(plan.commands[1]?.args.at(-1)).toContain('Stop-ScheduledTask');
  });

  it('activates Windows by enabling the scheduled task before running it', () => {
    const plan = planServiceAction({
      backend: 'schtasks-user',
      action: 'activate',
      label: 'happier-server',
      taskName: 'Happier\\happier-server',
      definitionPath: 'C:\\Users\\alice\\.happier\\services\\happier-server.ps1',
    });

    expect(plan.commands).toHaveLength(2);
    expect(plan.commands[0]).toMatchObject({ cmd: 'powershell.exe' });
    expect(plan.commands[0]?.args.at(-1)).toContain('Enable-ScheduledTask');
    expect(plan.commands[1]).toEqual({ cmd: 'schtasks', args: ['/Run', '/TN', 'Happier\\happier-server'] });
  });
});

describe('applyServicePlan (launchd restart)', () => {
  it.each([
    { backend: 'launchd-user', uid: 501, domain: 'gui/501' },
    { backend: 'launchd-system', uid: 0, domain: 'system' },
  ] as const)('loads the replacement plist after the old $backend process exits', async ({ backend, uid, domain }) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-launchd-restart-'));
    const label = 'happier-server';
    const target = `${domain}/${label}`;
    const definitionPath = join(home, `${label}.plist`);
    const pid = 123;
    const ok = { status: 0, stdout: '', stderr: '' };
    let loadedDefinition = '';
    let bootedOut = false;
    let oldProcessExited = false;

    vi.resetModules();
    vi.doMock('node:child_process', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:child_process')>();
      return {
        ...actual,
        spawnSync: (command: string, args: readonly string[]) => {
          expect(command).toBe('launchctl');
          if (args[0] === 'print' && args[1] === target) {
            return { ...ok, stdout: `state = running\npid = ${pid}\n` };
          }
          if (args[0] === 'bootout' && args[1] === target) {
            bootedOut = true;
            return ok;
          }
          if (args[0] === 'bootstrap' && args[1] === domain && args[2] === definitionPath) {
            if (!oldProcessExited) return { ...ok, status: 1, stderr: 'Old service process is still running' };
            loadedDefinition = readFileSync(definitionPath, 'utf8');
            return ok;
          }
          if ((args[0] === 'enable' && args[1] === target)
            || (args[0] === 'kickstart' && args[1] === '-k' && args[2] === target)) return ok;
          throw new Error(`Unexpected launchctl call: ${args.join(' ')}`);
        },
        execFile: (command: string, args: readonly string[], _options: unknown, callback: (error: null, stdout: string, stderr: string) => void) => {
          expect([command, ...args]).toEqual(['/usr/bin/caffeinate', '-w', String(pid)]);
          expect(bootedOut).toBe(true);
          const observer = new EventEmitter();
          queueMicrotask(() => {
            oldProcessExited = true;
            callback(null, '', '');
            observer.emit('close', 0);
          });
          return observer;
        },
      };
    });

    try {
      const executable = process.platform === 'win32' ? 'launchctl.exe' : 'launchctl';
      await writeFile(join(home, executable), '', { mode: 0o755 });
      vi.stubEnv('PATH', [home, process.env.PATH].join(delimiter));
      const { applyServicePlan, buildServiceDefinition, planServiceAction } = await import('./manager.js');
      const definition = (nonce: string) => buildServiceDefinition({
        backend,
        homeDir: home,
        spec: { label, programArgs: ['/opt/happier/happier-server'], env: { TEST_RESTART_NONCE: nonce } },
      }).contents;
      loadedDefinition = definition('previous-nonce');
      await writeFile(definitionPath, loadedDefinition);

      await applyServicePlan(planServiceAction({
        backend,
        action: 'restart',
        label,
        uid,
        definitionPath,
        definitionContents: definition('replacement-nonce'),
      }));

      expect(readFileSync(definitionPath, 'utf8')).toContain('replacement-nonce');
      expect(loadedDefinition).toContain('replacement-nonce');
    } finally {
      vi.unstubAllEnvs();
      vi.doUnmock('node:child_process');
      vi.resetModules();
      await rm(home, { recursive: true, force: true });
    }
  });
});

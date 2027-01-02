import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveFirstPartyInstallLayout } from '@happier-dev/cli-common/firstPartyRuntime';

import { planDaemonServiceInstall, planDaemonServiceLifecycle, planDaemonServiceUninstall } from './plan';

describe('daemon service lifecycle planning for Windows system services', () => {
  it('restart waits until the old process has ended', () => {
    const plan = planDaemonServiceLifecycle({
      platform: 'win32',
      mode: 'system',
      action: 'restart',
      channel: 'stable',
      instanceId: 'company',
      userHomeDir: 'C:\\Users\\test',
      happierHomeDir: 'C:\\ProgramData\\happier',
    });

    expect(plan.commands).toEqual([
      { cmd: 'powershell.exe', args: expect.arrayContaining([expect.stringContaining('$taskName = "happier-daemon.company"')]) },
      { cmd: 'schtasks', args: ['/Run', '/TN', 'Happier\\happier-daemon.company'] },
    ]);
  });
});

it('plans Windows alpha user-service install, update and removal without targeting stable', () => {
  const userHomeDir = 'C:\\Users\\test';
  const planFor = (channel: 'alpha' | 'stable') => {
    const layout = resolveFirstPartyInstallLayout({
      componentId: 'happier-cli', channel, processEnv: { HOME: userHomeDir, USERPROFILE: userHomeDir },
    });
    const scope = {
      platform: 'win32', mode: 'user', targetMode: 'default-following', instanceId: 'default',
      channel, userHomeDir, happierHomeDir: layout.happyHomeDir,
    } as const;
    const installOptions = {
      ...scope, serverUrl: 'https://api.example.test', webappUrl: 'https://app.example.test',
      publicServerUrl: 'https://api.example.test', entryPath: '',
    };
    const install = planDaemonServiceInstall({ ...installOptions, nodePath: win32.join(layout.installRoot, 'v1', 'happier.exe') });
    const update = planDaemonServiceInstall({ ...installOptions, nodePath: win32.join(layout.installRoot, 'v2', 'happier.exe') });
    const restart = planDaemonServiceLifecycle({ ...scope, action: 'restart' });
    const remove = planDaemonServiceUninstall(scope);
    return { install, update, restart, remove };
  };

  const stable = planFor('stable');
  const alpha = planFor('alpha');
  const alphaPath = win32.join(userHomeDir, '.happier-alpha', 'services', 'happier-daemon-alpha.default.ps1');
  expect(alpha.install.files.map(file => file.path)).toEqual([alphaPath]);
  expect(alpha.update.files.map(file => file.path)).toEqual([alphaPath]);
  expect(alpha.remove.filesToRemove).toEqual([alphaPath]);
  expect(alpha.update.files[0]?.content).toContain('\\v2\\happier.exe');

  const alphaCommands = [alpha.install, alpha.update, alpha.restart, alpha.remove]
    .map(plan => plan.commands.flatMap(command => command.args.map(arg => arg.toLowerCase())));
  const alphaEffects = [
    ...[alpha.install, alpha.update].flatMap(plan => [
      ...plan.files.flatMap(file => [file.path, file.content]),
      ...(plan.copies ?? []).map(copy => copy.destinationPath),
    ]),
    ...(alpha.remove.removals ?? []).map(removal => removal.path),
    ...alphaCommands.flat(),
  ].join('\n').toLowerCase();
  expect(stable.install.files.map(file => file.path)).toEqual([
    win32.join(userHomeDir, '.happier', 'services', 'happier-daemon.default.ps1'),
  ]);
  for (const path of stable.remove.filesToRemove) {
    const label = win32.basename(path, '.ps1');
    expect(alphaEffects).not.toContain(path.toLowerCase());
    expect(alphaCommands.flat()).not.toContain(`happier\\${label}`);
    expect(alphaEffects).not.toContain(`'${label}'`);
  }
  for (const removal of stable.remove.removals ?? []) {
    expect(alphaEffects).not.toContain(removal.path.toLowerCase());
  }
  for (const args of alphaCommands) {
    expect(args.join('\n')).toContain('happier-daemon-alpha.default');
  }
});

import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('RelayHostEngine (remote launchd control)', () => {
  it.each([
    { os: 'linux', legacyOnly: true },
    { os: 'darwin', legacyOnly: true },
    { os: 'linux', legacyOnly: false },
    { os: 'darwin', legacyOnly: false },
  ] as const)('stops the preview service reported by status on $os (legacy only: $legacyOnly)', async ({ os, legacyOnly }) => {
    const { createRelayHostEngine } = await import('./relayHostEngine.js');
    const remoteHome = '/home/remote';
    const expectedService = legacyOnly ? 'happier-server' : 'happier-server-preview';
    let active = true;
    const engine = createRelayHostEngine({
      resolveRemoteReleaseTarget: async () => ({ os, arch: os === 'linux' ? 'x64' : 'arm64' }),
      runRemoteText: async ({ remoteCommand }) => {
        if (remoteCommand.startsWith('printf')) return { status: 0, stdout: remoteHome, stderr: '' };
        const service = remoteCommand.includes('happier-server-preview') ? 'happier-server-preview' : 'happier-server';
        const exists = service === 'happier-server' || !legacyOnly;
        if (remoteCommand.includes('cat ') && /[.](service|plist)/u.test(remoteCommand)) {
          const directory = `${remoteHome}/.happier/self-host${service === expectedService ? '-preview' : ''}`;
          const stdout = os === 'linux'
            ? `[Service]\nWorkingDirectory=${directory}\n`
            : `<key>WorkingDirectory</key><string>${directory}</string>`;
          return { status: exists ? 0 : 1, stdout: exists ? stdout : '', stderr: '' };
        }
        if (remoteCommand.includes('systemctl --user show') || remoteCommand.includes('launchctl list')) {
          const running = exists && (service !== expectedService || active);
          return {
            status: os === 'linux' || running ? 0 : 1,
            stdout: `LoadState=${exists ? 'loaded' : 'not-found'}\nUnitFileState=enabled\nActiveState=${running ? 'active' : 'inactive'}\n`,
            stderr: '',
          };
        }
        if (remoteCommand.includes('systemctl --user stop') || remoteCommand.includes('launchctl unload')) {
          if (!exists) return { status: 1, stdout: '', stderr: 'Service is not installed' };
          if (service === expectedService) active = false;
        }
        return { status: 0, stdout: '', stderr: '' };
      },
      copyLocalDirectoryToRemote: async () => {},
      installRemoteComponent: async () => ({ binaryPath: '/tmp/happier-server', versionId: 'preview-1' }),
    });
    const target = {
      kind: 'ssh',
      ssh: { target: 'dev@example.test', auth: 'agent' },
    } as const;

    await expect(engine.readStatus({ target, mode: 'user', channel: 'preview' }))
      .resolves.toMatchObject({ service: { active: true } });
    await expect(engine.control({ target, mode: 'user', channel: 'preview', action: 'stop' }))
      .resolves.toBeUndefined();
    await expect(engine.readStatus({ target, mode: 'user', channel: 'preview' }))
      .resolves.toMatchObject({ service: { active: false } });
  });

  it('does not emit a raw remote deletion command for Personal Home erase', async () => {
    const remoteCommands: string[] = [];
    const { createRelayHostEngine } = await import('./relayHostEngine.js');
    const engine = createRelayHostEngine({
      resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
      runRemoteText: async ({ remoteCommand }) => {
        remoteCommands.push(remoteCommand);
        return { status: 0, stdout: '', stderr: '' };
      },
      copyLocalDirectoryToRemote: async () => {},
      installRemoteComponent: async () => ({ binaryPath: '/tmp/happier-server', versionId: 'stable-1' }),
    });

    await expect(engine.control({
      target: { kind: 'ssh', ssh: { target: 'dev@example.test', auth: 'agent' } },
      mode: 'user',
      channel: 'stable',
      purpose: { kind: 'personal-home', canonicalServerUrl: 'http://127.0.0.1:43123' },
      action: 'erase',
      confirmErase: true,
    } as never)).rejects.toThrow('not supported for a Home');
    expect(remoteCommands).toEqual([]);
  });

  it('preserves remote Personal Home data during uninstall by delegating to the remote CLI', async () => {
    const remoteCommands: string[] = [];
    const { createRelayHostEngine } = await import('./relayHostEngine.js');

    const engine = createRelayHostEngine({
      resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
      runRemoteText: async ({ remoteCommand }) => {
        remoteCommands.push(remoteCommand);
        if (remoteCommand.includes('relay host uninstall')) {
          return {
            status: 0,
            stdout: `${JSON.stringify({ v: 1, ok: true, kind: 'relay_host_uninstall', data: { ok: true } })}\n`,
            stderr: '',
          };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
      copyLocalDirectoryToRemote: async () => {},
      installRemoteComponent: async () => {
        throw new Error('remote component installation must not run during uninstall');
      },
    });

    await expect(engine.control({
      target: {
        kind: 'ssh',
        ssh: { target: 'dev@example.test', auth: 'agent' },
      },
      mode: 'user',
      channel: 'stable',
      purpose: { kind: 'personal-home', canonicalServerUrl: 'http://127.0.0.1:43123' },
      action: 'uninstall',
    })).resolves.toBeUndefined();

    expect(remoteCommands).toHaveLength(1);
    const command = remoteCommands[0] ?? '';
    expect(command).toContain(`"$HOME"/'.happier/cli/current/happier' relay host uninstall`);
    expect(command).toContain('--yes');
    expect(command).toContain('--json');
    // No source-side deletion primitive: the remote canonical owner performs all cleanup.
    expect(command).not.toMatch(/rm -rf/u);
    expect(command).not.toContain('systemctl');
    expect(command).not.toContain('launchctl');
  });

  it.skipIf(process.platform === 'win32').each(['start', 'restart'] as const)('uses the remote uid to %s a user launchd relay over ssh', async (action) => {
    let launchctlArguments: string[] = [];
    const { createRelayHostEngine } = await import('./relayHostEngine.js');

    const engine = createRelayHostEngine({
      resolveRemoteReleaseTarget: async () => ({ os: 'darwin', arch: 'arm64' }),
      runRemoteText: async ({ remoteCommand }) => {
        if (remoteCommand.includes('launchctl kickstart')) {
          const output = execFileSync('/bin/sh', ['-c', `
            id() { [ "$#" -eq 1 ] && [ "$1" = '-u' ] && printf '501\\n'; }
            launchctl() { printf '<%s>' "$@"; printf '\\n'; }
            ${remoteCommand}
          `], { encoding: 'utf8', env: { HOME: '/Users/remote', PATH: '' } });
          launchctlArguments = output.trimEnd().split('\n');
        }
        return { status: 0, stdout: '', stderr: '' };
      },
      copyLocalDirectoryToRemote: async () => {},
      installRemoteComponent: async () => ({
        binaryPath: '$HOME/.happier/happier-server/current/happier-server',
        versionId: 'publicdev-1',
      }),
    });

    await expect(engine.control({
      target: {
        kind: 'ssh',
        ssh: {
          target: 'dev@example.test',
          auth: 'agent',
        },
      },
      mode: 'user',
      channel: 'preview',
      action,
    })).resolves.toBeUndefined();

    expect(launchctlArguments).toEqual([
      '<bootout><-w></Users/remote/Library/LaunchAgents/happier-server-preview.plist>',
      '<bootstrap><gui/501></Users/remote/Library/LaunchAgents/happier-server-preview.plist>',
      '<enable><gui/501/happier-server-preview>',
      '<kickstart><-k><gui/501/happier-server-preview>',
    ]);
  });
});

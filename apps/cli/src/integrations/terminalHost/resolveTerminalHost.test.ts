import { describe, expect, it } from 'vitest';

import { resolveTerminalHost } from './resolveTerminalHost';
import type { TerminalHostAdapter, TerminalHostResolverPlatform } from './_types';

function adapter(kind: TerminalHostAdapter['kind']): TerminalHostAdapter {
  return {
    kind,
    createOrAttachHost: async () => {
      throw new Error('not used');
    },
    injectUserPrompt: async () => {
      throw new Error('not used');
    },
    interruptTurn: async () => {
      throw new Error('not used');
    },
    evaluateLiveness: async () => ({ paneAlive: true, observedAt: 0 }),
    dispose: async () => {},
  };
}

describe('resolveTerminalHost', () => {
  it('uses Herdr only when explicitly selected and available', () => {
    const result = resolveTerminalHost({
      preference: 'herdr',
      platform: { os: 'linux', arch: 'arm64' },
      adapters: { herdr: adapter('herdr'), tmux: adapter('tmux') },
      tmuxAvailable: true,
      zellijAvailable: false,
    });
    expect(result).toMatchObject({ status: 'resolved', adapter: { kind: 'herdr' } });

    expect(resolveTerminalHost({
      preference: 'herdr',
      platform: { os: 'linux', arch: 'arm64' },
      adapters: { tmux: adapter('tmux') },
      tmuxAvailable: true,
      zellijAvailable: false,
    })).toMatchObject({ status: 'disabled', reason: 'herdr_unavailable' });
  });
  it('uses agent-manager only when explicitly selected, available and off native Windows', () => {
    const params = {
      preference: 'agent_manager',
      platform: { os: 'darwin', arch: 'arm64' },
      adapters: { agent_manager: adapter('agent_manager'), tmux: adapter('tmux') },
      tmuxAvailable: true,
      zellijAvailable: false,
    } as const;
    expect(resolveTerminalHost(params)).toMatchObject({ status: 'resolved', adapter: { kind: 'agent_manager' } });
    expect(resolveTerminalHost({ ...params, adapters: { tmux: adapter('tmux') } }))
      .toMatchObject({ status: 'disabled', reason: 'agent_manager_unavailable' });
    expect(resolveTerminalHost({ ...params, platform: { os: 'win32', arch: 'x64' } }))
      .toMatchObject({ status: 'disabled', reason: 'agent_manager_unsupported_on_windows' });
    expect(resolveTerminalHost({ ...params, preference: 'auto' })).toMatchObject({ adapter: { kind: 'tmux' } });
  });
  it('uses herdr-core only when explicitly selected, never as an automatic or Herdr substitute', () => {
    const adapters = { herdr_core: adapter('herdr_core'), herdr: adapter('herdr'), tmux: adapter('tmux') };
    const base = { platform: { os: 'linux', arch: 'x64' }, tmuxAvailable: true, zellijAvailable: false } as const;
    expect(resolveTerminalHost({ ...base, preference: 'herdr_core', adapters }))
      .toMatchObject({ status: 'resolved', adapter: { kind: 'herdr_core' } });
    expect(resolveTerminalHost({ ...base, preference: 'auto', adapters }))
      .toMatchObject({ status: 'resolved', adapter: { kind: 'tmux' } });
    expect(resolveTerminalHost({ ...base, preference: 'herdr_core', adapters: { herdr: adapter('herdr'), tmux: adapter('tmux') } }))
      .toMatchObject({ status: 'disabled', reason: 'herdr_core_unavailable' });
    expect(resolveTerminalHost({ ...base, platform: { os: 'win32', arch: 'x64' }, preference: 'herdr_core', adapters }))
      .toMatchObject({ status: 'disabled', reason: 'herdr_core_unsupported_on_windows' });
  });
  it('prefers tmux on POSIX auto when tmux is available', () => {
    const result = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'darwin', arch: 'arm64' },
      adapters: { tmux: adapter('tmux'), zellij: adapter('zellij') },
      tmuxAvailable: true,
      zellijAvailable: true,
    });

    expect(result).toMatchObject({ status: 'resolved', adapter: { kind: 'tmux' }, reason: 'tmux_available' });
  });

  it('falls back to zellij on POSIX auto when tmux is unavailable', () => {
    const result = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'linux', arch: 'x64' },
      adapters: { zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });

    expect(result).toMatchObject({ status: 'resolved', adapter: { kind: 'zellij' }, reason: 'tmux_unavailable' });
  });

  it('falls back to tmux on POSIX when zellij is selected but unavailable', () => {
    const result = resolveTerminalHost({
      preference: 'zellij',
      platform: { os: 'linux', arch: 'arm64' },
      adapters: { tmux: adapter('tmux') },
      tmuxAvailable: true,
      zellijAvailable: false,
    });

    expect(result).toMatchObject({ status: 'resolved', adapter: { kind: 'tmux' }, reason: 'zellij_unavailable_tmux_fallback' });
  });

  it('prefers a Windows console host on Windows x64 auto and disables Windows arm64', () => {
    const windowsX64 = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'win32', arch: 'x64' },
      adapters: { windows_console: adapter('windows_console'), zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });
    const windowsArm64 = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'win32', arch: 'arm64' },
      adapters: { zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });

    expect(windowsX64).toMatchObject({
      status: 'resolved',
      adapter: { kind: 'windows_console' },
      reason: 'windows_console_available',
    });
    expect(windowsArm64).toMatchObject({ status: 'disabled', reason: 'windows_arm64_unsupported' });
  });

  it('fails closed on Windows x64 auto when no Windows console host is available', () => {
    const result = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'win32', arch: 'x64' },
      adapters: { zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });
    const withoutZellij = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'win32', arch: 'x64' },
      adapters: {},
      tmuxAvailable: false,
      zellijAvailable: false,
    });

    expect(result).toMatchObject({ status: 'disabled', reason: 'windows_zellij_unvalidated' });
    expect(withoutZellij).toMatchObject({ status: 'disabled', reason: 'windows_zellij_unvalidated' });
  });

  it('uses the Windows console host on Windows arm64 auto when available', () => {
    const result = resolveTerminalHost({
      preference: 'auto',
      platform: { os: 'win32', arch: 'arm64' },
      adapters: { windows_console: adapter('windows_console'), zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });

    expect(result).toMatchObject({
      status: 'resolved',
      adapter: { kind: 'windows_console' },
      reason: 'windows_console_available',
    });
  });

  it('uses the forced Windows console host on Windows arm64 when available', () => {
    const result = resolveTerminalHost({
      preference: 'windows_console',
      platform: { os: 'win32', arch: 'arm64' },
      adapters: { windows_console: adapter('windows_console') },
      tmuxAvailable: false,
      zellijAvailable: false,
    });

    expect(result).toMatchObject({
      status: 'resolved',
      adapter: { kind: 'windows_console' },
      reason: 'windows_console_forced',
    });
  });

  it('fails closed when zellij is forced on native Windows', () => {
    const windowsX64 = resolveTerminalHost({
      preference: 'zellij',
      platform: { os: 'win32', arch: 'x64' },
      adapters: { zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });
    const windowsArm64 = resolveTerminalHost({
      preference: 'zellij',
      platform: { os: 'win32', arch: 'arm64' },
      adapters: { zellij: adapter('zellij') },
      tmuxAvailable: false,
      zellijAvailable: true,
    });

    expect(windowsX64).toMatchObject({ status: 'disabled', reason: 'windows_zellij_unvalidated' });
    expect(windowsArm64).toMatchObject({ status: 'disabled', reason: 'windows_arm64_unsupported' });
  });

  it('rejects forced tmux on native Windows', () => {
    const platform: TerminalHostResolverPlatform = { os: 'win32', arch: 'x64' };
    expect(
      resolveTerminalHost({
        preference: 'tmux',
        platform,
        adapters: { tmux: adapter('tmux'), zellij: adapter('zellij') },
        tmuxAvailable: true,
        zellijAvailable: true,
      }),
    ).toMatchObject({ status: 'disabled', reason: 'tmux_unsupported_on_windows' });
  });
});

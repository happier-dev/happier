import { describe, expect, it } from 'vitest';

import { resolveHerdrCoreSocketPath, type HerdrCoreEndpointRuntime } from './endpoint';

function runtime(overrides: Partial<HerdrCoreEndpointRuntime> & { sockets: readonly string[] }): HerdrCoreEndpointRuntime {
  const { sockets, ...rest } = overrides;
  return { env: {}, platform: 'linux', uid: 1000, homeDir: '/home/dev', cwd: '/work', exists: (path) => sockets.includes(path), ...rest };
}

describe('herdr-core endpoint resolution', () => {
  it('follows the published order: runtime dir, per-user run dir, then the session state dir', () => {
    const runtimeDir = '/run/custom/herdr-core/default.sock';
    const runUser = '/run/user/1000/herdr-core/default.sock';
    const state = '/home/dev/.local/state/herdr-core/default/default.sock';
    const env = { XDG_RUNTIME_DIR: '/run/custom' };
    expect(resolveHerdrCoreSocketPath(runtime({ env, sockets: [runtimeDir, runUser, state] }))).toBe(runtimeDir);
    expect(resolveHerdrCoreSocketPath(runtime({ env, sockets: [runUser, state] }))).toBe(runUser);
    expect(resolveHerdrCoreSocketPath(runtime({ env, sockets: [state] }))).toBe(state);
  });

  it('names the socket and state folder after HC_SESSION', () => {
    const socket = '/run/user/1000/herdr-core/work.sock';
    expect(resolveHerdrCoreSocketPath(runtime({ env: { HC_SESSION: 'work' }, sockets: [socket] }))).toBe(socket);
  });

  it('prefers an explicit endpoint and never substitutes another core for a missing one', () => {
    const fallback = '/run/user/1000/herdr-core/default.sock';
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HC_SOCKET: '/tmp/a.sock', HC_TERMINAL_SOCKET: '/tmp/b.sock' }, sockets: ['/tmp/a.sock', '/tmp/b.sock', fallback],
    }))).toBe('/tmp/a.sock');
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HC_TERMINAL_SOCKET: '/tmp/b.sock' }, sockets: ['/tmp/b.sock', fallback],
    }))).toBe('/tmp/b.sock');
    expect(resolveHerdrCoreSocketPath(runtime({ env: { HC_SOCKET: '/tmp/gone.sock' }, sockets: [fallback] }))).toBeNull();
  });

  it('records a relative explicit endpoint as an absolute path, so attach works from another directory', () => {
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HC_SOCKET: 'core.sock' }, sockets: ['/work/core.sock'],
    }))).toBe('/work/core.sock');
  });

  it('resolves nothing when no core socket exists or on Windows, whose pipe names are unpublished', () => {
    expect(resolveHerdrCoreSocketPath(runtime({ sockets: [] }))).toBeNull();
    expect(resolveHerdrCoreSocketPath(runtime({
      platform: 'win32', env: { HC_SOCKET: 'C:\\hc.sock' }, sockets: ['C:\\hc.sock'],
    }))).toBeNull();
  });
});

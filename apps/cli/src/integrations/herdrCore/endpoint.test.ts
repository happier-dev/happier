import { describe, expect, it } from 'vitest';

import { resolveHerdrCoreSocketPath, type HerdrCoreEndpointRuntime } from './endpoint';

function runtime(overrides: Partial<HerdrCoreEndpointRuntime> & {
  sockets: readonly string[];
  directories?: readonly string[];
}): HerdrCoreEndpointRuntime {
  const { sockets, directories = [], ...rest } = overrides;
  return {
    env: { HOME: '/home/dev' }, platform: 'linux', uid: 1000, cwd: '/work',
    exists: (path) => sockets.includes(path),
    isDirectory: (path) => directories.includes(path),
    ...rest,
  };
}

describe('herdr-core endpoint resolution', () => {
  it('uses the configured runtime directory even if another directory has a socket', () => {
    const runtimeDir = '/run/custom/herdr-core/default.sock';
    const runUser = '/run/user/1000/herdr-core/default.sock';
    const state = '/home/dev/.local/state/herdr-core/default/default.sock';
    const options = { env: { XDG_RUNTIME_DIR: '/run/custom' }, directories: ['/run/user/1000'] };
    expect(resolveHerdrCoreSocketPath(runtime({ ...options, sockets: [runtimeDir, runUser, state] }))).toBe(runtimeDir);
    expect(resolveHerdrCoreSocketPath(runtime({ ...options, sockets: [runUser, state] }))).toBeNull();
  });

  it('uses the per-user runtime directory when it exists and the session state directory otherwise', () => {
    const runUser = '/run/user/1000/herdr-core/default.sock';
    const state = '/home/dev/.local/state/herdr-core/default/default.sock';
    const directories = ['/run/user/1000'];
    expect(resolveHerdrCoreSocketPath(runtime({ directories, sockets: [runUser, state] }))).toBe(runUser);
    expect(resolveHerdrCoreSocketPath(runtime({ directories, sockets: [state] }))).toBeNull();
    expect(resolveHerdrCoreSocketPath(runtime({ sockets: [state] }))).toBe(state);
  });

  it('uses the effective session HOME when no runtime or state directory is configured', () => {
    const session = '/home/session/.local/state/herdr-core/default/default.sock';
    const daemon = '/home/dev/.local/state/herdr-core/default/default.sock';
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HOME: '/home/session' }, sockets: [session, daemon],
    }))).toBe(session);
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HOME: '/home/session' }, sockets: [daemon],
    }))).toBeNull();
  });

  it('matches the core state path when HOME is absent or empty', () => {
    const state = '/.local/state/herdr-core/default/default.sock';
    const localState = '/work/.local/state/herdr-core/default/default.sock';
    expect(resolveHerdrCoreSocketPath(runtime({ env: {}, sockets: [state] }))).toBe(state);
    expect(resolveHerdrCoreSocketPath(runtime({ env: { HOME: '' }, sockets: [localState] }))).toBe(localState);
  });

  it('names the socket and state folder after HC_SESSION', () => {
    const socket = '/run/user/1000/herdr-core/work.sock';
    const stateSocket = '/custom/state/herdr-core/work/work.sock';
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HC_SESSION: 'work' }, directories: ['/run/user/1000'], sockets: [socket],
    }))).toBe(socket);
    expect(resolveHerdrCoreSocketPath(runtime({
      env: { HC_SESSION: 'work', XDG_STATE_HOME: '/custom/state' }, sockets: [stateSocket],
    }))).toBe(stateSocket);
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

  it('resolves nothing when no core socket exists or on Windows', () => {
    expect(resolveHerdrCoreSocketPath(runtime({ sockets: [] }))).toBeNull();
    expect(resolveHerdrCoreSocketPath(runtime({
      platform: 'win32', env: { HC_SOCKET: 'C:\\hc.sock' }, sockets: ['C:\\hc.sock'],
    }))).toBeNull();
  });
});

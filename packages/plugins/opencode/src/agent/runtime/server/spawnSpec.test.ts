import { describe, expect, it, onTestFinished } from 'vitest';

import { buildOpenCodeManagedServerSpawnSpec, OPENCODE_DATA_ROOT_OVERRIDE_ENV_KEYS } from './spawnSpec.js';

function launchEnvironment(env: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const spec = buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server', dialect: 'v2', systemToolId: 'opencode-cli', env });
  if (spec.mode.kind !== 'spawn') throw new Error('Expected an owned OpenCode server');
  return spec.mode.launch.env ?? {};
}

describe('buildOpenCodeManagedServerSpawnSpec launch environment', () => {
  it('lets an OpenCode 1 turn go on after a person rejects a call, unless their own config decides', () => {
    const experimental = (env: Readonly<Record<string, string>>) => {
      const spec = buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server', dialect: 'v1', systemToolId: 'opencode-cli', env });
      if (spec.mode.kind !== 'spawn') throw new Error('Expected an owned OpenCode server');
      return JSON.parse(spec.mode.launch.env?.OPENCODE_CONFIG_CONTENT ?? '{}').experimental;
    };
    expect(experimental({})).toEqual({ continue_loop_on_deny: true });
    expect(experimental({ OPENCODE_CONFIG_CONTENT: '{"experimental":{"continue_loop_on_deny":false}}' }))
      .toEqual({ continue_loop_on_deny: false });
  });

  // The host replaces the child environment. Without the Session's command
  // lookup the server's shell tool cannot find `touch` or `git` (exit 127).
  it('keeps the Session command lookup without repointing the OpenCode data root', () => {
    const env = launchEnvironment({
      PATH: '/session/bin:/usr/bin:/bin',
      HOME: '/session/home',
      XDG_DATA_HOME: '/session/data',
      OPENCODE_DB: '/session/opencode.db',
    });

    expect(env.PATH).toBe('/session/bin:/usr/bin:/bin');
    for (const key of OPENCODE_DATA_ROOT_OVERRIDE_ENV_KEYS) expect(env).not.toHaveProperty(key);
  });

  it("tells the Agent's shell which Session it belongs to", () => {
    expect(launchEnvironment({ HAPPIER_SESSION_MCP_CONTEXT_FILE: '/session/context.json', HAPPIER_SESSION_MCP_BEARER: 'key' }))
      .toEqual({ HAPPIER_SESSION_MCP_CONTEXT_FILE: '/session/context.json', OPENCODE_PERMISSION: expect.any(String) });
  });

  it('keeps the Windows system folders, temp folders and command lookup in their Windows spelling', () => {
    // Platform boundary: Windows environment names are case-insensitive.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    onTestFinished(() => { Object.defineProperty(process, 'platform', platform); });

    const windows = {
      Path: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      windir: 'C:\\Windows',
      TEMP: 'C:\\Users\\qa\\AppData\\Local\\Temp',
      Tmp: 'C:\\Users\\qa\\AppData\\Local\\Temp',
    };
    const env = launchEnvironment({ ...windows, USERPROFILE: 'C:\\requester-home', APPDATA: 'C:\\requester-home\\AppData' });

    expect(env).toMatchObject(windows);
    // USERPROFILE is the Windows home: forwarding it repoints the data root like HOME.
    expect(env).not.toHaveProperty('USERPROFILE');
    expect(env).not.toHaveProperty('APPDATA');
  });
});

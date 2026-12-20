import { describe, expect, it, onTestFinished } from 'vitest';

import { buildOpenCodeManagedServerSpawnSpec, OPENCODE_DATA_ROOT_OVERRIDE_ENV_KEYS } from './spawnSpec.js';

function launchEnvironment(env: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const spec = buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server', dialect: 'v2', systemToolId: 'opencode-cli', env });
  if (spec.mode.kind !== 'spawn') throw new Error('Expected an owned OpenCode server');
  return spec.mode.launch.env ?? {};
}

describe('buildOpenCodeManagedServerSpawnSpec launch environment', () => {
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

  it('keeps a Windows launch environment spelling of the command lookup', () => {
    // Platform boundary: Windows environment names are case-insensitive.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    onTestFinished(() => { Object.defineProperty(process, 'platform', platform); });

    expect(launchEnvironment({ Path: 'C:\\Windows\\System32' })).toMatchObject({ Path: 'C:\\Windows\\System32' });
  });
});

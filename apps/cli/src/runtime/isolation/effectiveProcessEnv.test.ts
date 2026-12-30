import { describe, expect, it } from 'vitest';

import {
  HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY,
  readConnectedServiceMaterializedEnvKeysFromEnv,
  stripInheritedConnectedServiceEnvironmentWithRemovedKeys,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  applyEnvVarOverrides,
  buildEffectiveProcessEnv,
  deleteEnvVarKeys,
  normalizeEnvVarKeyForPlatform,
} from './effectiveProcessEnv';

describe('effectiveProcessEnv', () => {
  it('normalizes env var keys case-sensitively on POSIX and case-insensitively on Windows', () => {
    expect(normalizeEnvVarKeyForPlatform('  GEMINI_HOME  ', 'linux')).toBe('GEMINI_HOME');
    expect(normalizeEnvVarKeyForPlatform('  gemini_home  ', 'darwin')).toBe('gemini_home');
    expect(normalizeEnvVarKeyForPlatform('  GEMINI_HOME  ', 'win32')).toBe('gemini_home');
  });

  it('deletes exactly the named keys on POSIX and all matching spellings on Windows', () => {
    const env: NodeJS.ProcessEnv = { GEMINI_HOME: '/a', gemini_home: '/b', KEEP: '1' };
    deleteEnvVarKeys(env, ['  GEMINI_HOME  ', ''], 'linux');
    expect(env).toEqual({ gemini_home: '/b', KEEP: '1' });

    const mixedEnv: NodeJS.ProcessEnv = { GEMINI_HOME: '/a', Gemini_Home: '/b', KEEP: '1' };
    deleteEnvVarKeys(mixedEnv, [' gemini_home '], 'win32');
    expect(mixedEnv).toEqual({ KEEP: '1' });
  });

  it('applies overrides, deletes undefined values, and replaces mixed-case collisions on Windows without mutating baseEnv', () => {
    const basePosix: NodeJS.ProcessEnv = { A: '1', B: '2', C: '3' };
    const resultPosix = buildEffectiveProcessEnv(basePosix, { B: 'override', C: undefined, A: 're-added' }, ['A'], 'linux');
    expect(resultPosix).toEqual({ A: 're-added', B: 'override' });
    expect(basePosix).toEqual({ A: '1', B: '2', C: '3' });

    const winTarget: NodeJS.ProcessEnv = { Path: 'C:\\old', Gemini_Home: 'C:\\parent' };
    applyEnvVarOverrides(winTarget, { PATH: 'C:\\new', GEMINI_HOME: undefined }, 'win32');
    expect(winTarget).toEqual({ PATH: 'C:\\new' });
  });

  it('strips differently-cased connected-service markers and materialized keys on Windows', () => {
    const winEnv: NodeJS.ProcessEnv = {
      happier_connected_service_selections_json: JSON.stringify([{ kind: 'profile', serviceId: 'openai', profileId: 'p1' }]),
      happier_connected_service_materialized_env_keys_json: JSON.stringify(['OPENAI_API_KEY']),
      happier_connected_service_target_materialized_root: 'C:\\root',
      openai_api_key: 'parent-secret',
      KEEP_ME: 'ok',
    };

    expect(readConnectedServiceMaterializedEnvKeysFromEnv(winEnv, 'win32')).toEqual(['OPENAI_API_KEY']);

    const stripped = stripInheritedConnectedServiceEnvironmentWithRemovedKeys(winEnv, 'win32');
    expect(stripped.env).toEqual({ KEEP_ME: 'ok' });
    expect(stripped.removedKeys).toEqual(expect.arrayContaining([
      'OPENAI_API_KEY',
      'openai_api_key',
      HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
      'happier_connected_service_selections_json',
      HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
      'happier_connected_service_materialized_env_keys_json',
      HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY,
      'happier_connected_service_target_materialized_root',
    ]));
  });
});

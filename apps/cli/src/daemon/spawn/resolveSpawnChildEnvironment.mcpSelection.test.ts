import { describe, expect, it } from 'vitest';

import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';

describe('resolveSpawnChildEnvironment (mcp selection)', () => {
  it('refuses a new Session whose tool list names an Action nobody has, but reopens an old one', async () => {
    const start = (options: Partial<SpawnSessionOptions>) => resolveSpawnChildEnvironment({
      options: { directory: '/tmp/project', allowedTools: ['Read', 'workflow.run.strat'], unlistedTools: 'deny', ...options },
      processEnv: {}, daemonSpawnHooks: null, profileEnvironmentVariables: {},
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    expect(await start({})).toMatchObject({ ok: false, errorMessage: "The tool list names Actions Happier doesn't have: workflow.run.strat." });
    expect(await start({ allowedTools: ['Read', 'workflow.run.start'] })).toMatchObject({ ok: true });
    expect(await start({ existingSessionId: 'session-1' })).toMatchObject({ ok: true });
  });

  it('round-trips only admitted birth tool and sandbox choices, excluding ambient and overlay injection', async () => {
    for (const policy of [
      { allowedTools: ['mcp__wilson-intake__*'], unlistedTools: 'deny' as const, nativeSandbox: 'off' as const },
      { allowedTools: [], unlistedTools: 'deny' as const, nativeSandbox: 'on' as const },
      {},
    ]) {
      const injectedPolicy = JSON.stringify({ allowedTools: ['Bash'], unlistedTools: 'ask' });
      const injection = {
        HAPPIER_SESSION_TOOL_POLICY_JSON: injectedPolicy,
        happier_session_tool_policy_json: injectedPolicy,
        HAPPIER_SESSION_NATIVE_SANDBOX: 'off',
        happier_session_native_sandbox: 'off',
      };
      const options: SpawnSessionOptions = {
        directory: '/tmp/project', ...policy, environmentVariables: injection,
      };
      const result = await resolveSpawnChildEnvironment({
        options, processEnv: injection, daemonSpawnHooks: null,
        profileEnvironmentVariables: injection,
        providerEnvironmentOverlay: [{
          name: 'HAPPIER_SESSION_TOOL_POLICY_JSON', value: injectedPolicy, source: 'provider',
        }],
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorMessage);
      const childEnvironment = buildSpawnChildProcessEnv({ processEnv: injection, extraEnv: result.extraEnvForChild });
      const captured = captureSessionLaunchControlMetadata({ processEnvironment: childEnvironment });
      const { metadata } = createSessionMetadata({
        flavor: 'test-agent', machineId: 'machine-1', directory: options.directory,
        launchControlMetadata: captured,
      });
      if ('allowedTools' in policy) expect(metadata).toMatchObject(policy);
      else {
        expect(metadata).not.toHaveProperty('allowedTools');
        expect(metadata).not.toHaveProperty('unlistedTools');
        expect(metadata).not.toHaveProperty('nativeSandbox');
      }
      expect(childEnvironment.happier_session_tool_policy_json).toBeUndefined();
      expect(childEnvironment.HAPPIER_SESSION_TOOL_POLICY_JSON).toBeUndefined();
      expect(childEnvironment.HAPPIER_SESSION_NATIVE_SANDBOX).toBeUndefined();
      expect(childEnvironment.happier_session_native_sandbox).toBeUndefined();
    }
  });
  it('carries only admitted fresh identity into host metadata, excluding ambient and Profile overrides', async () => {
    const identity = { bot: { kind: 'bot' as const }, createdAsBot: true as const };
    for (const existingSessionId of [undefined, 'existing-session']) {
      const options: SpawnSessionOptions = { directory: '/tmp/project', identity, memoryEnabled: false, existingSessionId,
        environmentVariables: { HAPPIER_SESSION_INITIAL_IDENTITY_JSON: '{"createdAsBot":false}',
          HAPPIER_SESSION_INITIAL_MEMORY_ENABLED: 'true' } };
      const processEnv = { HAPPIER_SESSION_INITIAL_IDENTITY_JSON: JSON.stringify(identity),
        happier_session_initial_identity_json: JSON.stringify(identity), HAPPIER_SESSION_INITIAL_MEMORY_ENABLED: 'true' };
      const result = await resolveSpawnChildEnvironment({
        options, processEnv, daemonSpawnHooks: null,
        profileEnvironmentVariables: { HAPPIER_SESSION_INITIAL_IDENTITY_JSON: '{"createdAsBot":false}',
          HAPPIER_SESSION_INITIAL_MEMORY_ENABLED: 'true' },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorMessage);
      const childEnvironment = buildSpawnChildProcessEnv({ processEnv, extraEnv: result.extraEnvForChild });
      expect(childEnvironment.happier_session_initial_identity_json).toBeUndefined();
      const { metadata } = createSessionMetadata({
        flavor: 'test-agent', machineId: 'machine-1', directory: options.directory,
        launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: childEnvironment }),
      });
      if (existingSessionId) expect(metadata).not.toHaveProperty('bot');
      else expect(metadata).toMatchObject(identity);
      expect(metadata).toHaveProperty('work.memoryEnabled', false);
    }
  });
  it.each(['managed', 'path'] as const)('publishes the %s directory kind solely from the private spawn option', async (directoryKind) => {
    const options: SpawnSessionOptions & { directoryKind: 'managed' | 'path' } = {
      directory: '/tmp/session-working-directory',
      directoryKind,
      environmentVariables: { HAPPIER_SESSION_DIRECTORY_KIND: 'managed' },
    };
    const processEnv = {
      HAPPIER_SESSION_DIRECTORY_KIND: 'managed',
      happier_session_directory_kind: 'managed',
    };
    const result = await resolveSpawnChildEnvironment({
      options,
      profileEnvironmentVariables: { HAPPIER_SESSION_DIRECTORY_KIND: 'managed' },
      daemonSpawnHooks: null,
      processEnv,
      logDebug: () => {},
      logInfo: () => {},
      logWarn: () => {},
      connectedServiceAuth: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const childEnvironment = buildSpawnChildProcessEnv({ processEnv, extraEnv: result.extraEnvForChild });
    expect(childEnvironment.HAPPIER_SESSION_DIRECTORY_KIND).toBe(directoryKind === 'managed' ? 'managed' : undefined);
    expect(childEnvironment.happier_session_directory_kind).toBeUndefined();
    const launchControlMetadata = captureSessionLaunchControlMetadata({ processEnvironment: childEnvironment });
    expect(launchControlMetadata).toMatchObject({ sessionDirectoryKind: directoryKind });
    expect(childEnvironment.HAPPIER_SESSION_DIRECTORY_KIND).toBeUndefined();
    const { metadata } = createSessionMetadata({
      flavor: 'test-agent',
      machineId: 'machine-1',
      directory: options.directory,
      launchControlMetadata,
    });
    expect(metadata).toMatchObject({
      path: options.directory,
      sessionWorkspaceLocationV1: {
        machineId: 'machine-1',
        machinePath: options.directory,
        agentPath: options.directory,
      },
    });
    if (directoryKind === 'managed') {
      expect(metadata).toHaveProperty('sessionDirectoryV1', { v: 1, kind: 'managed' });
    } else {
      expect(metadata).not.toHaveProperty('sessionDirectoryV1');
    }
  });

  it('does not export removed session workspace linkage metadata into child env', async () => {
    const options: SpawnSessionOptions = {
      directory: '.',
      workspaceId: 'ws_payments',
      workspaceLocationId: 'loc_local',
      workspaceCheckoutId: 'checkout_feature_auth',
    } as any;

    const result = await resolveSpawnChildEnvironment({
      options,
      profileEnvironmentVariables: {},
      daemonSpawnHooks: null,
      processEnv: {},
      logDebug: () => {},
      logInfo: () => {},
      logWarn: () => {},
      connectedServiceAuth: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.extraEnvForChild.HAPPIER_SESSION_WORKSPACE_CONTEXT_JSON).toBeUndefined();
  });

  it('exports session config option overrides JSON for the spawned runner metadata seed', async () => {
    const options: SpawnSessionOptions = {
      directory: '.',
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 123,
        overrides: {
          speed: { updatedAt: 123, value: 'fast' },
        },
      },
    } as any;

    const result = await resolveSpawnChildEnvironment({
      options,
      profileEnvironmentVariables: {},
      daemonSpawnHooks: null,
      processEnv: {},
      logDebug: () => {},
      logInfo: () => {},
      logWarn: () => {},
      connectedServiceAuth: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.extraEnvForChild.HAPPIER_SESSION_CONFIG_OPTION_OVERRIDES_JSON).toBe(JSON.stringify(options.sessionConfigOptionOverrides));
  });

  it('exports the requested session directory for runner metadata seeding', async () => {
    const options: SpawnSessionOptions = {
      directory: '/tmp/requested-session-directory',
    } as any;

    const result = await resolveSpawnChildEnvironment({
      options,
      profileEnvironmentVariables: {},
      daemonSpawnHooks: null,
      processEnv: {},
      logDebug: () => {},
      logInfo: () => {},
      logWarn: () => {},
      connectedServiceAuth: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.extraEnvForChild.HAPPIER_SESSION_REQUESTED_DIRECTORY).toBe('/tmp/requested-session-directory');
    expect(result.extraEnvForChild.HAPPIER_SESSION_MACHINE_WORKSPACE_PATH).toBe('/tmp/requested-session-directory');
  });
});

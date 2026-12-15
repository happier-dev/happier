import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WITHHELD_SESSION_ACCOUNT } from '@/agent/runtime/lifecycle/withheldSessionAccount';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { HAPPIER_PERSISTED_TAKEOVER_ADMISSION_ENV_KEY } from './persistedTakeoverAdmission';
import { prepareDaemonSpawnChildEnvironment } from './prepareDaemonSpawnChildEnvironment';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

vi.mock('./resolveSpawnChildEnvironment', () => ({
  resolveSpawnChildEnvironment: vi.fn(),
}));

// The low-level resolver is mocked; this fixture only proves registry identity crosses the wrapper.
const pluginRuntimeRegistry = Object.freeze({}) as unknown as ResolvedExecutablePluginRuntimeRegistry;

describe('prepareDaemonSpawnChildEnvironment initial goal', () => {
  beforeEach(() => {
    vi.mocked(resolveSpawnChildEnvironment).mockReset();
  });

  it('carries a resumed goal only into the live child environment', async () => {
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValue({
      ok: true,
      expandedEnvironmentVariables: {},
      extraEnvForChild: { HAPPIER_DAEMON_INITIAL_GOAL: 'ambient-goal' },
      providerEnvKeys: [],
      cleanupOnFailure: null,
      cleanupOnExit: null,
    });

    const result = await prepareDaemonSpawnChildEnvironment({
      effectiveModelSelection: undefined,
      options: {
        directory: '/tmp/repo',
        existingSessionId: 'session-1',
        initialGoal: { objective: 'Finish the review' },
      },
      terminal: undefined,
      profileEnvironmentVariables: {},
      daemonSpawnHooks: null,
      pluginRuntimeRegistry,
      processEnv: {},
      connectedServiceAuth: null,
      connectedServiceMaterializationIdentity: null,
      providerBindingAttempt: null,
      providerAgentTargetKey: null,
      providerDiagnosticRedactionLease: createProviderRedactionLease({ values: [] }),
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extraEnvForChild.HAPPIER_DAEMON_INITIAL_GOAL).toBe(JSON.stringify({
      objective: 'Finish the review',
    }));
    expect(result.trackedSpawnOptions).not.toHaveProperty('initialGoal');
    expect(result.trackedSpawnOptions.environmentVariables ?? {}).not.toHaveProperty('HAPPIER_DAEMON_INITIAL_GOAL');
  });

  it("names no sign-in for another person's Session, whatever the launch environment asks for", async () => {
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValue({
      ok: true,
      expandedEnvironmentVariables: {},
      extraEnvForChild: { HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: '/owner/access.key', HAPPIER_SESSION_REQUESTER_SESSION_ID: 'owner-session' },
      providerEnvKeys: [],
      cleanupOnFailure: null,
      cleanupOnExit: null,
    });
    const result = await prepareDaemonSpawnChildEnvironment({
      effectiveModelSelection: undefined,
      options: { directory: '/tmp/repo', existingSessionId: 'session-1' },
      withholdSessionAccount: true,
      terminal: undefined,
      profileEnvironmentVariables: {},
      daemonSpawnHooks: null,
      pluginRuntimeRegistry,
      processEnv: {},
      connectedServiceAuth: null,
      connectedServiceMaterializationIdentity: null,
      providerBindingAttempt: null,
      providerAgentTargetKey: null,
      providerDiagnosticRedactionLease: createProviderRedactionLease({ values: [] }),
      launchResourceScope: createProviderLaunchResourceScope(),
    });
    if (!result.ok) throw new Error('Expected a prepared environment');
    expect(result.extraEnvForChild.HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE).toBe(WITHHELD_SESSION_ACCOUNT);
    expect(result.extraEnvForChild).not.toHaveProperty('HAPPIER_SESSION_REQUESTER_SESSION_ID');
    expect(result.trackedSpawnOptions.environmentVariables ?? {}).not.toHaveProperty('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE');
  });

  it('carries takeover correlation only into the first live child environment while retaining the canonical runtime descriptor', async () => {
    const selectedSessionFile = '/home/lee/.pi/agent/sessions/workspace-a/pi-shared.jsonl';
    const runtimeDescriptorV1 = {
      v: 1 as const,
      agentId: 'pi',
      agent: {
        resumeStrategy: 'sessionFileAbsolutePreferred',
        providerSessionId: 'pi-shared',
        sessionFile: selectedSessionFile,
      },
    };
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValue({
      ok: true,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {
        [HAPPIER_PERSISTED_TAKEOVER_ADMISSION_ENV_KEY]:
          'ambient-value-must-not-win',
      },
      providerEnvKeys: [],
      cleanupOnFailure: null,
      cleanupOnExit: null,
    });

    const result = await prepareDaemonSpawnChildEnvironment({
      effectiveModelSelection: undefined,
      options: {
        directory: '/tmp/repo',
        resume: 'pi-shared',
        runtimeDescriptorV1,
        persistedTakeoverAdmission: {
          mode: 'persisted',
          operationId: 'operation-1',
          attemptId: 'attempt-1',
        },
      },
      terminal: undefined,
      profileEnvironmentVariables: {},
      daemonSpawnHooks: null,
      pluginRuntimeRegistry,
      processEnv: {},
      connectedServiceAuth: null,
      connectedServiceMaterializationIdentity: null,
      providerBindingAttempt: null,
      providerAgentTargetKey: null,
      providerDiagnosticRedactionLease: createProviderRedactionLease({ values: [] }),
      launchResourceScope: createProviderLaunchResourceScope(),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(JSON.parse(
      result.extraEnvForChild[HAPPIER_PERSISTED_TAKEOVER_ADMISSION_ENV_KEY]!,
    )).toEqual({
      mode: 'persisted',
      operationId: 'operation-1',
      attemptId: 'attempt-1',
    });
    expect(result.trackedSpawnOptions).not.toHaveProperty(
      'persistedTakeoverAdmission',
    );
    expect(result.trackedSpawnOptions).toMatchObject({
      resume: 'pi-shared',
      runtimeDescriptorV1,
    });
    expect(result.trackedSpawnOptions.environmentVariables ?? {}).not.toHaveProperty(
      HAPPIER_PERSISTED_TAKEOVER_ADMISSION_ENV_KEY,
    );
  });
});

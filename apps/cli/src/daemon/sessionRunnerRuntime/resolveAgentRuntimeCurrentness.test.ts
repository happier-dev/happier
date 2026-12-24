import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountSettingsParse,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
} from '@happier-dev/protocol';

import type { TrackedSession } from '@/daemon/types';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import {
  createManagedPluginSourceCustody,
} from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { resolveAuthoritativeTrackedRunnerAgentRuntimeCurrentness,
  resolveTrackedRunnerAgentRuntimeCurrentness } from './resolveAgentRuntimeCurrentness';
import { createSessionLiveWorkProducer } from '../lifecycle/sessionLiveWorkProducer';
import { restartStaleRunnersAfterDaemonStart } from '../plannedRunnerRestart/restartStaleRunnersAfterDaemonStart';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const SELECTED_PROVIDER_CONNECTION_ID =
  ProviderConnectionIdSchema.parse('pc_gateway');

function tracked(overrides: Partial<TrackedSession> = {}): TrackedSession {
  return {
    trackingKey: legacyPidSessionTrackingKey(123),
    startedBy: 'daemon',
    pid: 123,
    runnerAgentSourceCustodyV1:
      createManagedPluginSourceCustody('generation-g'),
    spawnOptions: {
      directory: '/work',
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
    },
    ...overrides,
  };
}

const bundledAgents = resolveBuiltInContributions({ pluginIds: ['happier.agent.codex'] }).agents ?? [];

function installed(input: Readonly<{
  generation?: string | null;
  agents?: typeof bundledAgents;
}> = {}): Parameters<typeof resolveTrackedRunnerAgentRuntimeCurrentness>[0]['registry'] {
  const { generation = 'generation-g', agents = bundledAgents } = input;
  return {
    contributes: createResolvedContributionRegistry({ agents }),
    readPluginSourceCustody: pluginId => pluginId === 'happier.agent.codex' && generation !== null
      ? createManagedPluginSourceCustody(generation) : null,
  };
}

const RETAINED_PROVIDER_GENERATION = 'provider-generation-p';

function managedProviderRuntime(
  immutableGenerationId: string,
): NonNullable<ResolvedProviderContribution['managedRuntime']> {
  return {
    runtime: {
      start: async () => {
        throw new Error('not used by currentness tests');
      },
    },
    activationOccurrenceId: 'registry-generation',
    sourceCustody: createManagedPluginSourceCustody(
      immutableGenerationId,
    ),
    isCurrent: () => true,
  };
}

function retainedManagedProviderTracked(
  immutableGenerationId = RETAINED_PROVIDER_GENERATION,
): TrackedSession {
  const sourceCustody = createManagedPluginSourceCustody(
    immutableGenerationId,
  );
  return {
    ...selectedProviderTracked(),
    runnerManagedDependencyRetentionV1: {
      v: 1,
      adoptedManagedProviderAuthority: {
        pluginId: 'acme.gateway',
        sourceCustody,
        manifestAuthority: 'external',
        hardRevocationRevisionAtAdmission: 0,
      },
      sourceCustodies: [sourceCustody],
      qualifiedDependencyIds: [],
    },
  };
}

function providerContribution(
  managedRuntime?: ResolvedProviderContribution['managedRuntime'],
): ResolvedProviderContribution {
  return {
    provenance: 'external',
    source: { kind: 'path' },
    pluginId: 'acme.gateway',
    identity: {
      pluginId: 'acme.gateway',
      localId: 'gateway',
    },
    ...(managedRuntime ? { managedRuntime } : {}),
    definition: ProviderContributionV1Schema.parse({
      v: 1,
      id: 'gateway',
      name: 'Gateway',
      kind: 'cloud',
      endpointTemplates: [{
        id: 'responses',
        protocol: 'openai-responses',
        baseUrl: 'https://gateway.example/v1',
        capabilities: {
          streaming: 'supported',
          toolRoundTrips: 'unknown',
          statefulResponses: 'unknown',
          reasoningControls: 'unknown',
        },
      }],
      catalog: {
        source: 'manual',
        manualModelPolicy: 'allowed',
      },
    }),
  };
}

function selectedProviderTracked(): TrackedSession {
  return tracked({
    spawnOptions: {
      directory: '/work',
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      modelSelection: {
        v: 1,
        updatedAt: 1,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: SELECTED_PROVIDER_CONNECTION_ID,
          modelId: 'model-p',
        },
      },
    },
  });
}

function providerResolution(
  registry: ProviderContributionRegistryView,
) {
  return {
    machineId: 'machine-a',
    providerSettings: {
      ...DEFAULT_PROVIDER_SETTINGS_V1,
      connections: [{
          v: 1 as const,
          id: SELECTED_PROVIDER_CONNECTION_ID,
          source: {
            kind: 'contribution' as const,
            contributionKey: 'acme.gateway/gateway',
          },
          role: 'default' as const,
          displayName: 'Gateway',
          displayNameMode: 'automatic' as const,
          deployment: { kind: 'external' as const },
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
      }],
    },
    registry,
  };
}

describe('resolveTrackedRunnerAgentRuntimeCurrentness', () => {
  it.each([
    ['generation-g', 'current'],
    ['generation-h', 'stale'],
  ] as const)('compares pinned G with authoritative managed custody %s', (generation, expected) => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: tracked(),
      registry: installed({ generation }),
    })).toEqual({
      versionState: expected,
      restartUnavailableReason: null,
    });
  });

  it('returns unknown when private pinned or authoritative evidence is unverifiable', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: tracked({ runnerAgentSourceCustodyV1: undefined }),
      registry: installed(),
    }).versionState).toBe('unknown');
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: tracked(),
      registry: installed({ generation: null }),
    }).versionState).toBe('unknown');
  });

  it('marks a removed or no-longer-session-capable contribution stale but not restartable', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: tracked(),
      registry: installed({ agents: [] }),
    })).toEqual({
      versionState: 'stale',
      restartUnavailableReason: 'unsupported_backend',
    });
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: tracked(),
      registry: installed({ agents: bundledAgents.map(({ richDefinition: _runtime, ...agent }) => agent) }),
    })).toEqual({
      versionState: 'stale',
      restartUnavailableReason: 'unsupported_backend',
    });
  });

  it('does not project a hard-revoked surviving runner as optional stale code', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: tracked({
        agentRuntimeRunnerRestartDisposition:
          'runner_authority_unavailable',
      }),
      registry: installed({ agents: [] }),
    })).toEqual({
      versionState: 'unknown',
      restartUnavailableReason: 'unsupported_backend',
    });
  });

  it('marks a current Agent stale and not restartable when its selected Provider contribution was removed', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: selectedProviderTracked(),
      registry: installed(),
      providerResolution: providerResolution({
        providersByContributionKey: new Map(),
      }),
    })).toEqual({
      versionState: 'stale',
      restartUnavailableReason: 'unsupported_backend',
    });
  });

  it('marks a V2 account Provider selection stale when its contribution was removed', () => {
    const session = selectedProviderTracked();
    const selected = session.spawnOptions?.modelSelection;
    if (!selected || !session.spawnOptions) throw new Error('Missing selected Provider fixture');
    session.spawnOptions = { ...session.spawnOptions, modelSelection: {
      v: 2, updatedAt: selected.updatedAt, ref: {
        source: 'account_provider_connection', agentTargetKey: selected.ref.agentTargetKey,
        modelId: selected.ref.modelId, providerConnectionId: SELECTED_PROVIDER_CONNECTION_ID,
      },
    } };
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: session, registry: installed(),
      providerResolution: providerResolution({ providersByContributionKey: new Map() }),
    })).toEqual({ versionState: 'stale', restartUnavailableReason: 'unsupported_backend' });
  });

  it('keeps a current Agent with a resolvable selected Provider current', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: selectedProviderTracked(),
      registry: installed(),
      providerResolution: providerResolution({
        providersByContributionKey: new Map([
          ['acme.gateway/gateway', providerContribution()],
        ]),
      }),
    })).toEqual({
      versionState: 'current',
      restartUnavailableReason: null,
    });
  });

  it('reports a Provider-only update as stale while retained Agent custody is unchanged', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: retainedManagedProviderTracked(),
      registry: installed(),
      providerResolution: providerResolution({
        providersByContributionKey: new Map([
          [
            'acme.gateway/gateway',
            providerContribution(
              managedProviderRuntime('provider-generation-q'),
            ),
          ],
        ]),
      }),
    })).toEqual({
      versionState: 'stale',
      restartUnavailableReason: null,
    });
  });

  it('keeps the Session current while retained managed Provider custody is unchanged', () => {
    expect(resolveTrackedRunnerAgentRuntimeCurrentness({
      tracked: retainedManagedProviderTracked(),
      registry: installed(),
      providerResolution: providerResolution({
        providersByContributionKey: new Map([
          [
            'acme.gateway/gateway',
            providerContribution(
              managedProviderRuntime(RETAINED_PROVIDER_GENERATION),
            ),
          ],
        ]),
      }),
    })).toEqual({
      versionState: 'current',
      restartUnavailableReason: null,
    });
  });
});

describe('the selected Provider of a Session on this computer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  const guest = { serverId: 'home', accountId: 'guest', machineId: 'machine-a', installationId: 'installation' };
  const owner = { ...guest, accountId: 'owner' };

  /** The computer's own Account has no such connection: a guest saved it in theirs, the owner removed it. */
  function readCurrentness(session: TrackedSession, generation = 'generation-g') {
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, scopeKey: 'owner-scope', settingsSecretsReadKeys: [],
      providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
    vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry').mockReturnValue({
      registry: { ...installed({ generation }), generation: 1, readPluginOccurrenceId: () => null }, release: async () => {},
    } as never);
    return resolveAuthoritativeTrackedRunnerAgentRuntimeCurrentness(session, {
      machineId: 'machine-a', serverId: 'home', accountId: 'owner', accountSnapshot: getActiveAccountSettingsSnapshot(),
    });
  }

  it.each([
    ['a guest whose sign-in stayed at home', { scopedSessionRequester: { homeServerIdentityId: 'home-identity', attribution: guest } }],
    ['a guest', { requesterWorkAttributionV1: guest }],
  ] as const)('is not looked for in the settings of the computer for %s, whose Session goes by its build', async (_name, person) => {
    const session: TrackedSession = { ...selectedProviderTracked(), ...person };
    expect(await readCurrentness(session)).toEqual({ versionState: 'current', restartUnavailableReason: null });
    expect(await readCurrentness(session, 'generation-h')).toEqual({ versionState: 'stale', restartUnavailableReason: null });
  });

  it.each([['the owner', {}], ['the owner, by name', { requesterWorkAttributionV1: owner }]] as const)(
    'makes the Session out of date when it is gone from the settings of %s', async (_name, person) => {
      expect(await readCurrentness({ ...selectedProviderTracked(), ...person }))
        .toEqual({ versionState: 'stale', restartUnavailableReason: 'unsupported_backend' });
    });

  it("lets a guest's old runner move to the new version after the computer's update", async () => {
    const moved: string[] = [];
    const selected = selectedProviderTracked();
    const session: TrackedSession = { ...selected, happySessionId: 'guest-session',
      spawnOptions: { ...selected.spawnOptions!, existingSessionId: 'guest-session' }, processCommandHash: 'hash-old',
      processStartTimeMs: 100, processCommand: 'node /tmp/versions/0.2.10/package-dist/index.mjs codex --happy-starting-mode remote --started-by daemon',
      scopedSessionRequester: { homeServerIdentityId: 'home-identity', attribution: guest } };
    const outcome = await restartStaleRunnersAfterDaemonStart({
      readSettings: async () => ({ restartSessionRunnersOnUpdate: false }), isShuttingDown: () => false, logDebug: () => {}, logWarn: () => {},
      liveWork: createSessionLiveWorkProducer({ readSessions: () => [], readActivity: async () => ({ session: 'unknown', input: 'unknown' }) }),
      restart: () => ({ trackedSessions: [session], resolveAgentRuntimeCurrentness: tracked => readCurrentness(tracked),
        currentIdentity: { status: 'known', source: 'launch_spec', comparableId: 'version:0.2.11', entrypointVersion: '0.2.11' },
        requestRestart: async ({ sessionId }) => {
          moved.push(sessionId);
          return { signaled: true, completion: { ok: true } };
        } }),
    });
    expect(outcome).toMatchObject({ status: 'completed', result: { results: [{ sessionId: 'guest-session', status: 'restarted' }] } });
    expect(moved).toEqual(['guest-session']);
  });
});

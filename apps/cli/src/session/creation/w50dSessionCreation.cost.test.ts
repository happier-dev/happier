import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import * as bootstrapModule from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import * as accountServerDepsModule from '@/api/accountServerActionDeps';
import * as projectSourceDepsModule from '@/session/actions/projectSourceActionDeps';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';

import { createCliManagedSessionDefaultsContextLoader } from './cliManagedSessionDefaultsContext';
import { createPrepareSessionSpawnInput } from './prepareSessionSpawnInput';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W50-D Session creation hot-path cost contracts', () => {
  it('overlaps remote Machine agent projection RPC with bootstrapAccountSettingsContext when multi-provider pool is not possible', async () => {
    const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
    const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
    const executionTarget = { serverId: 'home', machineId: 'remote-machine' };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'qa.w50d', localId: 'custom-agent' } };
    const agentId = 'qa.w50d/custom-agent';

    let inFlight = 0;
    let maxInFlight = 0;
    let releaseBootstrap!: () => void;
    let releaseMachineRpc!: () => void;
    const bootstrapGate = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
    const machineRpcGate = new Promise<void>((resolve) => { releaseMachineRpc = resolve; });

    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
    vi.spyOn(bootstrapModule, 'bootstrapAccountSettingsContext').mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await bootstrapGate;
      inFlight -= 1;
      const snapshot: Awaited<ReturnType<typeof bootstrapModule.bootstrapAccountSettingsContext>> = {
        settings: accountSettingsParse({}),
        settingsVersion: 1,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
        source: 'network',
        scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
        get whenRefreshed() {
          return Promise.resolve(snapshot);
        },
      };
      return snapshot;
    });

    const projectionResponse = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
      protocolVersion: 1,
      projection: {
        v: 2,
        generation: 1,
        familiesById: {},
        agentsById: {
          [agentId]: { id: agentId, identity: agentTarget.identity, connectedAccounts: [] },
        },
      },
    });

    const readMachineAgentProjection = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await machineRpcGate;
      inFlight -= 1;
      return projectionResponse.projection;
    });

    const prepare = createPrepareSessionSpawnInput(
      { credentials, token: credentials.token, mode: 'plain', sessionId: 'parent-session', ctx: null, ...home },
      home,
      {
        spawnConnectedServicesList: async () => ({ items: [] }),
        readMachineAgentProjection,
      },
    );

    // Non-retained CLI spawn with explicit multiProviderPoolId: null (needsPrivateMemberSnapshot === true, couldUsePool === false).
    const pending = prepare(
      { executionTarget, agentTarget, multiProviderPoolId: null, directory: { kind: 'path', path: '/repo' } },
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } },
    );

    // Let both async operations enter if overlapped.
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseBootstrap();
    releaseMachineRpc();

    const prepared = await pending;
    expect(prepared.input.agentTarget).toEqual(agentTarget);
    expect(readMachineAgentProjection).toHaveBeenCalledTimes(1);
    // BEFORE: readSessionCreationAgentTarget waited sequentially behind await memberSnapshotPromise (maxInFlight === 1).
    // AFTER: overlapped concurrently when !couldUsePool (maxInFlight === 2).
    expect(maxInFlight).toBe(2);
  });

  it('lazily constructs home and project-source action deps in createCliManagedSessionDefaultsContextLoader', () => {
    const homeSpy = vi.spyOn(accountServerDepsModule, 'createAccountServerActionDeps');
    const sourcesSpy = vi.spyOn(projectSourceDepsModule, 'createCliProjectSourceActionDeps');

    const loader = createCliManagedSessionDefaultsContextLoader({
      credentials: { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'home',
      serverHttpBaseUrl: 'https://home.test',
    });

    expect(typeof loader.readSource).toBe('function');
    // BEFORE: both factories were eagerly constructed even when never invoked.
    // AFTER: 0 factory calls until readHome/readTeam/readSource is actually invoked.
    expect(homeSpy).not.toHaveBeenCalled();
    expect(sourcesSpy).not.toHaveBeenCalled();
  });
});

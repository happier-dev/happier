// Install the genuine OS boundary before importing production native owners.
import { createDockerNetworkAuthoredProvider, createGenericDefaultFactoryJourney, executeReviewedReachabilityConfigure,
  journey, machineId, parseCompletedReachabilityConfigure, parseReachabilityInspectResult, selection,
} from './genericMachineReachability.composed.testkit';
import { userInfo } from 'node:os';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { resolveMachineEffectCli } from '../adminAccess/machineEffectCli';
import { executeMachineReachabilityTransition, inspectMachineReachability } from './machineReachabilityHost';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeCaddyImage, nativeCaddyProfile, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
import type { AccessProviderSelectionV1 } from '@happier-dev/plugin-sdk/access-providers';
import { relayAccessProviderDescriptors } from '@happier-dev/cli-common/relayAccess/catalog';
import { MachineReachabilityPostureV1Schema } from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { MachineReachabilityInspectInputV1Schema, MachineReachabilityConfigureResultV1Schema, type MachineReachabilityInspectInputV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type { HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_OPERATION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/operations/v1';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const builtin = (withKey: boolean): AccessProviderSelectionV1 => ({
  provider: { kind: 'builtin', id: 'tailscale' }, config: {}, credentialRefs: withKey ? selection.credentialRefs : [],
});

describe.runIf(process.platform === 'linux' && userInfo().uid !== 0)('builtin Machine reachability through the reviewed host Actions', () => {
  async function fixture(withKey: boolean, agentIsolationEnabled = true) {
    // An unrelated installed contribution remains present, proving that a
    // builtin selection neither fabricates nor borrows its plugin identity.
    const authoredProvider = createDockerNetworkAuthoredProvider(false, true);
    const selected = builtin(withKey);
    const f = await journey('external', [], { authoredProvider, providerSelection: selected, builtinTailscale: true });
    await f.os.installEngineProbeTools();
    const api = await createGenericDefaultFactoryJourney(f, { agentIsolationEnabled });
    // Adoption must not opportunistically change a different existing operator;
    // a managed key join must bind operator setup to the captured daemon identity.
    f.hostNative.setTailscaleOperator('another-operator');
    return { f, api, selected };
  }

  it.each([false, true])('saves a restricted first SSH posture and returns the firewall apply step (lost reply: %s)', async lostReply => {
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true),
    });
    const { metadata: { reachabilityPosture: _posture, ...metadata }, metadataVersion } = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: metadataVersion, metadata }))
      .toMatchObject({ status: 'applied' });
    await f.hostNative.setNativeSshPort(22);
    const posture = MachineReachabilityPostureV1Schema.parse({
      revision: 0,
      management: { providers: [], publicSsh: { kind: 'open', port: 22, sourceCidrs: ['10.0.2.0/24'] },
        independentRecovery: { kind: 'providerConsole', evidence: 'userAttested', confirmedAtMs: 1_793_610_000_000 } },
      defaultServiceIngress: { kind: 'none' },
    });
    const review = parseReachabilityInspectResult(await inspectMachineReachability({
      serverId: 'generic-home', machineId, change: { kind: 'posture', posture },
    }, f.dependencies(f.context())));

    const configureInput = f.configureInput(review);
    // A non-SSH service arriving after review must not invalidate the SSH plan.
    f.hostNative.setNativeServicePort(27015);
    if (!lostReply) {
      const before = f.metadata.read();
      const unreviewed = await executeMachineReachabilityTransition({
        ...configureInput, reviewedPlanDigest: '0'.repeat(64),
      }, f.dependencies(f.context()));
      expect(unreviewed).toMatchObject({ ok: false, errorCode: 'plan_changed', effectAttempted: false });
      expect(f.metadata.read()).toEqual(before);
      expect(f.hostNative.firewallStages).toEqual([]);
    }

    if (lostReply) {
      f.metadata.setOnWrite(() => { throw new Error('Machine metadata write reply lost'); });
    }
    const configured = MachineReachabilityConfigureResultV1Schema.parse(await executeMachineReachabilityTransition(
      configureInput,
      f.dependencies({ ...f.context(), operationAcceptance: {
        operationId: 'first-ssh-posture', actionId: 'machines.reachability.configure', accept() {},
      } }),
    ));
    expect(configured).toMatchObject({
      status: 'saved_not_enforced', nextStep: 'apply_firewall_recipe', posture,
      observation: { management: { publicSsh: 'open' }, nativeFirewall: { ownedTable: 'absent' } },
    });
    expect(f.metadata.read()).toMatchObject({
      metadata: { reachabilityPosture: posture }, metadataVersion: metadataVersion + 2,
    });
    expect(f.hostNative.firewallStages).toEqual([]);
  });

  it.each([false, true])('keeps the unknown Leave result after reconnect (publication unavailable: %s)', async publicationUnavailable => {
    const selected = builtin(false);
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true), providerSelection: selected, builtinTailscale: true,
    });
    const { metadata, metadataVersion } = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: metadataVersion,
      metadata: { ...metadata, accessProviderSelections: [selected] } })).toMatchObject({ status: 'applied' });
    const review = parseReachabilityInspectResult(await inspectMachineReachability({
      serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'leave', selection: selected },
    }, f.dependencies(f.context())));
    const runNative = f.hostNative.runNative;
    let connected = true;
    vi.spyOn(f.hostNative, 'runNative').mockImplementation(async command => {
      const result = await runNative(command);
      if (command.executable.endsWith('tailscale') && command.args[0] === 'logout') {
        connected = false;
        throw Object.assign(new Error('Synthetic loss of native confirmation'), { code: 'EIO' });
      }
      return result;
    });
    const deps = f.dependencies({ ...f.context(), signal: new AbortController().signal, operationAcceptance: {
      operationId: 'builtin-leave-lost-confirmation', actionId: 'machines.reachability.configure', accept() {},
    } });
    const configured = MachineReachabilityConfigureResultV1Schema.parse(await executeMachineReachabilityTransition(
      f.configureInput(review), { ...deps,
        admitTailnetMembershipReconnect: () => ({
          port: f.metadata.port,
          currentPort: async () => { connected = true; return f.metadata.port; },
          dispose() {},
        }),
        publish: async observation => {
          if (!connected || publicationUnavailable) throw new Error('Synthetic disconnected Home transport');
          return deps.publish(observation);
        },
      },
    ));
    expect(f.hostNative.tailscaleMutations).toEqual([['logout']]);
    expect(configured).toMatchObject({ status: 'outcome_unknown', errorCode: 'native_effect_failed',
      observation: { privateNetworks: [{ provider: selected.provider, state: 'needsAuth', networkIdentity: null }] } });
  });

  it.each([true, false])('settles a Leave whose loss of the Home connection shows only while the result is saved (saved login: %s)', async savedLogin => {
    const selected = builtin(false);
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true), providerSelection: selected, builtinTailscale: true,
    });
    const { metadata, metadataVersion } = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: metadataVersion,
      metadata: { ...metadata, accessProviderSelections: savedLogin ? [selected] : [] } })).toMatchObject({ status: 'applied' });
    const review = parseReachabilityInspectResult(await inspectMachineReachability({
      serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'leave', selection: selected },
    }, f.dependencies(f.context())));
    const deps = f.dependencies({ ...f.context(), signal: new AbortController().signal, operationAcceptance: {
      operationId: 'builtin-leave-late-loss', actionId: 'machines.reachability.configure', accept() {},
    } });
    let lossSeen = false;
    let disposed = false;
    const configured = MachineReachabilityConfigureResultV1Schema.parse(await executeMachineReachabilityTransition(
      f.configureInput(review), { ...deps,
        // The connection captured at the start is gone after the logout.
        port: { read: () => f.metadata.port.read(), compareAndSwap: async () => { lossSeen = true; return { status: 'outcomeUnknown' }; } },
        admitTailnetMembershipReconnect: () => ({
          port: { read: () => f.metadata.port.read(),
            compareAndSwap: input => { lossSeen = true; return f.metadata.port.compareAndSwap(input); } },
          currentPort: async () => {
            expect(disposed).toBe(false);
            return lossSeen ? f.metadata.port : undefined;
          },
          dispose() { disposed = true; },
        }),
        publish: async observation => {
          if (!lossSeen) { lossSeen = true; throw new Error('socket has been disconnected'); }
          return deps.publish(observation);
        },
      },
    ));
    expect(f.hostNative.tailscaleMutations).toEqual([['logout']]);
    expect(configured).toMatchObject({ status: 'applied', selections: [] });
    expect(configured).not.toHaveProperty('errorCode');
    expect(f.metadata.read()).toMatchObject({ metadata: { accessProviderSelections: [] } });
    expect(disposed).toBe(true);
  });

  it('saves closing public SSH without turning on a firewall that is off, and leads to the firewall step', async () => {
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true), providerSelection: builtin(false), builtinTailscale: true,
    });
    await f.hostNative.setNativeSshPort(22);
    const current = MachineReachabilityPostureV1Schema.parse(f.metadata.read().metadata.reachabilityPosture);
    const change = (revision: number, confirmedAtMs: number) => ({ kind: 'posture' as const, posture: { ...current,
      revision: current.revision + revision, management: { ...current.management, publicSsh: { kind: 'closed' as const },
        independentRecovery: { kind: 'providerConsole' as const, evidence: 'userAttested' as const, confirmedAtMs } } } });
    // The second save confirms the recovery path again. That must not turn it on either.
    for (const next of [change(1, 1_793_610_000_000), change(2, 1_793_610_100_000)]) {
      const review = parseReachabilityInspectResult(await inspectMachineReachability({ serverId: 'generic-home', machineId, change: next },
        f.dependencies(f.context())));
      expect(review.plan?.basis).toMatchObject({ nativeFirewall: { status: 'available', ownedTable: 'absent' } });
      expect(review.plan?.basis).not.toHaveProperty('firewallTransition');
      const configured = MachineReachabilityConfigureResultV1Schema.parse(await executeMachineReachabilityTransition(f.configureInput(review),
        f.dependencies({ ...f.context(), operationAcceptance: { operationId: `ssh-closed-${next.posture.revision}`,
          actionId: 'machines.reachability.configure', accept() {} } })));
      expect(configured).toMatchObject({ status: 'saved_not_enforced', nextStep: 'apply_firewall_recipe', posture: next.posture,
        observation: { nativeFirewall: { ownedTable: 'absent' } } });
    }
    expect(f.hostNative.firewallStages).toEqual([]);
  });

  it('observes native Tailscale membership without a saved selection and leaves through the reviewed Action', async () => {
    const selected = builtin(false);
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true), providerSelection: selected, builtinTailscale: true,
    });
    const { metadata: { reachabilityPosture: _posture, ...metadata }, metadataVersion } = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: metadataVersion, metadata }))
      .toMatchObject({ status: 'applied' });
    await f.hostNative.setNativeSshPort(null);
    const request = { serverId: 'generic-home', machineId };
    expect(await inspectMachineReachability(request, f.dependencies(f.context()))).toMatchObject({
      posture: null, selections: [],
      observation: { privateNetworks: [{ provider: selected.provider, state: 'ready' }] },
    });
    expect(f.hostNative.calls.filter(command => command.args[0] === 'status' && command.executable.endsWith('tailscale'))).toHaveLength(1);
    const review = parseReachabilityInspectResult(await inspectMachineReachability({ ...request,
      change: { kind: 'privateNetwork', intent: 'leave', selection: selected },
    }, f.dependencies(f.context())));
    expect(review.plan?.basis.nativeProfiles).toEqual([{ provider: selected.provider,
      profileId: 'observed-native-profile', networkIdentity: 'example.ts.net' }]);
    const configured = await executeMachineReachabilityTransition(f.configureInput(review),
      f.dependencies({ ...f.context(), operationAcceptance: {
        operationId: 'native-membership-leave', actionId: 'machines.reachability.configure', accept() {},
      } }));
    expect(configured).toMatchObject({ status: 'applied', observation: { privateNetworks: [] } });
    expect(f.hostNative.tailscaleMutations).toEqual([['logout']]);
    expect(f.metadata.read()).toMatchObject({ metadata: { accessProviderSelections: [] }, metadataVersion: metadataVersion + 1 });
  });

  it.each([1, 2])('keeps confirmed native Leave when the provider transport fails on read %s', async failRead => {
    const selected = builtin(false);
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true),
      providerSelection: selected, builtinTailscale: true,
    });
    const { metadata, metadataVersion } = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: metadataVersion,
      metadata: { ...metadata, accessProviderSelections: [selection] } })).toMatchObject({ status: 'applied' });
    let readsAfterLogout = 0;
    const hostReviewedChild: HostReviewedChildPortV1 = {
      async invoke() {
        if (f.hostNative.tailscaleState() === 'NeedsLogin' && ++readsAfterLogout >= failRead) {
          const code = 'plugin_exec_termination_incomplete';
          return { ok: false, errorCode: code, error: code };
        }
        return { ok: true, result: { kind: 'confirmed', facts: { state: 'stopped' } } };
      },
    };
    const context = { ...f.context(), hostReviewedChild };
    const review = parseReachabilityInspectResult(await inspectMachineReachability({
      serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'leave', selection: selected },
    }, f.dependencies(context)));
    const result = await executeMachineReachabilityTransition(f.configureInput(review),
      f.dependencies({ ...context, operationAcceptance: {
        operationId: 'native-leave-with-unread-provider', actionId: 'machines.reachability.configure', accept() {},
      } }));
    expect(f.hostNative.tailscaleMutations).toEqual([['logout']]);
    expect(readsAfterLogout).toBeGreaterThanOrEqual(failRead);
    expect(result).toMatchObject({ status: 'applied', observation: {
      privateNetworks: [expect.objectContaining({ provider: selection.provider, state: 'unavailable' })],
    } });
  });

  it('settles a plain Network Inspect on an Ask Machine without protected reads or attendance', async () => {
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true),
    });
    const snapshot = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: snapshot.metadataVersion,
      metadata: { ...snapshot.metadata, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'ops.admin' } } }))
      .toMatchObject({ status: 'applied' });
    const deps = f.dependencies(f.context());
    const prompt = vi.fn(async () => null);
    const result = await inspectMachineReachability({ serverId: 'generic-home', machineId }, {
      ...deps, elevation: { ...deps.elevation, prompt },
    });
    expect(result).toMatchObject({ observation: { management: { daemon: 'ready', publicSsh: 'unknown' },
      nativeFirewall: { status: 'unavailable', requiredFact: 'protectedNativeFirewall' } } });
    expect(prompt).not.toHaveBeenCalled();
    expect(f.elevation.launches).toEqual([]);
    expect(f.hostNative.firewallStages).toEqual([]);
  });

  it.each([false, true])('uses one protected review for the unchanged first save (review superseded: %s)', async superseded => {
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true),
    });
    const { metadata: { reachabilityPosture: _posture, ...metadata }, metadataVersion } = f.metadata.read();
    expect(await f.metadata.port.compareAndSwap({ expectedMetadataVersion: metadataVersion, metadata }))
      .toMatchObject({ status: 'applied' });
    const request = { serverId: 'generic-home', machineId };
    const dependencies = (context = f.context()) => ({
      ...f.dependencies(context), readPublishedReachability: () => f.publications.at(-1),
    });
    await f.hostNative.setNativeSshPort(22);
    const review = parseReachabilityInspectResult(await inspectMachineReachability({
      ...request, reviewCurrentPosture: true,
    }, dependencies()));
    const configureInput = review.initialPostureReview?.configureInput;
    expect(configureInput?.change).toMatchObject({ kind: 'posture', posture: {
      management: { publicSsh: { kind: 'open', port: 22 } },
    } });
    if (configureInput?.change.kind !== 'posture') throw new Error('Expected the unchanged first save prepared from protected facts');
    const refresh = parseReachabilityInspectResult(await inspectMachineReachability(request, dependencies()));
    expect(refresh.initialPostureReview).toEqual({ kind: 'required' });
    expect(refresh.observation.nativeFirewall).toEqual(review.observation.nativeFirewall);
    if (superseded) {
      await f.hostNative.setNativeSshPort(2022);
      const latest = parseReachabilityInspectResult(await inspectMachineReachability({
        ...request, reviewCurrentPosture: true,
      }, dependencies()));
      expect(latest.observation.nativeFirewall).not.toEqual(review.observation.nativeFirewall);
    }
    const checks = () => f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).map(request => request.mode);
    expect(checks()).toEqual(superseded ? ['check', 'check'] : ['check']);
    const result = await executeMachineReachabilityTransition(configureInput, dependencies({
      ...f.context(), operationAcceptance: {
        operationId: 'unchanged-first-posture', actionId: 'machines.reachability.configure', accept() {},
      },
    }));
    if (superseded) {
      expect(result).toMatchObject({ ok: false, errorCode: 'plan_changed', effectAttempted: false });
      expect(f.metadata.read()).toMatchObject({ metadataVersion: metadataVersion + 1, metadata });
    } else {
      expect(result).toMatchObject({ status: 'saved_not_enforced', observation: {
        nativeFirewall: review.observation.nativeFirewall,
      } });
      expect(f.metadata.read()).toMatchObject({ metadataVersion: metadataVersion + 2, metadata: {
        reachabilityPosture: configureInput.change.posture,
      } });
    }
    expect(checks()).toEqual(superseded ? ['check', 'check'] : ['check']);
    expect(f.hostNative.firewallStages).toEqual([]);
  });

  // Reuse the generic journey's Server QB87 Home-acquisition budget. The
  // observable Action bodies keep the CLI's unchanged 30-second budget.
  describe('without a selected key', () => {
    let prepared: Awaited<ReturnType<typeof fixture>>;
    beforeEach(async () => { prepared = await fixture(false); }, 120_000);

  it('cancels an unanswered Network review password at the existing operation owner before elevation', async () => {
    const { f, api } = prepared;
    let taskId: string | undefined;
    let pending: ReturnType<typeof api.inspectOriginalCli> | undefined;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'ops.admin' } } }))
        .toMatchObject({ status: 'applied' });
      pending = api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId, reviewCurrentPosture: true });
      await Promise.race([
        api.processBoundary.administratorPrompt,
        pending.then(result => { throw new Error(`Network CHECK settled before the sudo prompt: ${result.ok ? 'ok' : result.errorCode}`); }),
      ]);
      let operationId: string | undefined;
      await vi.waitFor(async () => {
        const operations = await api.listOperations();
        const held = operations.items.find(operation => operation.domainRef?.kind === 'machineSetup'
          && operation.domainRef.setupTask?.prompt?.kind === 'sudo.password');
        expect(held).toBeDefined();
        operationId = held?.operationId;
        if (held?.domainRef?.kind === 'machineSetup') taskId = held.domainRef.setupTask?.id;
      });
      const held = (await api.listOperations()).items.find(operation => operation.operationId === operationId);
      expect(held).toMatchObject({ state: 'running', cancellation: 'supported' });
      expect(f.elevation.launches).toEqual([]);
      expect(await api.invoke(ACTION_OPERATION_RPC_METHODS_V1.cancel, { operationId })).toEqual({ kind: 'requested' });
      expect(await pending).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect((await api.listOperations()).items.find(operation => operation.operationId === operationId))
        .toMatchObject({ state: 'cancelled' });
      expect(f.elevation.launches).toEqual([]);
      expect(f.hostNative.firewallStages).toEqual([]);
    } finally {
      if (taskId) await getLiveSystemTasksRunnerAdapter().cancel({ taskId });
      await api.dispose();
      await pending;
    }
  });

  it('preserves Ask administrator refusal and remedy in the Action and serialized Activity before a password', async () => {
    const { f, api } = prepared;
    const daemonUsername = f.identity.daemon.username;
    // The OS fixture's account facts feed the observer captured by the real
    // routes; choose an admissible daemon name independent of the test host.
    f.identity.daemon.username = 'ops.admin';
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'ops.admin' } } }))
        .toMatchObject({ status: 'applied' });
      const seenOperations = new Set((await api.listOperations()).items.map(operation => operation.operationId));
      const result = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId, reviewCurrentPosture: true });
      expect(result).toMatchObject({ ok: false, errorCode: 'native_check_unavailable', details: {
        failure: { kind: 'native_check_unavailable', requiredFact: 'distinctAdministrator', remedy: expect.any(String) },
        remedy: expect.any(String),
      } });
      const operation = (await api.listOperations()).items.find(candidate => !seenOperations.has(candidate.operationId)
        && candidate.actionId === 'machines.reachability.inspect');
      expect(operation).toMatchObject({ state: 'failed', error: { errorCode: 'native_check_unavailable', details: {
        failure: { kind: 'native_check_unavailable', requiredFact: 'distinctAdministrator', remedy: expect.any(String) },
        remedy: expect.any(String),
      } } });
      expect(f.elevation.launches).toEqual([]);
      expect(f.hostNative.firewallStages).toEqual([]);
      expect(f.home.approvalRequests()).toEqual([]);
      expect((await api.listOperations()).items.flatMap(candidate => candidate.domainRef?.kind === 'machineSetup'
        ? [candidate.domainRef.setupTask?.prompt].filter(Boolean) : [])).toEqual([]);
    } finally { f.identity.daemon.username = daemonUsername; await api.dispose(); }
  });

  it('preserves the native Caddy fact and recovery through one root CHECK when daemon Docker is denied', async () => {
    const { f, api } = prepared;
    try {
      await f.hostNative.setNativeSshPort(22);
      await f.hostNative.turnFirewallOn();
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const current = MachineReachabilityPostureV1Schema.parse(snapshot.metadata.reachabilityPosture);
      const posture = { ...current, revision: current.revision + 1,
        management: { ...current.management, publicSsh: { kind: 'closed' as const },
          independentRecovery: { kind: 'providerConsole' as const, evidence: 'userAttested' as const, confirmedAtMs: 1_793_610_000_000 } } };
      const container = { Id: 'owned-caddy', Name: '/happier-caddy',
        Config: { Image: nativeCaddyImage, Cmd: ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'],
          Labels: { 'dev.happier.machine-setup.recipe': 'caddy@1' } },
        HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Mounts: [], Binds: null,
          PortBindings: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }] } },
        State: { Running: false }, NetworkSettings: { Networks: {}, Ports: null } };
      const runNative = f.hostNative.runNative;
      const docker = vi.spyOn(f.hostNative, 'runNative').mockImplementation(async command => {
        if (command.executable !== 'docker' || command.args[0] !== 'container') return runNative(command);
        if (process.getuid?.() !== 0) return { code: 1, stdout: '', stderr: 'private Docker permission diagnostic' };
        if (command.args[1] === 'ls') return { code: 0, stdout: JSON.stringify(container.Id), stderr: '' };
        if (command.args[1] === 'inspect') return { code: 0, stdout: JSON.stringify([container]), stderr: '' };
        throw new Error('Caddy review must not mutate Docker');
      });
      try {
        const result = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
          change: { kind: 'posture', posture } });
        expect(result.ok, JSON.stringify(result)).toBe(true);
        const inspected = parseReachabilityInspectResult(result.ok ? result.result : result);
        expect(inspected.plan?.basis.firewallTransition?.intent.caddy.publicBindings).toEqual([
          { requirementId: nativeCaddyProfile.publicPortRequirements[0].id, exposure: 'public', protocol: 'tcp',
            containerPort: 80, hostPort: 80, hostAddress: '0.0.0.0' },
        ]);
        expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).map(request => request.mode)).toEqual(['check']);
        expect(api.client.getMachineMetadataSnapshot()).toEqual(snapshot);
        expect(f.hostNative.firewallStages).toEqual([]);
      } finally { docker.mockRestore(); }
    } finally { await api.dispose(); }
  });

  it('preserves the native Caddy fact and recovery when SSH closure review cannot inventory Docker', async () => {
    const { f, api } = prepared;
    try {
      await f.hostNative.setNativeSshPort(22);
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const current = MachineReachabilityPostureV1Schema.parse(snapshot.metadata.reachabilityPosture);
      const posture = { ...current, revision: current.revision + 1,
        management: { ...current.management, publicSsh: { kind: 'closed' as const },
          independentRecovery: { kind: 'providerConsole' as const, evidence: 'userAttested' as const, confirmedAtMs: 1_793_610_000_000 } } };
      const nativeFailures = [
        { code: null, errorCode: 'ENOENT', stdout: '', stderr: '' },
        { code: 1, stdout: '', stderr: 'private Docker permission diagnostic' },
        { code: 1, stdout: '', stderr: 'private Docker transport diagnostic' },
        { code: 0, stdout: 'private malformed Docker inventory', stderr: '' },
      ] satisfies MachineSetupNativeCommandResult[];
      let nativeFailure = nativeFailures[0]!;
      const runNative = f.hostNative.runNative;
      // Docker execution is the OS boundary. The CLI, Home admission, daemon
      // route, task, producer and Action failure projection remain real.
      const docker = vi.spyOn(f.hostNative, 'runNative').mockImplementation(command =>
        command.executable === 'docker' && command.args[0] === 'container' && command.args[1] === 'ls'
          ? Promise.resolve(nativeFailure) : runNative(command));
      try {
        const seenOperations = new Set((await api.listOperations()).items.map(operation => operation.operationId));
        for (const failure of nativeFailures) {
          nativeFailure = failure;
          const result = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
            change: { kind: 'posture', posture } });
          expect(result).toMatchObject({ ok: false, errorCode: 'required_fact_unavailable', effectAttempted: false,
            details: { requiredFact: 'caddyContainer',
              failure: { kind: 'native_observation_unavailable', requiredFact: 'caddyContainer',
                ...(failure.errorCode ? { errorCode: failure.errorCode } : {}) },
              remedy: expect.any(String) } });
          expect(JSON.stringify(result)).not.toContain('private ');
          const operation = (await api.listOperations()).items.find(candidate => !seenOperations.has(candidate.operationId)
            && candidate.actionId === 'machines.reachability.inspect');
          expect(operation).toMatchObject({ state: 'failed', error: { errorCode: 'required_fact_unavailable',
            details: { requiredFact: 'caddyContainer', failure: { kind: 'native_observation_unavailable',
              requiredFact: 'caddyContainer' }, remedy: expect.any(String) } } });
          if (operation) seenOperations.add(operation.operationId);
        }
      } finally { docker.mockRestore(); }
      expect(api.client.getMachineMetadataSnapshot()).toEqual(snapshot);
      expect(f.home.approvalRequests()).toEqual([]);
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).map(request => request.mode))
        .toEqual(nativeFailures.map(() => 'check'));
      expect(f.hostNative.firewallStages).toEqual([]);
    } finally { await api.dispose(); }
  });

  it.each([false, true])('reviews a Machine without a saved posture through its canonical Home identity (managed CLI installed: %s)', async installed => {
    const { f, api } = prepared;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const { reachabilityPosture: _posture, ...metadata } = snapshot.metadata;
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion, metadata }))
        .toMatchObject({ status: 'applied' });
      const { installedCli: executablePath } = resolveMachineEffectCli();
      if (!installed) await unlink(executablePath);
      const result = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId, reviewCurrentPosture: true });
      if (installed) {
        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result).toMatchObject({ ok: true, result: { posture: null,
          observation: { nativeFirewall: { status: 'unavailable', requiredFact: expect.any(String),
            remedy: expect.stringContaining('machines.reachability.inspect') } } } });
        const review = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
          change: { kind: 'posture', posture: { revision: 0,
            management: { providers: [], publicSsh: { kind: 'closed' } }, defaultServiceIngress: { kind: 'none' } } } });
        expect(review).toMatchObject({ ok: false, errorCode: 'native_check_unavailable', details: {
          failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', phase: 'check', requiredFact: expect.any(String) },
          remedy: expect.stringContaining('machines.reachability.inspect'),
        } });
        const operation = (await api.listOperations()).items.find(candidate => candidate.actionId === 'machines.reachability.inspect'
          && candidate.state === 'failed');
        expect(operation).toMatchObject({ state: 'failed', error: { errorCode: 'native_check_unavailable', details: {
          failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', requiredFact: expect.any(String) },
          remedy: expect.stringContaining('machines.reachability.inspect'),
        } } });
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: 'managed_cli_unavailable',
          details: { recovery: { kind: 'install_managed_cli', executablePath } } });
      }
      expect(await api.inspectOriginalCli({ serverId: 'srv_other-home', machineId }))
        .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
      expect(f.home.approvalRequests()).toEqual([]);
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).map(request => request.mode)).toEqual(installed ? ['check', 'check'] : []);
      expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready', metadataVersion: snapshot.metadataVersion + 1, metadata });
    } finally { await api.dispose(); }
  });

  it('reviews a Machine owner widening a saved public SSH posture', async () => {
    const { f, api } = prepared;
    try {
      await f.hostNative.setNativeSshPort(22);
      await f.hostNative.turnFirewallOn();
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const saved = MachineReachabilityPostureV1Schema.parse({ revision: 0,
        management: { providers: [], publicSsh: { kind: 'open', port: 22, sourceCidrs: ['10.0.2.0/24'] },
          independentRecovery: { kind: 'providerConsole', evidence: 'userAttested', confirmedAtMs: 1_793_610_000_000 } },
        defaultServiceIngress: { kind: 'none' } });
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, reachabilityPosture: saved } })).toMatchObject({ status: 'applied' });
      const publicSsh = { kind: 'open' as const, port: 22, sourceCidrs: ['0.0.0.0/0', '::/0'] };
      const posture = { ...saved, revision: 1, management: { ...saved.management, publicSsh } };
      const raw = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId, change: { kind: 'posture', posture } });
      expect(raw.ok, JSON.stringify(raw)).toBe(true);
      if (!raw.ok) throw new Error(raw.errorCode);
      const review = parseReachabilityInspectResult(raw.result);
      expect(review).toMatchObject({ plan: { basis: { firewallTransition: { intent: { kind: 'retainSsh', publicSsh } } } } });
      expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready', metadata: { reachabilityPosture: saved } });
      expect(f.hostNative.firewallStages).toEqual([]);
    } finally { await api.dispose(); }
  });

  it('offers the exact unchanged first posture through the reachability Actions and requires Manage to save', async () => {
    const { f, api } = prepared;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const { reachabilityPosture: _posture, ...metadata } = snapshot.metadata;
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion, metadata }))
        .toMatchObject({ status: 'applied' });
      await f.hostNative.setNativeSshPort(22);
      const inspectInput = { serverId: f.home.serverIdentityId, machineId };
      const inspect = async (input: MachineReachabilityInspectInputV1 = inspectInput) => {
        const result = await api.inspectOriginalCli(input);
        if (!result.ok) throw new Error(result.errorCode);
        return parseReachabilityInspectResult(result.result);
      };
      const review = await inspect({ ...inspectInput, reviewCurrentPosture: true });
      const expectedPosture = { revision: 0, management: { providers: [],
        publicSsh: { kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0', '::/0'] } },
        defaultServiceIngress: { kind: 'none' } };
      expect(review).toMatchObject({ posture: null, observation: { management: { publicSsh: 'open' },
        nativeFirewall: { status: 'available', retainedSshEndpoints: expect.arrayContaining([
          expect.objectContaining({ port: 22, sourceCidrs: ['0.0.0.0/0'] }),
        ]) } },
        initialPostureReview: { kind: 'required', configureInput: {
          ...inspectInput, change: { kind: 'posture', posture: expectedPosture },
          reviewedPlanBasis: { currentPostureRevision: null, nativeFirewall: review.observation.nativeFirewall },
        } } });
      const configureInput = review.initialPostureReview?.configureInput;
      if (!configureInput) throw new Error('Expected an owner-prepared no-change Configure input');
      const context = f.context();
      await expect(api.client.executeMachineReachabilityAction({
        actionId: 'machines.reachability.configure', input: configureInput, context,
      }, {
        signal: api.signal, verifyMachineAdmissionCurrent: async () => true,
        machineAdmission: { actorAccountId: 'use-guest', custodianAccountId: f.accountRuntime.accountId,
          machineId, installationId: api.machine.installationId, role: 'use', encryptionMode: 'plain' },
      })).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
      expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ metadata, metadataVersion: snapshot.metadataVersion + 1 });
      const saved = await executeReviewedReachabilityConfigure(f, api, review, { configureInput });
      expect(parseCompletedReachabilityConfigure(saved.result)).toMatchObject({
        status: 'saved_not_enforced', posture: expectedPosture, nextStep: 'apply_firewall_recipe',
        observation: { nativeFirewall: review.observation.nativeFirewall },
      });
      expect(f.hostNative.firewallStages).toEqual([]);
      const after = await inspect();
      expect(after.posture).toEqual(expectedPosture);
      expect(after.observation.nativeFirewall).toEqual(review.observation.nativeFirewall);
      expect(after.initialPostureReview).toBeUndefined();
    } finally { await api.dispose(); }
  });

  it.each([false, true])('reviews and configures the first posture against native SSH facts, refusing changed facts (socket activation: %s)', async socketActivated => {
    const { f, api } = prepared;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const { reachabilityPosture: _posture, ...metadata } = snapshot.metadata;
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion, metadata }))
        .toMatchObject({ status: 'applied' });
      await f.hostNative.setNativeSshPort(22, socketActivated);
      const posture = MachineReachabilityPostureV1Schema.parse({ revision: 0,
        management: { providers: [], publicSsh: { kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0', '::/0'] },
          independentRecovery: { kind: 'providerConsole', evidence: 'userAttested', confirmedAtMs: 1_793_610_000_000 } },
        defaultServiceIngress: { kind: 'none' } });
      const reviewFirst = async () => {
        const raw = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
          change: { kind: 'posture', posture } });
        expect(raw.ok, JSON.stringify(raw)).toBe(true);
        if (!raw.ok) throw new Error(raw.errorCode);
        return parseReachabilityInspectResult(raw.result);
      };
      const review = await reviewFirst();
      expect(review).toMatchObject({ posture: null, plan: { basis: { currentPostureRevision: null } },
        observation: { management: { publicSsh: 'open' }, nativeFirewall: { status: 'available',
          retainedSshEndpoints: expect.arrayContaining([expect.objectContaining({ port: 22, sourceCidrs: ['0.0.0.0/0'] })]) } } });
      const { caddy: _caddy, ...sshFacts } = review.observation.nativeFirewall!;
      expect(review.plan?.basis).toMatchObject({ nativeFirewall: sshFacts });
      expect(review.plan?.basis.nativeFirewall).not.toHaveProperty('caddy');
      const before = api.client.getMachineMetadataSnapshot();
      const stale = await executeReviewedReachabilityConfigure(f, api, review, {
        async beforeDecision() { await f.hostNative.setNativeSshPort(2205, socketActivated); },
      });
      expect(stale.result).toMatchObject({ ok: false, errorCode: 'plan_changed', effectAttempted: false });
      expect(api.client.getMachineMetadataSnapshot()).toEqual(before);
      await f.hostNative.setNativeSshPort(22, socketActivated);
      const fresh = await reviewFirst();
      const saved = await executeReviewedReachabilityConfigure(f, api, fresh);
      expect(parseCompletedReachabilityConfigure(saved.result)).toMatchObject({
        status: 'saved_not_enforced', nextStep: 'apply_firewall_recipe', posture,
      });
      const existing = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'posture', posture: { ...posture, revision: 1 } },
      }));
      expect(existing.plan?.basis.currentPostureRevision).toBe(0);
      expect(existing.plan?.basis).not.toHaveProperty('nativeFirewall');
      expect(parseCompletedReachabilityConfigure((await executeReviewedReachabilityConfigure(f, api, existing)).result))
        .toMatchObject({ status: 'applied', posture: { ...posture, revision: 1 } });
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).every(request => request.mode === 'check')).toBe(true);
      expect(f.hostNative.calls.filter(call => call.executable === '/usr/sbin/nft').every(call =>
        call.args.join(' ') === '--version' || call.args.join(' ') === '-j list tables')).toBe(true);
    } finally { await api.dispose(); }
  });

  it('refuses to review SSH closure when an open TCP port also allows SSH', async () => {
    const { f, api } = prepared;
    try {
      await f.hostNative.setNativeSshPort(22, true);
      await f.hostNative.turnFirewallOn(['22']);
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const current = MachineReachabilityPostureV1Schema.parse(snapshot.metadata.reachabilityPosture);
      const posture = { ...current, revision: current.revision + 1,
        management: { ...current.management, publicSsh: { kind: 'closed' as const },
          independentRecovery: { kind: 'providerConsole' as const, evidence: 'userAttested' as const, confirmedAtMs: 1_793_610_000_000 } } };

      expect(await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
        change: { kind: 'posture', posture } })).toMatchObject({
        ok: false, errorCode: 'ssh_open_port_conflict',
      });
      expect(api.client.getMachineMetadataSnapshot()).toEqual(snapshot);
      expect(f.hostNative.firewallStages).toEqual([]);
    } finally { await api.dispose(); }
  });

  // MACH-COMPOSE-1107 T2-INGRESS: a default is a Domain-route selection,
  // independent of management membership and the retained-SSH transaction.
  it.each([
    { defaultServiceIngress: { kind: 'none' as const }, rejectPublication: false },
    { defaultServiceIngress: { kind: 'provider' as const, selection: { provider: { kind: 'builtin' as const, id: 'cloudflareNamed' },
      config: { hostname: 'app.example.test' }, credentialRefs: [] } }, rejectPublication: false },
    { defaultServiceIngress: { kind: 'provider' as const, selection: { provider: { kind: 'builtin' as const, id: 'tailscaleServe' },
      config: {}, credentialRefs: [] } }, rejectPublication: false },
    { defaultServiceIngress: { kind: 'none' as const }, rejectPublication: true },
  ])('applies an approved public SSH closure with default ingress %j before saving the posture', async ({ defaultServiceIngress, rejectPublication }) => {
    const { f, api } = prepared;
    await api.connectMachineControl();
    try {
      await f.hostNative.setNativeSshPort(2205);
      await f.hostNative.turnFirewallOn();
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const current = MachineReachabilityPostureV1Schema.parse(snapshot.metadata.reachabilityPosture);
      const posture = { ...current, revision: current.revision + 1, defaultServiceIngress,
        management: { ...current.management, publicSsh: { kind: 'closed' as const },
          independentRecovery: { kind: 'providerConsole' as const, evidence: 'userAttested' as const, confirmedAtMs: 1_793_610_000_000 } } };
      f.hostNative.setOnFirewallMutation(() => {
        expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready',
          metadata: { reachabilityPosture: current } });
      });
      const raw = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
        change: { kind: 'posture', posture } });
      expect(raw.ok, JSON.stringify(raw)).toBe(true);
      if (!raw.ok) throw new Error(raw.errorCode);
      const review = parseReachabilityInspectResult(raw.result);
      expect(review.plan?.basis).toMatchObject({ firewallTransition: {
        intent: { kind: 'retainSsh', publicSsh: { kind: 'closed' } },
      } });
      const priorFile = async (path: string) => readFile(path, 'utf8')
        .then(content => ({ kind: 'file' as const, content }), error => {
          if (error.code !== 'ENOENT') throw error;
          return { kind: 'absent' as const };
        });
      const priorRules = await priorFile('/etc/happier/firewall/rules.nft');
      const priorUnit = await priorFile('/etc/systemd/system/happier-firewall.service');
      api.setStatePublicationRejected(rejectPublication);
      const configured = await executeReviewedReachabilityConfigure(f, api, review);
      if (rejectPublication) {
        expect(configured.result).toMatchObject({ ok: false, errorCode: 'machine_reachability_publication_unavailable',
          effectAttempted: true, details: { status: 'recoveryRequired', recovery: { rules: priorRules, unit: priorUnit } } });
        expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready', metadata: { reachabilityPosture: posture } });
        const rules = await readFile('/etc/happier/firewall/rules.nft', 'utf8');
        expect(rules).toContain('ct state new drop');
        expect(rules).not.toContain('tcp dport 2205 accept');
        return;
      }
      expect(parseCompletedReachabilityConfigure(configured.result)).toMatchObject({ status: 'applied', posture,
        observation: { management: { publicSsh: 'closed' } },
        recovery: { rules: priorRules, unit: priorUnit, boot: {
          present: expect.any(Boolean), enabled: expect.any(Boolean), running: expect.any(Boolean),
        } } });
      const rules = await import('node:fs/promises').then(fs => fs.readFile('/etc/happier/firewall/rules.nft', 'utf8'));
      expect(rules).toContain('ct state new drop');
      expect(rules).not.toContain('tcp dport 2205 accept');
      // The rules in force already keep SSH, so only the closing ones are loaded.
      expect(f.hostNative.firewallStages).toEqual([rules]);
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests)).toEqual(expect.arrayContaining([
        expect.objectContaining({ mode: 'apply' }),
      ]));
      const saved = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId,
      }));
      expect(saved.posture).toEqual(posture);
      expect(saved.observation.ingress).toEqual(defaultServiceIngress.kind === 'none' ? [] : [expect.objectContaining({
        provider: defaultServiceIngress.selection.provider,
      })]);
    } finally { api.setStatePublicationRejected(false); await api.dispose(); }
  });

  it('refuses unavailable, malformed and management-only defaults without native or metadata effects', async () => {
    const { f, api } = prepared;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const current = MachineReachabilityPostureV1Schema.parse(snapshot.metadata.reachabilityPosture);
      const callsBefore = f.hostNative.calls.length;
      for (const [selection, errorCode] of [
        [{ provider: { kind: 'builtin', id: 'missing-ingress' }, config: {}, credentialRefs: [] }, 'access_provider_unavailable'],
        [{ provider: { kind: 'builtin', id: 'cloudflareNamed' }, config: {}, credentialRefs: [] }, 'invalid_access_provider_selection'],
        [builtin(false), 'access_provider_target_unsupported'],
      ] satisfies [AccessProviderSelectionV1, string][]) {
        expect(await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
          change: { kind: 'posture', posture: { ...current, revision: current.revision + 1,
            defaultServiceIngress: { kind: 'provider', selection } } },
        })).toMatchObject({ ok: false, errorCode });
      }
      expect(f.hostNative.calls).toHaveLength(callsBefore);
      expect(api.client.getMachineMetadataSnapshot()).toEqual(snapshot);
      expect(f.home.approvalRequests()).toEqual([]);
    } finally { await api.dispose(); }
  });

  it('saves default ingress while keeping SSH open and reports missing native setup without a mutation', async () => {
    const { f, api } = prepared;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const current = MachineReachabilityPostureV1Schema.parse(snapshot.metadata.reachabilityPosture);
      const posture = { ...current, revision: current.revision + 1,
        defaultServiceIngress: { kind: 'provider' as const, selection: {
          provider: { kind: 'builtin' as const, id: 'caddy' }, config: {}, credentialRefs: [],
        } } };
      const raw = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
        change: { kind: 'posture', posture } });
      expect(raw.ok, JSON.stringify(raw)).toBe(true);
      if (!raw.ok) throw new Error(raw.errorCode);
      const review = parseReachabilityInspectResult(raw.result);
      expect(review.plan?.basis.firewallTransition).toBeUndefined();
      const configured = parseCompletedReachabilityConfigure((await executeReviewedReachabilityConfigure(f, api, review)).result);
      expect(configured).toMatchObject({ status: 'applied', posture, observation: { ingress: [{
        provider: posture.defaultServiceIngress.selection.provider,
        state: 'needsSetup', code: 'needs_setup', remedies: ['configure'],
      }] } });
      expect(f.hostNative.firewallStages).toEqual([]);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).every(request => request.mode === 'check')).toBe(true);
      expect(f.home.approvalRequests().map(request => request.actionId)).toEqual(['machines.reachability.configure']);
    } finally { await api.dispose(); }
  });

  it('reviews and saves a first posture with no native SSH listener or owned firewall without inventing an SSH rule', async () => {
    const { f, api } = prepared;
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const { reachabilityPosture: _posture, ...metadata } = snapshot.metadata;
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion, metadata }))
        .toMatchObject({ status: 'applied' });
      await f.hostNative.setNativeSshPort(null);
      const posture = MachineReachabilityPostureV1Schema.parse({ revision: 0,
        management: { providers: [], publicSsh: { kind: 'closed' } }, defaultServiceIngress: { kind: 'none' } });
      const raw = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId, reviewCurrentPosture: true });
      expect(raw.ok, JSON.stringify(raw)).toBe(true);
      if (!raw.ok) throw new Error(raw.errorCode);
      const review = parseReachabilityInspectResult(raw.result);
      expect(review).toMatchObject({ posture: null,
        observation: { management: { publicSsh: 'closed' }, nativeFirewall: {
          status: 'available', ownedTable: 'absent', retainedSshEndpoints: [],
        } }, initialPostureReview: { kind: 'required', configureInput: {
          change: { kind: 'posture', posture }, reviewedPlanBasis: { nativeFirewall: review.observation.nativeFirewall },
        } } });
      const configureInput = review.initialPostureReview?.configureInput;
      if (!configureInput) throw new Error('Expected an owner-prepared no-change Configure input');
      const saved = await executeReviewedReachabilityConfigure(f, api, review, { configureInput });
      expect(parseCompletedReachabilityConfigure(saved.result)).toMatchObject({ status: 'applied', posture });
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests).map(request => request.mode)).toEqual(['check']);
      expect(f.hostNative.calls.filter(call => call.executable === '/usr/sbin/nft').every(call =>
        call.args.join(' ') === '--version' || call.args.join(' ') === '-j list tables')).toBe(true);
    } finally { await api.dispose(); }
  });

  it('lists native descriptors and inspects selected Caddy without elevation on passive Inspect', async () => {
    const { f, api } = prepared;
    try {
      const beforeDocker = f.hostNative.calls.filter(call => call.executable === 'docker').length;
      const catalog = relayAccessProviderDescriptors;
      expect(catalog).toEqual(expect.arrayContaining([
        expect.objectContaining({ provider: { kind: 'builtin', id: 'tailscale' }, definition: expect.objectContaining({
          actions: { inspect: 'machines.reachability.inspect', join: 'machines.reachability.configure', leave: 'machines.reachability.configure' },
        }) }),
        expect.objectContaining({ provider: { kind: 'builtin', id: 'caddy' }, definition: expect.objectContaining({
          actions: { inspect: 'machines.reachability.inspect', configure: 'machines.reachability.configure', disable: 'machines.reachability.configure' },
        }) }),
      ]));
      expect(f.hostNative.calls.filter(call => call.executable === 'docker')).toHaveLength(beforeDocker);
      const empty = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', { serverId: 'generic-home', machineId }));
      expect(empty.observation.ingress).toEqual([]);
      expect(f.hostNative.calls.filter(call => call.executable === 'docker')).toHaveLength(beforeDocker);
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      const selection: AccessProviderSelectionV1 = { provider: { kind: 'builtin', id: 'caddy' }, config: {}, credentialRefs: [] };
      const posture = MachineReachabilityPostureV1Schema.parse({ revision: 0,
        management: { providers: [], publicSsh: { kind: 'closed' } }, defaultServiceIngress: { kind: 'provider', selection },
      });
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, reachabilityPosture: posture },
      })).toMatchObject({ status: 'applied' });
      const observed = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', { serverId: 'generic-home', machineId }));
      expect(observed.observation.ingress).toEqual([expect.objectContaining({
        provider: selection.provider, state: 'needsSetup', code: 'needs_setup', remedies: ['configure'],
      })]);
      expect(f.hostNative.calls.filter(call => call.executable === 'docker').slice(beforeDocker).map(call => call.args)).toEqual([
        ['container', 'ls', '--all', '--no-trunc', '--filter', 'label=dev.happier.machine-setup.recipe=caddy@1', '--format', '{{json .ID}}'],
      ]);
      expect(f.elevation.launches).toEqual([]);
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.requests)).toEqual([]);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
    } finally { await api.dispose(); }
  });

  it('adopts the observed Running profile without a new key, grant or native mutation', async () => {
    const { f, api, selected } = prepared;
    try {
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      expect(review.plan?.basis.change).toEqual({ kind: 'privateNetwork', intent: 'join', selection: selected });
      expect(review.plan?.basis.occurrences).toEqual([]);
      expect(review.plan?.basis.credentialFileReview).toBeUndefined();
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      const configured = await executeReviewedReachabilityConfigure(f, api, review);
      expect(parseCompletedReachabilityConfigure(configured.result)).toMatchObject({ status: 'applied', selections: [selected],
        observation: { privateNetworks: [expect.objectContaining({ provider: selected.provider, state: 'ready' })] } });
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      expect(f.elevation.launches).toHaveLength(0);
      expect(f.home.approvalRequests().map(request => request.actionId)).toEqual(['machines.reachability.configure']);
    } finally { await api.dispose(); }
  });

  it('refuses to review adoption of the stock LocalAPI before approval or native mutation', async () => {
    const { f, api, selected } = prepared;
    try {
      f.hostNative.setTailscaleLocalApiMode('drwxr-xr-x');
      const before = api.client.getMachineMetadataSnapshot();
      expect(await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId,
        change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      })).toMatchObject({ ok: false, errorCode: 'local_admin_api_accessible' });
      expect(api.client.getMachineMetadataSnapshot()).toEqual(before);
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      expect(f.elevation.launches).toEqual([]);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(f.home.approvalRequests()).toEqual([]);
    } finally { await api.dispose(); }
  });
  });

  it('reviews a stock Tailscale service when the Machine has Agent isolation off', async () => {
    const { f, api, selected } = await fixture(false, false);
    try {
      f.hostNative.setTailscaleLocalApiMode('drwxr-xr-x');
      const change = { kind: 'privateNetwork', intent: 'join', selection: selected } as const;
      const result = await api.inspectOriginalCli({ serverId: f.home.serverIdentityId, machineId, change });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      expect(parseReachabilityInspectResult(result.result).plan?.basis.change).toEqual(change);
      expect(f.elevation.launches).toEqual([]);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
    } finally { await api.dispose(); }
  }, 120_000);

  it.each([{ kind: 'disabled' }, { kind: 'unavailable', code: 'provisioning_unavailable' }] as const)(
    'reviews a Join with a protected key when the owner switched Agent isolation off ($kind)', async status => {
      const selected = builtin(true);
      const f = await journey('external', [], {
        authoredProvider: createDockerNetworkAuthoredProvider(false, true),
        providerSelection: selected, builtinTailscale: true,
      });
      const dependencies = f.dependencies(f.context());
      const review = parseReachabilityInspectResult(await inspectMachineReachability({
        serverId: 'generic-home', machineId,
        change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }, {
        ...dependencies,
        agentIsolation: { read: () => ({ enabled: false, status, workspaceRoots: [] }) },
      }));
      expect(review.plan?.basis.credentialFileReview).toMatchObject({ purpose: 'network.join',
        path: expect.any(String), ownerUid: 0, groupGid: 0, mode: 0o600 });
      expect(f.home.secretMaterialReads).toEqual([]);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
    });

  it.each(['missing', 'unread', 'ineffective'] as const)('refuses keyed Join with %s Agent isolation before any protected work', async policy => {
    const selected = builtin(true);
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true),
      providerSelection: selected, builtinTailscale: true,
    });
    const dependencies = f.dependencies(f.context());
    const snapshot = dependencies.agentIsolation.read();
    if (!snapshot) throw new Error('Expected the effective baseline policy');
    await expect(inspectMachineReachability({
      serverId: 'generic-home', machineId,
      change: { kind: 'privateNetwork', intent: 'join', selection: selected },
    }, {
      ...dependencies,
      agentIsolation: { read: () => policy === 'missing' ? undefined : policy === 'unread'
        ? { ...snapshot, enabled: false, status: { kind: 'unavailable', code: 'metadata_unavailable' } }
        : { ...snapshot, status: { kind: 'disabled' } } },
    })).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
    expect(f.home.secretMaterialReads).toEqual([]);
    expect(f.elevation.launches).toEqual([]);
    expect(f.hostNative.tailscaleMutations).toEqual([]);
  });

  describe('with a selected key', () => {
    let prepared: Awaited<ReturnType<typeof fixture>>;
    beforeEach(async () => { prepared = await fixture(true); }, 120_000);

  it.each([false, true])('settles selection restoration after a denied protected Join launch (restore refused: %s)', async restoreRefused => {
    const { f, api, selected } = prepared;
    try {
      const prior: AccessProviderSelectionV1 = { ...selected, credentialRefs: [{ purpose: 'network.join', credentialRef: {
        kind: 'savedSecret', ref: 'happier:shared-secret:v1:previous-join-resource', resourceRevision: 1,
      } }] };
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('Expected the prior Machine metadata');
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, accessProviderSelections: [prior] } })).toMatchObject({ status: 'applied' });
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const grantPath = review.plan?.basis.credentialFileReview?.path;
      if (!grantPath) throw new Error('Expected a reviewed credential file');
      const initialMembership = f.hostNative.tailscaleState();
      const metadataWritesBeforeJoin = api.metadataPublications.length;
      let membershipLaunchDenied = false;
      f.elevation.setOnSettled(() => {
        if (!f.elevation.diagnostics.at(-1)?.requests.some(request => request.mode === 'check'
          && request.plans.some(plan => plan.stepIds.includes('access-provider-setup-key')))) return;
        f.elevation.setOnSettled(undefined);
        f.elevation.failNextSpawn(() => {
          membershipLaunchDenied = true;
          if (restoreRefused) api.refuseNextMetadataPublication();
          throw Object.assign(new Error('Synthetic membership spawn refusal'), { code: 'EACCES' });
        });
      });

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);

      expect(f.elevation.diagnostics[0]?.records).toContainEqual(expect.objectContaining({ resultStatus: 'applied',
        completedStepIds: expect.arrayContaining(['access-provider-credential-directory']) }));
      expect(f.elevation.diagnostics[1]?.records).toContainEqual(expect.objectContaining({ resultStatus: 'checked' }));
      expect(membershipLaunchDenied).toBe(true);
      if (restoreRefused) {
        const unknown = { status: 'outcome_unknown', errorCode: 'recoveryRequired', selections: [selected] };
        expect(parseCompletedReachabilityConfigure(result)).toMatchObject(unknown);
        expect(request.execution).toMatchObject({ ok: true, result: unknown });
      } else {
        const refusal = { ok: false, errorCode: 'denied', effectAttempted: true, details: { setupOutcome: 'applied' } };
        expect(result).toMatchObject(refusal);
        expect(request.execution).toMatchObject(refusal);
      }
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(f.hostNative.tailscaleState()).toBe(initialMembership);
      await expect(lstat(grantPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready',
        metadata: { accessProviderSelections: [restoreRefused ? selected : prior] } });
      expect(api.metadataPublications.length - metadataWritesBeforeJoin).toBe(2);
    } finally { await api.dispose(); }
  });

  it('leaves the selected network in place when protected Join runs but verification fails', async () => {
    const { f, api, selected } = prepared;
    try {
      const prior: AccessProviderSelectionV1 = { ...selected, credentialRefs: [{ purpose: 'network.join', credentialRef: {
        kind: 'savedSecret', ref: 'happier:shared-secret:v1:previous-join-resource', resourceRevision: 1,
      } }] };
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('Expected the prior Machine metadata');
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, accessProviderSelections: [prior] } })).toMatchObject({ status: 'applied' });
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const grantPath = review.plan?.basis.credentialFileReview?.path;
      if (!grantPath) throw new Error('Expected a reviewed credential file');
      const metadataWritesBeforeJoin = api.metadataPublications.length;
      f.hostNative.setOnNetworkMutation(() => { f.hostNative.setTailscaleState('Stopped'); });

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);

      expect(f.hostNative.tailscaleMutations.filter(args => args[0] === 'up')).toHaveLength(1);
      expect(f.elevation.diagnostics.flatMap(diagnostic => diagnostic.records)).toContainEqual(expect.objectContaining({
        resultStatus: 'failed', stepId: 'tailscale-join', completedStepIds: expect.arrayContaining(['tailscale-join']),
      }));
      const unknown = { status: 'outcome_unknown', errorCode: 'native_effect_failed', selections: [selected] };
      expect(parseCompletedReachabilityConfigure(result)).toMatchObject(unknown);
      expect(request.execution).toMatchObject({ ok: true, result: unknown });
      expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready', metadata: { accessProviderSelections: [selected] } });
      expect(api.metadataPublications.length - metadataWritesBeforeJoin).toBe(1);
      await expect(lstat(grantPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await f.home.readConnectorGrantCount()).toBe(0);
    } finally { await api.dispose(); }
  });

  it('retains the sudo launch refusal for a protected Join file check', async () => {
    const { f, api, selected } = prepared;
    try {
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const grantPath = review.plan?.basis.credentialFileReview?.path;
      if (!grantPath) throw new Error('Expected a reviewed credential file');
      let sudoRefused = false;
      f.elevation.setOnSettled(() => {
        // The native prerequisites have finished. The next sudo process would
        // check the exact protected credential file before membership changes.
        f.elevation.setOnSettled(undefined);
        f.elevation.failNextSpawn(() => {
          sudoRefused = true;
          throw Object.assign(new Error('Synthetic sudo spawn refusal'), { code: 'EACCES' });
        });
      });

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);

      expect(sudoRefused).toBe(true);
      const refusal = { ok: false, errorCode: 'denied', effectAttempted: true };
      expect(result).toMatchObject(refusal);
      expect(request.execution).toMatchObject(refusal);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      await expect(lstat(grantPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await f.home.readConnectorGrantCount()).toBe(0);
    } finally { await api.dispose(); }
  });

  it('retains the protected Join CHECK diagnosis after Setup has applied', async () => {
    const { f, api, selected } = prepared;
    try {
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const grantPath = review.plan?.basis.credentialFileReview?.path;
      if (!grantPath) throw new Error('Expected a reviewed credential file');
      f.elevation.setOnSettled(() => {
        f.elevation.setOnSettled(undefined);
        f.elevation.setNextExitCode(1);
      });
      const seenOperations = new Set((await api.listOperations()).items.map(operation => operation.operationId));

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);

      expect(f.elevation.diagnostics[0]?.records).toContainEqual(expect.objectContaining({
        resultStatus: 'applied', completedStepIds: expect.arrayContaining(['access-provider-credential-directory']),
      }));
      expect(f.elevation.diagnostics[1]).toMatchObject({ exitCode: 1,
        records: expect.arrayContaining([expect.objectContaining({ resultStatus: 'checked' })]) });
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      await expect(lstat(grantPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      const refusal = { ok: false, errorCode: 'native_protocol_invalid', effectAttempted: true,
        details: { setupOutcome: 'applied', failure: { kind: 'native_protocol_invalid', phase: 'check',
          remedy: expect.any(String) }, remedy: expect.any(String) } };
      expect(result).toMatchObject(refusal);
      if (result.ok) throw new Error('Expected a protected Join refusal');
      expect(request.execution).toMatchObject({ ...refusal, details: result.details });
      const operation = (await api.listOperations()).items.find(candidate => !seenOperations.has(candidate.operationId)
        && candidate.actionId === 'machines.reachability.configure');
      expect(operation).toMatchObject({ state: 'failed', error: { errorCode: refusal.errorCode, details: result.details } });
      expect(JSON.stringify(result.details)).not.toContain(resolveMachineEffectCli().installedCli);
    } finally { await api.dispose(); }
  });

  it.each([
    { rejectPublication: false, rejectCleanup: true },
    { rejectPublication: true, rejectCleanup: true },
    { rejectPublication: true, rejectCleanup: false },
  ])('retains the confirmed Join (publication refused: $rejectPublication, cleanup refused: $rejectCleanup)', async ({
    rejectPublication, rejectCleanup,
  }) => {
    const { f, api, selected } = prepared;
    try {
      // The final publication must observe a different native membership from Inspect.
      f.hostNative.setTailscaleState('NeedsLogin');
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const grantPath = review.plan?.basis.credentialFileReview?.path;
      if (!grantPath) throw new Error('Expected a reviewed credential file');
      if (rejectCleanup) f.filesystem.refuseUnlink(grantPath);
      api.setStatePublicationRejected(rejectPublication);

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);
      expect(f.hostNative.tailscaleState()).toBe('Running');
      expect(f.hostNative.tailscaleMutations.filter(args => args[0] === 'up')).toHaveLength(1);
      if (rejectCleanup) expect((await lstat(grantPath)).isFile()).toBe(true);
      else await expect(lstat(grantPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      if (rejectPublication) expect(api.statePublicationRejections.some(row => row.nativeMutations > 0)).toBe(true);
      const receipt = {
        status: 'applied',
        ...(rejectPublication ? { errorCode: 'machine_reachability_publication_unavailable' } : {}),
        ...(rejectCleanup ? { credentialCleanup: 'recoveryRequired', credentialCleanupPath: grantPath } : {}),
        observation: { privateNetworks: [{ provider: selected.provider, state: 'ready' }] },
      };
      expect(parseCompletedReachabilityConfigure(result)).toMatchObject(receipt);
      expect(request.execution).toMatchObject({ ok: true, result: receipt });
    } finally {
      f.filesystem.refuseUnlink(undefined);
      api.setStatePublicationRejected(false);
      await api.dispose();
    }
  });

  it('retains both the native Join failure and the credential cleanup disposition', async () => {
    const { f, api, selected } = prepared;
    let grantCountAtNativeFailure: number | undefined;
    try {
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const grantPath = review.plan?.basis.credentialFileReview?.path;
      if (!grantPath) throw new Error('Expected a reviewed credential file');
      f.filesystem.refuseUnlink(grantPath);
      f.hostNative.setOnNetworkMutation(async () => {
        grantCountAtNativeFailure = await f.home.readConnectorGrantCount();
        throw Object.assign(new Error('Synthetic native command IO failure'), { code: 'EIO' });
      });

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);
      const expected = { status: 'outcome_unknown', errorCode: 'native_effect_failed', credentialCleanup: 'recoveryRequired' };
      expect(parseCompletedReachabilityConfigure(result)).toMatchObject(expected);
      expect(request.execution).toMatchObject({ ok: true, result: expected });
      expect(grantCountAtNativeFailure).toBe(1);
      expect((await lstat(grantPath)).isFile()).toBe(true);
      expect(await f.home.readConnectorGrantCount()).toBe(0);
    } finally {
      f.filesystem.refuseUnlink(undefined);
      f.hostNative.setOnNetworkMutation(undefined);
      await api.dispose();
    }
  });

  it('preserves the protected Join prerequisite fact and remedy across the Action and Activity', async () => {
    const { f, api, selected } = prepared;
    const daemonUsername = f.identity.daemon.username;
    f.identity.daemon.username = 'ops.admin';
    try {
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'ops.admin' } } }))
        .toMatchObject({ status: 'applied' });
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const seenOperations = new Set((await api.listOperations()).items.map(operation => operation.operationId));

      const { result, request } = await executeReviewedReachabilityConfigure(f, api, review);
      const refusal = { ok: false, errorCode: 'native_check_unavailable', effectAttempted: false,
        details: { failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable',
          requiredFact: 'distinctAdministrator', remedy: expect.any(String) }, remedy: expect.any(String) } };
      expect(result).toMatchObject(refusal);
      expect(request.execution).toMatchObject(refusal);
      const operation = (await api.listOperations()).items.find(candidate => !seenOperations.has(candidate.operationId)
        && candidate.actionId === 'machines.reachability.configure');
      expect(operation).toMatchObject({ state: 'failed', error: { errorCode: refusal.errorCode, details: refusal.details } });
      expect(f.elevation.launches).toEqual([]);
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(await f.home.readConnectorGrantCount()).toBe(0);
    } finally { f.identity.daemon.username = daemonUsername; await api.dispose(); }
  });

  it('reviews a Switch then reauthenticates a new key once even when the native profile id stays the same', async () => {
    const { f, api, selected } = prepared;
    try {
      const retained: AccessProviderSelectionV1 = { ...selected, credentialRefs: [{ purpose: 'network.join', credentialRef: {
        kind: 'savedSecret', ref: 'happier:shared-secret:v1:previous-join-resource', resourceRevision: 1,
      } }] };
      const snapshot = api.client.getMachineMetadataSnapshot();
      if (snapshot.status !== 'ready') throw new Error('The public Machine metadata is unavailable');
      expect(await api.client.compareAndSwapMachineMetadata({ expectedMetadataVersion: snapshot.metadataVersion,
        metadata: { ...snapshot.metadata, displayName: 'Retained builtin metadata', accessProviderSelections: [retained] },
      })).toMatchObject({ status: 'applied' });
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      expect(review.plan?.basis.currentSelections).toEqual([retained]);
      expect(review.plan?.basis.change).toEqual({ kind: 'privateNetwork', intent: 'join', selection: selected });
      expect(review.observation.privateNetworks).toHaveLength(1);
      expect(review.observation.privateNetworks[0]?.provider).toEqual(selected.provider);
      expect(f.hostNative.calls.filter(call => call.args[0] === 'switch')).toHaveLength(1);
      expect(review.plan?.basis.occurrences).toEqual([]);
      const steps = review.plan?.basis.recipePlans.flatMap(entry => entry.plan.steps) ?? [];
      expect(steps).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'tailscale-switch', kind: 'command', args: ['down'] })]));
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(f.elevation.launches).toHaveLength(0);
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      const writesBeforeConfigure = api.metadataPublications.length;
      const configured = await executeReviewedReachabilityConfigure(f, api, review);
      expect(parseCompletedReachabilityConfigure(configured.result)).toMatchObject({ status: 'applied', selections: [selected] });
      expect(api.metadataPublications.length - writesBeforeConfigure).toBe(1);
      expect(api.client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready', metadata: {
        displayName: 'Retained builtin metadata', accessProviderSelections: [selected],
      } });
      expect(f.hostNative.tailscaleMutations.filter(args => args[0] === 'down')).toEqual([['down']]);
      expect(f.hostNative.tailscaleMutations.filter(args => args[0] === 'up')).toEqual([
        ['up', '--force-reauth', `--auth-key=file:${review.plan?.basis.credentialFileReview?.path}`],
      ]);
      expect(f.hostNative.tailscaleMutations.filter(args => args[0] === 'set')).toEqual([
        ['set', `--operator=${userInfo().username}`],
      ]);
      expect(f.hostNative.tailscaleState()).toBe('Running');
      expect(f.home.approvalRequests().map(request => request.actionId)).toEqual(['machines.reachability.configure']);
      expect(JSON.stringify([review, configured.result, f.hostNative.calls, f.home.approvalRequests()])).not.toContain(f.privateSetupKey);
    } finally { await api.dispose(); }
  });

  it('refuses a changed observed native profile before acquiring a grant or applying a root effect', async () => {
    const { f, api, selected } = prepared;
    try {
      const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
        serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
      }));
      const configured = await executeReviewedReachabilityConfigure(f, api, review, {
        beforeDecision() { f.hostNative.setTailscaleProfileId('another-native-profile'); },
      });
      expect(configured.result).toMatchObject({ ok: false, errorCode: 'plan_changed', effectAttempted: false });
      expect(f.hostNative.tailscaleMutations).toEqual([]);
      expect(f.elevation.launches).toHaveLength(0);
      expect(await f.home.readConnectorGrantCount()).toBe(0);
      expect(f.home.approvalRequests().map(request => request.actionId)).toEqual(['machines.reachability.configure']);
    } finally { await api.dispose(); }
  });
  });
});

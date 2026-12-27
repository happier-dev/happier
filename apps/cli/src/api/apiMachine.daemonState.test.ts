import { afterEach, describe, expect, it, vi } from 'vitest';
import { MachineUpdateStateRequestSchema, type MachineUpdateStateRequest } from '@happier-dev/protocol/machines/metadataUpdate';
import { decodePlainMachineStoredContent, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, MachineUpdateOperationProtocolCapabilitiesRequestV1Schema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import type { DaemonState, Machine } from './types';
import { ApiMachineClient } from './apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import type { TrackedSession } from '@/daemon/types';
import { projectMachineWorkSummary } from '@/daemon/machines/machineWorkSummary';
import { createEmptyMachineSetupDesiredV1, type MachineSetupSourceV1 } from '@happier-dev/protocol';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

function deferred<T>() {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(done => { resolve = done; }), resolve: (value: T) => resolve(value) };
}

function createPublicationBoundary(answer: (write: MachineUpdateStateRequest) => unknown | Promise<unknown>) {
  const machine: Machine = { id: 'daemon-publication', encryptionMode: 'plain', metadata: null,
    metadataVersion: 0, daemonState: { status: 'running' }, daemonStateVersion: 0 };
  const attempts: MachineUpdateStateRequest[] = [];
  const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== 'machine-update-state') throw new Error(`Unexpected publication: ${event}`);
    const write = MachineUpdateStateRequestSchema.parse(payload);
    attempts.push(write);
    return answer(write);
  } });
  const client = new ApiMachineClient(String(1), machine);
  Reflect.set(client, 'socket', socket);
  return { client, machine, attempts };
}

describe('daemon state publication cost contract', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('publishes ordered attached preset references with writes proportional to attachment changes, not preset count', async () => {
    const boundary = createPublicationBoundary(write => ({ result: 'success',
      version: write.expectedVersion + 1, daemonState: write.daemonState }));
    const count = 1024;
    const sources: MachineSetupSourceV1 = Array.from({ length: count }, (_, index) => ({
      kind: 'accountPreset', presetId: `preset-${index}`, presetRevision: 1, setupRevision: index % 3, contentEncryptionMode: 'plain' as const, setup: {},
    }));
    sources.splice(1, 0, { kind: 'direct', setup: {} }, { kind: 'bundledPreset',
      ref: { pluginId: 'example.machine', localId: 'base', revision: 'v2' }, setup: {} });
    const desired = { ...createEmptyMachineSetupDesiredV1(), sources };
    boundary.machine.metadata = { host: 'worker', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier', setup: desired };
    const updates = { status: 'satisfied' as const, pendingAll: 4, pendingSecurity: 2 };
    try {
      await boundary.client.publishMachineSetupUpdates(updates);
      const expected: unknown[] = [];
      for (const source of sources) {
        if (source.kind === 'accountPreset') expected.push({ kind: source.kind,
          presetId: source.presetId, presetRevision: source.presetRevision, setupRevision: source.setupRevision });
        if (source.kind === 'bundledPreset') expected.push({ kind: source.kind, ref: source.ref });
      }
      expect(boundary.machine.daemonState?.setup).toMatchObject({ attachedPresets: expected });
      expect(boundary.attempts).toHaveLength(1);
      for (let repeat = 0; repeat < 20; repeat++) {
        expect(await boundary.client.publishMachineSetupUpdates(updates)).toBe('unchanged');
      }
      // Desired revision and private source bodies are not public attachment facts.
      desired.revision++;
      sources[1] = { kind: 'direct', setup: { items: [] } };
      expect(await boundary.client.publishMachineSetupUpdates(updates)).toBe('unchanged');
      sources[0] = { kind: 'accountPreset', presetId: 'preset-0', presetRevision: 2, contentEncryptionMode: 'plain' as const, setup: {} };
      await boundary.client.publishMachineSetupUpdates(updates);
      expect(boundary.attempts).toHaveLength(2);
      [sources[0], sources[2]] = [sources[2]!, sources[0]!];
      await boundary.client.publishMachineSetupUpdates(updates);
      expect(boundary.attempts).toHaveLength(3);
      sources.splice(0, 1);
      await boundary.client.publishMachineSetupUpdates(updates);
      expect(boundary.attempts).toHaveLength(4);
      desired.sources = [{ kind: 'direct', setup: {} }];
      await boundary.client.publishMachineSetupUpdates(updates);
      expect(boundary.machine.daemonState?.setup).toMatchObject({ attachedPresets: [] });
      for (let repeat = 0; repeat < 20; repeat++) await boundary.client.publishMachineSetupUpdates(updates);
      // Socket publication boundary: initial frame + K=4 real changes for N=1025 attached presets.
      expect(boundary.attempts).toHaveLength(1 + 4);
      await boundary.client.publishMachineSetupUpdates({ status: 'unavailable' });
      expect(boundary.machine.daemonState?.setup).toMatchObject({ attachedPresets: [],
        updates: { status: 'unavailable', pendingAll: 4, pendingSecurity: 2 } });
    } finally { await boundary.client.shutdown(); }
  });

  it('stops saying what the firewall lets through once Setup may have changed it', async () => {
    const boundary = createPublicationBoundary(write => ({ result: 'success',
      version: write.expectedVersion + 1, daemonState: write.daemonState }));
    try {
      await boundary.client.updateDaemonState(state => ({ ...(state ?? { status: 'running' as const }), reachability: {
        revision: 4, privateNetworks: [], ingress: [], management: { daemon: 'ready', publicSsh: 'open', providers: [] },
        nativeFirewall: { status: 'available', ownedTable: 'absent', externalInterfaces: ['ens3'], privateInterfaces: [], retainedSshEndpoints: [] },
      } }));
      await boundary.client.withdrawMachineFirewallObservation();
      expect(boundary.machine.daemonState?.reachability).toMatchObject({ revision: 5, management: { publicSsh: 'unknown' } });
      expect(boundary.machine.daemonState?.reachability).not.toHaveProperty('nativeFirewall');
      expect(await boundary.client.withdrawMachineFirewallObservation()).toBe('unchanged');
      // Closing SSH in Network publishes that alone, without the firewall reading.
      await boundary.client.updateDaemonState(state => ({ ...state!, reachability: {
        ...state!.reachability!, management: { ...state!.reachability!.management, publicSsh: 'closed' } } }));
      await boundary.client.withdrawMachineFirewallObservation();
      expect(boundary.machine.daemonState?.reachability).toMatchObject({ revision: 6, management: { publicSsh: 'unknown' } });
    } finally { await boundary.client.shutdown(); }
  });

  it('pushes the settled Apply revision when retained Setup includes an Agent item', async () => {
    const boundary = createPublicationBoundary(write => ({ result: 'success',
      version: write.expectedVersion + 1, daemonState: write.daemonState }));
    const desired = createEmptyMachineSetupDesiredV1();
    boundary.machine.metadata = { host: 'worker', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier', setup: desired };
    try {
      await boundary.client.publishMachineSetupUpdates({ status: 'satisfied', pendingAll: 4 });
      const settled = { ...desired, revision: desired.revision + 1, sources: [
        { kind: 'direct' as const, setup: { items: [{ kind: 'agent' as const, agentId: 'codex' }] } },
        { kind: 'accountPreset' as const, presetId: 'build', presetRevision: 8, setupRevision: 2, contentEncryptionMode: 'plain' as const, setup: {} },
      ] };
      boundary.machine.metadata = { ...boundary.machine.metadata, setup: settled };
      await boundary.client.publishMachineSetupApplied([]);
      expect(boundary.machine.daemonState?.setup).toMatchObject({ desiredRevision: settled.revision, recipes: [],
        attachedPresets: [{ kind: 'accountPreset', presetId: 'build', presetRevision: 8, setupRevision: 2 }],
        updates: { status: 'satisfied', pendingAll: 4 } });
      expect(boundary.attempts).toHaveLength(2);
      expect(await boundary.client.publishMachineSetupApplied([])).toBe('unchanged');
      expect(boundary.attempts).toHaveLength(2);
    } finally { await boundary.client.shutdown(); }
  });

  it('keeps recipe evidence across a settled script-only Setup Apply', async () => {
    const boundary = createPublicationBoundary(write => ({ result: 'success',
      version: write.expectedVersion + 1, daemonState: write.daemonState }));
    const ref = { pluginId: 'example.machine', recipeId: 'jq', revision: '1' };
    const items = [{ kind: 'softwareRecipe' as const, selection: { ref, inputs: {} } }];
    const before = { ...createEmptyMachineSetupDesiredV1(), revision: 1,
      sources: [{ kind: 'direct' as const, setup: { items } }] };
    boundary.machine.metadata = { host: 'worker', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier', setup: before };
    const recipes = [{ ref, status: 'satisfied' as const, steps: [{ stepId: 'packages', status: 'satisfied' as const }] }];
    try {
      await boundary.client.updateDaemonState(state => ({ ...state!, setup: {
        version: 1, desiredRevision: before.revision, status: 'satisfied', recipes,
      } }));
      const settled = { ...before, revision: 2, sources: [{ kind: 'direct' as const,
        setup: { items, scripts: [{ body: 'echo updated', affects: 'none' as const }] } }] };
      boundary.machine.metadata = { ...boundary.machine.metadata, setup: settled };
      await boundary.client.publishMachineSetupApplied([], before);
      expect(boundary.machine.daemonState?.setup).toMatchObject({ desiredRevision: 2, recipes, status: 'satisfied' });
    } finally { await boundary.client.shutdown(); }
  });

  it('pushes changed work facts when a second Session leaves the aggregate busy decision unchanged', async () => {
    const target = { serverId: 'home', machineId: 'work-facts', installationId: 'installation' };
    const attribution = { ...target, accountId: 'bob' };
    let sessions: TrackedSession[] = [{ trackingKey: legacyPidSessionTrackingKey(1), pid: 1, startedBy: 'daemon', happySessionId: 'first',
      requesterWorkAttributionV1: attribution }];
    // Only the Session runtime RPC boundary supplies observed work; the Session
    // producer, inventory and API publication binding all remain real.
    const source = createSessionLiveWorkProducer({ readSessions: () => sessions, readActivity: async () => ({
      session: 'active', input: 'settled', agents: 'settled', attention: 'settled',
    }) });
    const activity = createManagedActivityInventory({ producers: [source] });
    const summary = async () => projectMachineWorkSummary({ target, custodianAccountId: 'alice',
      inventory: await activity.read(), requesterIdentities: new Map([['bob', { accountId: 'bob', displayName: 'Bob' }]]) });
    const machine: Machine = { id: 'work-facts', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: { status: 'running' }, daemonStateVersion: 0 };
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event !== 'machine-update-state') return { result: 'success', revision: 1 };
      const write = MachineUpdateStateRequestSchema.parse(payload);
      return { result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState };
    } });
    const client = new ApiMachineClient('token', machine, undefined,
      { managedActivity: { activity, admissionDrain: createDaemonAdmissionDrain() } });
    Reflect.set(client, 'socket', socket);
    try {
      client.setRPCHandlers({ spawnSession: async () => ({ type: 'success', sessionId: 'session' }),
        stopSession: async () => true, requestShutdown: () => {} });
      expect(await activity.readDecision()).toEqual({ kind: 'busy', reasons: ['session'] });
      expect(await summary()).toEqual({ kind: 'current', requesters: [
        { accountId: 'bob', displayName: 'Bob', sessions: 1, tasks: 0, terminals: 0 },
      ] });
      socket.emit.mockClear();
      for (let index = 0; index < 10; index++) await activity.read();
      expect(socket.emit.mock.calls.filter(([event, payload]) => event === 'machine-alive'
        && (payload as { workSummaryChanged?: unknown }).workSummaryChanged === true)).toHaveLength(0);
      sessions = [...sessions, { trackingKey: legacyPidSessionTrackingKey(2), pid: 2, startedBy: 'daemon', happySessionId: 'second',
        requesterWorkAttributionV1: attribution }];
      source.notifyChanged();
      expect(await activity.readDecision()).toEqual({ kind: 'busy', reasons: ['session'] });
      expect(socket.emit.mock.calls.filter(([event, payload]) => event === 'machine-alive'
        && (payload as { workSummaryChanged?: unknown }).workSummaryChanged === true)).toHaveLength(1);
      expect(await summary()).toEqual({ kind: 'current', requesters: [
        { accountId: 'bob', displayName: 'Bob', sessions: 2, tasks: 0, terminals: 0 },
      ] });
      expect(machine.daemonState).not.toHaveProperty('workSummaryChanged');
      await client.shutdown();
      socket.emit.mockClear();
      sessions = [];
      source.notifyChanged();
      await activity.read();
      expect(socket.emit).not.toHaveBeenCalled();
    } finally { activity.dispose(); await client.shutdown(); }
  });

  it.each([false, true])('withdraws a sanitized persisted Iroh endpoint through both receipts (capability failure: %s)', async failCapabilityReceipt => {
    const initialState: DaemonState = { status: 'running', peerMediation: { iroh: { endpoint: { endpointId: 'b'.repeat(64) } } } };
    const machine: Machine = { id: 'stale-iroh', encryptionMode: 'plain', metadata: null, metadataVersion: 0,
      daemonState: initialState, daemonStateVersion: 0 };
    let storedState = encodePlainMachineStoredContent(initialState);
    const writes: MachineUpdateStateRequest[] = [];
    let capabilityWrites = 0;
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1) {
        const request = MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.parse(payload);
        expect(request.capabilities).not.toHaveProperty('irohMachineEndpoint');
        capabilityWrites++;
        if (failCapabilityReceipt && capabilityWrites === 2) throw new Error('Capability receipt unavailable');
        return { v: 1, result: 'success', revision: capabilityWrites };
      }
      if (event !== 'machine-update-state') throw new Error(`Unexpected publication: ${event}`);
      const request = MachineUpdateStateRequestSchema.parse(payload);
      writes.push(request);
      storedState = request.daemonState;
      return { result: 'success', version: request.expectedVersion + 1, daemonState: storedState };
    } });
    const client = new ApiMachineClient(String(1), machine);
    Reflect.set(client, 'socket', socket);
    const reconcile = () => client.updateDaemonState(state => ({ ...state, status: 'running' }));
    try {
      expect(machine.daemonState?.peerMediation?.iroh).toBeUndefined();
      expect(decodePlainMachineStoredContent(storedState)).toHaveProperty('peerMediation.iroh');
      // Capability readiness alone must not retire the outstanding content withdrawal.
      await client.publishOperationProtocolCapabilities({});
      if (failCapabilityReceipt) {
        await expect(reconcile()).rejects.toThrow('Capability receipt unavailable');
        expect(writes).toHaveLength(1);
      }
      await reconcile();
      expect(writes).toHaveLength(1);
      expect(decodePlainMachineStoredContent(storedState)).not.toHaveProperty('peerMediation.iroh');
      expect(capabilityWrites).toBe(failCapabilityReceipt ? 3 : 2);
      expect(await reconcile()).toBe('unchanged');
      expect(writes).toHaveLength(1);
    } finally { await client.shutdown(); }
  });

  it('keeps the live Iroh endpoint when a preceding complete capability publication settles late', async () => {
    const machine: Machine = { id: 'live-iroh', encryptionMode: 'plain', metadata: null, metadataVersion: 0,
      daemonState: { status: 'running' }, daemonStateVersion: 0 };
    const firstPublication = deferred<void>();
    const releaseFirstPublication = deferred<void>();
    const stateWritten = deferred<void>();
    const endpoint = { endpointId: 'b'.repeat(64) };
    let revision = 0;
    let persistedEndpoint: string | undefined;
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
      if (event === 'machine-update-state') {
        const request = MachineUpdateStateRequestSchema.parse(payload);
        stateWritten.resolve();
        return { result: 'success', version: request.expectedVersion + 1, daemonState: request.daemonState };
      }
      expect(event).toBe(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1);
      const { capabilities } = MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.parse(payload);
      if (!capabilities.irohMachineEndpoint) {
        firstPublication.resolve();
        await releaseFirstPublication.promise;
      }
      // The Home stores each completed capability publication as a replacement.
      persistedEndpoint = capabilities.irohMachineEndpoint?.endpointId;
      return { v: 1, result: 'success', revision: ++revision };
    } });
    const client = new ApiMachineClient(String(1), machine);
    Reflect.set(client, 'socket', socket);
    const reconcile = () => client.updateDaemonState(state => ({
      ...state, status: 'running', peerMediation: { iroh: { endpoint } },
    }));
    try {
      const refresh = client.refreshProviderBrokerIngressAdvertisement();
      await firstPublication.promise;
      const publishEndpoint = reconcile();
      await stateWritten.promise;
      // Run all runnable socket work before releasing the stalled Home transaction.
      await new Promise<void>(resolve => setImmediate(resolve));
      releaseFirstPublication.resolve();
      await Promise.all([refresh, publishEndpoint]);
      await expect(reconcile()).resolves.toBe('unchanged');
      expect(persistedEndpoint).toBe(endpoint.endpointId);
      expect(revision).toBe(2);
    } finally {
      releaseFirstPublication.resolve();
      await client.shutdown();
    }
  });

  it('joins concurrent equal changes and publishes only the latest pending state while retaining other fields', async () => {
    const first = deferred<void>();
    const boundary = createPublicationBoundary(async write => {
      if (write.expectedVersion === 0) await first.promise;
      return { result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState };
    });
    const { client, machine, attempts } = boundary;
    const update = (pid: number) => client.updateDaemonState(state => ({ ...state, status: 'running', pid }));
    try {
      const initial = update(1);
      await vi.waitFor(() => expect(attempts).toHaveLength(1));
      const equal = Array.from({ length: 32 }, () => update(1));
      await Promise.resolve();
      expect(attempts).toHaveLength(1);
      first.resolve();
      await Promise.all([initial, ...equal]);
      expect(attempts.map(write => write.expectedVersion)).toEqual([0]);
      const hold = deferred<void>();
      // Replace only the network boundary; all state reducers and codecs stay real.
      const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, payload) => {
        const write = MachineUpdateStateRequestSchema.parse(payload);
        attempts.push(write);
        if (write.expectedVersion === 1) await hold.promise;
        return { result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState };
      } });
      Reflect.set(client, 'socket', socket);
      const pending = [update(2)];
      await vi.waitFor(() => expect(attempts).toHaveLength(2));
      pending.push(update(3), update(4), client.updateDaemonState(state => ({ ...state, status: 'running', httpPort: 4321 })));
      await Promise.resolve();
      expect(attempts).toHaveLength(2);
      hold.resolve();
      await Promise.all(pending);
      expect(attempts.map(write => write.expectedVersion)).toEqual([0, 1, 2]);
      expect(machine.daemonState).toMatchObject({ pid: 4, httpPort: 4321 });
    } finally { first.resolve(); await client.shutdown(); }
  });

  it('rebases a conflict on the server version and preserves peer mediation alongside the latest local facts', async () => {
    const remote: DaemonState = { status: 'running', httpPort: 7654 };
    const { client, machine, attempts } = createPublicationBoundary(write => write.expectedVersion === 0
      ? { result: 'version-mismatch', version: 9, daemonState: encodePlainMachineStoredContent(remote) }
      : { result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState });
    try {
      const peerMediation = { loopback: {} };
      await Promise.all(Array.from({ length: 12 }, () => client.updateDaemonState(state => ({
        ...state, status: 'running', peerMediation,
      }))));
      expect(attempts.map(write => write.expectedVersion)).toEqual([0, 9]);
      expect(machine.daemonState).toMatchObject({ ...remote, peerMediation });
    } finally { await client.shutdown(); }
  });

  it('settles a failed attempt without retrying the same version and accepts a later explicit change', async () => {
    let failing = true;
    const { client, machine, attempts } = createPublicationBoundary(write => {
      if (failing) throw new Error('Publication transport unavailable');
      return { result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState };
    });
    try {
      const outcomes = await Promise.allSettled(Array.from({ length: 12 }, () => client.updateDaemonState(state => ({
        ...state, status: 'running', pid: 1,
      }))));
      expect(outcomes.every(result => result.status === 'rejected')).toBe(true);
      expect(attempts).toHaveLength(1);
      expect(machine.daemonStateVersion).toBe(0);
      failing = false;
      await client.updateDaemonState(state => ({ ...state, status: 'running', pid: 2 }));
      expect(machine.daemonState).toMatchObject({ pid: 2 });
    } finally { await client.shutdown(); }
  });

  it('carries each real busy/idle change of a Session turn on machine-alive and never rewrites the Machine document', async () => {
    let now = 1000;
    let phase: 'active' | 'settled' = 'settled';
    const sessions: TrackedSession[] = [{ trackingKey: legacyPidSessionTrackingKey(1), pid: 1, startedBy: 'daemon', happySessionId: 'turns' }];
    // Only the Session runtime RPC boundary supplies observed work; the Session
    // producer, inventory and ApiMachine activity subscription stay real.
    const source = createSessionLiveWorkProducer({ readSessions: () => sessions, readActivity: async () => ({
      session: phase, input: 'settled', agents: 'settled', attention: 'settled',
    }) });
    const activity = createManagedActivityInventory({ now: () => now, producers: [source] });
    const machine: Machine = { id: 'turn-activity', encryptionMode: 'plain', metadata: null,
      metadataVersion: 0, daemonState: { status: 'running' }, daemonStateVersion: 0 };
    const stateWrites: MachineUpdateStateRequest[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event !== 'machine-update-state') return { result: 'success', revision: 1 };
      const write = MachineUpdateStateRequestSchema.parse(payload);
      stateWrites.push(write);
      return { result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState };
    } });
    const client = new ApiMachineClient('token', machine, undefined,
      { managedActivity: { activity, admissionDrain: createDaemonAdmissionDrain() } });
    Reflect.set(client, 'socket', socket);
    const alivePackets = () => socket.emit.mock.calls.filter(([event]) => event === 'machine-alive')
      .map(([, payload]) => payload);
    try {
      client.setRPCHandlers({ spawnSession: async () => ({ type: 'success', sessionId: 'session' }),
        stopSession: async () => true, requestShutdown: () => {} });
      expect(await activity.readDecision()).toEqual({ kind: 'idle', since: now });
      await new Promise(resolve => setImmediate(resolve));
      const writesBefore = stateWrites.length;
      const packetsBefore = alivePackets().length;
      for (let turn = 0; turn < 3; turn++) {
        now += 1000; phase = 'active'; source.notifyChanged();
        expect(await activity.readDecision()).toEqual({ kind: 'busy', reasons: ['session'] });
        for (let index = 0; index < 5; index++) await activity.read();
        now += 1000; phase = 'settled'; source.notifyChanged();
        expect(await activity.readDecision()).toEqual({ kind: 'idle', since: now });
        await new Promise(resolve => setImmediate(resolve));
      }
      const packets = alivePackets().slice(packetsBefore);
      expect(packets).toHaveLength(6);
      for (const packet of packets) {
        expect(packet).toMatchObject({ workSummaryChanged: true, managedActivityChanged: true });
      }
      expect(packets.map(packet => packet.managedActivity)).toEqual([
        { kind: 'busy' }, { kind: 'idle', since: 3000 },
        { kind: 'busy' }, { kind: 'idle', since: 5000 },
        { kind: 'busy' }, { kind: 'idle', since: 7000 },
      ]);
      expect(stateWrites.length - writesBefore).toBe(0);
      // A settled Session leaving changes the inventory without changing the idle decision.
      sessions.pop();
      source.notifyChanged('observation');
      await activity.read();
      expect(alivePackets().slice(packetsBefore + 6)).toEqual([
        { machineId: machine.id, time: expect.any(Number), workSummaryChanged: true,
          managedActivity: { kind: 'idle', since: 7000 } },
      ]);
      // A material invalidation resets the retention anchor without changing the empty inventory.
      now += 1;
      source.notifyChanged();
      expect(await activity.readDecision()).toEqual({ kind: 'idle', since: now });
      expect(alivePackets().slice(packetsBefore + 7)).toEqual([
        { machineId: machine.id, time: expect.any(Number), managedActivityChanged: true,
          managedActivity: { kind: 'idle', since: 7001 } },
      ]);
      expect(machine.daemonState).not.toHaveProperty('managedActivity');
    } finally { activity.dispose(); await client.shutdown(); }
  });
});


it('publishes setup updates only on real fact changes and preserves sibling observations', async () => {
    const f = createPublicationBoundary(write => ({ result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState }));
    const recipes = [{ ref: { pluginId: 'happier.machine.test', recipeId: 'fixture', revision: '1' }, status: 'satisfied' as const, steps: [] }];
    f.machine.metadata = { host: 'guest', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
      setup: { version: 1, revision: 3, sources: [{ kind: 'direct', setup: {} }], exclusions: [] } };
    f.machine.daemonState = { status: 'running', setup: { version: 1, desiredRevision: 3, status: 'satisfied', recipes } };
    try {
        const updates = { status: 'satisfied' as const, backend: 'apt', pendingSecurity: 2, pendingAll: 4, rebootNeeded: true };
        expect(await f.client.publishMachineSetupUpdates(updates)).toBe('published');
        for (let index = 0; index < 32; index++) {
            expect(await f.client.publishMachineSetupUpdates({ ...updates })).toBe('unchanged');
        }
        expect(f.attempts).toHaveLength(1);
        expect(f.machine.daemonState?.setup).toEqual({ version: 1, desiredRevision: 3, status: 'satisfied', recipes,
            attachedPresets: [], updates });
        expect(await f.client.publishMachineSetupUpdates({ ...updates, pendingSecurity: 0, pendingAll: 0 })).toBe('published');
        expect(f.attempts).toHaveLength(2);
        expect(f.machine.daemonState?.setup?.updates).toMatchObject({ pendingSecurity: 0, pendingAll: 0, rebootNeeded: true });
    } finally { await f.client.shutdown(); }
});

it('retains last-known update facts when a native check becomes unavailable without republishing equal failures', async () => {
    const f = createPublicationBoundary(write => ({ result: 'success', version: write.expectedVersion + 1, daemonState: write.daemonState }));
    const unavailable = { status: 'unavailable' as const, reason: 'required_fact_unavailable' as const };
    try {
        await f.client.publishMachineSetupUpdates(unavailable);
        for (let index = 0; index < 16; index++) await f.client.publishMachineSetupUpdates({ ...unavailable });
        expect(f.attempts).toHaveLength(1);
        expect(f.machine.daemonState?.setup?.updates).toEqual(unavailable);
        const known = { status: 'drifted' as const, backend: 'apt', pendingAll: 4, pendingSecurity: 0, rebootNeeded: false, checkedAt: 1_794_686_700_000 };
        await f.client.publishMachineSetupUpdates(known);
        await f.client.publishMachineSetupUpdates(unavailable);
        expect(f.machine.daemonState?.setup?.updates).toEqual({ ...unavailable,
            pendingAll: 4, pendingSecurity: 0, rebootNeeded: false, checkedAt: known.checkedAt });
        for (let index = 0; index < 16; index++) await f.client.publishMachineSetupUpdates({ ...unavailable });
        expect(f.attempts).toHaveLength(3);
        await f.client.publishMachineSetupUpdates(known);
        expect(f.machine.daemonState?.setup?.updates).toEqual(known);
        expect(f.attempts).toHaveLength(4);
    } finally { await f.client.shutdown(); }
});

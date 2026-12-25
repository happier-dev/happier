import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decideDevStartupTopology,
  observeDevServerStartupTopology,
  resolveDevRefreshPolicy,
  shouldResolveAdoptedServerRuntimePid,
  shouldExitAdoptedDevRuntime,
} from './devStartupTopology.mjs';
import { parseSourceReloadRefusalLine, readSourceReloadRefusal, sourceReloadRefusalPrefix } from '../../runtime/shared/source_reload_refusal.mjs';

test('occupied server ownership failure retains its port, probe and cause after worker transport', async () => {
  const topology = await observeDevServerStartupTopology({ serverRequested: true, stackMode: true, serverPort: 3050 }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
    observeRuntimePortOwnedByStackDevProxyImpl: async () => {
      throw Object.assign(new Error('listener discovery failed'), {
        code: 'ELISTENERDISCOVERYINCONCLUSIVE', observation: { reason: 'process-identity-unreadable' },
      });
    },
  });
  assert.throws(() => decideDevStartupTopology({
    serverRequested: true, serverTopology: topology.topology, serverTopologyReason: topology.reason,
    serverTopologyFailure: topology.failure,
  }), error => {
    const transported = parseSourceReloadRefusalLine(sourceReloadRefusalPrefix + JSON.stringify(readSourceReloadRefusal(error)));
    assert.deepEqual(transported, {
      code: 'ESERVERTOPOLOGYINCONCLUSIVE', reason: 'ownership-observation-failed',
      serverTopologyFailure: { port: 3050, probe: 'runtime-proxy-ownership',
        code: 'ELISTENERDISCOVERYINCONCLUSIVE', reason: 'process-identity-unreadable' },
    });
    return true;
  });
});


test('dev watch admission honors an explicit flag and otherwise follows interactive mode', () => {
  assert.equal(resolveDevRefreshPolicy({ watchRequested: true, noWatchRequested: true, interactive: false }).watchEnabled, true);
  assert.equal(resolveDevRefreshPolicy({ watchRequested: false, noWatchRequested: false, interactive: true }).watchEnabled, true);
  assert.equal(resolveDevRefreshPolicy({ watchRequested: false, noWatchRequested: true, interactive: true }).watchEnabled, false);
  assert.equal(resolveDevRefreshPolicy({ watchRequested: false, noWatchRequested: false, interactive: false }).watchEnabled, false);
});

test('a rollback starts the restored runtime without automatic local replacement', () => {
  const policy = resolveDevRefreshPolicy({ watchRequested: true, interactive: true,
    committed: true, restoringSourceSelection: true });
  assert.deepEqual(policy, { watchEnabled: false, followCommittedRuntime: false, refreshLocalRuntime: false });
  assert.deepEqual(resolveDevRefreshPolicy({ watchRequested: true, committed: true, restoringSourceSelection: true, followsServingRef: true }),
    { watchEnabled: true, followCommittedRuntime: true, refreshLocalRuntime: true }, 'its ref decides, and the coordinator knows what failed');
  assert.equal(resolveDevRefreshPolicy({ committed: true }).followCommittedRuntime, true);
});

test('an explicit watch keeps the dev lifecycle owner alive after adopting healthy components', () => {
  const adopted = {
    serviceTargetCount: 0,
    restart: false,
    serverRequested: false,
    adoptedServer: false,
    daemonRequested: true,
    daemonRunning: true,
    expoRequested: false,
    expoRunning: false,
  };

  assert.equal(shouldExitAdoptedDevRuntime({ ...adopted, watchEnabled: false }), true);
  assert.equal(shouldExitAdoptedDevRuntime({ ...adopted, watchEnabled: true }), false);
});

test('runtime PID repair is reserved for an actually adopted server', () => {
  const freshStart = decideDevStartupTopology({
    serverRequested: true,
    serverTopology: 'absent',
  });

  assert.equal(freshStart.adoptedServer, false);
  assert.equal(shouldResolveAdoptedServerRuntimePid({
    serverRequested: true,
    stackMode: true,
    runtimeStatePath: '/tmp/stack.runtime.json',
    serverProcessPid: null,
    runtimeProxyAlreadyOwned: false,
    adoptedServer: freshStart.adoptedServer,
  }), false, 'a proxy created for a failed fresh start must not become the reload incumbent');

  const adoptedDirect = decideDevStartupTopology({
    serverRequested: true,
    serverTopology: 'exact-owned-direct',
  });
  assert.equal(shouldResolveAdoptedServerRuntimePid({
    serverRequested: true,
    stackMode: true,
    runtimeStatePath: '/tmp/stack.runtime.json',
    serverProcessPid: null,
    runtimeProxyAlreadyOwned: false,
    adoptedServer: adoptedDirect.adoptedServer,
  }), true, 'an adopted direct server still needs listener-backed runtime PID repair');
});

test('startup topology observes occupied ownership independently of application health', async () => {
  let availabilityOptions = null;
  const topology = await observeDevServerStartupTopology({ serverRequested: true, stackMode: true, serverPort: 45678 }, {
    observeTcpPortAvailabilityImpl: async (_port, options) => {
      availabilityOptions = options;
      return { status: 'occupied' };
    },
    observeRuntimePortOwnedByStackDevProxyImpl: async () => false,
    resolveStackOwnedServerListenPidImpl: async () => null,
  });
  assert.equal(topology.topology, 'foreign');
  assert.equal(topology.proxyOwned, false);
  assert.equal(availabilityOptions?.timeoutMs, 3_000);
});

test('stackless startup adopts a healthy occupied Happier endpoint without claiming ownership', async () => {
  const topology = await observeDevServerStartupTopology({
    serverRequested: true,
    stackMode: false,
    serverPort: 45678,
    serverHealthObservation: { ok: true, status: 200 },
  }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
  });

  assert.equal(topology.topology, 'healthy-unowned');
  assert.equal(topology.proxyOwned, false);
  assert.deepEqual(decideDevStartupTopology({
    serverRequested: true,
    serverTopology: topology.topology,
  }), {
    serverTopology: 'healthy-unowned',
    startServer: false,
    startDaemon: false,
    startExpo: false,
    adoptedServer: true,
  });
});

test('stackless startup rejects an unhealthy occupied endpoint as foreign', async () => {
  const topology = await observeDevServerStartupTopology({
    serverRequested: true,
    stackMode: false,
    serverPort: 45678,
    serverHealthObservation: { ok: false, status: 503 },
  }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
  });

  assert.equal(topology.topology, 'foreign');
  assert.throws(
    () => decideDevStartupTopology({ serverRequested: true, serverTopology: topology.topology }),
    (error) => error?.code === 'ESERVERTOPOLOGYFOREIGN',
  );
});

test('stackless startup fails closed when occupied endpoint health is inconclusive', async () => {
  const topology = await observeDevServerStartupTopology({
    serverRequested: true,
    stackMode: false,
    serverPort: 45678,
    serverHealthObservation: { ok: false, status: null },
  }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
  });

  assert.equal(topology.topology, 'inconclusive');
  assert.throws(
    () => decideDevStartupTopology({ serverRequested: true, serverTopology: topology.topology }),
    (error) => error?.code === 'ESERVERTOPOLOGYINCONCLUSIVE',
  );
});

test('stackless restart never treats a healthy unowned endpoint as killable', () => {
  assert.throws(
    () => decideDevStartupTopology({
      serverRequested: true,
      serverTopology: 'healthy-unowned',
      restart: true,
    }),
    (error) => error?.code === 'ESERVERTOPOLOGYUNOWNED',
  );
});

test('stack ownership without a direct-server role projection is inconclusive', async () => {
  const topology = await observeDevServerStartupTopology({
    serverRequested: true, stackMode: true, serverPort: 45678,
  }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
    observeRuntimePortOwnedByStackDevProxyImpl: async () => ({ owned: false, proxyPid: null, listenerPid: null }),
    resolveStackOwnedServerListenPidImpl: async () => 4321,
  });

  assert.equal(topology.topology, 'inconclusive');
  assert.equal(topology.listenerPid, 4321);
});

test('a stack-owned listener matching the projected proxy pid is proven proxy despite stale proxy metadata', async () => {
  const topology = await observeDevServerStartupTopology({
    serverRequested: true, stackMode: true, serverPort: 45678,
  }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
    observeRuntimePortOwnedByStackDevProxyImpl: async () => ({ owned: false, proxyPid: 4321, listenerPid: null }),
    resolveStackOwnedServerListenPidImpl: async () => 4321,
  });

  assert.equal(topology.topology, 'exact-owned-proxy');
  assert.equal(topology.proxyOwned, true);
  assert.equal(topology.listenerPid, 4321);
});

test('a stack-owned listener matching only the projected server pid is proven direct', async () => {
  const topology = await observeDevServerStartupTopology({
    serverRequested: true, stackMode: true, serverPort: 45678,
  }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
    observeRuntimePortOwnedByStackDevProxyImpl: async () => ({
      owned: false, proxyPid: null, serverPid: 4321, listenerPid: 4321,
    }),
    resolveStackOwnedServerListenPidImpl: async () => assert.fail('listener evidence should be reused'),
  });

  assert.equal(topology.topology, 'exact-owned-direct');
  assert.equal(topology.proxyOwned, false);
  assert.equal(topology.listenerPid, 4321);
});

for (const serverTopology of ['exact-owned-direct', 'exact-owned-proxy']) {
  test(`${serverTopology} adoption starts only missing requested components`, () => {
    assert.deepEqual(decideDevStartupTopology({
      serverRequested: true,
      serverTopology,
      daemonRequested: true,
      daemonRunning: false,
      expoRequested: true,
      expoRunning: true,
    }), {
      serverTopology,
      startServer: false,
      startDaemon: true,
      startExpo: false,
      adoptedServer: true,
    });
  });
}

for (const serverTopology of ['foreign', 'inconclusive']) {
  test(`${serverTopology} topology fails before callers can perform startup side effects`, () => {
    assert.throws(
      () => decideDevStartupTopology({ serverRequested: true, serverTopology }),
      (error) => error?.code === (serverTopology === 'foreign' ? 'ESERVERTOPOLOGYFOREIGN' : 'ESERVERTOPOLOGYINCONCLUSIVE'),
    );
  });
}

test('an inconclusive startup topology names the observation that was inconclusive', async () => {
  // RU2 #105 on nl3 (2026-11-16 17:19Z) refused with no way to tell which probe failed.
  const portProbe = await observeDevServerStartupTopology({ serverRequested: true, stackMode: true, serverPort: 45678 }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'inconclusive', reason: 'port-availability-deadline-exceeded' }),
  });
  const bindProbe = await observeDevServerStartupTopology({ serverRequested: true, stackMode: true, serverPort: 45678 }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'inconclusive', reason: 'port-bind-error', code: 'EACCES', host: 'fe80::2%veth' }),
  });
  assert.throws(() => decideDevStartupTopology({ serverRequested: true, serverTopology: bindProbe.topology,
    serverTopologyReason: bindProbe.reason, serverTopologyFailure: bindProbe.failure }), error => {
    assert.match(error.message, /port-bind-error.*45678.*EACCES.*fe80::2%veth/);
    const transported = parseSourceReloadRefusalLine(sourceReloadRefusalPrefix + JSON.stringify(readSourceReloadRefusal(error)));
    assert.deepEqual(transported.serverTopologyFailure, { port: 45678, probe: 'port-binding', code: 'EACCES', reason: 'fe80::2%veth' });
    return true;
  });
  const ownershipProbe = await observeDevServerStartupTopology({ serverRequested: true, stackMode: true, serverPort: 45678 }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
    observeRuntimePortOwnedByStackDevProxyImpl: async () => { throw Object.assign(new Error('fixture permission failure'), { code: 'EACCES' }); },
  });
  const ambiguousListener = await observeDevServerStartupTopology({ serverRequested: true, stackMode: true, serverPort: 45678 }, {
    observeTcpPortAvailabilityImpl: async () => ({ status: 'occupied' }),
    observeRuntimePortOwnedByStackDevProxyImpl: async () => ({ owned: false, proxyPid: null, listenerPid: null }),
    resolveStackOwnedServerListenPidImpl: async () => 4321,
  });
  assert.deepEqual([portProbe.reason, ownershipProbe.reason, ambiguousListener.reason],
    ['port-availability-deadline-exceeded', 'ownership-observation-failed', 'listener-matches-no-single-role']);
  assert.deepEqual(ownershipProbe.failure, { port: 45678, probe: 'runtime-proxy-ownership', code: 'EACCES' });
  assert.throws(
    () => decideDevStartupTopology({ serverRequested: true, serverTopology: ownershipProbe.topology,
      serverTopologyReason: ownershipProbe.reason, serverTopologyFailure: ownershipProbe.failure }),
    error => error.code === 'ESERVERTOPOLOGYINCONCLUSIVE' && error.cause === ownershipProbe.failure
      && error.message.includes('45678') && error.message.includes('EACCES'),
  );
  assert.throws(
    () => decideDevStartupTopology({ serverRequested: true, serverTopology: portProbe.topology, serverTopologyReason: portProbe.reason }),
    (error) => error?.code === 'ESERVERTOPOLOGYINCONCLUSIVE' && error.reason === 'port-availability-deadline-exceeded'
      && error.message.includes('port-availability-deadline-exceeded'),
  );
});

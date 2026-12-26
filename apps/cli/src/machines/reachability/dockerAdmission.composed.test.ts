// The canonical journey substitutes native OS boundaries and runs the real Home/Action path.
import { createDockerNetworkAuthoredProvider, createGenericDefaultFactoryJourney, executeReviewedReachabilityConfigure,
  journey, machineId, parseReachabilityInspectResult, selection,
} from './genericMachineReachability.composed.testkit';
import { userInfo } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

describe.runIf(process.platform === 'linux' && userInfo().uid !== 0)('public Docker setup admission', () => {
  let fixture: Awaited<ReturnType<typeof journey>>;
  let api: Awaited<ReturnType<typeof createGenericDefaultFactoryJourney>>;
  let selected: typeof selection;

  beforeEach(async () => {
    const authoredProvider = createDockerNetworkAuthoredProvider(false, true, false, { installDockerService: true });
    selected = { ...selection, provider: { pluginId: authoredProvider.pluginId, localId: 'docker-network' } };
    fixture = await journey('external', [selected], { providerSelection: selected, dockerUnitsAvailable: true,
      authoredProvider, dockerProcessAvailable: false, dockerInventoryAvailable: false });
    api = await createGenericDefaultFactoryJourney(fixture);
  // Reuse the canonical Generic Home fixture's acquisition budget.
  }, 120_000);
  afterEach(async () => { await api?.dispose(); });

  it('runs the installer when Docker identity is unreadable', async () => {
    const review = parseReachabilityInspectResult(await api.invoke('machines.reachability.inspect', {
      serverId: 'generic-home', machineId, change: { kind: 'privateNetwork', intent: 'join', selection: selected },
    }));
    const { result } = await executeReviewedReachabilityConfigure(fixture, api, review);
    expect(result).toMatchObject({ ok: true });
    // The other Docker calls look for containers Happier set up itself.
    expect(fixture.hostNative.calls.filter(call => call.executable === 'docker' && call.args[0] === 'info')).toHaveLength(1);
    expect(fixture.hostNative.dockerUnitMutations.length).toBeGreaterThan(0);
    expect(fixture.elevation.launches.length).toBeGreaterThan(0);
  });
});

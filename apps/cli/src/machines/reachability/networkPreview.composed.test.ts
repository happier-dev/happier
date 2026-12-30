// Install the genuine OS boundary before importing the reachability host.
import { createDockerNetworkAuthoredProvider, journey, machineId, parseReachabilityInspectResult } from './genericMachineReachability.composed.testkit';
import { userInfo } from 'node:os';
import type { AccessProviderSelectionV1 } from '@happier-dev/plugin-sdk/access-providers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { inspectMachineReachability } from './machineReachabilityHost';

beforeEach(() => {
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
});

describe.runIf(process.platform === 'linux' && userInfo().uid !== 0)('Network preview observation', () => {
  it('retains the protected Network observation through Join and Leave previews', async () => {
    const selected: AccessProviderSelectionV1 = { provider: { kind: 'builtin', id: 'tailscale' }, config: {}, credentialRefs: [] };
    const f = await journey('external', [], {
      authoredProvider: createDockerNetworkAuthoredProvider(false, true), providerSelection: selected, builtinTailscale: true,
    });
    const request = { serverId: 'generic-home', machineId };
    const dependencies = { ...f.dependencies(f.context()), readPublishedReachability: () => f.publications.at(-1) };
    await f.hostNative.setNativeSshPort(22);
    const review = parseReachabilityInspectResult(await inspectMachineReachability({ ...request, reviewCurrentPosture: true }, dependencies));
    expect(review.observation.nativeFirewall?.status).toBe('available');
    const protectedReads = f.elevation.diagnostics.length;
    expect(protectedReads).toBeGreaterThan(0);

    const facts = [];
    for (const intent of ['join', 'leave'] as const) {
      const change = { kind: 'privateNetwork', intent, selection: selected } as const;
      const preview = parseReachabilityInspectResult(await inspectMachineReachability({ ...request, change }, dependencies));
      expect(preview.plan?.basis.change).toEqual(change);
      facts.push(preview.observation);
    }
    facts.push(parseReachabilityInspectResult(await inspectMachineReachability(request, dependencies)).observation);
    expect(f.elevation.diagnostics).toHaveLength(protectedReads);
    for (const observation of facts) {
      expect(observation.nativeFirewall).toEqual(review.observation.nativeFirewall);
      expect(observation.management.publicSsh).toBe(review.observation.management.publicSsh);
    }
  });
});

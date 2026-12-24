import { expect, it, vi } from 'vitest';
import { createMachineFirewallTransitionObservationStepV1 } from '@happier-dev/cli-common/machineSetup';
import { readProtectedMachineFirewall } from './readProtectedMachineFirewall';
import type { MachineElevationDependencies } from '../adminAccess/runElevatedEffect';

it('never asks for an administrator password only to show a review', async () => {
  const prompt = vi.fn();
  const elevation: MachineElevationDependencies = {
    installationId: 'installation', installedCli: '/missing-managed-cli',
    readPolicy: async () => ({ version: 1, mode: 'ask', administratorUsername: 'operator' }),
    verifyCurrent: async () => true, prompt,
    observe: async () => ({ version: 1, observedAt: 1, daemonUid: 1000, daemonUsername: 'happier',
      daemonIdentity: 'nonRoot', rootEquivalentGroups: [], passwordlessSudoToRoot: 'denied',
      managedDropIn: 'unknown', tailscaledOperator: { authorization: 'unknown' }, reasonCode: 'needs_admin_to_check' }),
  };
  expect(await readProtectedMachineFirewall({ machineId: 'machine', requestId: 'review', allowPrompt: false,
    step: createMachineFirewallTransitionObservationStepV1({ caddy: {} }),
    basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }, elevation)).not.toMatchObject({ outcome: 'checked' });
  expect(prompt).not.toHaveBeenCalled();
});

import { expect, it, vi } from 'vitest';
import { inspectMachineReachabilityNativeFirewall } from './inspectMachineReachabilityNativeFirewall';
import type { MachineElevationDependencies } from '../adminAccess/runElevatedEffect';

it('CHECK never asks for an administrator password when closure facts are unavailable', async () => {
  const prompt = vi.fn();
  const elevation: MachineElevationDependencies = {
    installationId: 'installation', installedCli: '/missing-managed-cli',
    readPolicy: async () => ({ version: 1, mode: 'ask', administratorUsername: 'operator' }),
    verifyCurrent: async () => true, prompt,
    observe: async () => ({ version: 1, observedAt: 1, daemonUid: 1000, daemonUsername: 'happier',
      daemonIdentity: 'nonRoot', rootEquivalentGroups: [], passwordlessSudoToRoot: 'denied',
      managedDropIn: 'unknown', tailscaledOperator: { authorization: 'unknown' }, reasonCode: 'needs_admin_to_check' }),
  };
  expect(await inspectMachineReachabilityNativeFirewall({ machineId: 'machine', requestId: 'review', allowPrompt: false,
    basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }, elevation)).toMatchObject({ ok: false });
  expect(prompt).not.toHaveBeenCalled();
});

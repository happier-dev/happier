import { afterEach, expect, it } from 'vitest';
import { createMachineFixture, standardCleanup } from '@/dev/testkit';

afterEach(() => standardCleanup());
const { readDeploymentRefusalRecovery, readDeploymentFailureRecovery } =
  await import('./deploymentPresentation');
const { storage } = await import('@/sync/domains/state/storage');

// QA-SWEEP-172 #201: a refusal that names a Machine says the name the person sees elsewhere, never its raw id.
it.each([
  ['machine_admin_access_required', { step: 'native_execution' }],
  ['machine_offline', { reason: 'machine_offline', requiredFact: 'machine_online' }],
] as const)('names the Machine a %s refusal points at by its display name', (errorCode, details) => {
  const scope = { serverId: 'home', accountId: 'account' };
  storage.setState({ profileScope: scope });
  const machineId = 'a729f841-7ab0-4e2c-9c3d-1f2e3d4c5b6a';
  storage
    .getState()
    .applyMachines(
      [
        createMachineFixture({
          id: machineId,
          installationId: 'installation-a',
          metadata: {
            host: 'NODE3-5-36-33',
            platform: 'linux',
            happyCliVersion: '0.3.0',
            happyHomeDir: '/h',
            homeDir: '/h',
          },
        }),
      ],
      true,
      { sourceServerId: scope.serverId, sourceAccountId: scope.accountId },
    );
  const recovery = readDeploymentRefusalRecovery(
    errorCode,
    { ...details, machineId },
  );
  expect(recovery?.remedy).toContain('NODE3-5-36-33');
  expect(recovery?.remedy).not.toContain(machineId);
  expect(recovery?.nextAction.machineId).toBe(machineId);
  // QA-SWEEP-172 #203: Add Domain's Cloudflare banner read the failure recovery directly and showed the raw id.
  // Every deployment refusal surface reads through the same naming reader.
  const failure = readDeploymentFailureRecovery(errorCode, { ...details, machineId });
  expect(failure.remedy).toContain('NODE3-5-36-33');
  expect(failure.remedy).not.toContain(machineId);
});

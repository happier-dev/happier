import { describe, expect, it, vi } from 'vitest';
import { hasCurrentDeploymentWorkflowOriginInTx } from './deploymentWorkflowOrigin';

function createOriginReader(params: Readonly<{
  accountId: string;
  runId: string;
  publisherMachineId: string;
  publisherInstallationId: string;
  targetMachineId: string;
  targetInstallationId: string;
}>) {
  return {
    automationRun: {
      findUnique: vi.fn().mockResolvedValue({
        id: params.runId,
        accountId: params.accountId,
        workflowCustodyState: 'pending',
        sourceArtifactId: null,
        visibleTeamId: null,
        workflowAcceptedSnapshotEnvelope: '{}',
        automation: {
          accountId: params.accountId,
          scopeSessionId: null,
        },
      }),
      findFirst: vi.fn().mockResolvedValue({
        id: params.runId,
        accountId: params.accountId,
        state: 'running',
        claimedByMachineId: params.publisherMachineId,
        workflowCustodyState: 'pending',
        automationId: 'automation-daily-digest',
        originKind: 'automation',
        causeKind: 'manual',
        causeOccurredAt: new Date(1),
        causeScheduleTimezone: null,
        createdAt: new Date(1),
      }),
    },
    automation: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'automation-daily-digest',
        accountId: params.accountId,
        enabled: true,
        scopeSessionId: null,
        assignments: [{ machineId: params.publisherMachineId }],
      }),
    },
    machine: {
      findFirst: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
        if (where.id === params.publisherMachineId) {
          return { installationId: params.publisherInstallationId, accountId: params.accountId };
        }
        if (where.id === params.targetMachineId) {
          return { installationId: params.targetInstallationId, accountId: params.accountId };
        }
        return null;
      }),
    },
  };
}

describe('hasCurrentDeploymentWorkflowOriginInTx (projects.readiness.read)', () => {
  const baseInput = {
    accountId: 'account-owner',
    machineId: 'controller-machine',
    actionId: 'projects.readiness.read',
    requestId: 'req-daily-digest-readiness',
    target: { kind: 'machine' as const, machineId: 'controller-machine' },
    requestEnvelopeDigest: 'A'.repeat(43),
    workflowActionOrigin: { runId: 'run-daily-digest', requestId: 'req-daily-digest-readiness' },
    deploymentReadAdmission: {
      actionId: 'projects.readiness.read' as const,
      projectId: 'project-1',
      machineId: 'controller-machine',
      environments: [{ environmentId: 'env-1', expectedRevision: 3 }],
    },
  };

  it('admits projects.readiness.read bound to an active Workflow Run and matching read admission machine', async () => {
    const reader = createOriginReader({
      accountId: 'account-owner',
      runId: 'run-daily-digest',
      publisherMachineId: 'controller-machine',
      publisherInstallationId: 'inst-1',
      targetMachineId: 'controller-machine',
      targetInstallationId: 'inst-1',
    });

    await expect(hasCurrentDeploymentWorkflowOriginInTx(reader as never, baseInput)).resolves.toBe(true);
  });

  it('refuses projects.readiness.read when deploymentReadAdmission is absent or targets a different machine', async () => {
    const reader = createOriginReader({
      accountId: 'account-owner',
      runId: 'run-daily-digest',
      publisherMachineId: 'controller-machine',
      publisherInstallationId: 'inst-1',
      targetMachineId: 'controller-machine',
      targetInstallationId: 'inst-1',
    });

    await expect(hasCurrentDeploymentWorkflowOriginInTx(reader as never, {
      ...baseInput,
      deploymentReadAdmission: undefined,
    })).resolves.toBe(false);

    await expect(hasCurrentDeploymentWorkflowOriginInTx(reader as never, {
      ...baseInput,
      deploymentReadAdmission: {
        ...baseInput.deploymentReadAdmission,
        machineId: 'other-machine',
      },
    })).resolves.toBe(false);
  });
});

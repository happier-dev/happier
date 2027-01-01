import {
  ApprovalRequestV2Schema,
  type ApprovalRequestV2,
} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

/**
 * A provider Create or Delete review as a Home stores it when the person asks from the command line
 * (`happier deployments …`): no Session asked, the Account's own automation credential did. Shapes follow the
 * stored requests of the Railway review on QA stack #217 (cut 50), with neutral names; built through the real
 * approval schema and header, never a hand-shaped approval record.
 */
export function createDeploymentApprovalArtifact(
  input: Readonly<{
    id: string;
    /** `teardown`: an Environment on the person's own server, with one volume kept under the engine's own handle. */
    kind: 'create' | 'delete' | 'teardown' | 'rollback';
    scope: Readonly<{ serverId: string; accountId: string }>;
    /** The Account whose command line asked; defaults to the viewer's own Account. */
    requesterAccountId?: string;
    status?: ApprovalRequestV2['status'];
  }>,
): Extract<DecryptedArtifact, { isDecrypted: true }> &
  Readonly<{ body: string; request: ApprovalRequestV2 }> {
  const { id, scope } = input;
  const create = input.kind === 'create';
  const rollback = input.kind === 'rollback';
  const actionId = create ? 'deployments.targets.link' : rollback ? 'deployments.rollback' : 'deployments.teardown';
  const summary = create
    ? 'Create service orders-api.'
    : rollback ? 'Put an earlier release back online.'
    : input.kind === 'teardown'
      ? 'Remove this Environment’s containers, owned networks, private image tags, and the data volumes you selected. Shared image tags and unselected volumes stay.'
      : 'Delete this linked resource at its provider. Also removes the Domain orders-api-production.up.railway.app.';
  const deploymentReview = rollback
    ? {
        inspection: 'complete',
        environment: { id: 'env-orders-production', name: 'Production' },
        machineId: 'machine-orders',
        revision: { kind: 'repository', sha: 'abcdef1'.padEnd(40, 'a') },
        replaces: { deploymentId: 'serving', revision: { kind: 'repository', sha: 'fedcba2'.padEnd(40, 'b') } },
        rollbackData: 'keep',
        services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped',
          healthcheck: 'configured', ports: [], mounts: [] }],
        risks: [{ kind: 'docker_socket', service: 'web' }],
        target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' },
      }
    : input.kind === 'teardown'
    ? {
        summary,
        removal: {
          subject: { kind: 'ownServer' },
          environment: 'Production',
          removeEnvironment: true,
          placements: [{ machineId: 'machine-orders', services: ['database', 'web'] }],
          volumes: [
            { name: 'uploads', removed: true },
            // The compose project's own name for the volume, as the native producer sends it on cut 52.
            { name: 'happier-dd861394d50d2003879d0ff0e91bea8c43397e5ecd64bb8c4562dd18f1a5ced2_postgres-data', removed: false },
          ],
        },
      }
    : create
    ? {
        summary,
        platformCreate: {
          platformName: 'Railway',
          resourceName: 'orders-api',
          environment: {
            id: 'env-orders-production',
            name: 'Orders API Production',
          },
          repository: 'acme/orders-api',
          productionBranch: 'main',
          followsBranch: true,
        },
      }
    : {
        summary,
        removal: {
          subject: {
            kind: 'platformResource',
            name: 'orders-api',
            platform: 'Railway',
          },
          environment: 'Orders API Production',
          removeEnvironment: false,
          domains: ['orders-api-production.up.railway.app'],
        },
      };
  const request = ApprovalRequestV2Schema.parse({
    v: 2,
    status: input.status ?? 'open',
    createdAtMs: 1,
    updatedAtMs: 1,
    createdBy: { surface: 'cli' },
    requestedSurface: 'cli',
    actionId,
    summary,
    actionArgs: {
      serverId: scope.serverId,
      environmentId: 'env-orders-production',
      ...(rollback ? { deploymentId: 'deployment-earlier' } : { targetLinkId: 'target-link-orders' }),
    },
    preview: create
      ? {
          actionId,
          summary,
          hostReviewedContent: { summary, deploymentReview },
        }
      : { actionId, summary, deploymentReview },
    executionOriginV1: {
      v: 1,
      authority: 'account_automation',
      surface: 'cli',
      caller: { kind: 'host' },
      serverId: scope.serverId,
      serverIdentityId: scope.serverId,
      accountId: input.requesterAccountId ?? scope.accountId,
      machineId: 'machine-orders',
      actionId,
      requestId: `${id}-request`,
    },
  });
  const header = buildApprovalRequestArtifactHeaderV1(request);
  return {
    id,
    header,
    title: header.title ?? null,
    body: JSON.stringify(request),
    request,
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    isDecrypted: true,
  };
}

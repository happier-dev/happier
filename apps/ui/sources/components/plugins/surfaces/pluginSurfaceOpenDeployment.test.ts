import { describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import {
  buildDeploymentEnvironmentHref,
  consumeDeploymentProposedServiceEditDraft,
  readDeploymentProposedServiceEditDraft,
} from '@/components/projects/deployments/deploymentNavigation';
import { createPluginSurfaceOpenDeploymentHandler } from './pluginSurfaceOpenDeployment';

const lifetime = {
  scope: { serverId: 'home', accountId: 'account' },
  isCurrent: () => true,
  onRetire: () => ({ dispose() {} }),
};
const parsedReadResult = DeploymentEnvironmentGetResultV1Schema.parse({
  ok: true,
  environment: createDeploymentEnvironmentHeaderV1({
    id: 'env-preview-142',
    serverId: lifetime.scope.serverId,
    projectSourceId: 'source-checkout',
    owner: { kind: 'account', accountId: lifetime.scope.accountId },
  }),
  targetLinks: [],
});
if (!parsedReadResult.ok || !('environment' in parsedReadResult)) throw new Error('Expected a readable Environment');
const readResult = parsedReadResult;

/** The Home's Action transport is the boundary; the front door, parsing and route owner stay real. */
function harness(
  read: (input: unknown) => unknown = () => ({ ok: true, result: readResult }),
) {
  const reads: unknown[] = [];
  const execute = createFrontDoorActionExecute({
    execute: (async (actionId: string, input: unknown) => {
      if (actionId !== 'deployments.environments.get')
        throw new Error(`Unexpected Action ${actionId}`);
      reads.push(input);
      return read(input);
    }) as never,
  });
  const navigate = vi.fn();
  const open = (payload: unknown, isCurrent = () => true) =>
    createPluginSurfaceOpenDeploymentHandler({
      accountLifetime: lifetime,
      isCurrent,
      navigate,
      execute,
    })({ method: 'openDeployment', payload } as never);
  return { open, navigate, reads };
}

describe('openDeployment host navigation', () => {
  it('opens the Environment, a receipt, a tab or a Settings section on the Deployments page from one read', async () => {
    const { open, navigate, reads } = harness();
    expect(
      await open({
        environmentId: 'env-preview-142',
        receiptId: 'deploy-7',
        tab: 'settings',
        section: 'previews',
      }),
    ).toBeNull();
    expect(reads).toEqual([
      { serverId: 'home', environmentId: 'env-preview-142' },
    ]);
    expect(navigate).toHaveBeenCalledWith({
      pathname: '/deployments/[projectSourceId]',
      params: {
        projectSourceId: 'source-checkout',
        serverId: 'home',
        deploymentEnvironment: 'env-preview-142',
        deployment: 'deploy-7',
        deploymentTab: 'settings',
        deploymentSection: 'previews',
      },
    });
  });

  it('opens Overview for an unknown tab and History by its id', async () => {
    const { open, navigate } = harness();
    await open({ environmentId: 'env-preview-142', tab: 'not-a-tab' });
    await open({ environmentId: 'env-preview-142', tab: 'history' });
    expect(
      navigate.mock.calls.map(([route]) => route.params.deploymentTab),
    ).toEqual([undefined, 'history']);
  });

  it('navigates nowhere for another Home, an Environment the viewer cannot read, or a retired mount', async () => {
    const denied = harness(() => ({
      ok: false,
      errorCode: 'deployment_not_found',
      error: 'deployment_not_found',
    }));
    expect(
      await denied.open({ environmentId: 'env-preview-142' }),
    ).toMatchObject({ code: 'unavailable' });
    const elsewhere = harness();
    expect(
      await elsewhere.open({
        environmentId: 'env-preview-142',
        serverId: 'other-home',
      }),
    ).toMatchObject({ code: 'unavailable' });
    expect(elsewhere.reads).toHaveLength(0);
    const retired = harness();
    expect(
      await retired.open({ environmentId: 'env-preview-142' }, () => false),
    ).toMatchObject({ code: 'stale_surface' });
    const invalid = harness();
    expect(await invalid.open({ environmentId: '' })).toMatchObject({
      code: 'invalid_payload',
    });
    expect(
      [denied, elsewhere, retired, invalid].every(
        ({ navigate }) => navigate.mock.calls.length === 0,
      ),
    ).toBe(true);
  });

  it('forwards a proposedServiceEdit via an opaque scoped draft ID without exposing private values in the route and refuses with deployment_conflict when stale', async () => {
    const proposedServiceEdit = {
      expectedRevision: readResult.environment.revision,
      edit: {
        service: 'database',
        change: { kind: 'postgresSharedPreloadLibraries' as const, add: ['pg_stat_statements'] },
      },
      redeploy: true,
    };
    const matching = harness();
    expect(
      await matching.open({
        environmentId: 'env-preview-142',
        proposedServiceEdit,
      }),
    ).toBeNull();
    expect(matching.navigate).toHaveBeenCalledWith({
      pathname: '/deployments/[projectSourceId]',
      params: {
        projectSourceId: 'source-checkout',
        serverId: 'home',
        deploymentEnvironment: 'env-preview-142',
        deploymentServiceEditDraftId: expect.any(String),
      },
    });
    const matchingRoute = matching.navigate.mock.calls[0]![0];
    const matchingDraftId = matchingRoute.params.deploymentServiceEditDraftId as string;
    expect(matchingDraftId.length).toBeGreaterThan(0);
    expect(JSON.stringify(matchingRoute)).not.toContain('pg_stat_statements');
    expect(JSON.stringify(matchingRoute)).not.toContain('deploymentServiceEdit"');
    expect(
      readDeploymentProposedServiceEditDraft({
        draftId: matchingDraftId,
        serverId: 'home',
        environmentId: 'env-preview-142',
      }),
    ).toEqual(proposedServiceEdit);
    expect(
      readDeploymentProposedServiceEditDraft({
        draftId: matchingDraftId,
        serverId: 'other-home',
        environmentId: 'env-preview-142',
      }),
    ).toBeNull();
    expect(
      readDeploymentProposedServiceEditDraft({
        draftId: matchingDraftId,
        serverId: 'home',
        environmentId: 'env-other',
      }),
    ).toBeNull();
    consumeDeploymentProposedServiceEditDraft(matchingDraftId);

    const stale = harness();
    expect(
      await stale.open({
        environmentId: 'env-preview-142',
        proposedServiceEdit: {
          ...proposedServiceEdit,
          expectedRevision: readResult.environment.revision + 1,
        },
      }),
    ).toMatchObject({ code: 'deployment_conflict', effectAttempted: false });
    expect(stale.navigate).not.toHaveBeenCalled();

    const inferredRevision = harness();
    expect(
      await inferredRevision.open({
        environmentId: 'env-preview-142',
        proposedServiceEdit: {
          edit: proposedServiceEdit.edit,
          redeploy: true,
        },
      }),
    ).toBeNull();
    expect(inferredRevision.navigate).toHaveBeenCalledWith({
      pathname: '/deployments/[projectSourceId]',
      params: {
        projectSourceId: 'source-checkout',
        serverId: 'home',
        deploymentEnvironment: 'env-preview-142',
        deploymentServiceEditDraftId: expect.any(String),
      },
    });
    const inferredDraftId = inferredRevision.navigate.mock.calls[0]![0].params.deploymentServiceEditDraftId as string;
    expect(
      readDeploymentProposedServiceEditDraft({
        draftId: inferredDraftId,
        serverId: 'home',
        environmentId: 'env-preview-142',
      }),
    ).toEqual(proposedServiceEdit);
    consumeDeploymentProposedServiceEditDraft(inferredDraftId);
  });

  it('keeps private composeService environment secrets completely absent from navigated route params and hrefs', async () => {
    const secretValue = 'super-secret-value-123';
    const proposedServiceEdit = {
      expectedRevision: readResult.environment.revision,
      edit: {
        service: 'database',
        change: {
          kind: 'composeService' as const,
          environment: { SECRET_TOKEN: secretValue },
        },
      },
      redeploy: false,
    };
    const { open, navigate } = harness();
    expect(
      await open({
        environmentId: 'env-preview-142',
        proposedServiceEdit,
      }),
    ).toBeNull();

    const route = navigate.mock.calls[0]![0];
    const draftId = route.params.deploymentServiceEditDraftId as string;
    expect(typeof draftId).toBe('string');
    expect(draftId.length).toBeGreaterThan(0);

    const serializedRoute = JSON.stringify(route);
    expect(serializedRoute).not.toContain(secretValue);
    expect(serializedRoute).not.toContain('SECRET_TOKEN');

    const href = buildDeploymentEnvironmentHref({
      serverId: 'home',
      projectSourceId: 'source-checkout',
      environmentId: 'env-preview-142',
      proposedServiceEditDraftId: draftId,
    });
    expect(href).toContain(`deploymentServiceEditDraftId=${encodeURIComponent(draftId)}`);
    expect(href).not.toContain(secretValue);
    expect(href).not.toContain('SECRET_TOKEN');

    expect(
      readDeploymentProposedServiceEditDraft({
        draftId,
        serverId: 'home',
        environmentId: 'env-preview-142',
      }),
    ).toEqual(proposedServiceEdit);
    consumeDeploymentProposedServiceEditDraft(draftId);
  });
});

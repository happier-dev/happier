import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { renderScreen } from '@/dev/testkit';
import {
  consumeDeploymentProposedServiceEditDraft,
  deploymentEnvironmentRoute,
  readDeploymentProposedServiceEditDraft,
  storeDeploymentProposedServiceEditDraft,
} from './deploymentNavigation';
import { DeploymentProposedServiceEditReview } from './DeploymentProposedServiceEditReview';

function makeDetail(revision = 4) {
  const detail = createDeploymentEnvironmentDetailV1();
  return {
    ...detail,
    runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [],
    environment: { ...detail.environment, revision },
    content: {
      ...detail.content,
      definition: {
        kind: 'stored' as const,
        contentRevision: 4,
        composeDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
        document: 'services:\n  database:\n    image: postgres:17\n  web:\n    image: nginx:1\n',
        profiles: [],
        services: ['database', 'web'],
      },
    },
  } satisfies DeploymentEnvironmentReadDetailV1;
}

const proposedPreloadEdit = {
  expectedRevision: 4,
  edit: {
    service: 'database',
    change: { kind: 'postgresSharedPreloadLibraries' as const, add: ['pg_stat_statements'] },
  },
  redeploy: true,
};

describe('DeploymentProposedServiceEditReview', () => {
  it('prefills the exact service edit and reuses existing updateEnvironment and deploy on confirm', async () => {
    const detail = makeDetail(4);
    const updateEnvironment = vi.fn(async () => ({ ok: true as const, environmentId: detail.environment.id, revision: 5 }));
    const onDeploy = vi.fn(async () => {});
    const onDismiss = vi.fn();
    const review = { request: vi.fn(), pendingId: null, open: vi.fn() };

    const screen = await renderScreen(
      <DeploymentProposedServiceEditReview
        detail={detail}
        proposedEdit={proposedPreloadEdit}
        updateEnvironment={updateEnvironment}
        onDeploy={onDeploy}
        review={review}
        machine="Server A"
        onDismiss={onDismiss}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.diff')).toBeTruthy();
    });
    expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.conflict')).toBeNull();

    await screen.pressByTestIdAsync('project-deployments.environment.proposedServiceEdit.confirm');

    await vi.waitFor(() => {
      expect(updateEnvironment).toHaveBeenCalledTimes(1);
    });
    expect(updateEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ id: detail.environment.id, revision: 4 }),
      { serviceEdit: proposedPreloadEdit.edit },
    );
    expect(onDeploy).toHaveBeenCalledTimes(1);
  });

  it('refuses with deployment_conflict and writes or deploys nothing when Environment revision has moved', async () => {
    const detail = makeDetail(5);
    const updateEnvironment = vi.fn();
    const onDeploy = vi.fn();
    const review = { request: vi.fn(), pendingId: null, open: vi.fn() };

    const screen = await renderScreen(
      <DeploymentProposedServiceEditReview
        detail={detail}
        proposedEdit={proposedPreloadEdit}
        updateEnvironment={updateEnvironment}
        onDeploy={onDeploy}
        review={review}
        machine="Server A"
        onDismiss={() => {}}
      />,
    );

    const conflict = screen.findByTestId('project-deployments.environment.proposedServiceEdit.conflict');
    expect(conflict).toBeTruthy();
    expect(screen.getTextContent()).toContain(readDeploymentFailureRecoveryV1('deployment_conflict').remedy);
    expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.confirm')).toBeNull();
    expect(updateEnvironment).not.toHaveBeenCalled();
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it('does not deploy when updateEnvironment refuses with deployment_conflict at confirm time', async () => {
    const detail = makeDetail(4);
    const updateEnvironment = vi.fn(async () => ({ ok: false as const, error: 'deployment_conflict' as const }));
    const onDeploy = vi.fn();
    const review = { request: vi.fn(), pendingId: null, open: vi.fn() };

    const screen = await renderScreen(
      <DeploymentProposedServiceEditReview
        detail={detail}
        proposedEdit={proposedPreloadEdit}
        updateEnvironment={updateEnvironment}
        onDeploy={onDeploy}
        review={review}
        machine="Server A"
        onDismiss={() => {}}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.confirm')).toBeTruthy();
    });
    await screen.pressByTestIdAsync('project-deployments.environment.proposedServiceEdit.confirm');

    await vi.waitFor(() => {
      expect(updateEnvironment).toHaveBeenCalledTimes(1);
    });
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it('surfaces the repository-backed outcome and repository/PR remedy instead of deployment_invalid', async () => {
    const base = makeDetail(4);
    const detail = {
      ...base,
      content: {
        ...base.content,
        definition: {
          kind: 'repository' as const,
          ref: 'main',
          compose: {
            path: 'infra/compose.yaml',
            profiles: [],
            services: ['database', 'web'],
          },
        },
      },
    };
    const updateEnvironment = vi.fn();
    const onDeploy = vi.fn();
    const review = { request: vi.fn(), pendingId: null, open: vi.fn() };

    const screen = await renderScreen(
      <DeploymentProposedServiceEditReview
        detail={detail}
        proposedEdit={proposedPreloadEdit}
        updateEnvironment={updateEnvironment}
        onDeploy={onDeploy}
        review={review}
        machine="Server A"
        onDismiss={() => {}}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.repository')).toBeTruthy();
    });
    expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.invalid')).toBeNull();
    expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.confirm')).toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain('infra/compose.yaml');
    expect(text).toContain('pg_stat_statements');
    expect(text).toContain('shared_preload_libraries');
    expect(text.toLowerCase()).toContain('pull request');
    expect(text).not.toContain('deployment_invalid');
    expect(updateEnvironment).not.toHaveBeenCalled();
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it('delivers a private composeService environment secret through the scoped draft store without putting it in route params', async () => {
    const detail = makeDetail(4);
    const secretValue = 'super-secret-value-123';
    const proposedSecretEdit = {
      expectedRevision: 4,
      edit: {
        service: 'database',
        change: {
          kind: 'composeService' as const,
          environment: { SECRET_TOKEN: secretValue },
        },
      },
      redeploy: false,
    };
    const draftId = storeDeploymentProposedServiceEditDraft({
      serverId: detail.environment.serverId,
      environmentId: detail.environment.id,
      proposedServiceEdit: proposedSecretEdit,
    });
    const route = deploymentEnvironmentRoute({
      serverId: detail.environment.serverId,
      projectSourceId: detail.environment.projectSourceId,
      environmentId: detail.environment.id,
      proposedServiceEditDraftId: draftId,
    });
    expect(JSON.stringify(route)).not.toContain(secretValue);
    expect(JSON.stringify(route)).not.toContain('SECRET_TOKEN');

    const resolvedEdit = readDeploymentProposedServiceEditDraft({
      draftId: route.params.deploymentServiceEditDraftId!,
      serverId: detail.environment.serverId,
      environmentId: detail.environment.id,
    });
    expect(resolvedEdit).toEqual(proposedSecretEdit);

    const updateEnvironment = vi.fn(async () => ({ ok: true as const, environmentId: detail.environment.id, revision: 5 }));
    const onDeploy = vi.fn(async () => {});
    const onDismiss = vi.fn(() => consumeDeploymentProposedServiceEditDraft(draftId));
    const review = { request: vi.fn(), pendingId: null, open: vi.fn() };

    const screen = await renderScreen(
      <DeploymentProposedServiceEditReview
        detail={detail}
        proposedEdit={resolvedEdit!}
        updateEnvironment={updateEnvironment}
        onDeploy={onDeploy}
        review={review}
        machine="Server A"
        onDismiss={onDismiss}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.confirm')).toBeTruthy();
    });
    await screen.pressByTestIdAsync('project-deployments.environment.proposedServiceEdit.confirm');

    await vi.waitFor(() => {
      expect(updateEnvironment).toHaveBeenCalledTimes(1);
    });
    expect(updateEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ id: detail.environment.id, revision: 4 }),
      { serviceEdit: proposedSecretEdit.edit },
    );
    expect(onDeploy).not.toHaveBeenCalled();
    expect(
      readDeploymentProposedServiceEditDraft({
        draftId,
        serverId: detail.environment.serverId,
        environmentId: detail.environment.id,
      }),
    ).toBeNull();
  });

  it('explains read-only access when the user lacks manage capability on the Environment', async () => {
    const base = makeDetail(4);
    const detail = {
      ...base,
      environment: {
        ...base.environment,
        capabilities: {
          ...base.environment.capabilities,
          manage: false,
        },
      },
    };
    const updateEnvironment = vi.fn();
    const onDeploy = vi.fn();
    const review = { request: vi.fn(), pendingId: null, open: vi.fn() };

    const screen = await renderScreen(
      <DeploymentProposedServiceEditReview
        detail={detail}
        proposedEdit={proposedPreloadEdit}
        updateEnvironment={updateEnvironment}
        onDeploy={onDeploy}
        review={review}
        machine="Server A"
        onDismiss={() => {}}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.proposedServiceEdit.readOnly')).toBeTruthy();
    });
    expect(screen.getTextContent().toLowerCase()).toContain('read-only');
    const confirm = screen.findByTestId('project-deployments.environment.proposedServiceEdit.confirm');
    expect(confirm).toBeNull();
    expect(updateEnvironment).not.toHaveBeenCalled();
    expect(onDeploy).not.toHaveBeenCalled();
  });
});

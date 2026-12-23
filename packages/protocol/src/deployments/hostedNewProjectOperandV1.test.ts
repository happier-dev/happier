import { describe, expect, it } from 'vitest';
import {
  DeploymentBrokerInspectionInputV1Schema,
  DeploymentBrokerOptionsInputV1Schema,
  DeploymentEnvironmentCreateActionInputV1Schema,
  DeploymentTargetCheckInputV1Schema,
  DeploymentTargetHostedCheckInputV1Schema,
  DeploymentTargetHostedOptionsInputV1Schema,
} from './deploymentActionsV1.js';
import {
  DeploymentEnvironmentCreateAdmissionInputV1Schema,
  DeploymentHostedEnvironmentCreateInputV1Schema,
} from './deploymentEnvironmentCreateV1.js';

const repository = {
  provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'example/backend', defaultBranch: 'main' },
  protocol: 'https' as const,
};

const reviewedNewProject = {
  name: 'Backend',
  requestKey: 'create-project-1',
  owner: { kind: 'account' as const, accountId: 'acc-1' },
  repository,
};

const baseHostedCheck = {
  serverId: 'srv-1',
  controllerMachineId: null as const,
  target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
  fields: { providerAccountId: 'team_1', projectId: 'prj_1' },
  hostedCredential: { resourceId: 'secret-1', resourceRevision: 1 },
};

const baseHostedCreate = {
  serverId: 'srv-1',
  requestKey: 'create-env-1',
  controllerMachineId: null as const,
  purpose: 'standard' as const,
  protection: 'production' as const,
  deployerMode: 'managers' as const,
  name: 'Production',
  definition: { from: 'repository' as const, ref: 'main' },
};

describe('hosted newProject operand schemas', () => {
  it('accepts reviewed newProject on hosted target Check and Options while keeping projectSourceId backward-compatible', () => {
    expect(DeploymentTargetHostedCheckInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: reviewedNewProject,
    }).success).toBe(true);

    expect(DeploymentTargetCheckInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: reviewedNewProject,
    }).success).toBe(true);

    expect(DeploymentTargetHostedCheckInputV1Schema.safeParse({
      ...baseHostedCheck,
      projectSourceId: 'src-1',
    }).success).toBe(true);

    expect(DeploymentTargetHostedOptionsInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: reviewedNewProject,
      fieldPath: 'providerEnvironment',
    }).success).toBe(true);

    expect(DeploymentTargetHostedOptionsInputV1Schema.safeParse({
      ...baseHostedCheck,
      projectSourceId: 'src-1',
      fieldPath: 'providerEnvironment',
    }).success).toBe(true);
  });

  it('rejects ambiguous, missing-repository, or environment-bound newProject on hosted Check and Options', () => {
    // Neither projectSourceId nor newProject
    expect(DeploymentTargetHostedCheckInputV1Schema.safeParse(baseHostedCheck).success).toBe(false);
    expect(DeploymentTargetHostedOptionsInputV1Schema.safeParse({
      ...baseHostedCheck,
      fieldPath: 'providerEnvironment',
    }).success).toBe(false);

    // Both projectSourceId and newProject
    expect(DeploymentTargetHostedCheckInputV1Schema.safeParse({
      ...baseHostedCheck,
      projectSourceId: 'src-1',
      newProject: reviewedNewProject,
    }).success).toBe(false);

    // newProject with existing environmentId
    expect(DeploymentTargetHostedCheckInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: reviewedNewProject,
      environmentId: 'env-1',
    }).success).toBe(false);
    expect(DeploymentTargetHostedOptionsInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: reviewedNewProject,
      environmentId: 'env-1',
      fieldPath: 'providerEnvironment',
    }).success).toBe(false);

    // newProject without repository
    const { repository: _omitted, ...withoutRepo } = reviewedNewProject;
    expect(DeploymentTargetHostedCheckInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: withoutRepo,
    }).success).toBe(false);
    expect(DeploymentTargetHostedOptionsInputV1Schema.safeParse({
      ...baseHostedCheck,
      newProject: withoutRepo,
      fieldPath: 'providerEnvironment',
    }).success).toBe(false);
  });

  it('excludes newProject from private Broker inspection and Broker options schemas', () => {
    expect(DeploymentBrokerInspectionInputV1Schema.safeParse({
      newProject: reviewedNewProject,
      brokerInspection: { request: { operation: 'vercel.inspect' }, signature: 'x' },
    }).success).toBe(false);

    expect(DeploymentBrokerOptionsInputV1Schema.safeParse({
      newProject: reviewedNewProject,
      brokerCredential: { resourceId: 'broker:vercel', resourceRevision: 1 },
      fieldPath: 'providerEnvironment',
    }).success).toBe(false);

    expect(DeploymentTargetCheckInputV1Schema.safeParse({
      serverId: 'srv-1',
      newProject: reviewedNewProject,
      controllerMachineId: null,
      target: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
      fields: {},
      brokerInspection: { request: { operation: 'vercel.inspect' }, signature: 'x' },
    }).success).toBe(false);
  });

  it('accepts reviewed newProject on hosted transactional Environment Create and keeps projectSourceId compatible', () => {
    expect(DeploymentHostedEnvironmentCreateInputV1Schema.safeParse({
      ...baseHostedCreate,
      newProject: reviewedNewProject,
    }).success).toBe(true);

    expect(DeploymentEnvironmentCreateAdmissionInputV1Schema.safeParse({
      ...baseHostedCreate,
      newProject: reviewedNewProject,
    }).success).toBe(true);

    expect(DeploymentEnvironmentCreateActionInputV1Schema.safeParse({
      ...baseHostedCreate,
      newProject: reviewedNewProject,
    }).success).toBe(true);

    expect(DeploymentHostedEnvironmentCreateInputV1Schema.safeParse({
      ...baseHostedCreate,
      projectSourceId: 'src-1',
    }).success).toBe(true);

    // Reject neither, both, or missing repository
    expect(DeploymentHostedEnvironmentCreateInputV1Schema.safeParse(baseHostedCreate).success).toBe(false);
    expect(DeploymentHostedEnvironmentCreateInputV1Schema.safeParse({
      ...baseHostedCreate,
      projectSourceId: 'src-1',
      newProject: reviewedNewProject,
    }).success).toBe(false);

    const { repository: _omitted, ...withoutRepo } = reviewedNewProject;
    expect(DeploymentHostedEnvironmentCreateInputV1Schema.safeParse({
      ...baseHostedCreate,
      newProject: withoutRepo,
    }).success).toBe(false);
  });
});

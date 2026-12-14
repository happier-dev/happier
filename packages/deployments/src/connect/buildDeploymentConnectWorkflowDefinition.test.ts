import { describe, expect, it } from 'vitest';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { buildDeploymentConnectWorkflowDefinition } from './buildDeploymentConnectWorkflowDefinition.js';

describe('Cross-Machine Connect workflow builder', () => {
  const baseInput = {
    serverId: 'home',
    requestId: 'connect-req-1',
    dataUpdate: {
      serverId: 'home',
      environmentId: 'env-db',
      expectedRevision: 3,
      contentArtifactId: 'artifact-db',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
      patch: {
        ownServer: {
          serviceExports: [{
            key: 'postgres', service: 'postgres', containerPort: 5432, scheme: 'postgres',
            exposure: 'loopback' as const, transport: { kind: 'iroh' as const },
          }],
        },
      },
    },
    bindings: {
      serverId: 'home',
      environmentId: 'env-app',
      expectedRevision: 5,
      remove: [],
      set: [
        { purpose: 'variable' as const, name: 'DATABASE_URL', phase: 'runtime' as const,
          source: { kind: 'reference' as const, environmentId: 'env-db', export: 'postgres', via: 'auto' as const } },
        { purpose: 'variable' as const, name: 'DIRECT_URL', phase: 'runtime' as const,
          source: { kind: 'reference' as const, environmentId: 'env-db', export: 'postgres-direct', via: 'auto' as const } },
        { purpose: 'variable' as const, name: 'POSTGRES_PASSWORD', phase: 'runtime' as const,
          source: { kind: 'secret' as const, ref: 'happier:shared-secret:v1:db-pass-1', resourceRevision: 2 } },
      ],
    },
    dataDeploy: {
      serverId: 'home',
      environmentId: 'env-db',
      targetLinkId: 'link-db',
    },
    consumerDeploy: {
      serverId: 'home',
      environmentId: 'env-app',
      targetLinkId: 'link-app',
    },
  };

  it('authors a strict-JSON workflow with deterministic request keys and omits machines.setup.apply when unchanged', () => {
    const authored = buildDeploymentConnectWorkflowDefinition(baseInput);
    expect(() => normalizeStrictJsonValue(authored.inputs)).not.toThrow();
    expect(validateWorkflowDefinition(authored.definition)).toMatchObject({ valid: true, issues: [] });
    expect(authored.inputs.connect).toMatchObject({
      dataDeploy: { requestKey: 'connect-req-1:data-deploy' },
      consumerDeploy: { requestKey: 'connect-req-1:consumer-deploy' },
    });
    expect(JSON.stringify(authored.definition)).not.toContain('machines.setup.apply');
  });

  it('includes machines.setup.apply only when Machine-level private network requirements changed', () => {
    const authored = buildDeploymentConnectWorkflowDefinition({
      ...baseInput,
      machineSetupApply: {
        homeId: 'home',
        machineId: 'machine-db',
        targets: [{
          homeId: 'home',
          machineId: 'machine-db',
          desiredRevision: 1,
          recipePlans: [],
          sources: [{ kind: 'direct', setup: {} }],
        }],
      },
    });
    expect(() => normalizeStrictJsonValue(authored.inputs)).not.toThrow();
    expect(validateWorkflowDefinition(authored.definition)).toMatchObject({ valid: true, issues: [] });
    expect(JSON.stringify(authored.definition)).toContain('machines.setup.apply');
  });

  it('refuses empty consumer bindings before authoring a Workflow', () => {
    expect(() => buildDeploymentConnectWorkflowDefinition({
      ...baseInput,
      bindings: { ...baseInput.bindings, set: [] },
    })).toThrow();
  });

  it('authors the repositoryUpdate wait gate and carries repositoryUpdate in strict JSON when sharing a repository database', () => {
    const authored = buildDeploymentConnectWorkflowDefinition({
      ...baseInput,
      repositoryUpdate: {
        ref: 'main',
        composePath: 'deploy/db/compose.yaml',
        service: 'postgres',
        containerPort: 5432,
        hostAddress: '100.81.1.12',
        hostPort: 15432,
      },
    });
    expect(() => normalizeStrictJsonValue(authored.inputs)).not.toThrow();
    expect(validateWorkflowDefinition(authored.definition)).toMatchObject({ valid: true, issues: [] });
    expect(authored.definition.blocks[0]).toMatchObject({ kind: 'wait', id: 'repositoryUpdate' });
    expect(authored.inputs.connect).toMatchObject({
      repositoryUpdate: {
        ref: 'main',
        composePath: 'deploy/db/compose.yaml',
        service: 'postgres',
        containerPort: 5432,
        hostAddress: '100.81.1.12',
        hostPort: 15432,
      },
    });
  });
});

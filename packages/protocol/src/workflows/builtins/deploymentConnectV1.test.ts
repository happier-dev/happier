import { describe, expect, it } from 'vitest';
import { createDeploymentConnectWorkflowV1 } from './deploymentConnectV1.js';
import { validateWorkflowDefinition } from '../workflowValidationV1.js';
import type { WorkflowBlock } from '../workflowV1.js';

function leaves(blocks: readonly WorkflowBlock[]): WorkflowBlock[] {
  return blocks.flatMap(block => [block, ...(block.kind === 'if' ? [...leaves(block.then), ...leaves(block.otherwise)]
    : block.kind === 'loop' ? leaves(block.body) : block.kind === 'parallel' ? block.branches.flatMap(branch => leaves(branch.blocks)) : [])]);
}

describe('Cross-Machine Connect workflow authoring (P45 R26)', () => {
  it('authors a valid workflow composing dataUpdate -> conditional machineSetup -> bindings -> dataDeploy -> consumerDeploy', () => {
    const definition = createDeploymentConnectWorkflowV1({
      hasDataUpdate: true,
      hasMachineSetup: true,
      hasDataDeploy: true,
      hasConsumerDeploy: true,
    });
    expect(validateWorkflowDefinition(definition)).toMatchObject({ valid: true, issues: [] });
    const actions = leaves(definition.blocks).filter(block => block.kind === 'action');
    expect(actions.map(block => [block.id, block.actionId])).toEqual([
      ['dataUpdate', 'deployments.environments.update'],
      ['machineSetup', 'machines.setup.apply'],
      ['bindings', 'deployments.bindings.set'],
      ['dataDeploy', 'deployments.deploy'],
      ['consumerDeploy', 'deployments.deploy'],
    ]);
  });

  it('omits machines.setup.apply when Machine-level private network requirements did not change', () => {
    const definition = createDeploymentConnectWorkflowV1({
      hasDataUpdate: true,
      hasMachineSetup: false,
      hasDataDeploy: true,
      hasConsumerDeploy: true,
    });
    expect(validateWorkflowDefinition(definition)).toMatchObject({ valid: true, issues: [] });
    const actionIds = leaves(definition.blocks).filter(block => block.kind === 'action').map(block => block.actionId);
    expect(actionIds).toEqual([
      'deployments.environments.update',
      'deployments.bindings.set',
      'deployments.deploy',
      'deployments.deploy',
    ]);
  });

  it('stops at an explicit resumable wait block when dataDeploy fails without starting consumerDeploy', () => {
    const definition = createDeploymentConnectWorkflowV1({
      hasDataUpdate: true,
      hasMachineSetup: false,
      hasDataDeploy: true,
      hasConsumerDeploy: true,
    });
    const blocks = leaves(definition.blocks);
    const dataDeployGuard = blocks.find(block => block.kind === 'if' && block.id === 'dataDeploySucceeded');
    expect(dataDeployGuard?.kind).toBe('if');
    if (dataDeployGuard?.kind !== 'if') throw new Error('missing_data_deploy_guard');
    expect(leaves(dataDeployGuard.otherwise).filter(block => block.kind === 'action')).toEqual([]);
    expect(dataDeployGuard.otherwise).toMatchObject([{ kind: 'wait', id: 'dataDeployRecovery' }]);
    expect(definition.onRunFailure).toMatchObject([{ kind: 'wait', id: 'connectRecovery' }]);
    expect(blocks.some(block => block.runWhen !== undefined)).toBe(false);
  });

  it('requires dataDeploy to settle succeeded (not running_unverified) before advancing to consumerDeploy (N3)', () => {
    const definition = createDeploymentConnectWorkflowV1({
      hasDataUpdate: true,
      hasMachineSetup: false,
      hasDataDeploy: true,
      hasConsumerDeploy: true,
    });
    const blocks = leaves(definition.blocks);
    const dataDeployGuard = blocks.find(block => block.kind === 'if' && block.id === 'dataDeploySucceeded');
    expect(dataDeployGuard?.kind).toBe('if');
    if (dataDeployGuard?.kind !== 'if') throw new Error('missing_data_deploy_guard');
    expect(dataDeployGuard.when).toMatchObject({
      kind: 'compare',
      operator: 'eq',
      right: { kind: 'literal', value: 'succeeded' },
    });
  });

  it('prepends a reviewed repositoryUpdate wait gate before dataUpdate when connecting an unshared repository database', () => {
    const definition = createDeploymentConnectWorkflowV1({
      hasRepositoryUpdate: true,
      hasDataUpdate: true,
      hasMachineSetup: true,
      hasDataDeploy: true,
      hasConsumerDeploy: true,
    });
    expect(validateWorkflowDefinition(definition)).toMatchObject({ valid: true, issues: [] });
    expect(definition.blocks[0]).toMatchObject({ kind: 'wait', id: 'repositoryUpdate' });
    const actions = leaves(definition.blocks).filter(block => block.kind === 'action');
    expect(actions.map(block => [block.id, block.actionId])).toEqual([
      ['dataUpdate', 'deployments.environments.update'],
      ['machineSetup', 'machines.setup.apply'],
      ['bindings', 'deployments.bindings.set'],
      ['dataDeploy', 'deployments.deploy'],
      ['consumerDeploy', 'deployments.deploy'],
    ]);
  });
});

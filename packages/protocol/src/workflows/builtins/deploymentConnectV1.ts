import type { WorkflowActionFieldBindingV1, WorkflowBlock, WorkflowDefinitionV1 } from '../workflowV1.js';
import type { WorkflowCondition, WorkflowValueReference } from '../workflowReferenceV1.js';
import { document, input, literal, result } from './definitionParts.js';
import type {
  DeploymentBindingsSetInputV1,
  DeploymentEnvironmentUpdateInputV1,
} from '../../deployments/deploymentActionsV1.js';
import type {
  DeploymentDeployActionInputV1,
} from '../../deployments/deploymentDeployIntentV1.js';
import {
  DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
  DEPLOYMENT_DEPLOY_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
} from '../../deployments/deploymentActionIdsV1.js';
import type {
  MachineSetupApplyInputV1,
} from '../../machines/managed/actionsV1.js';

export const MACHINE_SETUP_APPLY_ACTION_ID_V1 = 'machines.setup.apply' as const;

export type DeploymentConnectRepositoryUpdateV1 = Readonly<{
  /** Branch or git ref tracked by the repository-defined data Environment. */
  ref: string;
  /** Compose file path within the repository (e.g. "compose.yaml"). */
  composePath: string;
  /** Database service name in Compose. */
  service: string;
  /** Target container port exposed by the database service. */
  containerPort: number;
  /** Host bind address ("127.0.0.1" for Happier network, or joined private-network address). */
  hostAddress: string;
  /** Explicit host port when binding a joined private network. */
  hostPort?: number;
}>;

export type DeploymentConnectWorkflowInputV1 = Readonly<{
  serverId: string;
  requestId: string;
  /**
   * Reviewed repository Compose private-port proposal/merge gate; included ONLY when
   * sharing an unshared repository-defined database whose Compose file lives in Git.
   */
  repositoryUpdate?: DeploymentConnectRepositoryUpdateV1;
  /** Data-side Compose private-port + serviceExports update (stored) or serviceExports update (repository); omitted when already shared. */
  dataUpdate?: DeploymentEnvironmentUpdateInputV1;
  /** Included ONLY when Machine-level private network / base firewall requirements changed. */
  machineSetupApply?: MachineSetupApplyInputV1;
  /** Consumer reference row(s) (DATABASE_URL + optional DIRECT_URL) and separate credential-secret rows. */
  bindings: DeploymentBindingsSetInputV1;
  /** Settles data-side export + per-export private workload firewall before consumer deploy. */
  dataDeploy?: DeploymentDeployActionInputV1;
  /** Settles consumer against the live data export after dataDeploy succeeds. */
  consumerDeploy?: DeploymentDeployActionInputV1;
}>;

export type DeploymentConnectWorkflowShapeV1 = Readonly<{
  hasRepositoryUpdate?: boolean;
  hasDataUpdate: boolean;
  hasMachineSetup: boolean;
  hasDataDeploy: boolean;
  hasConsumerDeploy: boolean;
}>;

type Bindings = Record<string, WorkflowActionFieldBindingV1>;
type References = (id: string, path?: (string | number)[]) => WorkflowValueReference;
type Phase = Readonly<{
  id: string;
  name: string;
  actionId: string;
  fields(ref: References): Bindings;
  success(ref: References): WorkflowCondition;
  recoveryTitle: string;
  recoveryText: string;
}>;

const equal = (left: WorkflowValueReference, value: string | boolean): WorkflowCondition =>
  ({ kind: 'compare', operator: 'eq', left, right: literal(value) });
const operand = (name: string, ...path: (string | number)[]) => input('connect', [name, ...path]);

function isReviewedInput(
  value: DeploymentConnectWorkflowShapeV1 | DeploymentConnectWorkflowInputV1 | undefined,
): value is DeploymentConnectWorkflowInputV1 {
  return value !== undefined && 'bindings' in value;
}

/**
 * Cross-Machine Connect composition (P45 R26):
 * data definition/export update -> optional Machine-level setup -> consumer bindings
 * -> settled data deploy -> settled consumer deploy.
 * No Connect Action or persistent record; all effects, approvals and continuation stay Workflow-owned.
 */
export function createDeploymentConnectWorkflowV1(
  shapeOrReviewed?: DeploymentConnectWorkflowShapeV1 | DeploymentConnectWorkflowInputV1,
): WorkflowDefinitionV1 {
  const reviewed = isReviewedInput(shapeOrReviewed) ? shapeOrReviewed : undefined;
  const shape: DeploymentConnectWorkflowShapeV1 = isReviewedInput(shapeOrReviewed)
    ? {
        hasRepositoryUpdate: shapeOrReviewed.repositoryUpdate !== undefined,
        hasDataUpdate: shapeOrReviewed.dataUpdate !== undefined,
        hasMachineSetup: shapeOrReviewed.machineSetupApply !== undefined,
        hasDataDeploy: shapeOrReviewed.dataDeploy !== undefined,
        hasConsumerDeploy: shapeOrReviewed.consumerDeploy !== undefined,
      }
    : shapeOrReviewed ?? {
        hasRepositoryUpdate: false,
        hasDataUpdate: true,
        hasMachineSetup: false,
        hasDataDeploy: true,
        hasConsumerDeploy: true,
      };

  const keys = (
    fallback: readonly string[],
    value?: object,
  ) => (value ? Object.keys(value) : fallback);
  const fields = (name: string, names: readonly string[]): Bindings =>
    Object.fromEntries(names.map(key => [key, operand(name, key)]));

  const phases: Phase[] = [
    ...(shape.hasDataUpdate
      ? [{
          id: 'dataUpdate',
          name: 'Share the database on the private network',
          actionId: DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
          fields: () => fields('dataUpdate', keys(
            ['serverId', 'environmentId', 'expectedRevision', 'contentArtifactId', 'contentHeaderVersion', 'contentBodyVersion', 'patch'],
            reviewed?.dataUpdate,
          )),
          success: (ref: References) => equal(ref('dataUpdate', ['ok']), true),
          recoveryTitle: 'Database share stopped',
          recoveryText: 'The database private export update did not complete. No consumer bindings or deploys were started. Inspect the refusal and retry with a fresh Connect review.',
        }]
      : []),
    ...(shape.hasMachineSetup
      ? [{
          id: 'machineSetup',
          name: 'Apply required Machine private network setup',
          actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
          fields: () => fields('machineSetupApply', keys(
            ['homeId', 'machineId', 'targets'],
            reviewed?.machineSetupApply,
          )),
          success: (ref: References) => ({ kind: 'exists' as const, value: ref('machineSetup') }),
          recoveryTitle: 'Machine setup stopped',
          recoveryText: 'Machine-level private network setup did not complete. Consumer bindings and deploys have not started. Inspect the setup operation before retrying.',
        }]
      : []),
    {
      id: 'bindings',
      name: 'Bind the database address and credential references on the app',
      actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      fields: () => fields('bindings', keys(
        ['serverId', 'environmentId', 'expectedRevision', 'set', 'remove'],
        reviewed?.bindings,
      )),
      success: (ref: References) => equal(ref('bindings', ['ok']), true),
      recoveryTitle: 'App bindings stopped',
      recoveryText: 'The app bindings update did not complete. Neither Environment was deployed by this step. Inspect the refusal and retry with the current revision.',
    },
    ...(shape.hasDataDeploy
      ? [{
          id: 'dataDeploy',
          name: 'Deploy the database and settle its private export',
          actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
          fields: () => fields('dataDeploy', keys(
            ['serverId', 'environmentId', 'targetLinkId', 'requestKey'],
            reviewed?.dataDeploy,
          )),
          success: (ref: References) => equal(ref('dataDeploy', ['state']), 'succeeded'),
          recoveryTitle: 'Database deploy did not settle',
          recoveryText: 'The database deployment did not reach a healthy settled receipt, so the app was not deployed. Inspect the database deployment receipt and resume once it settles.',
        }]
      : []),
    ...(shape.hasConsumerDeploy
      ? [{
          id: 'consumerDeploy',
          name: 'Deploy the app with the new database connection',
          actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
          fields: () => fields('consumerDeploy', keys(
            ['serverId', 'environmentId', 'targetLinkId', 'requestKey'],
            reviewed?.consumerDeploy,
          )),
          success: (ref: References) => ({
            kind: 'any' as const,
            conditions: [
              equal(ref('consumerDeploy', ['state']), 'succeeded'),
              equal(ref('consumerDeploy', ['state']), 'running_unverified'),
            ],
          }),
          recoveryTitle: 'App deploy did not settle',
          recoveryText: 'The database export and app bindings are saved, but the app deployment did not settle. Inspect the app deployment receipt and redeploy the app.',
        }]
      : []),
  ];

  const sequence = (
    remaining: readonly Phase[],
    depth: number,
    producers: Readonly<Record<string, number>>,
  ): WorkflowBlock[] => {
    const phase = remaining[0];
    if (!phase) return [];
    const current = { ...producers, [phase.id]: depth };
    const ref: References = (id, path = []) =>
      result(id, path, depth === current[id] ? { kind: 'current' } : { kind: 'outer', levels: depth - current[id]! });
    const next = sequence(remaining.slice(1), depth + 1, current);
    const failed: WorkflowBlock[] = [{
      kind: 'wait',
      id: `${phase.id}Recovery`,
      name: phase.recoveryTitle,
      document: document(phase.recoveryText),
    }];
    const successful = phase.success(ref);
    return [
      { kind: 'action', id: phase.id, name: phase.name, actionId: phase.actionId, input: phase.fields(ref) },
      {
        kind: 'if',
        id: `${phase.id}Succeeded`,
        name: `Check the result: ${phase.name}`,
        when: next.length ? successful : { kind: 'not', condition: successful },
        then: next.length ? next : failed,
        otherwise: next.length ? failed : [],
      },
    ];
  };

  const repositoryGate: WorkflowBlock[] = shape.hasRepositoryUpdate
    ? [{
        kind: 'wait',
        id: 'repositoryUpdate',
        name: 'Merge the reviewed Compose private-port update',
        document: document(
          reviewed?.repositoryUpdate
            ? `Merge the reviewed private-port update for service "${reviewed.repositoryUpdate.service}" (${reviewed.repositoryUpdate.hostAddress}${reviewed.repositoryUpdate.hostPort !== undefined ? `:${reviewed.repositoryUpdate.hostPort}` : ''} -> ${reviewed.repositoryUpdate.containerPort}/tcp) in ${reviewed.repositoryUpdate.composePath} on ${reviewed.repositoryUpdate.ref}, then resume to save the export and deploy.`
            : 'Merge the reviewed Compose private-port update in the repository, then resume to save the export and deploy.',
        ),
      }]
    : [];

  const firstId = phases[0]?.id ?? 'bindings';
  return {
    version: 1,
    defaults: {},
    inputs: [{
      name: 'connect',
      valueType: 'json',
      required: true,
      description: 'Reviewed repository Compose merge gate, data private-export update, optional Machine setup, consumer reference and credential bindings, and ordered data/app deploys.',
    }],
    blocks: [...repositoryGate, ...sequence(phases, 0, {})],
    onRunFailure: [{
      kind: 'wait',
      id: 'connectRecovery',
      name: 'Needs decision',
      document: document('Inspect the retained child operations for both Environments. Any completed private export or binding remains saved; resume from the exact failed step.'),
    }],
    finalOutput: result(`${firstId}Succeeded`),
  };
}

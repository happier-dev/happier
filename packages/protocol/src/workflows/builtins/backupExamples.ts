import { DeploymentBackupRunInputV1Schema } from '../../deployments/deploymentBackupActionsV1.js';
import { DeploymentBackupRestorePrepareInputV1Schema } from '../../deployments/deploymentBackupRestoreV1.js';
import { ProjectReadinessReadInputV1Schema } from '../../projects/readinessV1.js';
import { PROJECT_READINESS_ACTION_IDS_V1 } from '../../actions/projectReadinessActionIdsV1.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { input, literal, result } from './definitionParts.js';

export const projectReadinessScopeInput = { name: 'readinessScope', valueType: 'json', required: true } as const;
export const backupAutomationIdsInput = { name: 'backupAutomationIds', valueType: 'json', required: true } as const;

export function readProjectReadinessBlock(observeHealthChecks = false) {
  return { kind: 'action', id: 'readiness', name: 'Read Project readiness',
    actionId: PROJECT_READINESS_ACTION_IDS_V1[0], input: {
      ...Object.fromEntries(Object.keys(ProjectReadinessReadInputV1Schema.shape).filter(name => name !== 'observeHealthChecks')
        .map(name => [name, input(projectReadinessScopeInput.name, [name])])),
      ...(observeHealthChecks ? { observeHealthChecks: literal(true) } : {}),
    } } as const;
}

export function readSelectedBackupSchedulesBlock(): Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'loop' }> {
  return { kind: 'loop', id: 'automationSchedules', name: 'Read each selected backup Automation', repetition: {
    kind: 'items', items: input(backupAutomationIdsInput.name), execution: 'sequential', failurePolicy: 'fail_stop',
  }, body: [{ kind: 'action', id: 'schedule', name: 'Read the saved schedule and its next due time',
    actionId: 'workflow.trigger.list', input: { automationId: { kind: 'item', field: 'value' } } }] };
}

// The public backup schema owns the configured target fields. Each saved
// Workflow supplies that exact target; no starter chooses a controller or host.
const backupTargetReferences = () => Object.fromEntries(Object.keys(DeploymentBackupRunInputV1Schema.shape)
  .map(name => [name, { kind: 'input' as const, name: 'backupTarget', path: [name] }]));
const targetInput = { name: 'backupTarget', valueType: 'json' as const, required: true };

/** The one current-Environment producer, with the backup settings saved at that moment, shared by standing consent and schedule discovery. */
export function readDeploymentBackupOccurrenceV1(definition: WorkflowDefinitionV1,
  leaf: Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'action' }>) {
  if (leaf.actionId !== DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 && leaf.actionId !== DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1) return null;
  const first = leaf.input.serverId;
  if (first?.kind !== 'result' || first.producer.scope.kind !== 'current') return null;
  const producer = definition.blocks.find(block => block.id === first.producer.blockId);
  if (producer?.kind !== 'action' || producer.actionId !== DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1
    || producer.input.includeBackupTarget === undefined) return null;
  const references = Object.fromEntries([...Object.keys(DeploymentBackupRunInputV1Schema.shape)
    .map(field => [field, result(producer.id, ['backupTarget', field])]),
  ...(leaf.actionId === DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1 ? [['retention', result(producer.id, ['backupPolicy', 'retention'])]] : [])]);
  return Object.entries(references).every(([field, reference]) => sameStrictJsonValue(leaf.input[field], reference))
    ? { producer, references } : null;
}

/** Reuses a person-selected isolated Environment; its retained grants never become Workflow inputs. */
export function createRestoreDrillWorkflowV1(): WorkflowDefinitionV1 {
  const services = { serverId: input('drillTarget', ['serverId']), machineId: input('drillTarget', ['machineId']),
    environmentId: input('drillTarget', ['environmentId']) };
  const control = (operation: 'start' | 'stop') => ({ serverId: services.serverId, machineId: services.machineId,
    serviceId: { kind: 'item' as const, field: 'value' as const, path: ['serviceId'] },
    expectedGeneration: { kind: 'item' as const, field: 'value' as const, path: ['generation'] }, operation: literal(operation) });
  const restore = Object.fromEntries(Object.keys(DeploymentBackupRestorePrepareInputV1Schema.shape)
    .filter(name => name !== 'mode' && name !== 'dataCheck').map(name => [name,
      name === 'source' ? input('restoreSource') : name === 'destination' ? input('restoreDestination')
        : input(name === 'deploymentId' ? 'backupTarget' : 'drillTarget', [name])]));
  const query = { operation: literal('statement.run'), mode: literal('read'),
    target: input('dataCheck', ['target']), statement: input('dataCheck', ['statement']) };
  return {
    version: 1, defaults: {}, inputs: [targetInput,
      { name: 'restoreSource', valueType: 'json', required: true,
        description: 'The selected repository snapshot, backup operation and original source Environment.' },
      { name: 'drillTarget', valueType: 'json', required: true,
        description: 'The existing isolated destination and its current serving deployment. Keep this Environment and its sealed grants between runs.' },
      { name: 'restoreDestination', valueType: 'json', required: true,
        description: 'The PostgreSQL database inside the isolated drill Environment.' },
      { name: 'verificationLevel', valueType: 'string', required: true },
      { name: 'dataCheck', valueType: 'json', required: true,
        description: 'The selected drill database target and a read-only statement with ordered typed parameters that prove the restored data is usable.' },
    ],
    blocks: [
      { kind: 'parallel', id: 'drill', name: 'Restore and check the retained drill Environment', failurePolicy: 'fail_stop', branches: [
        { id: 'restoreAndCheck', name: 'Check this recovery point', blocks: [
          { kind: 'action', id: 'drillServices', name: 'Read the isolated Environment services', actionId: 'machines.services.list', input: services },
          { kind: 'loop', id: 'startDrill', name: 'Start the retained drill services', repetition: {
            kind: 'items', items: result('drillServices', ['services']), execution: 'sequential', failurePolicy: 'fail_stop',
          }, body: [{ kind: 'action', id: 'startService', name: 'Start this drill service', actionId: 'machines.services.control', input: control('start') }] },
          { kind: 'action', id: 'verify', name: 'Verify the exact source snapshot', actionId: 'deployments.backups.verify', input: {
            ...backupTargetReferences(), backupOperationId: input('restoreSource', ['backupOperationId']),
            snapshotId: input('restoreSource', ['snapshotId']), level: input('verificationLevel'),
          } },
          { kind: 'action', id: 'prepareRestore', name: 'Prepare restore into the isolated Environment', actionId: 'deployments.backups.restore',
            input: { ...restore, dataCheck: { kind: 'object', fields: query }, mode: literal('prepare') } },
          { kind: 'action', id: 'confirmRestore', name: 'Restore this recovery point', actionId: 'deployments.backups.restore',
            input: { ...restore, dataCheck: { kind: 'object', fields: query }, mode: literal('confirm'), prepareOperationId: result('prepareRestore', ['operationId']) } },
        ] },
      ] },
    ],
    // Resolve current service generations after restore. A volume activation may
    // replace them; cleanup must consume the same inventory owner as Start.
    alwaysAtEnd: [
      { kind: 'action', id: 'cleanupServices', name: 'Read the retained drill services after the check',
        actionId: 'machines.services.list', input: services },
      { kind: 'loop', id: 'stopDrill', name: 'Stop the isolated Environment and retain its data', repetition: {
        kind: 'items', items: result('cleanupServices', ['services']), execution: 'sequential', failurePolicy: 'collect_outcomes',
      }, body: [{ kind: 'action', id: 'stopService', name: 'Stop this drill service', actionId: 'machines.services.control', input: control('stop') }] },
    ], finalOutput: result('drill'),
  };
}

export function createDailyHealthDigestWorkflowV1(): WorkflowDefinitionV1 {
  return {
  version: 1, defaults: {}, inputs: [projectReadinessScopeInput, backupAutomationIdsInput],
  blocks: [{ kind: 'parallel', id: 'digest', name: 'Read current health and backup facts', failurePolicy: 'collect_outcomes', branches: [
    { id: 'readinessBranch', name: 'Project readiness', blocks: [readProjectReadinessBlock()] },
    { id: 'schedules', name: 'Enabled schedules and next due', blocks: [readSelectedBackupSchedulesBlock()] },
    { id: 'runs', name: 'Last started backup runs', blocks: [{ kind: 'action', id: 'startedRuns',
      name: 'Read actual backup run summaries', actionId: 'workflow.run.summaries',
      input: { automationIds: input('backupAutomationIds') } }] },
  ] }],
  finalOutput: result('digest'),
  };
}

export function createBackupVerifyWorkflowV1(): WorkflowDefinitionV1 {
  const target = backupTargetReferences();
  return {
  version: 1, defaults: {}, inputs: [targetInput,
    { name: 'backupOperationId', valueType: 'string', required: true },
    { name: 'snapshotId', valueType: 'string', required: true },
    { name: 'verificationLevel', valueType: 'string', required: true },
  ],
  blocks: [{ kind: 'action', id: 'verify', name: 'Verify the exact backup snapshot', actionId: 'deployments.backups.verify',
    input: { ...target, backupOperationId: input('backupOperationId'), snapshotId: input('snapshotId'),
      level: input('verificationLevel') } }],
  finalOutput: result('verify'),
  };
}

export function createNightlyBackupsWorkflowV1(): WorkflowDefinitionV1 {
  const target = (outer = false) => Object.fromEntries(Object.keys(DeploymentBackupRunInputV1Schema.shape)
    .map(field => [field, result('current', ['backupTarget', field], outer ? { kind: 'outer', levels: 1 } : { kind: 'current' })]));
  return {
  version: 1, defaults: {}, inputs: [
    { name: 'backupEnvironment', valueType: 'json', required: true },
    { name: 'verificationLevel', valueType: 'string', required: true },
  ],
  blocks: [
    { kind: 'action', id: 'current', name: 'Read the current backup target', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, input: {
      serverId: input('backupEnvironment', ['serverId']), environmentId: input('backupEnvironment', ['environmentId']),
      includeBackupTarget: literal('required'),
    } },
    { kind: 'action', id: 'backup', name: 'Back up the configured data', actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, input: target() },
    { kind: 'loop', id: 'snapshots', name: 'Verify every returned snapshot',
      repetition: { kind: 'items', items: result('backup', ['manifests']), execution: 'sequential', failurePolicy: 'fail_stop' },
      body: [{ kind: 'action', id: 'verify', name: 'Verify this backup snapshot', actionId: 'deployments.backups.verify',
        input: { ...target(true), backupOperationId: result('backup', ['operationId'], { kind: 'outer', levels: 1 }),
          snapshotId: { kind: 'item', field: 'value', path: ['snapshot', 'snapshotId'] }, level: input('verificationLevel') } }],
    },
    // The prune owner checks existing verified receipts and the configured
    // retention policy. Failure of any verification stops before this Action.
    { kind: 'action', id: 'prune', name: 'Apply the chosen retention policy', actionId: 'deployments.backups.prune',
      input: { ...target(), retention: result('current', ['backupPolicy', 'retention']) } },
  ],
  finalOutput: result('prune'),
  };
}

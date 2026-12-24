import * as ids from '../../deployments/deploymentActionIdsV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { containsStartThatChangesAccount } from './accountChangingInput.js';

/** A preview of the change, or a test of the backup destination, saves nothing. */
export function savesDeploymentChange(input: unknown): boolean {
  const { mode, intent } = readRecord(input);
  return mode !== 'preview' && mode !== 'review' && intent !== 'test';
}

/**
 * An Environment, its values, targets, Domains and backups belong to the Account or Team that owns the Project, not to
 * the Session. Running what it already says (deploy, promote, roll back, restart, back up) changes nothing saved.
 */
const environmentChanges: Readonly<Record<string, true | ((input: unknown) => boolean)>> = {
  [ids.DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1]: savesDeploymentChange,
  [ids.DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1]: savesDeploymentChange,
  [ids.DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1]: savesDeploymentChange,
  [ids.DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1]: savesDeploymentChange,
  [ids.DEPLOYMENT_TEARDOWN_ACTION_ID_V1]: savesDeploymentChange,
  [ids.DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1]: savesDeploymentChange,
  [ids.DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_ENVIRONMENTS_CONTROLLER_SET_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_TARGET_LINK_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_DOMAIN_DNS_CREATE_ACTION_ID_V1]: true,
  [ids.DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1]: true,
  // Its draft can start a Session.
  [ids.DEPLOYMENT_PREPARE_ACTION_ID_V1]: containsStartThatChangesAccount,
};

export function deploymentActionChangesAccount(actionId: string): boolean | ((input: unknown) => boolean) {
  return environmentChanges[actionId] ?? false;
}

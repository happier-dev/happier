import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
  DEPLOYMENT_PREPARE_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { changesDeploymentEnvironmentPeopleV1 } from '../../deployments/deploymentActionsV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { containsStartThatChangesAccount, hasEntries, namesTeamOwner } from './accountChangingInput.js';

/** Creating an Environment, or the Project around it, for other people or with the Account's values and secrets. */
export function deploymentCreationChangesAccount(raw: unknown): boolean {
  const input = readRecord(raw);
  return hasEntries(input.bindings) || input.generatedSecretAudience !== undefined
    || [input, readRecord(input.environment), readRecord(input.destination)]
      .some(created => hasEntries(created.deployerPrincipals) || namesTeamOwner(created.newProject));
}

/** An update's values and secrets, also those a later preview copies, and the people who may deploy or edit data. */
function environmentUpdateChangesAccount(raw: unknown): boolean {
  const patch = readRecord(readRecord(raw).patch);
  return patch.bindings !== undefined || hasEntries(readRecord(patch.previewTemplate).bindingBlueprints)
    || changesDeploymentEnvironmentPeopleV1(patch);
}

const readers: Readonly<Record<string, (input: unknown) => boolean>> = {
  [DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1]: deploymentCreationChangesAccount,
  [DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1]: deploymentCreationChangesAccount,
  [DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1]: environmentUpdateChangesAccount,
  [DEPLOYMENT_PREPARE_ACTION_ID_V1]: containsStartThatChangesAccount,
  // Backups to a destination that signs in with the Account's Saved Secrets.
  [DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1]: input => hasEntries(readRecord(input).backupBindings) || readRecord(input).replacement !== undefined,
};

/** The Deployment Actions whose input decides `changesAccount`; the others are fixed beside their specs. */
export function deploymentActionChangesAccount(actionId: string): ((input: unknown) => boolean) | false {
  return readers[actionId] ?? false;
}

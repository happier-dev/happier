import { TEAM_DIRECTORY_ACTION_IDS_V1 } from './directory/actionIds.js';
import { TEAM_IDENTITY_ACTION_IDS_V1 } from './identity/actionIds.js';
import { TEAM_EXTERNAL_GROUP_BINDING_ACTION_IDS_V1 } from './externalGroupBindings/actionIds.js';
export { TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1 } from './credentials/actionIdsV1.js';
import { TEAM_CREDENTIAL_HOME_ACTION_IDS_V1, TEAM_CREDENTIAL_HOST_ACTION_IDS_V1 } from './credentials/actionIdsV1.js';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '../actions/operations/actionIdsV1.js';

export const TEAM_SETUP_RUN_ACTION_ID_V1 = 'teams.setup.run';
export const TEAM_SEATS_GET_ACTION_ID_V1 = 'teams.seats.get';
export const TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1 = 'teams.seatRequests.decide';
export const TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1 = 'teams.billing.checkout.open';
export const TEAM_MEMBER_ADD_ACTION_ID_V1 = 'teams.members.add';
export const TEAM_MEMBER_REMOVE_ACTION_ID_V1 = 'teams.members.remove';
export const TEAM_USAGE_GET_ACTION_ID_V1 = 'teams.usage.get';
export const TEAM_USAGE_SHARING_GET_ACTION_ID_V1 = 'teams.usage.sharing.get';
export const TEAM_USAGE_SHARING_SET_ACTION_ID_V1 = 'teams.usage.sharing.set';
export const TEAM_SHARED_USAGE_GET_ACTION_ID_V1 = 'teams.usage.shared.get';
export const TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1 = 'teams.billing.portal.open';
export const TEAM_BILLING_CANCEL_ACTION_ID_V1 = 'teams.billing.cancel';
export const TEAM_SETUP_RUN_CHILD_ACTION_IDS_V1 = {
  machine: MACHINE_SETUP_APPLY_ACTION_ID_V1,
  repository: 'projects.open',
  operation: ACTION_OPERATION_GET_ACTION_ID_V1,
} as const;

export const TEAM_CREATE_ACTION_ID_V1 = 'teams.create';
export const TEAM_UPDATE_ACTION_ID_V1 = 'teams.update';
export const TEAM_POLICY_SET_ACTION_ID_V1 = 'teams.policy.set';
export const TEAM_GROUP_CREATE_ACTION_ID_V1 = 'teams.groups.create';
export const TEAM_GROUP_UPDATE_ACTION_ID_V1 = 'teams.groups.update';
export const TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 = 'teams.sharedResources.summary';
export const TEAM_INVITATION_PREVIEW_ACTION_ID_V1 = 'teams.invitations.preview';
export function isTeamGroupUpdateActionIdV1(actionId: string): actionId is typeof TEAM_GROUP_UPDATE_ACTION_ID_V1 {
  return actionId === TEAM_GROUP_UPDATE_ACTION_ID_V1;
}

/** Action identity leaf: schema modules and the registry share these constants. */
export const TEAM_MEMBERSHIP_HISTORY_ACTION_IDS_V1 = [
  'teams.members.history.preparation.get', 'teams.members.history.prepare',
] as const;
/**
 * The Team intents carried to the Home's native HTTP owners.
 *
 * Like the Home-governance family, this module owns only the vocabulary: each
 * intent's path and strict contract are declared once on its Action row and
 * every lookup derives from there.
 *
 * An id exists exactly when its owner has published the strict input and result
 * the row consumes. Invitation listing, revocation, and reissue are included
 * because their page and outcome shapes now come from the invitation owner;
 * placeholders would still be a second definition of those contracts.
 */
export const TEAM_COMPUTE_ACTION_IDS_V1 = {
  get: 'teams.compute.get',
  set: 'teams.compute.providers.set',
  connect: 'teams.compute.providers.connect',
  replaceKey: 'teams.compute.providers.key.replace',
  remove: 'teams.compute.providers.remove',
  listMachines: 'teams.compute.machines.list',
  stopMachine: 'teams.compute.machines.stop',
  deleteMachine: 'teams.compute.machines.delete',
} as const;
export const TEAM_LIST_ACTION_ID_V1 = 'teams.list';
export const TEAM_HOME_ACTION_IDS_V1 = [
  ...Object.values(TEAM_COMPUTE_ACTION_IDS_V1),
  TEAM_LIST_ACTION_ID_V1,
  'teams.get',
  TEAM_SEATS_GET_ACTION_ID_V1,
  TEAM_BILLING_CANCEL_ACTION_ID_V1,
  TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1,
  TEAM_USAGE_GET_ACTION_ID_V1,
  TEAM_USAGE_SHARING_GET_ACTION_ID_V1,
  TEAM_USAGE_SHARING_SET_ACTION_ID_V1,
  TEAM_SHARED_USAGE_GET_ACTION_ID_V1,
  TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1,
  TEAM_CREATE_ACTION_ID_V1,
  TEAM_UPDATE_ACTION_ID_V1,
  'teams.logo.set',
  'teams.logo.remove',
  TEAM_POLICY_SET_ACTION_ID_V1,
  'teams.archive',
  'teams.restore',
  'teams.members.list',
  'teams.members.get',
  TEAM_MEMBER_ADD_ACTION_ID_V1,
  'teams.members.role.set',
  'teams.members.suspend',
  'teams.members.reactivate',
  TEAM_MEMBER_REMOVE_ACTION_ID_V1,
  'teams.members.leave',
  'teams.members.management.set',
  'teams.members.groups.list',
  'teams.groups.list',
  'teams.groups.get',
  TEAM_GROUP_CREATE_ACTION_ID_V1,
  TEAM_GROUP_UPDATE_ACTION_ID_V1,
  'teams.groups.archive',
  'teams.groups.restore',
  'teams.groups.members.list',
  'teams.groups.members.add',
  'teams.groups.members.remove',
  'teams.invitations.list',
  'teams.invitations.create',
  'teams.invitations.revoke',
  'teams.invitations.reissue',
  TEAM_INVITATION_PREVIEW_ACTION_ID_V1,
  'teams.invitations.accept.prepareApproval',
  'teams.invitations.accept',
  ...TEAM_IDENTITY_ACTION_IDS_V1,
  ...TEAM_EXTERNAL_GROUP_BINDING_ACTION_IDS_V1,
  ...TEAM_DIRECTORY_ACTION_IDS_V1,
  ...TEAM_CREDENTIAL_HOME_ACTION_IDS_V1,
] as const;
export const TEAM_ACTION_IDS_V1 = [
  TEAM_SETUP_RUN_ACTION_ID_V1,
  TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
  TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1,
  ...TEAM_HOME_ACTION_IDS_V1,
  ...TEAM_MEMBERSHIP_HISTORY_ACTION_IDS_V1,
  ...TEAM_CREDENTIAL_HOST_ACTION_IDS_V1,
] as const;

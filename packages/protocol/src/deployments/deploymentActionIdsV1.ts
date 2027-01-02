import type { DeploymentPreparationAdmissionV1 } from './deploymentPreparationAdmissionV1.js';
import { isProjectReadinessActionIdV1, type ProjectReadinessActionIdV1 } from '../actions/projectReadinessActionIdsV1.js';

/** Snapshot composition and pure validation are Account reads, never Environment transports. */
export const DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1 = 'deployments.suggestions.catalog';
export const DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1 = 'deployments.suggestions.check';
export const DEPLOYMENT_SUGGESTION_ACTION_IDS_V1 = [DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1, DEPLOYMENT_SUGGESTIONS_CHECK_ACTION_ID_V1] as const;
export type DeploymentSuggestionActionIdV1 = typeof DEPLOYMENT_SUGGESTION_ACTION_IDS_V1[number];
export function isDeploymentSuggestionActionIdV1(value: string): value is DeploymentSuggestionActionIdV1 {
  return (DEPLOYMENT_SUGGESTION_ACTION_IDS_V1 as readonly string[]).includes(value);
}

/** Persisted approval history only; never part of the live Action catalog. */
export const RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 = 'deployments.publish' as const;

/** The reviewed observer setup consumes only its Link's admitted read scope. */
export const PLATFORM_FAILURE_SETUP_ROLE = 'platform-failure.setup';
/** The reviewed runtime target create child consumes only its Link's admitted Environment read scope. */
export const DEPLOYMENT_TARGET_CREATE_CHILD_ROLE_V1 = 'create';

export const DEPLOYMENT_BACKUP_TEST_ACTION_ID_V1 = 'deployments.backups.test';
export const DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 = 'deployments.backups.configure';
export const DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 = 'deployments.backups.history';
export const DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1 = 'deployments.backups.inventory';
export const DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 = 'deployments.backups.run';
export const DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1 = 'deployments.backups.verify';
export const DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1 = 'deployments.backups.prune';
export const DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 = 'deployments.backups.restore';
export const DEPLOYMENT_BACKUP_ACTION_IDS_V1 = [
  DEPLOYMENT_BACKUP_TEST_ACTION_ID_V1,
  DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1,
  DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1,
  DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1, DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1,
] as const;
export type DeploymentBackupActionIdV1 = typeof DEPLOYMENT_BACKUP_ACTION_IDS_V1[number];
export function isDeploymentBackupActionIdV1(value: string): value is DeploymentBackupActionIdV1 {
  return (DEPLOYMENT_BACKUP_ACTION_IDS_V1 as readonly string[]).includes(value);
}
/** Inventory follows Environment read authority; executing verification retains deploy admission. */
export function isDeploymentBackupInventoryActionIdV1(value: string): value is 'deployments.backups.inventory' {
  return value === DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1;
}
/** Repository inventory and recorded history follow the existing Environment read authority. */
export function isDeploymentBackupReadActionIdV1(value: string): value is 'deployments.backups.inventory' | 'deployments.backups.history' {
  return isDeploymentBackupInventoryActionIdV1(value) || value === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1;
}

/** Authored recovery evidence, rather than a refreshable backup read or probe. */
export function isDeploymentBackupEvidenceActionIdV1(value: string): boolean {
  return value === DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 || value === DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1
    || value === DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1 || value === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1;
}

export const DEPLOYMENT_CANCEL_ACTION_ID_V1 = 'deployments.cancel';
export const DEPLOYMENT_PUBLISH_PREPARE_ACTION_ID_V1 = 'deployments.publish.prepare';
export const DEPLOYMENT_PREPARE_ACTION_ID_V1 = 'deployments.prepare';
/** Prepare's reviewed Session creation or message handoff retains this role. */
export const DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1 = 'prepare-session';
export const DEPLOYMENT_DEPLOY_ACTION_ID_V1 = 'deployments.deploy' as const;
export const DEPLOYMENT_ROLLBACK_ACTION_ID_V1 = 'deployments.rollback';
export const deploymentHostedEffectActionIdV1 = {
  deploy: DEPLOYMENT_DEPLOY_ACTION_ID_V1,
  rollback: DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
} as const;
export type DeploymentHostedEffectActionIdV1 = typeof deploymentHostedEffectActionIdV1[keyof typeof deploymentHostedEffectActionIdV1];
export function isDeploymentHostedEffectActionIdV1(value: string): value is DeploymentHostedEffectActionIdV1 {
  return value === deploymentHostedEffectActionIdV1.deploy || value === deploymentHostedEffectActionIdV1.rollback;
}
export const DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 = 'rollout.recovery';
export function isDeploymentRolloutActionIdV1(value: string): value is
  typeof DEPLOYMENT_DEPLOY_ACTION_ID_V1 | typeof DEPLOYMENT_ROLLBACK_ACTION_ID_V1 | 'deployments.promote' {
  return value === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || value === DEPLOYMENT_ROLLBACK_ACTION_ID_V1 || isDeploymentPromoteActionIdV1(value);
}
export const DEPLOYMENT_TEARDOWN_ACTION_ID_V1 = 'deployments.teardown';
export const DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 = 'deployments.environments.create';
export const DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1 = 'deployments.environments.update';
export const DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1 = 'deployments.environments.moveToRepository';
export const DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 = 'deployments.environments.list';
export const DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 = 'deployments.environments.get' as const;
/** A host-selected saved service reference retains its exact Environment read operand. */
export const DEPLOYMENT_REFERENCE_READ_CHILD_ROLE_V1 = 'deployment.reference';

export const DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 = 'deployments.environments.telemetry.set';
export const DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 = 'deployments.environments.analytics.query';
export const DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1 = 'deployments.environments.analytics.export';
export const DEPLOYMENT_ENVIRONMENT_ANALYTICS_DELETE_ACTOR_ACTION_ID_V1 = 'deployments.environments.analytics.deleteActor';
export const DEPLOYMENT_ENVIRONMENT_ANALYTICS_ACTION_IDS_V1 = [
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_DELETE_ACTOR_ACTION_ID_V1,
] as const;
export const DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1 = 'telemetry.bindings';
export const DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 = 'deployments.bindings.set';
export const DEPLOYMENT_DATABASE_READ_ACCESS_BINDINGS_CHILD_ROLE_V1 = 'database.readAccess.bindings';
const DEPLOYMENT_COPY_DATA_LINK_CHILD_ROLE_PREFIX_V1 = 'copy-data-link:';
/** Duplicate's reviewed data Link child names the source data Link it copies. */
export const deploymentCopyDataLinkChildRoleV1 = (sourceTargetLinkId: string) => `${DEPLOYMENT_COPY_DATA_LINK_CHILD_ROLE_PREFIX_V1}${sourceTargetLinkId}`;
export const DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1 = 'deployments.receipts.observe';
export const DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 = 'deployments.templates.instantiate';
export const DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1 = 'deployments.environments.maintenance.set' as const;
export const DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1 = 'deployments.domains.add' as const;
export const DEPLOYMENT_DOMAIN_DNS_CREATE_ACTION_ID_V1 = 'deployments.domains.dns.create' as const;
export const DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1 = 'deployments.domains.dns.verify' as const;
export type DeploymentDomainDnsActionIdV1 = typeof DEPLOYMENT_DOMAIN_DNS_CREATE_ACTION_ID_V1 | typeof DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1;
export function isDeploymentDomainDnsActionIdV1(value: string): value is DeploymentDomainDnsActionIdV1 {
  return value === DEPLOYMENT_DOMAIN_DNS_CREATE_ACTION_ID_V1 || value === DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1;
}
export function isDeploymentDomainDnsVerifyActionIdV1(value: string): value is typeof DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1 {
  return value === DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1;
}

export const DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1 = 'deployments.domains.page';
export const DEPLOYMENT_DATA_PAGE_ACTION_ID_V1 = 'deployments.data.page';
export function isDeploymentAccountPageActionIdV1(value: string): value is
  typeof DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1 | typeof DEPLOYMENT_DATA_PAGE_ACTION_ID_V1 {
  return value === DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1 || value === DEPLOYMENT_DATA_PAGE_ACTION_ID_V1;
}
export const DEPLOYMENT_DATA_SIZE_ACTION_ID_V1 = 'deployments.data.size';
export function isDeploymentDataSizeActionIdV1(value: string): value is typeof DEPLOYMENT_DATA_SIZE_ACTION_ID_V1 {
  return value === DEPLOYMENT_DATA_SIZE_ACTION_ID_V1;
}
export function isDeploymentControllerSetActionIdV1(value: string): value is 'deployments.environments.controller.set' {
  return value === 'deployments.environments.controller.set';
}

/** These finite roots need only the admitted Environment's approval relationship. */
export function isDeploymentApprovalMetadataPreparationActionIdV1(value: string): value is
  'deployments.environments.controller.set' | 'deployments.restart' | 'deployments.cancel' | DeploymentDomainDnsActionIdV1 | DeploymentVersionWriteActionIdV1 {
  return isDeploymentVersionWriteActionIdV1(value) || isDeploymentControllerSetActionIdV1(value) || value === 'deployments.restart'
    || value === DEPLOYMENT_CANCEL_ACTION_ID_V1 || isDeploymentDomainDnsActionIdV1(value);
}

export const DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1 = 'deployments.environments.delete';
export const DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 = 'deployments.targets.check';
export const DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1 = 'deployments.targets.unlink';
export const DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 = 'deployments.broker.credentials.withdraw';
export const DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1 = 'deployments.broker.credentials.set';

export const DEPLOYMENT_BROKER_CREDENTIAL_ACTION_IDS_V1 = [
    DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1, DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
] as const;
export type DeploymentBrokerCredentialActionIdV1 = typeof DEPLOYMENT_BROKER_CREDENTIAL_ACTION_IDS_V1[number];

export function isDeploymentBrokerCredentialActionIdV1(id: string): id is DeploymentBrokerCredentialActionIdV1 {
    return id === DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 || id === DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1;
}

export const DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 = 'deployments.services.copies';

export const DEPLOYMENT_ACTION_IDS_V1 = [
  DEPLOYMENT_DOMAIN_PAGE_ACTION_ID_V1, DEPLOYMENT_DATA_PAGE_ACTION_ID_V1,
  DEPLOYMENT_DOMAIN_DNS_CREATE_ACTION_ID_V1, DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1,
  DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, 'deployments.domains.remove', 'deployments.domains.verify', 'deployments.domains.get', 'deployments.domains.list',
  DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, 'deployments.targets.link', DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
  'deployments.environments.controller.set', DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1,
  DEPLOYMENT_TARGET_UNLINK_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_DELETE_ACTION_ID_V1,
  'deployments.promote',
  'deployments.restart', DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1, DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
  DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1,
  ...DEPLOYMENT_BACKUP_ACTION_IDS_V1,
  DEPLOYMENT_TEARDOWN_ACTION_ID_V1,
  DEPLOYMENT_CANCEL_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, 'deployments.receipts.get', DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, 'deployments.receipts.list', DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1,
  'deployments.observation.get',
  DEPLOYMENT_PUBLISH_PREPARE_ACTION_ID_V1, DEPLOYMENT_PREPARE_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
  'deployments.health.read', 'deployments.health.current', 'deployments.drift.read', 'deployments.logs.read',
  DEPLOYMENT_DATA_SIZE_ACTION_ID_V1,
] as const;
export type DeploymentActionIdV1 = typeof DEPLOYMENT_ACTION_IDS_V1[number];
/** Composed Actions with dedicated ports instead of the common deployment transport. */
const DEPLOYMENT_SPECIALIZED_ACTION_IDS_V1 = [
  DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1,
  DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
  DEPLOYMENT_PREPARE_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
  ...DEPLOYMENT_BACKUP_ACTION_IDS_V1,
] as const;
export type DeploymentTransportActionIdV1 = Exclude<
  DeploymentActionIdV1, typeof DEPLOYMENT_SPECIALIZED_ACTION_IDS_V1[number]
>;
const ids: ReadonlySet<string> = new Set(DEPLOYMENT_ACTION_IDS_V1);
const specializedIds: ReadonlySet<string> = new Set(DEPLOYMENT_SPECIALIZED_ACTION_IDS_V1);
export function isDeploymentActionIdV1(value: string): value is DeploymentActionIdV1 { return ids.has(value); }
export function isDeploymentTransportActionIdV1(value: string): value is DeploymentTransportActionIdV1 {
  return isDeploymentActionIdV1(value) && !specializedIds.has(value);
}

export function isDeploymentTargetLinkActionIdV1(value: string): value is 'deployments.targets.link' {
  return value === 'deployments.targets.link';
}

/** Private observation identities require installed requester content custody. */
export function isDeploymentObservationReadActionIdV1(value: string): value is 'deployments.observation.get' {
  return value === 'deployments.observation.get';
}

export function isDeploymentReceiptReadActionIdV1(value: string): value is 'deployments.receipts.get' | 'deployments.receipts.list' {
  return value === 'deployments.receipts.get' || value === 'deployments.receipts.list';
}

/** Receipt observation and its private recorded result share the installed Machine owner. */
export function isDeploymentReceiptObservationActionIdV1(value: string): value is
  'deployments.receipts.observe' | 'deployments.observation.get' {
  return value === DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1 || isDeploymentObservationReadActionIdV1(value);
}

/** These roots may reuse a Manage-approved definition; the receiving host admits its exact contents. */
export function isStoredDeploymentExecutionActionIdV1(value: string): value is 'deployments.deploy' | 'deployments.rollback' | 'deployments.restart' {
  return value === 'deployments.deploy' || value === 'deployments.rollback' || value === 'deployments.restart';
}

export type DeploymentRootOperationV1 = 'deploy' | 'rollback' | 'promote' | 'teardown';
export function isDeploymentPromoteActionIdV1(value: string): value is 'deployments.promote' {
  return value === 'deployments.promote';
}
/** Native deployment preparation reads use these existing canonical transports. */
export const DEPLOYMENT_PREPARATION_READ_ACTION_IDS_V1 = [
  'deployments.environments.get', 'deployments.receipts.list', 'deployments.receipts.get',
] as const;
export type DeploymentDomainChildActionIdV1 = 'deployments.domains.add' | 'deployments.domains.remove' | 'deployments.domains.verify';
export function isDeploymentDomainChildActionIdV1(value: string): value is DeploymentDomainChildActionIdV1 {
  return value === 'deployments.domains.add' || value === 'deployments.domains.remove' || value === 'deployments.domains.verify';
}
export function isDeploymentDomainAddActionIdV1(value: string): value is 'deployments.domains.add' {
  return value === DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1;
}
export function isDeploymentDomainRemoveActionIdV1(value: string): value is 'deployments.domains.remove' {
  return value === 'deployments.domains.remove';
}
/** One mapping serves the Domain owner and its exact reviewed provider children. */
export function deploymentTargetDomainRoleForActionV1(value: string): 'domains.add' | 'domains.verify' | 'domains.remove' | undefined {
  if (isDeploymentDomainAddActionIdV1(value)) return 'domains.add';
  if (isDeploymentDomainRemoveActionIdV1(value)) return 'domains.remove';
  if (value === 'deployments.domains.verify') return 'domains.verify';
  return undefined;
}
export type DeploymentDomainMetadataReadActionIdV1 = 'deployments.domains.get' | 'deployments.domains.list';
export function isDeploymentDomainMetadataReadActionIdV1(value: string): value is DeploymentDomainMetadataReadActionIdV1 {
  return value === 'deployments.domains.get' || value === 'deployments.domains.list';
}
/** Environment reads retain one Environment without admitting native child effects. */
export function isDeploymentEnvironmentMetadataReadActionIdV1(value: string): value is
  DeploymentDomainMetadataReadActionIdV1 | 'deployments.receipts.get' | 'deployments.receipts.list' | 'deployments.observation.get' {
  return isDeploymentDomainMetadataReadActionIdV1(value)
    || isDeploymentReceiptReadActionIdV1(value) || value === 'deployments.observation.get';
}
/** Existing rollout and teardown roots may reconcile their admitted runtime membership.
 * Create and Template roots qualify only with their apply admission, so the
 * admission-free form narrows to the unconditional roots alone. */
export function isDeploymentMembershipActionIdV1(value: string): value is
  'deployments.deploy' | 'deployments.rollback' | 'deployments.promote' | 'deployments.teardown';
export function isDeploymentMembershipActionIdV1(value: string, admission: DeploymentPreparationAdmissionV1 | undefined): value is
  'deployments.deploy' | 'deployments.rollback' | 'deployments.promote' | 'deployments.teardown'
  | 'deployments.templates.instantiate' | 'deployments.environments.create';
export function isDeploymentMembershipActionIdV1(value: string, admission?: DeploymentPreparationAdmissionV1): boolean {
  return deploymentOperationForRootActionV1(value, admission) !== undefined;
}

/** Map native child effects without changing the root's receipt operation. */
export function deploymentChildEffectActionIdForRootV1(value: string, admission?: DeploymentPreparationAdmissionV1,
  requestedEffectActionId?: string):
  DeploymentDomainChildActionIdV1 | 'deployments.deploy' | 'deployments.rollback' | 'deployments.promote' | 'deployments.teardown' | 'deployments.bindings.set' | 'deployments.backups.restore' | 'deployments.environments.update' | typeof DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 | undefined {
  if (value === 'deployments.environments.update' && requestedEffectActionId === value) return value;
  if (value === DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 || value === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) return value;
  if (value === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1) return value;
  if (isDeploymentDomainChildActionIdV1(value)) return value;
  if ((value === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || isDeploymentPromoteActionIdV1(value))
    && requestedEffectActionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1) return requestedEffectActionId;
  if (isDeploymentMembershipActionIdV1(value, admission)
    && (requestedEffectActionId === DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1
      || requestedEffectActionId === DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1)) return requestedEffectActionId;
  if (value === 'deployments.teardown' && requestedEffectActionId === 'deployments.domains.remove') return requestedEffectActionId;
  if (value === 'deployments.environments.create' && admission?.operation === 'create'
    && admission.mode === 'apply' && (admission.catalogApp || admission.preview)) return requestedEffectActionId === 'deployments.deploy'
      ? 'deployments.deploy' : 'deployments.domains.add';
  const operation = deploymentOperationForRootActionV1(value, admission);
  return operation ? `deployments.${operation}` as const : undefined;
}
/** A template retains its signed root while spending only its explicit apply/deploy intent. */
export function deploymentOperationForRootActionV1(value: string,
  admission?: DeploymentPreparationAdmissionV1): DeploymentRootOperationV1 | undefined {
  if (value === 'deployments.deploy') return 'deploy';
  if (value === 'deployments.rollback') return 'rollback';
  if (value === 'deployments.promote') return 'promote';
  if (value === 'deployments.teardown') return 'teardown';
  if (value === 'deployments.environments.create' && admission?.operation === 'create'
    && admission.mode === 'apply' && (admission.catalogApp || admission.preview)) return 'deploy';
  return value === 'deployments.templates.instantiate' && admission?.operation === 'template'
    && admission.mode === 'apply' && admission.deploy !== undefined ? 'deploy' : undefined;
}

/** Intrinsic child Action category, for local operation metadata without a signed root. */
export function isDeploymentChildEffectActionIdV1(value: string):
  value is NonNullable<ReturnType<typeof deploymentChildEffectActionIdForRootV1>> {
  return deploymentChildEffectActionIdForRootV1(value) === value;
}

/** Existing deployment roots whose installed controller may derive finite child work. */
export function isDeploymentChildRootActionIdV1(value: string): value is 'deployments.deploy' | 'deployments.rollback' | 'deployments.promote' | 'deployments.teardown' | 'deployments.bindings.set' | 'deployments.backups.restore' | typeof DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 | DeploymentDomainChildActionIdV1;
export function isDeploymentChildRootActionIdV1(value: string, admission: DeploymentPreparationAdmissionV1 | undefined):
  value is 'deployments.deploy' | 'deployments.rollback' | 'deployments.promote' | 'deployments.teardown' | 'deployments.bindings.set' | 'deployments.backups.restore' | 'deployments.templates.instantiate' | 'deployments.environments.create' | typeof DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 | DeploymentDomainChildActionIdV1;
export function isDeploymentChildRootActionIdV1(value: string, admission?: DeploymentPreparationAdmissionV1): boolean {
  return deploymentChildEffectActionIdForRootV1(value, admission) !== undefined;
}

export function isDeploymentReadActionIdV1(value: string): value is
  'deployments.health.current' | 'deployments.health.read' | 'deployments.drift.read' | 'deployments.logs.read' | typeof DEPLOYMENT_DATA_SIZE_ACTION_ID_V1 {
  return value === 'deployments.health.current' || isDeploymentNativeReadActionIdV1(value) || isDeploymentDataSizeActionIdV1(value);
}

/** Finite signed read scope includes the Project composite without changing native read placement. */
export function isDeploymentReadAdmissionActionIdV1(value: string): value is
  'deployments.health.current' | 'deployments.health.read' | 'deployments.drift.read' | 'deployments.logs.read'
  | typeof DEPLOYMENT_DATA_SIZE_ACTION_ID_V1 | ProjectReadinessActionIdV1 {
  return isDeploymentReadActionIdV1(value) || isProjectReadinessActionIdV1(value);
}

/** Roots whose admission and effect belong to the installed controller, including Account-placed setup. */
export function isDeploymentAccountMachineTransportActionIdV1(value: string): value is
  typeof DEPLOYMENT_CANCEL_ACTION_ID_V1 | typeof DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 | typeof DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1
  | typeof DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 | 'deployments.targets.link' | 'deployments.health.current'
  | DeploymentDomainChildActionIdV1 | typeof DEPLOYMENT_DOMAIN_DNS_CREATE_ACTION_ID_V1 | typeof DEPLOYMENT_DOMAIN_DNS_VERIFY_ACTION_ID_V1 {
  return value === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 || value === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1
    || value === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 || isDeploymentTargetLinkActionIdV1(value)
    || value === DEPLOYMENT_CANCEL_ACTION_ID_V1 || value === 'deployments.health.current'
    || isDeploymentDomainChildActionIdV1(value) || isDeploymentDomainDnsActionIdV1(value);
}

export function isDeploymentNativeReadActionIdV1(value: string): value is
  'deployments.health.read' | 'deployments.drift.read' | 'deployments.logs.read' {
  return value === 'deployments.health.read' || value === 'deployments.drift.read' || value === 'deployments.logs.read';
}

export const DEPLOYMENT_DOMAIN_GET_ACTION_ID_V1 = 'deployments.domains.get' as const;
export const DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1 = 'deployments.domains.list';
export const DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1 = 'deployments.domains.verify';
export const DEPLOYMENT_DRIFT_READ_ACTION_ID_V1 = 'deployments.drift.read';
export const DEPLOYMENT_HEALTH_CURRENT_ACTION_ID_V1 = 'deployments.health.current';
export const DEPLOYMENT_LOGS_READ_ACTION_ID_V1 = 'deployments.logs.read';
export const DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1 = 'deployments.receipts.get' as const;
export const DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1 = 'deployments.receipts.list';
export const DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 = 'deployments.targets.link';

export const DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1 = 'deployments.domains.remove';

export const DEPLOYMENT_ENVIRONMENTS_CONTROLLER_SET_ACTION_ID_V1 = 'deployments.environments.controller.set';

export const DEPLOYMENT_HEALTH_READ_ACTION_ID_V1 = 'deployments.health.read';

export const DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 = 'deployments.observation.get';

export const DEPLOYMENT_PREPARE_PUBLISH_CATALOG_ACTION_ID_V1 = 'deployments.preparePublishCatalog';

export const DEPLOYMENT_PROMOTE_ACTION_ID_V1 = 'deployments.promote';

export const DEPLOYMENT_RESTART_ACTION_ID_V1 = 'deployments.restart';

/** Reinstall on this Machine, in order: relink the same Machines at their current installation, save bindings again, deploy. */
export const DEPLOYMENT_MACHINE_REINSTALL_ACTION_IDS_V1 = [DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
  DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1] as const;

/** Canonical map of deployment target roles each deployment root Action may invoke. Shared by server admission and CLI dispatch. */
export const DEPLOYMENT_ROOT_ACTION_ROLES_V1: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, new Set(['inspect'])],
  [DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, new Set(['create', 'inspect', 'link', 'observe', 'projects.provision', 'projects.observe', 'connectionSecret.save', 'connectionSecret.reference'])],
  [DEPLOYMENT_DEPLOY_ACTION_ID_V1, new Set(['deploy', 'uploadDeploy', 'observe'])],
  [DEPLOYMENT_ROLLBACK_ACTION_ID_V1, new Set(['rollback', 'observe'])],
  [DEPLOYMENT_PROMOTE_ACTION_ID_V1, new Set(['promote', 'observe'])],
  [DEPLOYMENT_CANCEL_ACTION_ID_V1, new Set(['cancel', 'observe'])],
  [DEPLOYMENT_TEARDOWN_ACTION_ID_V1, new Set(['teardown', 'observe', 'domains.remove', 'projects.delete', 'projects.observe', 'branches.delete', 'projects.teardownPreview'])],
  [DEPLOYMENT_LOGS_READ_ACTION_ID_V1, new Set(['logs.build', 'logs.runtime', 'observe'])],
  [DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, new Set(['observe', 'variables.read', 'projects.observe'])],
  [DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1, new Set(['observe'])],
  [DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, new Set(['variables.sync'])],
  [DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, new Set(['variables.sync'])],
  [DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, new Set(['domains.add'])],
  [DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1, new Set(['domains.remove'])],
  [DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1, new Set(['domains.verify'])],
  [DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, new Set(['create', 'inspect', 'link', 'deploy', 'uploadDeploy', 'observe', 'projects.provision', 'branches.create', 'connectionSecret.save', 'connectionSecret.reference', 'variables.sync'])],
  [DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, new Set(['create', 'inspect', 'link', 'deploy', 'uploadDeploy', 'observe', 'projects.provision', 'branches.create', 'connectionSecret.save', 'connectionSecret.reference', 'variables.sync'])],
  [DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, new Set(['inspect', 'link', 'variables.sync'])],
  [DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, new Set(['findPreview'])],
]);

export function isDeploymentRootActionRoleAdmittedV1(rootActionId: string, role: string): boolean {
  return DEPLOYMENT_ROOT_ACTION_ROLES_V1.get(rootActionId)?.has(role) ?? false;
}
/** Read-only teardown preview role for a contributed data project removal. */
export const DEPLOYMENT_DATA_PROJECT_TEARDOWN_PREVIEW_CHILD_ROLE_V1 = 'projects.teardownPreview';

export const DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 = 'deployment.version.save';
export const DEPLOYMENT_VERSION_START_ACTION_ID_V1 = 'deployment.version.start';
export const DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1 = 'deployment.version.pause';
export const DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 = 'deployment.version.stop';
export const DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1 = 'deployment.version.keep';
export const DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1 = 'deployment.version.turnOff';
export const DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1 = 'deployment.version.setAudience';
export const DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1 = 'deployment.version.moveStep';
export const DEPLOYMENT_VERSION_LIST_ACTION_ID_V1 = 'deployment.version.list';
export const DEPLOYMENT_VERSION_ASK_ACTION_ID_V1 = 'deployment.version.ask';

export function isDeploymentVersionWorkflowEffectActionIdV1(actionId: string): boolean {
    return actionId === DEPLOYMENT_VERSION_START_ACTION_ID_V1 || actionId === DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1
        || actionId === DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1;
}

export const DEPLOYMENT_VERSION_WRITE_ACTION_IDS_V1 = [
    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1,
    DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1,
] as const;
export type DeploymentVersionWriteActionIdV1 = typeof DEPLOYMENT_VERSION_WRITE_ACTION_IDS_V1[number];

export function isDeploymentVersionWriteActionIdV1(value: string): value is DeploymentVersionWriteActionIdV1 {
    return DEPLOYMENT_VERSION_WRITE_ACTION_IDS_V1.some(id => value === id);
}

export const DEPLOYMENT_VERSION_ACTION_IDS_V1 = [
    ...DEPLOYMENT_VERSION_WRITE_ACTION_IDS_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_ASK_ACTION_ID_V1,
] as const;

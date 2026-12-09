import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, MachineServiceObservationV1Schema,
  PROJECT_SCRIPT_FAILED_HOST_EVENT_V1, ProjectScriptFailedObservationV1Schema, type ProjectScriptFailedObservationV1,
  MachineWorktreeRemovedHostEventV1Schema, type MachineServiceObservationV1, type MachineWorktreeRemovedHostEventV1 } from './machineServiceObservationV1.js';
import {
  AgentSessionRuntimeEventSchema,
  type AgentSessionRuntimeEvent,
} from '../../runtime/agentSessionV1.js';
import {
  HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1, AccountEntitiesInvalidatedHostEventV1Schema,
  type AccountEntitiesInvalidatedHostEventV1,
  HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1, DeploymentReceiptInvalidatedHostEventV1Schema,
  type DeploymentReceiptInvalidatedHostEventV1,
  HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1,
  HealthCheckHeartbeatReceivedHostEventV1Schema,
  type HealthCheckHeartbeatReceivedHostEventV1,
  AutomationHostEventScopeV1Schema,
  DiscussionInvalidatedHostEventV1Schema,
  HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1,
  type DiscussionInvalidatedHostEventV1,
  AutomationEventSourcesInvalidatedHostEventV1Schema,
  HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1,
  AutomationRunStateChangedHostEventV1Schema,
  HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1,
  HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1,
  HOST_EVENT_CATALOG_V1,
  HOST_EVENT_IDS_V1,
  HostEventIdV1Schema,
  HostEventScopeV1Schema,
  HostEventTargetV1Schema,
  RuntimeHostEventIdV1Schema,
  isHostEventIdV1,
  isRuntimeHostEventIdV1,
  type AutomationHostEventScopeV1,
  type MachineHostEventScopeV1,
  type AutomationEventSourcesInvalidatedHostEventV1,
  type AutomationRunStateChangedHostEventV1,
  type HostEventCatalogEntryV1,
  type HostEventIdV1,
  type HostEventScopeV1,
  type HostSemanticEventKindV1,
  type RuntimeHostEventIdV1,
} from './hostReferencesV1.js';

export {
  HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1, AccountEntitiesInvalidatedHostEventV1Schema,
  type AccountEntitiesInvalidatedHostEventV1,
  HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1, DeploymentReceiptInvalidatedHostEventV1Schema,
  type DeploymentReceiptInvalidatedHostEventV1,
  HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1,
  HealthCheckHeartbeatReceivedHostEventV1Schema,
  type HealthCheckHeartbeatReceivedHostEventV1,
  AUTOMATION_RUN_CANCELLED_AFTER_DISPATCH_PERMITTED_CAUSE_V1,
  AUTOMATION_RUN_CANCELLED_WHILE_RUNNING_CAUSE_V1,
  AutomationHostEventScopeV1Schema,
  DiscussionInvalidatedHostEventV1Schema,
  HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1,
  type DiscussionInvalidatedHostEventV1,
  AutomationEventSourcesInvalidatedHostEventV1Schema,
  HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1,
  AutomationRunStateChangedHostEventV1Schema,
  HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1,
  HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1,
  HOST_EVENT_CATALOG_V1,
  HOST_EVENT_IDS_V1,
  HostEventIdV1Schema,
  HostEventScopeV1Schema,
  HostEventTargetV1Schema,
  RuntimeHostEventIdV1Schema,
  isAuthoritativeAutomationRunCancellationCauseV1,
  type AutomationHostEventScopeV1,
  type AutomationEventSourcesInvalidatedHostEventV1,
  type AutomationRunStateChangedHostEventV1,
  type HostEventCatalogEntryV1,
  type HostEventIdV1,
  type HostEventScopeV1,
  type HostSemanticEventKindV1,
  type RuntimeHostEventIdV1,
} from './hostReferencesV1.js';

export type HostSemanticEventV1 = AgentSessionRuntimeEvent;

type RuntimeHostEventPayloadByIdV1 = {
  readonly [Kind in HostSemanticEventKindV1 as `${typeof HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1}${Kind}`]:
    Extract<HostSemanticEventV1, Readonly<{ kind: Kind }>>;
};

export type HostEventPayloadByIdV1 = RuntimeHostEventPayloadByIdV1 & Readonly<{
  [PROJECT_SCRIPT_FAILED_HOST_EVENT_V1]: ProjectScriptFailedObservationV1;
  [MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1]: MachineServiceObservationV1;
  [MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1]: MachineWorktreeRemovedHostEventV1;
  [HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1]: AccountEntitiesInvalidatedHostEventV1;
  [HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1]: DeploymentReceiptInvalidatedHostEventV1;
  [HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1]: HealthCheckHeartbeatReceivedHostEventV1;
  [HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1]: DiscussionInvalidatedHostEventV1;
  [HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1]: AutomationRunStateChangedHostEventV1;
  [HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1]: AutomationEventSourcesInvalidatedHostEventV1;
}>;

export type HostEventScopeByIdV1 = {
  readonly [Id in RuntimeHostEventIdV1]: HostEventScopeV1;
} & Readonly<{
  [PROJECT_SCRIPT_FAILED_HOST_EVENT_V1]: AutomationHostEventScopeV1;
  [MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1]: AutomationHostEventScopeV1;
  [MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1]: MachineHostEventScopeV1;
  [HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
}>;

type HostEventDeliveryScopeByIdV1 = {
  readonly [Id in RuntimeHostEventIdV1]: Readonly<{ kind: 'session'; sessionId: string }>;
} & Readonly<{
  [PROJECT_SCRIPT_FAILED_HOST_EVENT_V1]: AutomationHostEventScopeV1;
  [MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1]: AutomationHostEventScopeV1;
  [MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1]: MachineHostEventScopeV1;
  [HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
  [HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1]: AutomationHostEventScopeV1;
}>;

type HostEventTargetScopeV1 =
  | Readonly<{ eventId: RuntimeHostEventIdV1; scope: HostEventScopeV1 }>
  | {
    [Kind in Exclude<HostEventIdV1, RuntimeHostEventIdV1>]: Readonly<{
      eventId: Kind;
      scope: HostEventScopeByIdV1[Kind];
    }>;
  }[Exclude<HostEventIdV1, RuntimeHostEventIdV1>];

export type HostEventTargetV1<Id extends HostEventIdV1 = HostEventIdV1> = Readonly<{
  eventId: Id;
  scope: HostEventScopeByIdV1[Id];
}> & HostEventTargetScopeV1;

export type HostEventEnvelopeV1<Id extends HostEventIdV1 = HostEventIdV1> =
  Id extends HostEventIdV1
    ? Readonly<{
      eventId: Id;
      scope: HostEventDeliveryScopeByIdV1[Id];
      payload: HostEventPayloadByIdV1[Id];
    }>
    : never;

/** Stable author-facing aliases; the V1 names remain the protocol wire owners. */
export type HostEventId = HostEventIdV1;
export type HostEventPayloadById = HostEventPayloadByIdV1;
export type HostEventScopeById = HostEventScopeByIdV1;
export type HostEventScope = HostEventScopeV1;
export type HostEventTarget<Id extends HostEventId = HostEventId> = HostEventTargetV1<Id>;
export type HostEventEnvelope<Id extends HostEventId = HostEventId> = HostEventEnvelopeV1<Id>;

export function parseHostEventPayloadV1<Id extends HostEventIdV1>(
  eventId: Id,
  payload: unknown,
): HostEventPayloadByIdV1[Id] {
  if (eventId === PROJECT_SCRIPT_FAILED_HOST_EVENT_V1) {
    return ProjectScriptFailedObservationV1Schema.parse(payload) as HostEventPayloadByIdV1[Id];
  }
  if (eventId === MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1) {
    return MachineServiceObservationV1Schema.parse(payload) as HostEventPayloadByIdV1[Id];
  }
  if (eventId === MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1) {
    return MachineWorktreeRemovedHostEventV1Schema.parse(payload) as HostEventPayloadByIdV1[Id];
  }
  if (eventId === HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1) {
    return AccountEntitiesInvalidatedHostEventV1Schema.parse(payload) as HostEventPayloadByIdV1[Id];
  }
  if (eventId === HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1) {
    return DeploymentReceiptInvalidatedHostEventV1Schema.parse(payload) as HostEventPayloadByIdV1[Id];
  }
  if (!isHostEventIdV1(eventId)) {
    throw new Error(`Unknown Host Event id '${eventId}'`);
  }
  if (eventId === HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1) {
    return HealthCheckHeartbeatReceivedHostEventV1Schema.parse(payload) as HostEventPayloadByIdV1[Id];
  }
  if (eventId === HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1) {
    const invalidation = DiscussionInvalidatedHostEventV1Schema.safeParse(payload);
    if (invalidation.success) return invalidation.data as HostEventPayloadByIdV1[Id];
    throw new Error(`Invalid payload for Host Event '${eventId}'`);
  }
  if (eventId === HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1) {
    const invalidation = AutomationEventSourcesInvalidatedHostEventV1Schema.safeParse(payload);
    if (invalidation.success) return invalidation.data as HostEventPayloadByIdV1[Id];
    throw new Error(`Invalid payload for Host Event '${eventId}'`);
  }
  if (eventId === HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1) {
    const automation = AutomationRunStateChangedHostEventV1Schema.safeParse(payload);
    if (automation.success) {
      return automation.data as HostEventPayloadByIdV1[Id];
    }
    throw new Error(`Invalid payload for Host Event '${eventId}'`);
  }
  if (!isRuntimeHostEventIdV1(eventId)) {
    throw new Error(`Unknown Host Event id '${eventId}'`);
  }
  const expectedKind = eventId.slice(HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1.length);
  const agent = AgentSessionRuntimeEventSchema.safeParse(payload);
  if (agent.success && agent.data.kind === expectedKind) {
    return agent.data as HostEventPayloadByIdV1[Id];
  }
  throw new Error(`Invalid payload for Host Event '${eventId}'`);
}

export function hostEventIdForSemanticEventV1(
  event: HostSemanticEventV1,
): HostEventIdV1 {
  return `${HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1}${event.kind}`;
}

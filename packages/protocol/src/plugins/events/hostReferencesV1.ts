import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, PROJECT_SCRIPT_FAILED_HOST_EVENT_V1 } from './machineServiceObservationV1.js';
import { PluginDomainDataKvChangeHintSchema } from '../../changes/pluginDomainDataKv.js';
import { AccountKvChangeHintV1Schema } from '../../changes/accountKv.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { AutomationRunStateV3Schema } from '../../automations/automationRunStateV3.js';
import { AutomationRunCauseSchema } from '../../automations/automationRunCause.js';
import { AGENT_SESSION_RUNTIME_EVENT_KINDS_V1 } from '../../runtime/eventKindsV1.js';
import { SessionIdSchema } from '../../sessions/idsV1.js';
import { DiscussionIdSchema } from '../../discussions/content.js';
import { asProtocolZod } from "../actions/internalProtocolZodAdapter.js";
import { PluginWebhookHeartbeatReceiptHintV1Schema } from '../webhooks/endpointV1.js';
import { AutomationActionOutcomeV1Schema } from '../../automations/automationActionIdentityV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { deploymentSettledReceiptStateV1, type DeploymentStateV1 } from '../../deployments/deploymentStateV1.js';
import { MachinePresenceAutomationOccurrenceV1Schema } from '../../machines/machinePresenceTransitionsV1.js';

export const HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1 = '@happier/runtime/' as const;
export const HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1 =
  '@happier/automation/run-state-changed' as const;
export const HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1 =
  '@happier/automation/event-sources-invalidated' as const;
export const HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1 =
  '@happier/session/discussion-invalidated' as const;
export const HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1 = '@happier/health-check/heartbeat-received' as const;
export { PluginWebhookHeartbeatReceiptHintV1Schema as HealthCheckHeartbeatReceivedHostEventV1Schema };
export type HealthCheckHeartbeatReceivedHostEventV1 = z.infer<typeof PluginWebhookHeartbeatReceiptHintV1Schema>;
export const DeploymentReceiptCompletionV1Schema = lazyZodSchema(() => z.strictObject({
    state: AutomationActionOutcomeV1Schema, revision: DeploymentRevisionV1Schema, occurredAt: DeploymentTimestampV1Schema,
}));
export type DeploymentReceiptCompletionV1 = z.infer<typeof DeploymentReceiptCompletionV1Schema>;

type DeploymentReceiptOutcomeSnapshotV1 = Readonly<{
    state: DeploymentStateV1;
    settledAt: Date | null;
    cancelRequestedAt: Date | null;
}>;

function isDeploymentReceiptCompletionV1(receipt: DeploymentReceiptOutcomeSnapshotV1): boolean {
    // Recovery can finish the Action with an unknown outcome while the Receipt
    // remains open to reconciliation. A pending Cancel is still in flight.
    return receipt.state === 'outcome_unknown' ? receipt.cancelRequestedAt === null : receipt.settledAt !== null;
}

/** R25 observes a committed terminal outcome, including a later reconciliation to a known outcome. */
export function projectDeploymentReceiptCompletionV1(previous: DeploymentStateV1,
    next: DeploymentReceiptOutcomeSnapshotV1, revision: number, occurredAt: number): DeploymentReceiptCompletionV1 | null {
    if (previous === next.state || !isDeploymentReceiptCompletionV1(next)) return null;
    const outcome = AutomationActionOutcomeV1Schema.safeParse(deploymentSettledReceiptStateV1(next.state));
    return outcome.success ? { state: outcome.data, revision, occurredAt: next.settledAt?.getTime() ?? occurredAt } : null;
}

const prefix = 'deployment-receipt-completion:';

/** A companion to the normal receipt wake. Null marks a write without an outcome transition. */
export function buildDeploymentReceiptCompletionWakeV1(environmentId: string, deploymentId: string,
    completion: DeploymentReceiptCompletionV1 | null): string {
    return `${prefix}${encodeURIComponent(environmentId)}:${encodeURIComponent(deploymentId)}${completion
        ? `:${completion.state}:${completion.revision}:${completion.occurredAt}` : ''}`;
}

export function readDeploymentReceiptCompletionWakeV1(entityId: string): Readonly<{
    environmentId: string; deploymentId: string; completion: DeploymentReceiptCompletionV1 | null;
}> | null {
    if (!entityId.startsWith(prefix)) return null;
    const parts = entityId.slice(prefix.length).split(':');
    if (parts.length !== 2 && parts.length !== 5) return null;
    try {
        const environmentId = DeploymentIdentifierV1Schema.parse(decodeURIComponent(parts[0]!));
        const deploymentId = DeploymentIdentifierV1Schema.parse(decodeURIComponent(parts[1]!));
        const completion = parts.length === 2 ? null : DeploymentReceiptCompletionV1Schema.parse({
            state: parts[2], revision: Number(parts[3]), occurredAt: Number(parts[4]),
        });
        return { environmentId, deploymentId, completion };
    } catch { return null; }
}

export const HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1 = '@happier/deployment/receipt-invalidated' as const;
export const DeploymentReceiptInvalidatedHostEventV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: z.string().check(z.minLength(1)),
  environmentId: z.string().check(z.minLength(1)), deploymentId: z.string().check(z.minLength(1)),
  completion: z.optional(z.nullable(DeploymentReceiptCompletionV1Schema)),
}));
export type DeploymentReceiptInvalidatedHostEventV1 = z.infer<typeof DeploymentReceiptInvalidatedHostEventV1Schema>;
/** Exact committed Account row routing; content stays behind its Action reader. */
export const HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1 = '@happier/account/entities-invalidated' as const;
export const AccountEntitiesInvalidatedHostEventV1Schema = lazyZodSchema(() => z.strictObject({
  entityIds: z.array(z.string().check(z.minLength(1))),
  dataKvChanges: z.optional(z.array(PluginDomainDataKvChangeHintSchema)),
  accountKvChanges: z.optional(z.array(AccountKvChangeHintV1Schema)),
  /** Canonical encoded Artifact kinds; null preserves coarse legacy recovery. */
  artifactKinds: z.optional(z.nullable(z.array(z.string().check(z.minLength(1))))),
  /** Review candidates from canonical Artifact kind routing; legacy hints may be coarse. */
  reviewIds: z.optional(z.array(z.string().check(z.minLength(1)))),
}));
export type AccountEntitiesInvalidatedHostEventV1 = z.infer<typeof AccountEntitiesInvalidatedHostEventV1Schema>;

/** Refresh hint from an admitted Account change; never authored Discussion content. */
export const DiscussionInvalidatedHostEventV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema,
  revision: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type DiscussionInvalidatedHostEventV1 = z.infer<typeof DiscussionInvalidatedHostEventV1Schema>;

export type HostSemanticEventKindV1 = typeof AGENT_SESSION_RUNTIME_EVENT_KINDS_V1[number];
export type RuntimeHostEventIdV1 =
  `${typeof HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1}${HostSemanticEventKindV1}`;
export type HostEventIdV1 = RuntimeHostEventIdV1
  | typeof PROJECT_SCRIPT_FAILED_HOST_EVENT_V1
  | typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1
  | typeof MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1
  | typeof HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1
  | typeof HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1
  | typeof HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1
  | typeof HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1
  | typeof HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1
  | typeof HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1;

/** Runtime Host Event author scopes deliberately remain separate from Account scope. */
export type HostEventScopeV1 =
  | Readonly<{ kind: 'current-session' }>
  | Readonly<{ kind: 'session'; sessionId: string }>;

export type AutomationHostEventScopeV1 = Readonly<{ kind: 'account' }>;
export type MachineHostEventScopeV1 = Readonly<{ kind: 'machine' }>;

/** Lossy wake only: definitions and credentials remain behind their authorized readers. */
export const AutomationEventSourcesInvalidatedHostEventV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.optional(z.literal('reconnect')),
  /** False for credential/settings wakes; absent means definitions may have changed. */
  definitionsChanged: z.optional(z.boolean()),
  /** Native public facts selected structurally for this Account's triggers. */
  machinePresenceOccurrences: z.optional(z.array(MachinePresenceAutomationOccurrenceV1Schema)),
  /**
   * Present when only these plugins' admitted definitions can have changed (a
   * plugin availability/webhook change). Observers of other plugins ignore it.
   */
  pluginIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
}));
export type AutomationEventSourcesInvalidatedHostEventV1 = z.infer<
  typeof AutomationEventSourcesInvalidatedHostEventV1Schema
>;

/**
 * The user cancelled a Run whose external execution was already permitted to
 * dispatch, so the Run can only be published as uncertain even though
 * cancellation is the authoritative intent.
 */
export const AUTOMATION_RUN_CANCELLED_AFTER_DISPATCH_PERMITTED_CAUSE_V1 =
  'cancelledAfterDispatchPermitted' as const;

/**
 * The user cancelled a running Session-target Run. Session targets carry no
 * dispatch vocabulary at all, so their cancellation is published as uncertain
 * with no dispatch fact to name. Without this cause a machine observer cannot
 * separate the user's authoritative intent from an ordinary stale attempt,
 * and the exact deterministic Automation input would stay pending.
 */
export const AUTOMATION_RUN_CANCELLED_WHILE_RUNNING_CAUSE_V1 =
  'cancelledWhileRunning' as const;

/**
 * The one predicate over the causes that mean "the present user cancelled this
 * Run". Readers must not re-derive this set: an unknown bounded cause from a
 * newer producer degrades to ordinary lifecycle handling rather than borrowing
 * cancellation authority.
 */
export function isAuthoritativeAutomationRunCancellationCauseV1(
  cause: string | undefined,
): boolean {
  return cause === AUTOMATION_RUN_CANCELLED_AFTER_DISPATCH_PERMITTED_CAUSE_V1
    || cause === AUTOMATION_RUN_CANCELLED_WHILE_RUNNING_CAUSE_V1;
}

export const AutomationRunStateChangedHostEventV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  automationId: z.string().check(z.minLength(1)),
  runCause: AutomationRunCauseSchema,
  previousState: z.nullable(AutomationRunStateV3Schema),
  currentState: AutomationRunStateV3Schema,
  transitionedAt: z.number().check(z.int(), z.minimum(0)),
  claimedByMachineId: z.nullable(z.string().check(z.minLength(1))),
  /**
   * Why the transition happened, when the state alone is ambiguous. Readers
   * act only on causes they know and treat any other bounded value as absent,
   * so a newer producer cause degrades to the generic lifecycle handling
   * instead of invalidating the whole observation.
   */
  transitionCause: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
}).check(z.superRefine((payload, context) => {
  if (payload.previousState === null) {
    if (payload.currentState === 'queued') return;
    context.addIssue({
      code: "custom",
      path: ['previousState'],
      message: 'previousState may be null only for the initial queued Run',
    });
    return;
  }
  if (payload.previousState === payload.currentState) {
    context.addIssue({
      code: "custom",
      path: ['currentState'],
      message: 'currentState must differ from previousState',
    });
  }
})));
export type AutomationRunStateChangedHostEventV1 = z.infer<
  typeof AutomationRunStateChangedHostEventV1Schema
>;

const ALL_HOST_SEMANTIC_EVENT_KINDS_V1 = Object.freeze([
  ...new Set<HostSemanticEventKindV1>([
    ...AGENT_SESSION_RUNTIME_EVENT_KINDS_V1,
  ]),
]);

export const RUNTIME_HOST_EVENT_IDS_V1 = Object.freeze(ALL_HOST_SEMANTIC_EVENT_KINDS_V1.map(
  (kind): RuntimeHostEventIdV1 => `${HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1}${kind}`,
));

export const HOST_EVENT_IDS_V1 = Object.freeze([
  ...RUNTIME_HOST_EVENT_IDS_V1,
  PROJECT_SCRIPT_FAILED_HOST_EVENT_V1,
  MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1,
  MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1,
  HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1,
  HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1,
  HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1,
  HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1,
  HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1,
  HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1,
] as const);

const HOST_EVENT_ID_SET_V1 = new Set<string>(HOST_EVENT_IDS_V1);
const RUNTIME_HOST_EVENT_ID_SET_V1 = new Set<string>(RUNTIME_HOST_EVENT_IDS_V1);

export function isHostEventIdV1(value: string): value is HostEventIdV1 {
  return HOST_EVENT_ID_SET_V1.has(value);
}

export function isRuntimeHostEventIdV1(value: string): value is RuntimeHostEventIdV1 {
  return RUNTIME_HOST_EVENT_ID_SET_V1.has(value);
}

export const HostEventIdV1Schema = lazyZodSchema(() => z.string().apply((base) => base.check(z.refine<z.output<typeof base>>(isHostEventIdV1, 'Unknown Host Event id')) as typeof base & z.ZodMiniType<HostEventIdV1, z.input<typeof base>>));

export const RuntimeHostEventIdV1Schema = lazyZodSchema(() => z.string().apply((base) => base.check(z.refine<z.output<typeof base>>(isRuntimeHostEventIdV1, 'Unknown runtime Host Event id')) as typeof base & z.ZodMiniType<RuntimeHostEventIdV1, z.input<typeof base>>));

export const HostEventScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('current-session') }),
  z.strictObject({ kind: z.literal('session'), sessionId: asProtocolZod(SessionIdSchema) }),
]));

export const AutomationHostEventScopeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('account'),
}));

/**
 * Portable subscription-target validation. Payload parsing remains in
 * `hostV1`; manifest ingestion needs only the closed Event id/scope pairing
 * and must not acquire the Agent runtime payload graph.
 */
export const RuntimeHostEventTargetV1Schema = lazyZodSchema(() => z.strictObject({
  eventId: RuntimeHostEventIdV1Schema,
  scope: HostEventScopeV1Schema,
}));

export const AutomationHostEventTargetV1Schema = lazyZodSchema(() => z.strictObject({
  eventId: z.enum([
    HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1,
    HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1,
  ]),
  scope: AutomationHostEventScopeV1Schema,
}));

export const HostEventTargetV1Schema = lazyZodSchema(() => z.union([
  RuntimeHostEventTargetV1Schema,
  z.strictObject({ eventId: z.literal(PROJECT_SCRIPT_FAILED_HOST_EVENT_V1), scope: AutomationHostEventScopeV1Schema }),
  z.strictObject({ eventId: z.literal(MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1), scope: AutomationHostEventScopeV1Schema }),
  z.strictObject({ eventId: z.literal(MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1), scope: z.strictObject({ kind: z.literal('machine') }) }),
  AutomationHostEventTargetV1Schema,
  z.strictObject({ eventId: z.literal(HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1), scope: AutomationHostEventScopeV1Schema }),
  z.strictObject({ eventId: z.literal(HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1),
    scope: AutomationHostEventScopeV1Schema }),
  z.strictObject({
    eventId: z.literal(HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1),
    scope: z.strictObject({ kind: z.literal('account') }),
  }),
  z.strictObject({
    eventId: z.literal(HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1),
    scope: z.strictObject({ kind: z.literal('account') }),
  }),
]));

export type RuntimeHostEventCatalogEntryV1 = Readonly<{
  id: RuntimeHostEventIdV1;
  semanticKind: HostSemanticEventKindV1;
  canonicalProducer: 'centralized-host-session-runtime';
  sourceProducers: readonly ['agent-session-runtime-event'];
  payloadType: 'HostSemanticEventV1';
  privacy: 'session';
  allowedScopes: readonly ['current-session', 'session'];
  realm: 'daemon';
  disposition: 'public';
}>;

export type AutomationRunStateChangedHostEventCatalogEntryV1 = Readonly<{
  id: typeof HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1;
  canonicalProducer: 'automation-run-transition';
  sourceProducers: readonly ['automation-run-transition'];
  payloadType: 'AutomationRunStateChangedHostEventV1';
  privacy: 'account';
  allowedScopes: readonly ['account'];
  realm: 'daemon';
  disposition: 'public';
}>;

export type HostEventCatalogEntryV1 =
  | Readonly<{ id: typeof MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1;
    canonicalProducer: 'project-checkout-removal'; sourceProducers: readonly ['project-checkout-removal'];
    payloadType: 'MachineWorktreeRemovedHostEventV1'; privacy: 'machine';
    allowedScopes: readonly ['machine']; realm: 'daemon'; disposition: 'public'; }>
  | Readonly<{ id: typeof PROJECT_SCRIPT_FAILED_HOST_EVENT_V1;
    canonicalProducer: 'project-script-settlement'; sourceProducers: readonly ['project-script-settlement'];
    payloadType: 'ProjectScriptFailedObservationV1'; privacy: 'account';
    allowedScopes: readonly ['account']; realm: 'daemon'; disposition: 'public'; }>
  | Readonly<{ id: typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1;
    canonicalProducer: 'machine-service-transition'; sourceProducers: readonly ['backup-run-settlement', 'machine-vitals-transition'];
    payloadType: 'MachineServiceObservationV1'; privacy: 'account';
    allowedScopes: readonly ['account']; realm: 'daemon'; disposition: 'public'; }>
  | Readonly<{ id: typeof HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1;
    canonicalProducer: 'account-change-feed'; sourceProducers: readonly ['account-change-feed'];
    payloadType: 'AccountEntitiesInvalidatedHostEventV1'; privacy: 'account';
    allowedScopes: readonly ['account']; realm: 'daemon'; disposition: 'public'; }>
  | Readonly<{
    id: typeof HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1;
    canonicalProducer: 'deployment-receipt-transition'; sourceProducers: readonly ['account-change-feed'];
    payloadType: 'DeploymentReceiptInvalidatedHostEventV1'; privacy: 'account';
    allowedScopes: readonly ['account']; realm: 'daemon'; disposition: 'public';
  }>
  | Readonly<{
    id: typeof HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1;
    canonicalProducer: 'webhook-receipt'; sourceProducers: readonly ['webhook-receipt'];
    payloadType: 'HealthCheckHeartbeatReceivedHostEventV1'; privacy: 'account';
    allowedScopes: readonly ['account']; realm: 'daemon'; disposition: 'public';
  }>
  | RuntimeHostEventCatalogEntryV1
  | AutomationRunStateChangedHostEventCatalogEntryV1
  | Readonly<{
    id: typeof HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1;
    canonicalProducer: 'account-change-feed';
    sourceProducers: readonly ['account-change-feed'];
    payloadType: 'DiscussionInvalidatedHostEventV1';
    privacy: 'account';
    allowedScopes: readonly ['account'];
    realm: 'daemon';
    disposition: 'public';
  }>
  | Readonly<{
    id: typeof HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1;
    canonicalProducer: 'account-change-feed';
    sourceProducers: readonly ['account-change-feed'];
    payloadType: 'AutomationEventSourcesInvalidatedHostEventV1';
    privacy: 'account';
    allowedScopes: readonly ['account'];
    realm: 'daemon';
    disposition: 'public';
  }>;

export const HOST_EVENT_CATALOG_V1: readonly HostEventCatalogEntryV1[] = Object.freeze([
  Object.freeze({ id: MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, canonicalProducer: 'project-checkout-removal',
    sourceProducers: Object.freeze(['project-checkout-removal'] as const),
    payloadType: 'MachineWorktreeRemovedHostEventV1', privacy: 'machine',
    allowedScopes: Object.freeze(['machine'] as const), realm: 'daemon', disposition: 'public' }),
  Object.freeze({ id: PROJECT_SCRIPT_FAILED_HOST_EVENT_V1, canonicalProducer: 'project-script-settlement',
    sourceProducers: Object.freeze(['project-script-settlement'] as const),
    payloadType: 'ProjectScriptFailedObservationV1', privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const), realm: 'daemon', disposition: 'public' }),
  Object.freeze({ id: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, canonicalProducer: 'machine-service-transition',
    sourceProducers: Object.freeze(['backup-run-settlement', 'machine-vitals-transition'] as const),
    payloadType: 'MachineServiceObservationV1', privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const), realm: 'daemon', disposition: 'public' }),
  ...ALL_HOST_SEMANTIC_EVENT_KINDS_V1.map((semanticKind): RuntimeHostEventCatalogEntryV1 => Object.freeze({
    id: `${HAPPIER_RUNTIME_HOST_EVENT_PREFIX_V1}${semanticKind}`,
    semanticKind,
    canonicalProducer: 'centralized-host-session-runtime',
    sourceProducers: Object.freeze(['agent-session-runtime-event'] as const),
    payloadType: 'HostSemanticEventV1',
    privacy: 'session',
    allowedScopes: Object.freeze(['current-session', 'session'] as const),
    realm: 'daemon',
    disposition: 'public',
  })),
  Object.freeze({
    id: HAPPIER_AUTOMATION_RUN_STATE_CHANGED_HOST_EVENT_ID_V1,
    canonicalProducer: 'automation-run-transition',
    sourceProducers: Object.freeze(['automation-run-transition'] as const),
    payloadType: 'AutomationRunStateChangedHostEventV1',
    privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const),
    realm: 'daemon',
    disposition: 'public',
  }),
  Object.freeze({
    id: HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1,
    canonicalProducer: 'account-change-feed',
    sourceProducers: Object.freeze(['account-change-feed'] as const),
    payloadType: 'AutomationEventSourcesInvalidatedHostEventV1',
    privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const),
    realm: 'daemon',
    disposition: 'public',
  }),
  Object.freeze({
    id: HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1,
    canonicalProducer: 'account-change-feed',
    sourceProducers: Object.freeze(['account-change-feed'] as const),
    payloadType: 'DiscussionInvalidatedHostEventV1',
    privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const),
    realm: 'daemon',
    disposition: 'public',
  }),
  Object.freeze({
    id: HAPPIER_HEALTH_CHECK_HEARTBEAT_RECEIVED_HOST_EVENT_ID_V1,
    canonicalProducer: 'webhook-receipt', sourceProducers: Object.freeze(['webhook-receipt'] as const),
    payloadType: 'HealthCheckHeartbeatReceivedHostEventV1', privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const), realm: 'daemon', disposition: 'public',
  }),
  Object.freeze({ id: HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1,
    canonicalProducer: 'deployment-receipt-transition', sourceProducers: Object.freeze(['account-change-feed'] as const),
    payloadType: 'DeploymentReceiptInvalidatedHostEventV1', privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const), realm: 'daemon', disposition: 'public',
  }),
  Object.freeze({ id: HAPPIER_ACCOUNT_ENTITIES_INVALIDATED_HOST_EVENT_ID_V1,
    canonicalProducer: 'account-change-feed', sourceProducers: Object.freeze(['account-change-feed'] as const),
    payloadType: 'AccountEntitiesInvalidatedHostEventV1', privacy: 'account',
    allowedScopes: Object.freeze(['account'] as const), realm: 'daemon', disposition: 'public',
  }),
]);

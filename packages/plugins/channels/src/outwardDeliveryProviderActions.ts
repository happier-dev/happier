import type {
  ConversationDeliveryInputV1,
  ConversationDeliveryReconcileInputV1,
  ConversationDeliveryReplyContextV1,
  ConversationDeliveryResultV1,
} from '@happier-dev/channels-protocol/v1';
import {
  ConversationBindingTargetV1Schema,
  ConversationDeliveryInputV1Schema,
  ConversationDeliveryReconcileInputV1Schema,
  ConversationDeliveryResultV1Schema,
  deliverConversationTextChunksV1,
} from '@happier-dev/channels-protocol/v1';
import { isPluginError, type TargetedContributionsService } from '@happier-dev/plugin-sdk';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
  isPluginActionHandlerInvocationNotStartedAdvisory,
  type AdmittedTargetedOperationExecutionHandle,
  type ActionsService,
  type PluginMachineExecutionRoutingV1,
} from '@happier-dev/plugin-sdk/actions';
import { isConversationDeliveryAutomaticTerminal } from './deliveryCustody.js';
import { resolveConversationReplyEndpoint } from './bindingEndpoints.js';
import { classifySupervisorFailure, type SupervisorFailureClassification } from './supervisorFailure.js';
import { ConversationProviderContributionNotCurrentError, readCurrentProviderContributionForPersistedSelection } from './providerContributions.js';
import { getConversationConnectionExecutionRouting } from './connectionLifecycle.js';
import type {
  ConversationSessionProjectionBinding,
  ConversationSessionProjectionSource,
} from './sessionProjection.js';
import { createConversationSessionProjectionFrontierRowId } from './sessionProjection.js';
import type { ConversationDiscussionProjectionBinding, ConversationDiscussionProjectionSource } from './discussionProjection.js';
import {
  type ChannelStateCollection,
  type StoredCollectionRow,
  type ConversationOutwardDeliveryProviderInvocationResult,
  loadConversationAccountLocalBindingPolicyModule,
  deriveConversationOutwardDeliveryCustodyId,
  hasRetainedConversationOutwardDeliveryContent,
  readConnectionFacts,
  readBindingFacts,
  checkConversationOutwardDeliveryRouteCurrentness,
  normalizeConversationOutwardDeliveryCurrentnessResult,
  isConversationOutwardDeliveryPreEffectSuppression,
  redriveConversationOutwardDelivery,
  deliverConversationOutwardDelivery,
  reconcileConversationOutwardDeliveryAttempt,
  type ConversationOutwardDeliveryAuthority,
  type ConversationOutwardDeliveryCurrentnessResult,
  type ConversationOutwardDeliveryRecord,
  type ConversationOutwardDeliveryStore,
  type ConversationOutwardDeliveryObligation,
  type ConversationOutboundTextLimit,
  type ConversationOutwardDeliveryResult,
  type ConversationOutwardDeliveryRecoveryResult,
} from './outwardDelivery.js';

type ConversationAccountLocalBindingPolicyModule = Awaited<ReturnType<typeof loadConversationAccountLocalBindingPolicyModule>>;

type ConversationOutwardDeliveryProviderActionInvocation = Readonly<{
  action: AdmittedTargetedOperationExecutionHandle<JsonValue, ConversationDeliveryResultV1>;
  input: ConversationDeliveryInputV1 | ConversationDeliveryReconcileInputV1;
  expectedExecutionRouting: PluginMachineExecutionRoutingV1;
  outboundTextLimit?: ConversationOutboundTextLimit;
}>;

type ConversationOutwardDeliveryProviderActionBoundary = Readonly<{
  authority: ConversationOutwardDeliveryAuthority;
  invoke(signal: AbortSignal): Promise<ConversationOutwardDeliveryProviderInvocationResult>;
}>;

/**
 * Builds the provider Action input from the same connection snapshot that just
 * passed canonical route currentness. The raw provider config remains opaque
 * to Channels but is admitted by the public provider Action schema before
 * dispatch. No provider callback can choose a target or origin itself.
 */
async function prepareConversationOutwardDeliveryProviderActionInvocation(input: Readonly<{
  stateCollection: ChannelStateCollection;
  targetedContributions: TargetedContributionsService;
  record: ConversationOutwardDeliveryRecord;
  signal: AbortSignal;
  operation: 'deliver' | 'reconcile';
  admittedConnectionRow?: StoredCollectionRow | null;
  admittedBindingRow?: StoredCollectionRow | null;
}>): Promise<
  | Readonly<{ kind: 'ready'; invocation: ConversationOutwardDeliveryProviderActionInvocation }>
  | ConversationOutwardDeliveryCurrentnessResult
> {
  if (!hasRetainedConversationOutwardDeliveryContent(input.record.obligation)) {
    return { kind: 'suppressed', reason: 'currentnessUnavailable' };
  }
  const currentness = await checkConversationOutwardDeliveryRouteCurrentness({
    stateCollection: input.stateCollection,
    signal: input.signal,
    obligation: input.record.obligation,
    operation: input.operation,
    ...(input.admittedConnectionRow === undefined ? {} : { admittedConnectionRow: input.admittedConnectionRow }),
    ...(input.admittedBindingRow === undefined ? {} : { admittedBindingRow: input.admittedBindingRow }),
  });
  if (currentness.kind !== 'current') return normalizeConversationOutwardDeliveryCurrentnessResult(currentness);
  const provider = currentness.connection.providerAction;
  // A sent copy can list every intended recipient, including refused ones.
  // A lookup cannot settle a multi-recipient start from a direct endpoint.
  if (input.operation === 'reconcile' && input.record.obligation.endpoint.kind === 'direct'
    && (input.record.obligation.newThread?.recipients.length ?? 0) > 1) {
    return { kind: 'suppressed', reason: 'currentnessUnavailable' };
  }
  const contribution = await readCurrentProviderContributionForPersistedSelection({
    context: {
      targetedContributions: input.targetedContributions,
      signal: input.signal,
    },
    providerPluginId: provider.providerPluginId,
    providerContributionSelection: provider.providerContributionSelection,
  }).catch((error: unknown) => {
    if (error instanceof ConversationProviderContributionNotCurrentError) return null;
    throw error;
  });
  if (contribution === null) return { kind: 'suppressed', reason: 'providerGenerationRetired' };
  if (input.operation === 'deliver' && contribution.descriptor?.answersOnly === true
    && input.record.obligation.replyContext === undefined && input.record.obligation.newThread === undefined) {
    return { kind: 'suppressed', reason: 'noMessageToAnswer' };
  }
  const action = input.operation === 'deliver'
    ? contribution.operations.messageDeliver
    : contribution.operations.deliveryReconcile;
  if (action === undefined) return { kind: 'suppressed', reason: 'currentnessUnavailable' };
  const providerConnection = {
    v: 1,
    connectionId: input.record.obligation.connectionId,
    providerConnectionKey: provider.providerConnectionKey,
    providerConfigVersion: provider.providerConfigVersion,
    providerConfig: provider.providerConfig,
    credentialRef: currentness.connection.credentialRef,
  };
  const actionInput = input.operation === 'deliver'
    ? ConversationDeliveryInputV1Schema.safeParse({
      ...providerConnection,
      endpoint: input.record.obligation.endpoint,
      content: input.record.obligation.content,
      ...(input.record.obligation.newThread === undefined ? {} : { newThread: input.record.obligation.newThread }),
      deliveryKey: input.record.obligation.deliveryKey,
      ...(input.record.obligation.replyContext === undefined
        ? {}
        : { replyContext: input.record.obligation.replyContext }),

      linkPreviewPolicy: input.record.obligation.linkPreviewPolicy,
    })
    : ConversationDeliveryReconcileInputV1Schema.safeParse({
      ...providerConnection,
      endpoint: input.record.obligation.endpoint,
      deliveryKey: input.record.obligation.deliveryKey,
    });
  if (!actionInput.success) return { kind: 'suppressed', reason: 'currentnessUnavailable' };
  return {
    kind: 'ready',
    invocation: {
      action,
      input: actionInput.data,
      expectedExecutionRouting: getConversationConnectionExecutionRouting(currentness.connection.transportOrigin, provider.providerPluginId),
      ...(currentness.connection.outboundTextLimit === undefined
        ? {} : { outboundTextLimit: currentness.connection.outboundTextLimit }),
    },
  };
}

function createConversationOutwardDeliveryProviderActionBoundary(input: Readonly<{
  stateCollection: ChannelStateCollection;
  targetedContributions: TargetedContributionsService;
  actions: ActionsService;
  operation: 'deliver' | 'reconcile';
  admittedConnectionRow?: StoredCollectionRow | null;
  admittedBindingRow?: StoredCollectionRow | null;
}>): ConversationOutwardDeliveryProviderActionBoundary {
  let invocation: ConversationOutwardDeliveryProviderActionInvocation | undefined;
  let consumedAdmittedRows = false;
  return {
    authority: {
      async checkCurrentness(check) {
        invocation = undefined;
        const useAdmittedRows = !consumedAdmittedRows;
        consumedAdmittedRows = true;
        const prepared = await prepareConversationOutwardDeliveryProviderActionInvocation({
          stateCollection: input.stateCollection,
          targetedContributions: input.targetedContributions,
          record: check.record,
          signal: check.signal,
          operation: input.operation,
          ...(useAdmittedRows && input.admittedConnectionRow !== undefined
            ? { admittedConnectionRow: input.admittedConnectionRow } : {}),
          ...(useAdmittedRows && input.admittedBindingRow !== undefined
            ? { admittedBindingRow: input.admittedBindingRow } : {}),
        });
        if (prepared.kind !== 'ready') return prepared;
        invocation = prepared.invocation;
        return { kind: 'current' };
      },
    },
    async invoke(signal) {
      const current = invocation;
      if (current === undefined) return { kind: 'outcomeUnknown' };
      const invoke = async (
        target: ConversationOutwardDeliveryProviderActionInvocation,
        actionInput: typeof target.input,
      ): Promise<ConversationDeliveryResultV1 & Readonly<{ failureCause?: SupervisorFailureClassification }>> => {
        try {
          const execution = await input.actions.executeAdmittedTargetedOperationWithExecutionOrigin(
            target.action, actionInput, { signal, expectedExecutionRouting: target.expectedExecutionRouting },
          );
          // The host checks routing once, before the effect, and reports the settled result.
          const result = ConversationDeliveryResultV1Schema.safeParse(execution.result);
          return result.success ? result.data : { kind: 'outcomeUnknown' };
        } catch (error) {
          // A missing delivery handler proves no send started. A missing
          // reconciliation handler says nothing about the earlier send.
          const result: ConversationDeliveryResultV1 = input.operation === 'deliver' && isPluginActionHandlerInvocationNotStartedAdvisory(error)
            ? { kind: 'notDelivered', retry: 'safe' }
            : { kind: 'outcomeUnknown' };
          return { ...result, failureCause: classifySupervisorFailure(error) };
        }
      };
      if (!('content' in current.input)) return await invoke(current, current.input);
      let failureCause: SupervisorFailureClassification | undefined;
      const result = await deliverConversationTextChunksV1({
        delivery: current.input,
        ...(current.outboundTextLimit === undefined ? {} : { limit: current.outboundTextLimit }),
        signal,
        async deliver(chunk) {
          const result = await invoke(current, chunk);
          failureCause = result.failureCause;
          return result;
        },
      });
      return failureCause === undefined ? result : { ...result, failureCause };
    },
  };
}

/**
 * Executes an already-admitted custody row through the one provider Action
 * boundary. It retains the exact persisted obligation and cannot synthesize a
 * delivery key, route, or fallback send on restart.
 */
export async function redriveConversationOutwardDeliveryThroughProviderAction(input: Readonly<{
  stateCollection: ChannelStateCollection;
  targetedContributions: TargetedContributionsService;
  actions: ActionsService;
  store: ConversationOutwardDeliveryStore;
  record: ConversationOutwardDeliveryRecord;
  attemptId: string;
  now: () => number;
  signal: AbortSignal;
}>): Promise<ConversationOutwardDeliveryResult> {
  if (!hasRetainedConversationOutwardDeliveryContent(input.record.obligation)) {
    return isConversationDeliveryAutomaticTerminal(input.record.custody)
      ? { kind: 'settled', custody: input.record.custody }
      : { kind: 'notAttempted', reason: 'invalidRow' };
  }
  const boundary = createConversationOutwardDeliveryProviderActionBoundary({
    stateCollection: input.stateCollection,
    targetedContributions: input.targetedContributions,
    actions: input.actions,
    operation: 'deliver',
  });
  return await redriveConversationOutwardDelivery({
    store: input.store,
    record: input.record,
    attemptId: input.attemptId,
    now: input.now,
    signal: input.signal,
    authority: boundary.authority,
    deliver: async ({ signal }) => await boundary.invoke(signal),
  });
}

/** Fresh source producers share the exact provider Action/currentness boundary. */
export async function deliverConversationOutwardDeliveryThroughProviderAction(input: Readonly<{
  stateCollection: ChannelStateCollection;
  targetedContributions: TargetedContributionsService;
  actions: ActionsService;
  store: ConversationOutwardDeliveryStore;
  obligation: ConversationOutwardDeliveryObligation;
  outboundTextLimit?: ConversationOutboundTextLimit;
  admittedConnectionRow?: StoredCollectionRow | null;
  admittedBindingRow?: StoredCollectionRow | null;
  attemptId: string;
  now: () => number;
  signal: AbortSignal;
}>): Promise<ConversationOutwardDeliveryResult> {
  const boundary = createConversationOutwardDeliveryProviderActionBoundary({
    stateCollection: input.stateCollection,
    targetedContributions: input.targetedContributions,
    actions: input.actions,
    operation: 'deliver',
    ...(input.admittedConnectionRow === undefined ? {} : { admittedConnectionRow: input.admittedConnectionRow }),
    ...(input.admittedBindingRow === undefined ? {} : { admittedBindingRow: input.admittedBindingRow }),
  });
  return await deliverConversationOutwardDelivery({
    store: input.store,
    obligation: input.obligation,
    outboundTextLimit: input.outboundTextLimit,
    attemptId: input.attemptId,
    now: input.now,
    signal: input.signal,
    authority: boundary.authority,
    deliver: async ({ signal }) => await boundary.invoke(signal),
  });
}

/**
 * Session and Discussion projections reach custody only here. It re-reads the
 * current binding to construct the binding-scoped authority arm, derives the
 * bounded external delivery key from the incumbent opaque custody identity,
 * and then enters the same provider/currentness path as every other source.
 */
export async function deliverConversationSessionProjectionOutwardDelivery(input: Readonly<{
  stateCollection: ChannelStateCollection;
  targetedContributions: TargetedContributionsService;
  actions: ActionsService;
  store: ConversationOutwardDeliveryStore;
  binding: ConversationSessionProjectionBinding | ConversationDiscussionProjectionBinding;
  frontierRowRevision: number;
  source: ConversationSessionProjectionSource | ConversationDiscussionProjectionSource;
  content: string;
  replyContext?: ConversationDeliveryReplyContextV1;
  admittedConnectionRow?: StoredCollectionRow | null;
  attemptId: string;
  now: () => number;
  signal: AbortSignal;
}>): Promise<ConversationOutwardDeliveryResult> {
  if (input.signal.aborted) return { kind: 'notAttempted', reason: 'cancelled' };
  let accountLocalBindingPolicy: ConversationAccountLocalBindingPolicyModule;
  try {
    accountLocalBindingPolicy = await loadConversationAccountLocalBindingPolicyModule();
  } catch (error) {
    return { kind: 'notAttempted', reason: 'custodyUnavailable', failureCause: classifySupervisorFailure(error) };
  }
  let bindingRow: StoredCollectionRow | null;
  try {
    bindingRow = await input.stateCollection.get(input.binding.bindingId, {
      signal: input.signal,
    }) as unknown as StoredCollectionRow | null;
  } catch (error) {
    return {
      kind: 'notAttempted',
      reason: input.signal.aborted ? 'cancelled' : 'custodyUnavailable',
      failureCause: classifySupervisorFailure(error),
    };
  }
  if (bindingRow === null) return { kind: 'notAttempted', reason: 'custodyChangedBeforeAttempt' };
  let binding: ReturnType<typeof readBindingFacts>;
  try {
    binding = readBindingFacts({ accountLocalBindingPolicy, row: bindingRow, bindingId: input.binding.bindingId });
  } catch (error) {
    if (isPluginError(error) && error.code === 'channels_binding_target_unavailable') {
      return { kind: 'notAttempted', reason: 'custodyChangedBeforeAttempt', failureCause: classifySupervisorFailure(error) };
    }
    throw error;
  }
  const target = binding === null
    ? { success: false as const }
    : ConversationBindingTargetV1Schema.safeParse(binding.target);
  const matchesTarget = target.success && (
    (target.data.kind === 'session' && input.source.kind === 'sessionProjection'
      && 'sessionId' in input.binding.target
      && target.data.sessionId === input.binding.target.sessionId
      && target.data.sessionId === input.source.sessionId
      && target.data.policy.deliveryMode === input.binding.target.deliveryMode)
    || (target.data.kind === 'discussion' && input.source.kind === 'discussionProjection'
      && 'discussionId' in input.binding.target
      && target.data.discussionId === input.binding.target.discussionId
      && target.data.discussionId === input.source.discussionId
      && target.data.policy.deliveryMode === input.binding.target.deliveryMode));
  if (binding === null
    || !matchesTarget
    || binding.connectionId !== input.binding.connectionId
    || binding.linkPreviewPolicy === undefined) {
    return { kind: 'notAttempted', reason: 'custodyChangedBeforeAttempt' };
  }
  let connectionRow: StoredCollectionRow | null;
  if (input.admittedConnectionRow !== undefined) {
    connectionRow = input.admittedConnectionRow;
  } else {
    try {
      connectionRow = await input.stateCollection.get(binding.connectionId, {
        signal: input.signal,
      }) as unknown as StoredCollectionRow | null;
    } catch (error) {
      return {
        kind: 'notAttempted',
        reason: input.signal.aborted ? 'cancelled' : 'custodyUnavailable',
        failureCause: classifySupervisorFailure(error),
      };
    }
  }
  if (connectionRow === null) return { kind: 'notAttempted', reason: 'connectionUnavailable' };
  const connection = readConnectionFacts({
    accountLocalBindingPolicy,
    row: connectionRow,
    connectionId: binding.connectionId,
  });
  if (connection === null) {
    return { kind: 'notAttempted', reason: 'connectionCorrupt' };
  }
  // Content reads may outlive unlink and reattach of this deterministic ID.
  // The existing frontier revision admits this page without rejecting harmless
  // binding edits. Work admitted here may finish across a later unlink.
  try {
    const frontier = await input.stateCollection.get(createConversationSessionProjectionFrontierRowId(input.binding.bindingId), {
      signal: input.signal,
    });
    if (frontier === null || frontier.revision !== input.frontierRowRevision) {
      return { kind: 'notAttempted', reason: 'custodyChangedBeforeAttempt' };
    }
  } catch (error) {
    return { kind: 'notAttempted', reason: input.signal.aborted ? 'cancelled' : 'custodyUnavailable', failureCause: classifySupervisorFailure(error) };
  }
  const provisional: ConversationOutwardDeliveryObligation = {
    connectionId: binding.connectionId,
    bindingId: input.binding.bindingId,
    routeAuthority: { bindingAuthorityEpoch: binding.authorityEpoch },
    source: input.source,
    endpoint: resolveConversationReplyEndpoint(binding.endpoint, input.replyContext),
    content: { text: input.content },
    ...(input.replyContext === undefined ? {} : { replyContext: input.replyContext }),
    // The persistent identity deliberately excludes this derived public key.
    deliveryKey: 'channels:delivery:v1:pending',

    linkPreviewPolicy: binding.linkPreviewPolicy,
  };
  const custodyId = await deriveConversationOutwardDeliveryCustodyId({
    routingIdentityKey: connection.routingIdentityKey,
    obligation: provisional,
  });
  if (custodyId === null) return { kind: 'notAttempted', reason: 'connectionCorrupt' };
  return await deliverConversationOutwardDeliveryThroughProviderAction({
    stateCollection: input.stateCollection,
    targetedContributions: input.targetedContributions,
    actions: input.actions,
    store: input.store,
    obligation: {
      ...provisional,
      deliveryKey: `channels:delivery:v1:${custodyId}`,
    },
    outboundTextLimit: connection.outboundTextLimit,
    admittedConnectionRow: connectionRow,
    admittedBindingRow: bindingRow,
    attemptId: input.attemptId,
    now: input.now,
    signal: input.signal,
  });
}

/**
 * Reconciles one retained attempt through its owning provider Action. Like
 * redrive, this has no provider-specific recovery path outside the canonical
 * custody state machine; an unavailable optional reconciliation settles as
 * outcome-unknown rather than issuing a second message delivery.
 */
export async function reconcileConversationOutwardDeliveryAttemptThroughProviderAction(input: Readonly<{
  stateCollection: ChannelStateCollection;
  targetedContributions: TargetedContributionsService;
  actions: ActionsService;
  store: ConversationOutwardDeliveryStore;
  record: ConversationOutwardDeliveryRecord;
  now: () => number;
  signal: AbortSignal;
}>): Promise<ConversationOutwardDeliveryRecoveryResult> {
  const boundary = createConversationOutwardDeliveryProviderActionBoundary({
    stateCollection: input.stateCollection,
    targetedContributions: input.targetedContributions,
    actions: input.actions,
    operation: 'reconcile',
  });
  return await reconcileConversationOutwardDeliveryAttempt({
    store: input.store,
    record: input.record,
    now: input.now,
    signal: input.signal,
    authority: boundary.authority,
    reconcile: async ({ signal }) => {
      const invocation = await boundary.invoke(signal);
      // Recovery follows an earlier attempting send. Even when this optional
      // reconciliation Action cannot start, that prior provider effect remains
      // ambiguous and must not be rewritten as a no-effect suppression.
      return isConversationOutwardDeliveryPreEffectSuppression(invocation)
        ? { kind: 'outcomeUnknown' }
        : invocation;
    },
  });
}


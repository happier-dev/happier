import type {
  ConversationDeliveryLinkPreviewPolicyV1,
  ConversationDeliveryReplyContextV1,
  ConversationResolvedEndpointV1,
} from '@happier-dev/channels-protocol/v1';
import {
  CONVERSATION_DELIVERY_LINK_PREVIEW_POLICIES_V1,
  ConversationBindingIdV1Schema,
  ConversationConnectionIdV1Schema,
  ConversationDeliveryReplyContextV1Schema,
  ConversationResolvedEndpointV1Schema,
} from '@happier-dev/channels-protocol/v1';
import {
  AutomationResultDeliveryInputV1Schema,
  type AutomationResultDeliveryInputV1,
  type AutomationResultDeliveryResultV1,
  type AutomationResultDeliverySourceV1,
} from '@happier-dev/plugin-sdk/automations';
import type { PluginInvocationCaller, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createProtocolStoredReadSchema, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
} from './collections.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import { conversationRetryDelayMs } from './retryBackoff.js';
import {
  admitConversationOutwardDeliveryReady,
  createConversationOutwardDeliveryCollectionStore,
  deliverConversationOutwardDelivery,
  type ConversationOutwardDeliveryObligation,
  type ConversationOutwardDeliveryResult,
  type ConversationOutwardDeliverySuppressionReason,
} from './outwardDelivery.js';

type AutomationResultRoute = Readonly<{
  connectionId: string;
  endpoint: ConversationResolvedEndpointV1;
  linkPreviewPolicy: ConversationDeliveryLinkPreviewPolicyV1;
}>;

export type ConversationAutomationResultRouteV1 = AutomationResultRoute & (
  | Readonly<{ bindingId: string; replyContext: ConversationDeliveryReplyContextV1 }>
  | Readonly<{ bindingId?: undefined; replyContext?: undefined }>
);

type ResultDeliveryOrigin = 'conversation' | 'hostedSchedule';
type HostedScheduleCaller = Readonly<{
  kind: 'automationRun';
  automationId: string;
  runId: string;
  cause: Readonly<{ kind: 'trigger'; triggerKind: 'schedule' }>;
}>;

type AutomationTextResultDeliveryInputV1 = AutomationResultDeliveryInputV1 & Readonly<{
  result: Extract<AutomationResultDeliveryInputV1['result'], Readonly<{ kind: 'text' }>>;
}>;

export type PreparedConversationAutomationResultDelivery = Readonly<{
  kind: 'prepared';
  input: AutomationTextResultDeliveryInputV1;
  route: ConversationAutomationResultRouteV1;
  source: AutomationResultDeliverySourceV1;
}>;

export type ConversationAutomationResultDeliveryPreparation =
  | PreparedConversationAutomationResultDelivery
  | Readonly<{
    kind: 'blocked';
    code: 'contractIncompatible' | 'invalidCustodyRequest' | 'unauthorizedCaller';
  }>;

const positiveSafeIntegerSchema = defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const resultRouteFields = {
  v: defineProtocolLiteral(1),
  connectionId: ConversationConnectionIdV1Schema,
  endpoint: ConversationResolvedEndpointV1Schema,
  linkPreviewPolicy: defineProtocolUnion([
    defineProtocolLiteral(CONVERSATION_DELIVERY_LINK_PREVIEW_POLICIES_V1[0]),
    defineProtocolLiteral(CONVERSATION_DELIVERY_LINK_PREVIEW_POLICIES_V1[1]),
  ]),
};
// Automation persists this provider-private route as opaque JSON. Retained
// conversation routes can contain retired fields.
const storedAutomationResultRouteSchema = createProtocolStoredReadSchema(defineProtocolObject({
  ...resultRouteFields,
  kind: defineProtocolLiteral('conversationAutomationResultDelivery'),
  bindingId: ConversationBindingIdV1Schema,
  bindingRevision: positiveSafeIntegerSchema.optional(),
  connectionAuthorityEpoch: positiveSafeIntegerSchema.optional(),
  bindingAuthorityEpoch: positiveSafeIntegerSchema.optional(),
  reply: defineProtocolObject({
    providerMessageId: defineProtocolString(),
  }, { policy: 'closed' }),
}, { policy: 'closed' }));
const scheduledHostedResultRouteSchema = defineProtocolObject({
  ...resultRouteFields,
  kind: defineProtocolLiteral('scheduledHostedAutomationResultDelivery'),
}, { policy: 'closed' });

function isExactAutomationRunCaller(input: Readonly<{
  caller: PluginInvocationCaller | HostedScheduleCaller | undefined;
  automationId: string;
  runId: string;
  origin: ResultDeliveryOrigin;
}>): boolean {
  const { caller } = input;
  if (caller?.kind !== 'automationRun'
    || caller.automationId !== input.automationId || caller.runId !== input.runId) return false;
  const { cause } = caller;
  return input.origin === 'hostedSchedule'
    ? cause.kind === 'trigger' && cause.triggerKind === 'schedule'
    : cause.kind === 'conversation';
}

function readRoute(opaqueContext: unknown, origin: ResultDeliveryOrigin): ConversationAutomationResultRouteV1 | undefined {
  if (origin === 'hostedSchedule') {
    const parsed = scheduledHostedResultRouteSchema.safeParse(opaqueContext);
    if (!parsed.success) return undefined;
    const { connectionId, endpoint, linkPreviewPolicy } = parsed.data;
    return { connectionId, endpoint, linkPreviewPolicy };
  }

  const parsed = storedAutomationResultRouteSchema.safeParse(opaqueContext);
  if (!parsed.success) return undefined;
  const { connectionId, bindingId, endpoint, reply, linkPreviewPolicy } = parsed.data;
  const replyContext = ConversationDeliveryReplyContextV1Schema.safeParse({ replyToMessageId: reply.providerMessageId });
  if (!replyContext.success) return undefined;
  return { connectionId, bindingId, endpoint, replyContext: replyContext.data, linkPreviewPolicy };
}

function matchesOuterAutomationResultSource(input: Readonly<{
  source: AutomationResultDeliverySourceV1;
  handoffId: string;
  runId: string;
  automationId: string;
}>): boolean {
  return input.source.automationRunId === input.runId
    && input.source.resultId === input.handoffId
    && input.source.automationId === input.automationId;
}

/**
 * Validates only the immutable host/Automation and Channels admission seam.
 * It neither reads Account state nor creates custody; C4 owns those effects.
 */
export function prepareConversationAutomationResultDelivery(input: Readonly<{
  input: unknown;
  caller?: PluginInvocationCaller | HostedScheduleCaller;
  origin?: ResultDeliveryOrigin;
}>): ConversationAutomationResultDeliveryPreparation {
  const origin = input.origin ?? 'conversation';
  const parsedInput = AutomationResultDeliveryInputV1Schema.safeParse(input.input);
  if (!parsedInput.success) return { kind: 'blocked', code: 'invalidCustodyRequest' };
  const admitted = parsedInput.data;
  if (!isExactAutomationRunCaller({
    caller: input.caller,
    automationId: admitted.automationId,
    runId: admitted.runId,
    origin,
  })) return { kind: 'blocked', code: 'unauthorizedCaller' };
  if (!matchesOuterAutomationResultSource(admitted)) {
    return { kind: 'blocked', code: 'invalidCustodyRequest' };
  }
  const result = admitted.result;
  if (result.kind !== 'text') {
    return { kind: 'blocked', code: 'contractIncompatible' };
  }
  if (result.text.length === 0) {
    return { kind: 'blocked', code: 'invalidCustodyRequest' };
  }
  const route = readRoute(admitted.opaqueContext, origin);
  if (route === undefined) return { kind: 'blocked', code: 'invalidCustodyRequest' };

  return {
    kind: 'prepared',
    input: { ...admitted, result },
    route,
    source: admitted.source,
  };
}

function resultForSuppressedCustody(
  reason: ConversationOutwardDeliverySuppressionReason,
): AutomationResultDeliveryResultV1 {
  if (reason === 'bindingDisabled' || reason === 'connectionDisabled') {
    return { kind: 'suppressed', reason: 'bindingDisabled' };
  }
  if (reason === 'audienceChanged') {
    return { kind: 'suppressed', reason: 'audienceRevoked' };
  }
  return { kind: 'suppressed', reason: 'bindingDeleted' };
}

function automationResultObligation(admission: PreparedConversationAutomationResultDelivery): ConversationOutwardDeliveryObligation {
  return {
    connectionId: admission.route.connectionId,
    ...(admission.route.bindingId === undefined ? {} : { bindingId: admission.route.bindingId }),
    routeAuthority: {},
    source: admission.source,
    endpoint: admission.route.endpoint,
    content: { text: admission.input.result.text },
    deliveryKey: `automation:${admission.source.resultId}`,
    ...(admission.route.replyContext === undefined ? {} : { replyContext: admission.route.replyContext }),
    linkPreviewPolicy: admission.route.linkPreviewPolicy,
  };
}

/** Deliver an admitted Home schedule result through its scoped outward custody. */
export async function deliverHostedScheduledAutomationResult(request: Readonly<{
  input: unknown;
  caller: HostedScheduleCaller;
  delivery: Omit<Parameters<typeof deliverConversationOutwardDelivery>[0], 'obligation' | 'retainedRecord'>;
}>): Promise<ConversationOutwardDeliveryResult | Extract<ConversationAutomationResultDeliveryPreparation, { kind: 'blocked' }>> {
  const admission = prepareConversationAutomationResultDelivery({
    input: request.input,
    caller: request.caller,
    origin: 'hostedSchedule',
  });
  if (admission.kind === 'blocked') return admission;
  return await deliverConversationOutwardDelivery({ ...request.delivery, obligation: automationResultObligation(admission) });
}

/**
 * The registered Automation Action accepts only a sealed route/source into C4
 * custody. It never reads a Run, Automation, or binding to construct source
 * facts, and it deliberately leaves all provider effects to the supervisor.
 */
export async function deliverConversationAutomationResultForInvocation(
  input: unknown,
  context: PluginInvocationContext,
): Promise<AutomationResultDeliveryResultV1> {
  const admission = prepareConversationAutomationResultDelivery({
    input,
    caller: context.caller,
  });
  if (admission.kind === 'blocked') return admission;

  const stateCollection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const accepted = await admitConversationOutwardDeliveryReady({
    stateCollection,
    store: createConversationOutwardDeliveryCollectionStore({
      stateCollection,
      deliveriesCollection: requireChannelsAccountStorage(context).collection(CHANNEL_DELIVERIES_COLLECTION),
      signal: context.signal,
    }),
    obligation: automationResultObligation(admission),
    signal: context.signal,
  });
  if (accepted.kind === 'accepted') {
    return { kind: 'accepted', custodyId: accepted.custodyId };
  }
  if (accepted.kind === 'retired') return accepted;
  if (accepted.kind === 'suppressed') return resultForSuppressedCustody(accepted.reason);
  if (accepted.kind === 'invalid') return { kind: 'blocked', code: 'invalidCustodyRequest' };
  return {
    kind: 'retry',
    retryAfterMs: conversationRetryDelayMs(1),
    code: 'temporarilyUnavailable',
  };
}

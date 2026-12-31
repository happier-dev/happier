import { createHash } from 'node:crypto';

import {
  CONVERSATION_DELIVERY_LINK_PREVIEW_POLICIES_V1,
  ConversationBindingIdV1Schema,
  ConversationConnectionIdV1Schema,
  ConversationDeliveryReplyContextV1Schema,
  ConversationResolvedEndpointV1Schema,
  ReadChannelAnswerRouteInputV1Schema,
  ReadChannelAnswerRouteResultV1Schema,
  SendChannelAnswerFactsV1Schema,
  SendChannelAnswerInputV1Schema,
  type SendChannelAnswerPreviewV1,
  type SendChannelAnswerResultV1,
} from '@happier-dev/channels-protocol/v1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import {
  ConversationCollectionRowRevisionV1ProtocolSchema,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { SessionIdSchema } from '@happier-dev/plugin-sdk/sessions';

import {
  asChannelStateRow,
  isChannelStateJsonRecord,
  ownChannelStateValue,
  projectConversationConnectionManagementRow,
  readConversationBindingEndpointName,
  readConversationBindingParentEligibility,
  readConversationBindingUpdateRow,
  readConversationConnectionSenderNames,
  readConversationSessionBindingRows,
} from './accountLocalBindingPolicy.js';
import { resolveConversationReplyEndpoint } from './bindingEndpoints.js';
import { readCurrentConversationProviderDisplayName } from './providerContributions.js';
import { CHANNEL_DELIVERIES_COLLECTION, CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { readConversationSessionInputReplyRelations } from './ingress.js';
import { EXTERNAL_SHAREABLE_TRANSCRIPT_PAGE_LIMIT } from './sessionProjection.js';
import { admitConversationOutwardDeliveryReady, createConversationOutwardDeliveryCollectionStore } from './outwardDelivery.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';

const RetainedSessionAnswerPreviewSchema = defineProtocolObject({
  from: defineProtocolObject({ accountName: defineProtocolString({ minLength: 1 }).nullable(), ownerName: defineProtocolString({ minLength: 1 }).nullable() }, { policy: 'closed' }),
  to: defineProtocolObject({ conversationName: defineProtocolString({ minLength: 1 }).nullable() }, { policy: 'closed' }),
  facts: SendChannelAnswerFactsV1Schema,
}, { policy: 'closed' });

const RetainedSessionAnswerSchema = defineProtocolObject({
  sessionId: SessionIdSchema,
  connectionId: ConversationConnectionIdV1Schema,
  bindingId: ConversationBindingIdV1Schema,
  bindingRevision: ConversationCollectionRowRevisionV1ProtocolSchema,
  connectionAuthorityEpoch: defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  endpoint: ConversationResolvedEndpointV1Schema,
  linkPreviewPolicy: defineProtocolUnion([
    defineProtocolLiteral(CONVERSATION_DELIVERY_LINK_PREVIEW_POLICIES_V1[0]),
    defineProtocolLiteral(CONVERSATION_DELIVERY_LINK_PREVIEW_POLICIES_V1[1]),
  ]),
  replyContext: ConversationDeliveryReplyContextV1Schema.optional(),
  answer: RetainedSessionAnswerPreviewSchema,
}, { policy: 'closed' });

function bindingUnavailable(): PluginError {
  return new PluginError({
    code: 'channels_session_answer_binding_unavailable',
    message: 'This Session has no active binding for the selected conversation.',
  });
}

async function readSessionQuestion(context: PluginInvocationContext, sessionId: string, replyToLocalId: string | undefined, fallback: string | null) {
  if (fallback !== null || replyToLocalId === undefined) return fallback;
  try {
    const page = await context.services.actions.execute('session.transcript.get', {
      sessionId, projection: 'externalShareableV1', cursor: 'tail', limit: EXTERNAL_SHAREABLE_TRANSCRIPT_PAGE_LIMIT,
    }, { signal: context.signal, refuseOnApprovalRequired: true });
    if (isPluginActionApprovalRequestCreated(page) || page.sessionId !== sessionId || page.projection !== 'externalShareableV1') return null;
    const item = page.items.find(candidate => candidate.kind === 'userText' && candidate.localId === replyToLocalId);
    return item?.text.trim().replace(/\s+/g, ' ') || null;
  } catch {
    return null;
  }
}

function requireAnswerSession(context: PluginInvocationContext) {
  const { requesterAccount, requesterSessionId } = context;
  if (context.surface !== 'agent' || requesterAccount === undefined || requesterSessionId === undefined
    || requesterSessionId !== context.session?.id) throw bindingUnavailable();
  return { sessionId: requesterSessionId, requesterAccount };
}

export async function prepareSessionAnswerForInvocation(
  input: unknown,
  context: PluginInvocationContext,
) {
  const request = SendChannelAnswerInputV1Schema.parse(input);
  const prepared = await prepareSessionAnswerRoute(request, context);
  return { ...prepared, preview: { ...prepared.preview, text: request.text } };
}

export async function prepareSessionAnswerRouteReadForInvocation(input: unknown, context: PluginInvocationContext) {
  const request = ReadChannelAnswerRouteInputV1Schema.parse(input);
  const { sessionConsentScope, preview } = await prepareSessionAnswerRoute(request, context);
  const result = { ...preview.from, people: preview.to.conversationName, targetKey: sessionConsentScope.targetKey };
  return { preview: result, retained: result };
}

export function readSessionAnswerRouteForInvocation(_input: unknown, context: PluginInvocationContext) {
  return ReadChannelAnswerRouteResultV1Schema.parse(context.actionPreparation);
}

async function prepareSessionAnswerRoute(
  request: ReturnType<typeof ReadChannelAnswerRouteInputV1Schema.parse>,
  context: PluginInvocationContext,
) {
  const { sessionId, requesterAccount } = requireAnswerSession(context);
  const state = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const rows = request.bindingId === undefined
    ? await readConversationSessionBindingRows({ collection: state, sessionId, signal: context.signal })
    : [asChannelStateRow(await state.get(request.bindingId, { signal: context.signal }))];
  const choices = rows.flatMap(row => {
    if (row === undefined || row.keyCopyNotAccountMade === true
      || row.value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.binding
      || row.value[CHANNEL_STATE_FIELD.sessionId] !== sessionId) return [];
    const { binding } = readConversationBindingUpdateRow({ row, bindingId: row.rowId });
    return binding.enabled && binding.deletionState === 'none'
      && binding.target.kind === 'session' && binding.target.sessionId === sessionId ? [{ row, binding }] : [];
  });
  const selected = choices[0];
  if (selected === undefined) throw bindingUnavailable();
  if (choices.length > 1) throw new PluginError({
    code: 'channels_session_answer_binding_ambiguous',
    message: 'This Session has several active conversation bindings. Choose which conversation should receive the answer.',
    details: { bindings: choices.map(({ binding }) => ({
      bindingId: binding.id, conversationName: readConversationBindingEndpointName(binding.endpoint),
    })) },
  });
  const { row, binding } = selected;
  const [connectionRow, parent] = await Promise.all([
    state.get(binding.connectionId, { signal: context.signal }).then(asChannelStateRow),
    readConversationBindingParentEligibility({ collection: state, binding, signal: context.signal }),
  ]);
  if (connectionRow === undefined || connectionRow.keyCopyNotAccountMade === true || parent.kind !== 'eligible') {
    throw bindingUnavailable();
  }
  const connection = projectConversationConnectionManagementRow(connectionRow);
  if (!connection.enabled || connection.deletionState !== 'none') throw bindingUnavailable();
  const replyToLocalId = request.replyToLocalId;
  const [relation] = replyToLocalId === undefined ? [] : await readConversationSessionInputReplyRelations({
    stateCollection: state, bindingId: binding.id, connectionId: binding.connectionId, sessionId,
    consumedLocalIds: [replyToLocalId], signal: context.signal,
  });
  if (replyToLocalId !== undefined && relation === undefined) throw new PluginError({
    code: 'channels_session_answer_message_unavailable',
    message: 'This binding has no accepted incoming message matching the selected Session input.',
  });
  const replyContext = relation?.replyContext;
  const endpoint = resolveConversationReplyEndpoint(binding.endpoint, replyContext);
  const relationQuestion = relation?.value.payload.normalizedIngress?.kind === 'fullText'
    ? relation.value.payload.normalizedIngress.observation.message.text.trim().replace(/\s+/g, ' ') || null
    : null;
  const question = await readSessionQuestion(context, sessionId, replyToLocalId, relationQuestion);
  const names = readConversationConnectionSenderNames(connection, requesterAccount.displayName);
  // Only the private answer review can fall back to the principal's identifier.
  const { payload } = connectionRow.value;
  const principal = isChannelStateJsonRecord(payload) ? ownChannelStateValue(payload, 'integrationPrincipal') : undefined;
  const principalId = isChannelStateJsonRecord(principal) ? ownChannelStateValue(principal, 'id') : undefined;
  const accountName = names.accountName
    || (typeof principalId === 'string' ? principalId.trim() : null)
    || await readCurrentConversationProviderDisplayName({
      targetedContributions: context.services.targetedContributions, signal: context.signal,
    }, connection.providerPluginId)
    || null;
  const facts = { question, channel: connection.providerPluginId.replace(/^happier\.channel\./, '') || null };
  const answer = {
    from: { accountName, ownerName: names.ownerName ?? null },
    to: { conversationName: endpoint.label?.trim() || endpoint.id },
    facts,
  };
  return {
    sessionConsentScope: {
      kind: 'plugin_target' as const,
      targetKey: createHash('sha256').update(JSON.stringify([
        connection.providerPluginId, connection.connectionId, connection.authorityEpoch, requesterAccount.accountId,
        endpoint.kind, endpoint.audience, endpoint.id, endpoint.parentId,
      ])).digest('hex'),
    },
    preview: { from: answer.from, to: answer.to, ...facts } satisfies Omit<SendChannelAnswerPreviewV1, 'text'>,
    retained: {
      sessionId, connectionId: binding.connectionId, bindingId: binding.id, bindingRevision: row.revision,
      connectionAuthorityEpoch: connection.authorityEpoch, endpoint, linkPreviewPolicy: binding.linkPreviewPolicy, answer,
      ...(replyContext === undefined ? {} : { replyContext }),
    },
  };
}

export async function sendSessionAnswerForInvocation(
  input: unknown,
  context: PluginInvocationContext,
): Promise<SendChannelAnswerResultV1> {
  const request = SendChannelAnswerInputV1Schema.parse(input);
  const { sessionId } = requireAnswerSession(context);
  const retained = RetainedSessionAnswerSchema.safeParse(context.actionPreparation);
  if (!retained.success || context.invocationId === undefined) throw new PluginError({
    code: 'channels_session_answer_approval_unavailable',
    message: 'The prepared conversation answer is unavailable.',
  });
  const approved = retained.data;
  if (approved.sessionId !== sessionId || (request.bindingId !== undefined && request.bindingId !== approved.bindingId)) {
    throw bindingUnavailable();
  }
  const account = requireChannelsAccountStorage(context);
  const stateCollection = account.collection(CHANNEL_STATE_COLLECTION);
  const store = createConversationOutwardDeliveryCollectionStore({
    stateCollection, deliveriesCollection: account.collection(CHANNEL_DELIVERIES_COLLECTION), signal: context.signal,
  });
  const accepted = await admitConversationOutwardDeliveryReady({
    stateCollection, store, signal: context.signal,
    obligation: {
      connectionId: approved.connectionId, bindingId: approved.bindingId,
      routeAuthority: { connectionAuthorityEpoch: approved.connectionAuthorityEpoch, bindingRevision: approved.bindingRevision },
      source: { kind: 'sessionAnswer', sessionId, requestId: context.invocationId },
      endpoint: approved.endpoint, linkPreviewPolicy: approved.linkPreviewPolicy,
      content: { text: request.text }, deliveryKey: `channels:session-answer:v1:${context.invocationId}`,
      ...(approved.replyContext === undefined ? {} : { replyContext: approved.replyContext }),
    },
  });
  if (accepted.kind === 'accepted') {
    const consentSentence = context.sessionAnswerConsentSentence;
    return {
      kind: 'accepted',
      custodyId: accepted.custodyId,
      answer: {
        ...approved.answer.facts,
        from: approved.answer.from,
        to: approved.answer.to,
        text: request.text,
        ...(consentSentence === undefined ? {} : { consentSentence }),
      },
    };
  }
  if (accepted.kind === 'suppressed') throw new PluginError({
    code: 'channels_session_answer_binding_changed',
    message: 'The linked conversation changed after this answer was prepared.',
    details: { reason: accepted.reason },
  });
  throw new PluginError({
    code: `channels_session_answer_${accepted.kind}`,
    message: 'The conversation answer could not enter delivery custody.',
    retryable: accepted.kind === 'unavailable',
    ...('reason' in accepted ? { details: { reason: accepted.reason } } : {}),
  });
}

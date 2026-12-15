import {
  isPluginError,
  PluginError,
  arePluginMachineMaterializationRefsEqual,
  type PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type {
  ActionApprovalRequestCreatedResult,
  PluginActionInputById,
  PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import {
  PluginWebhookEndpointIdV1Schema,
  type PluginWebhookEndpointIdV1,
  type PluginWebhookEndpointBindingV1,
  type PluginWebhookEndpointSetupV1,
} from '@happier-dev/plugin-sdk/webhooks';
import type { ConversationConnectionCreateResultV1 } from '@happier-dev/channels-protocol/v1';
import {
  conversationConnectionWebhookSourceInstanceIdV1,
  ConversationConnectionCreateResultV1Schema,
} from '@happier-dev/channels-protocol/v1';

import { encodeUnpaddedBase64Url } from './privateRowIdentity.js';

/**
 * The one durable-push creation owner for the endpoint half of the journey.
 *
 * The core preallocates the final connection identity, mints one stable
 * generic ensure idempotency key per `endpointRequired` result, and proves
 * host-derived endpoint correspondence through the existing generic
 * `plugin.webhook.endpoint.checkCorrespondence` Action. The present-user UI
 * only relays these facts to `plugin.webhook.endpoint.ensure` and back; no
 * UI- or provider-asserted correspondence is ever accepted, no attempt
 * receipt or ledger is persisted, and an endpoint left unattached to a
 * connection remains `WH-OPERATIONS` lifecycle.
 *
 * The ensure key is core-minted and stable through the UI's retention of the
 * exact ensure input: response loss before the result caused no endpoint
 * effect, and response loss after it retries those same input bytes, so
 * nothing needs to be derived or stored to make the retry rejoin.
 */

/**
 * Account endpoints use a server-issued secret when the provider supplies no
 * separate binding requirement.
 */
export const CONVERSATION_CONNECTION_WEBHOOK_ENDPOINT_ENSURE_SETUP_V1 = Object.freeze({
  kind: 'accountEndpointV1',
  credential: 'serverGenerated',
} as const);

export function resolveConversationConnectionWebhookSetup(
  binding: PluginWebhookEndpointBindingV1,
  authorizationRef: string | undefined,
): PluginWebhookEndpointSetupV1 {
  if (binding.kind === 'accountEndpointV1' || binding.kind === 'capabilityUrlV1') return binding;
  if (authorizationRef === undefined) {
    throw webhookEndpointPluginError('channels_connection_webhook_installation_authorization_required',
      'Authorize the provider installation before setting up the webhook endpoint.');
  }
  return { ...binding, installationAuthorizationRef: authorizationRef };
}

/** The derived, never-persisted identity of one endpoint-ensure attempt. */
export type ConversationConnectionWebhookEndpointAttemptIdentity = Readonly<{
  sourceInstanceId: string;
  endpointEnsureIdempotencyKey: string;
}>;

/** The facts one endpoint-ensure attempt is bound to. */
export type ConversationConnectionWebhookEndpointAttemptFacts = Readonly<{
  connectionId: string;
  webhookContribution: Readonly<{ pluginId: string; localId: string }>;
  targetMaterialization: Readonly<{
    pluginId: string;
    machineId: string;
    materializationId: string;
  }>;
}>;

function webhookEndpointPluginError(code: string, message: string, retryable = false): PluginError {
  return new PluginError({ code, message, retryable });
}

function randomBase64Url(byteLength: number): string {
  if (globalThis.crypto?.getRandomValues === undefined) {
    throw webhookEndpointPluginError(
      'channels_connection_crypto_unavailable',
      'The runtime cannot generate a private durable-push endpoint ensure key.',
    );
  }
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return encodeUnpaddedBase64Url(bytes);
}

/**
 * Mints the Channels-owned source instance for the preallocated connection and
 * one random bounded generic ensure idempotency key. Nothing is derived from
 * setup facts or persisted; the key is stable because the UI retains and
 * retries the exact returned ensure input for the same attempt.
 */
export function mintConversationConnectionWebhookEndpointAttemptIdentity(input: Readonly<{
  connectionId: string;
}>): ConversationConnectionWebhookEndpointAttemptIdentity {
  const sourceInstanceId = conversationConnectionWebhookSourceInstanceIdV1(input.connectionId);
  const endpointEnsureIdempotencyKey = `endpoint-attempt-${randomBase64Url(18)}`;
  return {
    sourceInstanceId,
    endpointEnsureIdempotencyKey,
  };
}

/**
 * Builds the strict `endpointRequired` result and enforces its one
 * cross-field invariant at this owner: the source instance must be exactly
 * the Channels derivation of the result's preallocated connection ID. The
 * composable protocol schema bounds each field; this runtime check is the
 * canonical cross-field enforcement, so a mismatched attempt can never
 * leave the core.
 */
export function buildConversationConnectionEndpointRequiredResult(input: Readonly<{
  attempt: ConversationConnectionWebhookEndpointAttemptIdentity;
  facts: ConversationConnectionWebhookEndpointAttemptFacts;
  webhookEndpointSetup: PluginWebhookEndpointSetupV1;
  executionTarget?: PluginActionInputById['plugin.webhook.endpoint.ensure']['executionTarget'];
}>): Extract<ConversationConnectionCreateResultV1, Readonly<{ kind: 'endpointRequired' }>> {
  if (input.attempt.sourceInstanceId
    !== conversationConnectionWebhookSourceInstanceIdV1(input.facts.connectionId)) {
    throw webhookEndpointPluginError(
      'channels_connection_endpoint_source_instance_mismatch',
      'The durable-push source instance is not the derivation of its preallocated connection identity.',
    );
  }
  const result = ConversationConnectionCreateResultV1Schema.parse({
    kind: 'endpointRequired',
    ...(input.executionTarget === undefined ? {} : { executionTarget: input.executionTarget }),
    connectionId: input.facts.connectionId,
    webhookContribution: { ...input.facts.webhookContribution },
    targetMaterialization: { ...input.facts.targetMaterialization },
    sourceInstanceId: input.attempt.sourceInstanceId,
    webhookEndpointSetup: { ...input.webhookEndpointSetup },
    webhookEndpointIdempotencyKey: input.attempt.endpointEnsureIdempotencyKey,
  });
  if (result.kind !== 'endpointRequired') {
    throw webhookEndpointPluginError(
      'channels_connection_endpoint_result_invalid',
      'The durable-push endpointRequired result did not parse as its own arm.',
    );
  }
  return result;
}

/** The present-user setup relay carries the core's target intent unchanged. */
export function buildConversationConnectionWebhookEndpointEnsureInput(
  result: Extract<ConversationConnectionCreateResultV1, Readonly<{ kind: 'endpointRequired' }>>,
): PluginActionInputById['plugin.webhook.endpoint.ensure'] {
  return {
    webhookContribution: { ...result.webhookContribution },
    targetMaterialization: { ...result.targetMaterialization },
    ...(result.executionTarget === undefined ? {} : { executionTarget: result.executionTarget }),
    sourceInstanceId: result.sourceInstanceId,
    setup: { ...result.webhookEndpointSetup },
    idempotencyKey: result.webhookEndpointIdempotencyKey,
  };
}

/** Admits a relayed endpoint identity through its one canonical owner parser. */
export function readCanonicalConversationWebhookEndpointId(
  value: string,
): PluginWebhookEndpointIdV1 {
  try {
    return PluginWebhookEndpointIdV1Schema.parse(value);
  } catch (cause) {
    throw new PluginError({
      code: 'channels_connection_create_endpoint_id_invalid',
      message: 'The webhook endpoint continuation did not carry a canonical endpoint identity.',
    }, { cause });
  }
}

/**
 * Proves endpoint correspondence through the host-derived plugin-surface
 * check. Only a current `ready` result — same contribution, exact selected
 * materialization, source instance, and current eligible installation — may
 * admit the connection mutation; every other answer fails closed with zero
 * Channel write.
 */
export async function assertConversationConnectionWebhookEndpointCorrespondence(input: Readonly<{
  context: Pick<PluginInvocationContext, 'services' | 'signal'>;
  webhookEndpointId: PluginWebhookEndpointIdV1;
  webhookContribution: Readonly<{ pluginId: string; localId: string }>;
  setup: PluginWebhookEndpointBindingV1;
  targetMaterialization: Readonly<{
    pluginId: string;
    machineId: string;
    materializationId: string;
  }>;
  sourceInstanceId: string;
  includePublicUrl?: true;
}>) {
  let result: PluginActionResultById['plugin.webhook.endpoint.checkCorrespondence']
    | ActionApprovalRequestCreatedResult;
  try {
    result = await input.context.services.actions.execute(
      'plugin.webhook.endpoint.checkCorrespondence',
      {
        webhookEndpointId: input.webhookEndpointId,
        webhookContribution: { ...input.webhookContribution },
        targetMaterialization: { ...input.targetMaterialization },
        sourceInstanceId: input.sourceInstanceId,
        setup: input.setup,
        ...(input.includePublicUrl ? { includePublicUrl: true } : {}),
      } satisfies PluginActionInputById['plugin.webhook.endpoint.checkCorrespondence'],
      { signal: input.context.signal },
    );
  } catch (cause) {
    if (input.context.signal.aborted) throw cause;
    if (isPluginError(cause)) throw cause;
    throw webhookEndpointPluginError(
      'channels_connection_endpoint_correspondence_unavailable',
      'Endpoint correspondence could not be verified for this durable-push connection.',
      true,
    );
  }
  // A policy deferral means the correspondence check never ran. It is an
  // unverified endpoint, not a proven mismatch, so it keeps the retryable
  // unavailable code rather than the permanent mismatch one.
  if (isPluginActionApprovalRequestCreated(result)) {
    throw webhookEndpointPluginError(
      'channels_connection_endpoint_correspondence_unavailable',
      'Endpoint correspondence could not be verified for this durable-push connection.',
      true,
    );
  }
  if (result.kind !== 'ready' || result.webhookEndpointId !== input.webhookEndpointId) {
    throw webhookEndpointPluginError(
      'channels_connection_endpoint_correspondence_mismatch',
      'The ensured webhook endpoint does not correspond to this connection setup.',
    );
  }
  return result;
}

/**
 * Converges the already-owned generic Account endpoint onto the target this
 * connection's current desired placement names.
 *
 * The endpoint stays a generic webhook lifecycle object with its own
 * present-user administration; Channels contributes only the two facts it
 * actually owns — the exact endpoint correspondence of its connection, and the
 * replacement authority epoch that orders one transfer against another — and
 * the webhook owner decides the move in one transaction.
 *
 * The retired chain this replaces read the endpoint, compared its target, then
 * retargeted under the revision it had just observed, then rechecked
 * correspondence. That chain was wrong twice: a daemon-side Channels caller is
 * never the present user those generic operations require, and any unrelated
 * endpoint write between the read and the retarget turned a correct retry into
 * a permanent revision conflict. Nothing here observes or CASes an endpoint
 * revision, so neither failure is reachable.
 *
 * Supersession is the webhook owner's answer, not a local comparison: an older
 * in-flight attempt whose transfer a newer one already replaced is refused
 * rather than allowed to drag delivery back to the retired target.
 */
export async function convergeConversationConnectionWebhookEndpointTarget(input: Readonly<{
  context: Pick<PluginInvocationContext, 'services' | 'signal'>;
  /**
   * The connection generation advanced by the committed transfer. Every
   * reconciliation of the same desired placement carries the same ordering
   * and rejoins rather than
   * writing a second endpoint revision.
   */
  transferAuthorityEpoch: number;
  webhookEndpointId: PluginWebhookEndpointIdV1;
  webhookContribution: Readonly<{ pluginId: string; localId: string }>;
  sourceInstanceId: string;
}> & (Readonly<{
  nextTargetMaterialization: Readonly<{
    pluginId: string;
    machineId: string;
    materializationId: string;
  }>;
}> | Readonly<{
  nextTargetRouting: Readonly<{ serverIdentityId: string; machineId: string }>;
}>)): Promise<void> {
  let converged: PluginActionResultById['plugin.webhook.endpoint.convergeTarget']
    | ActionApprovalRequestCreatedResult;
  try {
    converged = await input.context.services.actions.execute(
      'plugin.webhook.endpoint.convergeTarget',
      {
        webhookEndpointId: input.webhookEndpointId,
        webhookContribution: { ...input.webhookContribution },
        sourceInstanceId: input.sourceInstanceId,
        ...('nextTargetRouting' in input
          ? { desiredTargetRouting: { ...input.nextTargetRouting } }
          : { desiredTargetMaterialization: { ...input.nextTargetMaterialization } }),
        targetIntentEpoch: input.transferAuthorityEpoch,
      } satisfies PluginActionInputById['plugin.webhook.endpoint.convergeTarget'],
      { signal: input.context.signal },
    );
  } catch (cause) {
    if (input.context.signal.aborted) throw cause;
    if (isPluginError(cause)) throw cause;
    throw webhookEndpointPluginError(
      'channels_connection_transfer_endpoint_unavailable',
      'The durable-push endpoint could not be converged for connection transfer.',
      true,
    );
  }
  // The present user owns a policy-deferred Action. Network retry would create
  // another approval rather than advancing that decision.
  if (isPluginActionApprovalRequestCreated(converged)) {
    throw webhookEndpointPluginError(
      'channels_connection_transfer_endpoint_unavailable',
      'Review the pending webhook target Action approval before retrying this connection.',
      false,
    );
  }
  if (converged.kind === 'superseded') {
    // A later transfer already owns this endpoint. This attempt must not move
    // it back, and its own retained row is stale, so the caller rereads.
    throw webhookEndpointPluginError(
      'channels_connection_transfer_endpoint_superseded',
      'A later connection transfer already owns this durable-push endpoint target.',
      true,
    );
  }
  if (converged.kind === 'unavailable') {
    throw webhookEndpointPluginError(converged.code, 'The durable-push endpoint target is unavailable.', true);
  }
  if (converged.kind !== 'converged'
    || converged.webhookEndpointId !== input.webhookEndpointId
    || ('nextTargetMaterialization' in input
      ? !arePluginMachineMaterializationRefsEqual(converged.targetMaterialization, input.nextTargetMaterialization)
      : converged.targetMaterialization.machineId !== input.nextTargetRouting.machineId
        || converged.targetMaterialization.pluginId !== input.webhookContribution.pluginId)) {
    throw webhookEndpointPluginError(
      'channels_connection_transfer_endpoint_unavailable',
      'The durable-push endpoint did not converge on this connection target.',
      true,
    );
  }
}

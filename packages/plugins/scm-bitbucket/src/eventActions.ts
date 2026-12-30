import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginEventAutomationSetupResultV1Schema, admitDurablePushPluginEventObservationForSourcesV1 } from '@happier-dev/plugin-sdk/events';
import { decodePluginWebhookActionRawBody, PluginWebhookActionInputSchema, PluginWebhookActionResultSchema,
  type PluginWebhookActionResult } from '@happier-dev/plugin-sdk/webhooks';
import { BITBUCKET_PLUGIN_ID } from './bitbucketContracts.js';
import { BitbucketEventRepositorySchema, BitbucketEventSetupInputSchema, BITBUCKET_WEBHOOK_CONTRIBUTION_ID,
  BitbucketEventSourceConfigSchema, BITBUCKET_EVENT_LOCAL_ID, bitbucketRepositoryEventSourceId,
  BitbucketWebhookRevisionLookupInputSchema, BitbucketWebhookRevisionLookupResultSchema,
  decodeBitbucketWebhookDelivery, projectBitbucketWebhookEvent } from './events.js';
import { BITBUCKET_EVENT_ACTION_IDS } from './eventActionIds.js';
import { BITBUCKET_CONNECTED_ACCOUNT_PURPOSE, BITBUCKET_CONNECTED_ACCOUNT_SERVICE_ID } from './triage/source/descriptor.js';
import { createAuthorizedBitbucketClient } from './triage/source/authorization.js';
import { toBitbucketRuntime } from './triage/source/invocationAdmission.js';
import { readBitbucketBracedUuid, readBitbucketCommitOid, readBitbucketRepositoryKey } from './triage/identity.js';

import { readExactBitbucketCommitOutcome } from './triage/commitRevision.js';

/** Resolve one selected repository through the existing exact-account authorization owner. */
export async function setupBitbucketRepositoryEvent(input: unknown, context: PluginInvocationContext) {
  context.signal.throwIfAborted();
  const parsed = BitbucketEventSetupInputSchema.safeParse(input);
  if (!parsed.success) throw new PluginError({ code: 'bitbucket_setup_input_invalid', message: 'Choose a Bitbucket repository and exact Connected Account.' });
  const setup = parsed.data;
  const key = readBitbucketRepositoryKey(setup.repository);
  if (!key || setup.credentialRef.service.pluginId !== BITBUCKET_PLUGIN_ID
    || setup.credentialRef.service.localId !== BITBUCKET_CONNECTED_ACCOUNT_SERVICE_ID) {
    throw new PluginError({ code: 'bitbucket_setup_input_invalid', message: 'Choose a Bitbucket repository and exact Connected Account.' });
  }
  const authorized = await createAuthorizedBitbucketClient(toBitbucketRuntime(context), {
    purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE, account: setup.credentialRef,
  });
  if (!authorized.ok) {
    context.signal.throwIfAborted();
    throw new PluginError({ code: 'bitbucket_source_unavailable', message: 'The selected Bitbucket account cannot read this repository.' });
  }
  const result = await authorized.client.requestJson({
    url: `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(key.workspaceSlug)}/${encodeURIComponent(key.repositorySlug)}`,
    signal: context.signal,
  });
  context.signal.throwIfAborted();
  const body = result.ok && result.body && typeof result.body === 'object' && !Array.isArray(result.body) ? result.body : null;
  const uuid = body && 'uuid' in body ? readBitbucketBracedUuid(body.uuid) : null;
  const fullName = body && 'full_name' in body && typeof body.full_name === 'string' ? readBitbucketRepositoryKey(body.full_name) : null;
  if (!uuid || !fullName || fullName.repositoryKey !== key.repositoryKey) {
    throw new PluginError({ code: 'bitbucket_source_unavailable', message: 'Bitbucket could not resolve the selected repository.' });
  }
  const repository = BitbucketEventRepositorySchema.parse({ repositoryId: uuid.toLowerCase(), nameWithOwner: fullName.repositoryKey });
  return PluginEventAutomationSetupResultV1Schema.parse({ v: 1, sourceInstanceId: bitbucketRepositoryEventSourceId(repository.repositoryId),
    sourceContractVersion: 1, sourceConfig: { v: 1, credentialRef: setup.credentialRef, repository },
    displayLabel: `${repository.nameWithOwner} — configure Created, Pushed, Merged and Declined pull-request webhooks with the generated secret`,
    webhookDelivery: 'required',
    ...(body && 'is_private' in body && body.is_private === true ? { strangersCanWrite: false } : {}),
  });
}

/** Read the delivery's abbreviated revisions through exactly one source-owned Connected Account. */
export async function resolveBitbucketWebhookRevisions(input: unknown, context: PluginInvocationContext) {
  context.signal.throwIfAborted();
  const parsed = BitbucketWebhookRevisionLookupInputSchema.safeParse(input);
  if (!parsed.success) throw new PluginError({ code: 'bitbucket_event_revision_unavailable' });
  const revisions = parsed.data;
  const authorization = await createAuthorizedBitbucketClient(toBitbucketRuntime(context), {
    purpose: BITBUCKET_CONNECTED_ACCOUNT_PURPOSE,
    account: revisions.credentialRef,
  });
  context.signal.throwIfAborted();
  if (!authorization.ok) throw new PluginError({ code: authorization.failure.code });
  const [head, base, merge] = await Promise.all([
    readExactBitbucketCommitOutcome(
      authorization.client, revisions.headRepository, revisions.headRevision, context.signal,
    ),
    revisions.baseRevision === null
      ? Promise.resolve({ ok: true as const, oid: null })
      : readExactBitbucketCommitOutcome(
        authorization.client, revisions.baseRepository, revisions.baseRevision, context.signal,
      ),
    revisions.mergeRevision === null
      ? Promise.resolve({ ok: true as const, oid: null })
      : readExactBitbucketCommitOutcome(
        authorization.client, revisions.baseRepository, revisions.mergeRevision, context.signal,
      ),
  ]);
  context.signal.throwIfAborted();
  const refusal = [head, base, merge].find(outcome => !outcome.ok);
  if (refusal && !refusal.ok) throw new PluginError({ code: refusal.failure.code });
  if (!head.ok || !base.ok || !merge.ok || head.oid === null
    || (revisions.baseRevision !== null && base.oid === null)
    || (revisions.mergeRevision !== null && merge.oid === null)) {
    throw new PluginError({ code: 'bitbucket_event_revision_unavailable' });
  }
  return BitbucketWebhookRevisionLookupResultSchema.parse({
    headOid: head.oid,
    baseOid: base.oid,
    mergeOid: merge.oid,
  });
}

/** Signature verification stays at ingress; the provider owns only decoding and admission. */
export async function receiveBitbucketWebhook(rawInput: unknown, context: PluginInvocationContext): Promise<PluginWebhookActionResult> {
  context.signal.throwIfAborted();
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'host' || caller.domain !== 'ingress'
    || caller.originSurface !== 'webhook' || caller.contribution.id !== BITBUCKET_WEBHOOK_CONTRIBUTION_ID
    || caller.contribution.qualifiedId !== `${BITBUCKET_PLUGIN_ID}/${BITBUCKET_WEBHOOK_CONTRIBUTION_ID}`) {
    return { kind: 'deadLetter', code: 'bitbucket_webhook_caller_invalid' };
  }
  const parsed = PluginWebhookActionInputSchema.safeParse(rawInput);
  if (!parsed.success || parsed.data.verified.verifier !== 'bitbucket_hmac_sha256_v1'
    || parsed.data.endpoint.webhookContribution.pluginId !== BITBUCKET_PLUGIN_ID
    || parsed.data.endpoint.webhookContribution.localId !== BITBUCKET_WEBHOOK_CONTRIBUTION_ID
    || parsed.data.endpoint.webhookEndpointId === undefined) return { kind: 'deadLetter', code: 'bitbucket_payload_invalid' };
  const input = parsed.data;
  let delivery: ReturnType<typeof decodeBitbucketWebhookDelivery>;
  try {
    delivery = decodeBitbucketWebhookDelivery({ rawBody: decodePluginWebhookActionRawBody(input),
      ...(input.verified.eventType === undefined ? {} : { eventType: input.verified.eventType }) });
  } catch {
    context.signal.throwIfAborted();
    return { kind: 'deadLetter', code: 'bitbucket_payload_invalid' };
  }
  const { endpoint } = input;
  if (!delivery || bitbucketRepositoryEventSourceId(delivery.target.repositoryId) !== endpoint.sourceInstanceId) {
    return { kind: 'settled', disposition: 'ignored' };
  }
  let admitted: Awaited<ReturnType<typeof admitDurablePushPluginEventObservationForSourcesV1>>;
  try {
    const observed = delivery;
    admitted = await admitDurablePushPluginEventObservationForSourcesV1(() => ({
      eventRef: { pluginId: BITBUCKET_PLUGIN_ID, localId: BITBUCKET_EVENT_LOCAL_ID },
      sourceInstanceIds: [endpoint.sourceInstanceId], sourceContractVersion: 1,
      buildObservation: async definitions => {
        let headOid = readBitbucketCommitOid(observed.headRevision);
        let baseOid = readBitbucketCommitOid(observed.baseRevision);
        let mergeOid = readBitbucketCommitOid(observed.mergeRevision);
        const incomplete = () => headOid === null || (baseOid === null && observed.baseRevision !== null)
          || (mergeOid === null && observed.mergeRevision !== null);
        if (incomplete()) {
          const configs = definitions.map(definition => BitbucketEventSourceConfigSchema.safeParse(definition.sourceConfig));
          if (configs.length === 0 || configs.some(config => !config.success
            || config.data.repository.repositoryId !== observed.target.repositoryId
            || config.data.repository.nameWithOwner !== observed.target.nameWithOwner
            || config.data.credentialRef.service.pluginId !== BITBUCKET_PLUGIN_ID
            || config.data.credentialRef.service.localId !== BITBUCKET_CONNECTED_ACCOUNT_SERVICE_ID)) {
            throw new PluginError({ code: 'bitbucket_event_revision_unavailable' });
          }
          const seenAccountIds = new Set<string>();
          const distinctConfigs = configs.flatMap(config => {
            if (!config.success || seenAccountIds.has(config.data.credentialRef.accountId)) return [];
            seenAccountIds.add(config.data.credentialRef.accountId);
            return [config.data];
          });
          let resolved: ReturnType<typeof BitbucketWebhookRevisionLookupResultSchema.parse> | null = null;
          let firstRefusal: PluginError | null = null;
          for (const config of distinctConfigs) {
            try {
              resolved = BitbucketWebhookRevisionLookupResultSchema.parse(await context.services.actions.execute({
                pluginId: BITBUCKET_PLUGIN_ID,
                localId: BITBUCKET_EVENT_ACTION_IDS.resolveWebhookRevisions,
              }, {
                credentialRef: config.credentialRef,
                headRepository: observed.head?.nameWithOwner ?? null,
                headRevision: observed.headRevision,
                baseRepository: observed.base.nameWithOwner,
                baseRevision: observed.baseRevision,
                mergeRevision: observed.mergeRevision,
              }, { signal: context.signal }));
              break;
            } catch (error) {
              context.signal.throwIfAborted();
              if (isPluginError(error) && error.code !== 'bitbucket_event_revision_unavailable') {
                firstRefusal ??= error;
              }
            }
          }
          if (resolved === null) {
            if (firstRefusal !== null) throw firstRefusal;
            throw new PluginError({ code: 'bitbucket_event_revision_unavailable' });
          }
          ({ headOid, baseOid, mergeOid } = resolved);
        }
        if (headOid === null || incomplete()) {
          throw new PluginError({ code: 'bitbucket_event_revision_unavailable' });
        }
        const event = projectBitbucketWebhookEvent({ delivery: observed, headOid, baseOid, mergeOid,
          providerDeliveryId: input.delivery.providerDeliveryId, receivedAtMs: input.delivery.receivedAtMs });
        return { occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs,
          observationReceivedAt: input.delivery.receivedAtMs,
          observedDelta: input.delivery.attempt === 1 && input.delivery.replay === 0 ? 1 : 0, payload: event.payload };
      },
    }), context, endpoint.webhookEndpointId!);
  } catch (error) {
    context.signal.throwIfAborted();
    if (isPluginError(error)) {
      const failure = PluginWebhookActionResultSchema.safeParse({
        kind: 'retry',
        code: error.code === 'bitbucket_event_revision_unavailable' ? 'bitbucket.revision-unavailable' : error.code,
      });
      if (failure.success) return failure.data;
    }
    return { kind: 'deadLetter', code: 'bitbucket_payload_invalid' };
  }
  if (admitted.kind === 'unsettled') return { kind: 'retry', code: 'bitbucket.automation-unavailable' };
  return { kind: 'settled', disposition: admitted.admissions?.some(({ result }) => result.kind === 'admitted' || result.kind === 'rejoined') ? 'accepted' : 'ignored' };
}

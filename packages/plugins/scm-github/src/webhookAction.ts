import {
  CONVERSATION_CORE_PLUGIN_ID_V1,
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationProviderConnectionReadResultV1Schema,
  ConversationProviderConnectionReconciliationSnapshotV1Schema,
  parseConversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';
import {
  decodePluginWebhookActionRawBody,
  GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
  PluginWebhookActionInputSchema,
  type PluginWebhookActionInput,
  type PluginWebhookActionResult,
} from '@happier-dev/plugin-sdk/webhooks';
import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { isAutomationEventSourcesListPageProgressingV1, projectPluginEventAdmissionSourceStatusV1 } from '@happier-dev/plugin-sdk/events';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

import {
  normalizeGithubWebhookDelivery,
} from './observations/githubWebhookNormalization.js';
import { classifyGithubAutomationAdmissionTelemetry } from './observations/githubAutomationAdmissionAccounting.js';
import {
  GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION,
  GITHUB_PLUGIN_ID,
  GITHUB_WEBHOOK_ACTION_ID,
  GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID,
  GITHUB_WEBHOOK_CONTRIBUTION_ID,
  parseGithubChannelProviderConfig,
} from './observations/githubProviderContracts.js';
import { projectGithubIssueCommentIngress } from './observations/githubIssueCommentIngress.js';
import { isGithubAutomationEventLocalId } from './githubAutomationEvents.js';

export const githubWebhookCommentPermissionInput = defineProtocolObject({
  connection: ConversationProviderConnectionReconciliationSnapshotV1Schema,
  actor: defineProtocolObject({ id: defineProtocolString().nullable(), label: defineProtocolString().optional() }, { policy: 'closed' }),
}, { policy: 'closed' });

export const githubWebhookCommentPermissionResult = defineProtocolObject({
  repositoryWriteAccess: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false), defineProtocolLiteral(null)]),
}, { policy: 'closed' });

export async function inspectGithubWebhookCommentPermission(
  { connection, actor }: ReturnType<typeof githubWebhookCommentPermissionInput.parse>,
  context: PluginInvocationContext,
): Promise<ReturnType<typeof githubWebhookCommentPermissionResult.parse>> {
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'plugin' || caller.pluginId !== GITHUB_PLUGIN_ID
    || caller.contribution.qualifiedId !== `${GITHUB_PLUGIN_ID}/actions/${GITHUB_WEBHOOK_ACTION_ID}`) {
    throw new PluginError({ code: 'github_webhook_caller_invalid', message: 'A verified GitHub delivery is required.' });
  }
  if (connection.credentialRef === null) return { repositoryWriteAccess: null };
  const [{ createGithubApiClient }, { readCommenterRepositoryWriteAccess }, { assertGithubChannelClientMatchesConfig }] = await Promise.all([
    import('./observations/githubApiClient.js'), import('./observations/githubIssueCommentPermission.js'), import('./githubChannelActions.js'),
  ]);
  const config = parseGithubChannelProviderConfig(connection.providerConfig);
  const client = await createGithubApiClient(context, connection.credentialRef);
  assertGithubChannelClientMatchesConfig(client, config);
  return { repositoryWriteAccess: await readCommenterRepositoryWriteAccess(client, config.repository, actor) };
}

type GithubAutomationWebhookSourceListResultV1 = PluginActionResultById['automation.event.sources.list'];
type GithubAutomationWebhookSourceDefinitionV1 = Extract<
  GithubAutomationWebhookSourceListResultV1,
  Readonly<{ kind: 'page' }>
>['definitions'][number];

type GithubAutomationWebhookSourceScanV1 = Readonly<{
  revision: string;
  definitions: readonly GithubAutomationWebhookSourceDefinitionV1[];
}>;

type AutomationEventSourceStatusReportV1 = PluginActionInputById['automation.event.source.status.report'];
type AutomationEventSourceStatusInputV1 = Extract<
  AutomationEventSourceStatusReportV1,
  Readonly<{ kind: 'source' }>
>;
type AutomationEventCatalogStatusInputV1 = Extract<
  AutomationEventSourceStatusReportV1,
  Readonly<{ kind: 'catalogReconciliation' }>
>;

export type GithubWebhookActionHandlerV1 = (
  rawInput: unknown,
  context: PluginInvocationContext,
) => Promise<PluginWebhookActionResult>;

export type GithubDeploymentWebhookWakeV1 = NonNullable<ReturnType<typeof normalizeGithubWebhookDelivery>['deploymentRun']> & Readonly<{ sourceInstanceId: string }>;
type GithubDeploymentWebhookObserverV1 = (wake: GithubDeploymentWebhookWakeV1, signal: AbortSignal) => Promise<'accepted' | 'ignored'>;

function isWebhookIngressHostCaller(context: PluginInvocationContext): boolean {
  return context.surface === 'plugin'
    && context.caller?.kind === 'host'
    && context.caller.domain === 'ingress'
    && context.caller.originSurface === 'webhook';
}

function isMatchingWebhookContributionCaller(
  input: PluginWebhookActionInput,
  context: PluginInvocationContext,
): boolean {
  const { webhookContribution, webhookEndpointId } = input.endpoint;
  return webhookContribution.pluginId === GITHUB_PLUGIN_ID
    && (webhookContribution.localId === GITHUB_WEBHOOK_CONTRIBUTION_ID
      || (webhookContribution.localId === GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.localId && webhookEndpointId !== undefined))
    && context.caller?.kind === 'host'
    && context.caller.contribution.id === input.endpoint.webhookContribution.localId
    && context.caller.contribution.qualifiedId
      === `${input.endpoint.webhookContribution.pluginId}/${input.endpoint.webhookContribution.localId}`;
}

function invalidWebhookCallerResult(): PluginWebhookActionResult {
  return {
    kind: 'deadLetter',
    code: 'github_webhook_caller_invalid',
  };
}

function isGithubAutomationDefinitionForSource(
  definition: GithubAutomationWebhookSourceDefinitionV1,
  sourceInstanceId: string,
  webhookEndpointId: PluginWebhookActionInput['endpoint']['webhookEndpointId'],
): boolean {
  return definition.eventRef.pluginId === GITHUB_PLUGIN_ID
    && isGithubAutomationEventLocalId(definition.eventRef.localId)
    && definition.sourceContractVersion === GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION
    && definition.sourceInstanceId === sourceInstanceId
    && definition.observationTransport.kind === 'durablePush'
    && (webhookEndpointId === undefined || definition.observationTransport.webhookEndpointId === webhookEndpointId);
}

function isCheckpointSafeAdmissionResult(
  result: PluginActionResultById['automation.event.admit'],
  expectedCount: number,
): boolean {
  return result.results.length === expectedCount
    // A Workflow without a computer doesn't get the event later, so the delivery isn't repeated for it.
    && result.results.every((item) => item.checkpointSafe === true
      || (item.kind === 'blocked' && item.reason === 'noEnabledAssignment'));
}

type GithubAutomationWebhookSourceFilterV1 = PluginActionInputById['automation.event.sources.list']['source'];

async function readCurrentAutomationSources(
  context: PluginInvocationContext,
  source?: GithubAutomationWebhookSourceFilterV1,
): Promise<GithubAutomationWebhookSourceScanV1> {
  const definitions: GithubAutomationWebhookSourceDefinitionV1[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let revision: string | null = null;

  while (true) {
    context.signal.throwIfAborted();
    const result = await context.services.actions.execute('automation.event.sources.list', {
      transport: { kind: 'durablePush' },
      ...(source === undefined ? {} : { source }),
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: context.signal });
    context.signal.throwIfAborted();
    // A policy deferral means the catalog read never ran, so this scan has no
    // revision or definitions; it joins the existing typed scan failures.
    if (isPluginActionApprovalRequestCreated(result)) {
      throw new Error('github_automation_source_approval_deferred');
    }
    if (result.kind === 'unchanged') throw new Error('github_automation_source_revision_unavailable');
    if (result.kind === 'cursorStale') {
      throw new Error('github_automation_source_cursor_stale');
    }
    if (
      (revision !== null && revision !== result.revision)
      || !isAutomationEventSourcesListPageProgressingV1(result)
    ) {
      throw new Error('github_automation_source_page_invalid');
    }
    revision ??= result.revision;
    definitions.push(...result.definitions);
    if (result.nextCursor === null) {
      return Object.freeze({
        revision,
        definitions: Object.freeze([...definitions]),
      });
    }
    if (seenCursors.has(result.nextCursor)) {
      throw new Error('github_automation_source_cursor_repeated');
    }
    seenCursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
}

/**
 * Reports the same Automation health facts through the same canonical host
 * status owner the checkpointed-pull observer uses. Without a durable-push
 * producer, `automation.event.source.status.report`'s `durablePush` catalog
 * scope had no writer at all and a push Automation's status stayed permanently
 * null while its pull twin reported every cycle.
 *
 * A status report is never allowed to change the delivery disposition: the
 * admission above is the authoritative fact, and re-delivering an accepted
 * occurrence to repair telemetry would re-admit it. Cancellation still
 * propagates, because an aborted invocation must not settle.
 */
async function reportAutomationWebhookStatus(params: Readonly<{
  context: PluginInvocationContext;
  reports: readonly AutomationEventSourceStatusReportV1[];
}>): Promise<void> {
  params.context.signal.throwIfAborted();
  const settled = await Promise.allSettled(
    params.reports.map((report) =>
      params.context.services.actions.execute(
        'automation.event.source.status.report',
        report,
        { signal: params.context.signal },
      ),
    ),
  );
  if (params.context.signal.aborted) {
    const rejected = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
    if (rejected !== undefined) throw rejected.reason;
    params.context.signal.throwIfAborted();
  }
}

function catalogStatusReports(params: Readonly<{
  definitions: readonly GithubAutomationWebhookSourceDefinitionV1[];
  revision: string;
}>): readonly AutomationEventCatalogStatusInputV1[] {
  // The catalog fact is scoped to one endpoint, and only the definitions this
  // delivery matched name an endpoint this handler has authority to speak for.
  const endpointIds = new Set<string>();
  for (const definition of params.definitions) {
    if (definition.observationTransport.kind !== 'durablePush') continue;
    endpointIds.add(definition.observationTransport.webhookEndpointId);
  }
  return [...endpointIds].map((webhookEndpointId) => ({
    kind: 'catalogReconciliation',
    scope: { kind: 'durablePush', webhookEndpointId },
    observedRevision: params.revision,
    adoptedRevision: params.revision,
    state: 'current',
    scanStartedAt: null,
    nextRetryAt: null,
  }));
}

function sourceStatusReports(params: Readonly<{
  definitions: readonly GithubAutomationWebhookSourceDefinitionV1[];
  observedAtMs: number;
  results: PluginActionResultById['automation.event.admit']['results'] | null;
}>): readonly AutomationEventSourceStatusInputV1[] {
  return params.definitions.map((definition, index) => {
    const result = params.results?.[index] ?? null;
    const settled = result?.checkpointSafe === true;
    const telemetry = classifyGithubAutomationAdmissionTelemetry(result);
    return {
      ...projectPluginEventAdmissionSourceStatusV1({
        definition,
        result: result ?? undefined,
        observationReceivedAt: params.observedAtMs,
        observedDelta: settled ? 1 : 0,
      }),
      // A retryable delivery has no terminal disposition, so it does not
      // multiply counters. Settled outcomes are mapped positionally to the
      // exact trigger definition that produced them.
      admittedDelta: telemetry.admittedDelta,
      skippedDelta: telemetry.skippedDelta,
    };
  });
}

async function admitAutomationWebhookEvent(params: Readonly<{
  input: PluginWebhookActionInput;
  normalized: NonNullable<ReturnType<typeof normalizeGithubWebhookDelivery>['automationEvent']>;
  context: PluginInvocationContext;
  currentSources: GithubAutomationWebhookSourceScanV1;
  includeCatalogReports?: boolean;
}>): Promise<PluginWebhookActionResult> {
  const currentSources = params.currentSources;
  const providerDefinitions = currentSources.definitions.filter((definition) => (
    isGithubAutomationDefinitionForSource(definition, params.normalized.sourceInstanceId, params.input.endpoint.webhookEndpointId)
  ));
  const catalogReports = params.includeCatalogReports === false
    ? []
    : catalogStatusReports({
        definitions: providerDefinitions,
        revision: currentSources.revision,
      });
  const definitions = providerDefinitions.filter((definition) => (
    definition.eventRef.localId === params.normalized.eventRef.localId
  ));
  if (definitions.length === 0) {
    if (catalogReports.length > 0) {
      await reportAutomationWebhookStatus({ context: params.context, reports: catalogReports });
    }
    return { kind: 'settled', disposition: 'ignored' };
  }
  const reportHealth = async (
    results: PluginActionResultById['automation.event.admit']['results'] | null,
  ): Promise<void> => {
    const reports = [
      ...catalogReports,
      ...sourceStatusReports({
        definitions,
        observedAtMs: params.input.delivery.receivedAtMs,
        results,
      }),
    ];
    if (reports.length === 0) return;
    await reportAutomationWebhookStatus({
      context: params.context,
      reports,
    });
  };

  let admitted: PluginActionResultById['automation.event.admit'];
  try {
    params.context.signal.throwIfAborted();
    const executed = await params.context.services.actions.execute('automation.event.admit', {
      eventRef: {
        pluginId: params.normalized.eventRef.pluginId,
        localId: params.normalized.eventRef.localId,
      },
      occurrenceId: params.normalized.occurrenceId,
      occurredAt: params.normalized.occurredAtMs,
      observationReceivedAt: params.input.delivery.receivedAtMs,
      payload: params.normalized.payload,
      definitions: definitions.map((definition) => ({
        automationId: definition.automationId,
        triggerId: definition.triggerId,
        triggerRevision: definition.triggerRevision,
        sourceSelectorId: definition.sourceSelectorId,
      })),
    }, { signal: params.context.signal });
    params.context.signal.throwIfAborted();
    // A policy deferral is not an admission: the occurrence never reached the
    // canonical Automation owner, so this delivery stays retryable instead of
    // being reported as a settled acceptance.
    if (isPluginActionApprovalRequestCreated(executed)) {
      await reportHealth(null);
      return {
        kind: 'retry',
        code: 'github.automation-unavailable',
      };
    }
    admitted = executed;
    if (!isCheckpointSafeAdmissionResult(admitted, definitions.length)) {
      await reportHealth(null);
      return {
        kind: 'retry',
        code: 'github.automation-unavailable',
      };
    }
  } catch (error) {
    if (params.context.signal.aborted) throw error;
    await reportHealth(null);
    return {
      kind: 'retry',
      code: 'github.automation-unavailable',
    };
  }
  await reportHealth(admitted.results);
  return { kind: 'settled', disposition: 'accepted' };
}

async function admitChannelComment(input: Readonly<{
  connectionId: string;
  webhookEndpointId: NonNullable<PluginWebhookActionInput['endpoint']['webhookEndpointId']>;
  providerDeliveryId: string;
  comment: NonNullable<ReturnType<typeof normalizeGithubWebhookDelivery>['comment']>;
  context: PluginInvocationContext;
}>): Promise<PluginWebhookActionResult> {
  const { connectionId, webhookEndpointId, comment, context: { services, signal } } = input;
  const ignored = { kind: 'settled', disposition: 'ignored' } as const;
  if (comment.isForeignEdit) return ignored;
  try {
    const snapshots = ConversationProviderConnectionReadResultV1Schema.parse(await services.actions.execute({
      pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead,
    }, { connectionId, webhookEndpointId }, { signal }));
    const connection = snapshots[connectionId];
    if (connection === undefined || !connection.enabled) return ignored;
    const config = parseGithubChannelProviderConfig(connection.providerConfig);
    if (config.githubAppInstallationId !== comment.installationId || config.repository.repositoryId !== comment.repositoryId
      || config.integrationPrincipal.id === comment.actor.id) return ignored;
    const actor = { id: comment.actor.id, label: comment.actor.login ?? undefined,
      kind: comment.actor.kind === 'unsupported' ? 'unknown' as const : comment.actor.kind };
    const permission = comment.endpointKind === 'pullRequest' && comment.body !== null
      ? githubWebhookCommentPermissionResult.parse(await services.actions.execute({
        pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID,
      }, { connection, actor: actor.label === undefined ? { id: actor.id } : { id: actor.id, label: actor.label } }, { signal }))
      : {};
    const observation = projectGithubIssueCommentIngress({
      config, transport: { kind: 'webhook', providerDeliveryId: input.providerDeliveryId }, unsupportedEdit: comment.isUnsupportedEdit,
      authorEdit: comment.isAuthorEdit && comment.endpointKind === 'pullRequest', ...permission,
      issue: {
        id: comment.issueId, number: comment.issueNumber, title: comment.issueTitle,
        kind: comment.endpointKind === 'pullRequest' ? 'githubPullRequest' : 'githubIssue',
      },
      comment: {
        id: comment.commentId, body: comment.body, issueNumber: comment.issueNumber,
        createdAtIso: new Date(comment.createdAtMs).toISOString(), updatedAtIso: new Date(comment.updatedAtMs).toISOString(),
        actor,
      },
    });
    await services.actions.execute({
      pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest,
    }, { connectionId, authorityEpoch: connection.authorityEpoch, entry: { observation, eventCandidate: null } }, { signal });
    signal.throwIfAborted();
    return { kind: 'settled', disposition: 'accepted' };
  } catch (error) {
    signal.throwIfAborted();
    if (!isPluginError(error)) return { kind: 'retry', code: 'github.channels-unavailable' };
    return error.retryable || error.code === 'channels_ingress_stale_authority'
      ? { kind: 'retry', code: error.code } : { kind: 'deadLetter', code: error.code };
  }
}

/** Projects deliveries already authenticated and opened by the webhook host. */
async function handleGithubWebhookActionV1(
  rawInput: unknown,
  context: PluginInvocationContext,
  observeDeploymentRun?: GithubDeploymentWebhookObserverV1,
): Promise<PluginWebhookActionResult> {
  context.signal.throwIfAborted();
  if (!isWebhookIngressHostCaller(context)) return invalidWebhookCallerResult();
  let input: PluginWebhookActionInput;
  let normalized: ReturnType<typeof normalizeGithubWebhookDelivery>;
  let connectionId: string | null = null;
  try {
    input = PluginWebhookActionInputSchema.parse(rawInput);
    if (!isMatchingWebhookContributionCaller(input, context)) {
      return invalidWebhookCallerResult();
    }
    if (input.verified.verifier === 'github_hmac_sha256_v1' && input.endpoint.webhookEndpointId !== undefined) {
      connectionId = parseConversationConnectionWebhookSourceInstanceIdV1(input.endpoint.sourceInstanceId);
    }
    normalized = normalizeGithubWebhookDelivery({
      rawBody: decodePluginWebhookActionRawBody(input),
      eventType: input.verified.eventType,
      providerDeliveryId: input.delivery.providerDeliveryId,
      receivedAtMs: input.delivery.receivedAtMs,
      consumesIssueComments: connectionId !== null,
    });
    context.signal.throwIfAborted();
  } catch (error) {
    if (context.signal.aborted) throw error;
    return {
      kind: 'deadLetter',
      code: 'github_payload_invalid',
    };
  }
  if (connectionId !== null && input.endpoint.webhookEndpointId !== undefined && normalized.comment !== null) {
    return admitChannelComment({ connectionId, webhookEndpointId: input.endpoint.webhookEndpointId,
      providerDeliveryId: normalized.providerDeliveryId, comment: normalized.comment, context });
  }
  if (normalized.deploymentRun !== undefined) {
    try {
      if (!observeDeploymentRun) throw new Error('github_deployment_observer_unavailable');
      const disposition = await observeDeploymentRun({ ...normalized.deploymentRun, sourceInstanceId: input.endpoint.sourceInstanceId }, context.signal);
      context.signal.throwIfAborted();
      return { kind: 'settled', disposition };
    } catch (error) {
      context.signal.throwIfAborted();
      return { kind: 'retry', code: 'github.deployment-unavailable' };
    }
  }
  if (normalized.automationEvents.length === 0) {
    return { kind: 'settled', disposition: 'ignored' };
  }
  try {
    const singleEvent = normalized.automationEvents.length === 1 ? normalized.automationEvents[0] : undefined;
    const sourceFilter: GithubAutomationWebhookSourceFilterV1 = singleEvent === undefined
      ? undefined
      : {
          eventRef: {
            pluginId: singleEvent.eventRef.pluginId,
            localId: singleEvent.eventRef.localId,
          },
          sourceContractVersion: GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION,
          sourceInstanceId: singleEvent.sourceInstanceId,
        };
    const currentSources = await readCurrentAutomationSources(context, sourceFilter);
    const multipleEvents = normalized.automationEvents.length > 1;
    const matchedProviderDefinitions = multipleEvents
      ? (() => {
          const sourceInstanceIds = new Set(normalized.automationEvents.map((event) => event.sourceInstanceId));
          return currentSources.definitions.filter((definition) => (
            [...sourceInstanceIds].some((sourceInstanceId) => (
              isGithubAutomationDefinitionForSource(definition, sourceInstanceId, input.endpoint.webhookEndpointId)
            ))
          ));
        })()
      : [];
    const deliveryCatalogReports = multipleEvents
      ? catalogStatusReports({ definitions: matchedProviderDefinitions, revision: currentSources.revision })
      : [];
    const results = await Promise.all(
      normalized.automationEvents.map((event) =>
        admitAutomationWebhookEvent({
          input,
          normalized: event,
          context,
          currentSources,
          includeCatalogReports: !multipleEvents,
        }),
      ),
    );
    if (deliveryCatalogReports.length > 0) {
      await reportAutomationWebhookStatus({ context, reports: deliveryCatalogReports });
    }
    const unsettled = results.find((result) => result.kind !== 'settled');
    if (unsettled !== undefined) return unsettled;
    const disposition: 'ignored' | 'accepted' = results.some(
      (result) => result.kind === 'settled' && result.disposition === 'accepted',
    )
      ? 'accepted'
      : 'ignored';
    return { kind: 'settled', disposition };
  } catch (error) {
    if (context.signal.aborted) throw error;
    return {
      kind: 'retry',
      code: 'github.automation-unavailable',
    };
  }
}

export function createGithubWebhookActionHandlerV1(options: Readonly<{ observeDeploymentRun?: GithubDeploymentWebhookObserverV1 }> = {}): GithubWebhookActionHandlerV1 {
  return (input, context) => handleGithubWebhookActionV1(input, context, options.observeDeploymentRun);
}

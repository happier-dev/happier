import { invalidActionOutputFailure } from './resultProjection.js';
import { z } from '../../zodRuntimePolicy.js';
import { throwIfAborted } from '../../abortSignal.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { getUsageQueryKey, normalizeUsageQuery, resolveUsageQueryPeriod, type UsageQuery } from '../../inputs/usageQuery.js';
import { mergePublicProfilePolicy, PublicProfilePolicyV1Schema, type PublicProfilePolicyV1,
  type PublicProfileMetadataV1, PublicProfileLinkV1Schema } from '../../account/publicProfile.js';
import { resolvePublicProfileArtifactPeriod } from '../../account/publicProfileAccounting.js';
import { PublicProfileOwnerReadV1AnswerSchema, PublicProfilePreparedRequestV1Schema, PublicProfileMutationResultV1Schema,
  type PublicProfileOwnerReadV1, type PublicProfilePreparedRequestV1, type PublicProfileOwnerRecordV1,
  type PublicProfileContextV1, type PublicProfileRefreshBodyV1 } from '../../account/publicProfilePublication.js';
import { PublicProfilePreviewIntentV1Schema, PublicProfilePublishIntentV1Schema, PublicProfileUpdateIntentV1Schema,
  type PublicProfilePreparationUnavailableReasonV1,
  type PublicProfileMetadataSelectionV1 } from '../../account/publicProfileIntents.js';
import { type PublicProfilePreparationActionIdV1 } from '../../account/publicProfileActionIds.js';
import { projectPublicProfilePreview, projectPublicProfileSnapshot, resolvePublicProfileUsageDemand, hasWiderPublicProfileUsageFields } from '../../account/projectPublicProfile.js';
import { ScmCredentialFreeRepositorySelectorV1Schema, type ScmHostingRepositoryGetResponseV1 } from '../../scm/repositoryClone.js';
import { UsageQueryBatchResultSchema, type UsageQueryResultSlice } from '../../usage/projectUsageQueryDelivery.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import type { UsageActionPorts } from './usageActions.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { preparePublicProfileLayout } from './publicProfileLayout.js';
import type { PublicProfileSnapshotBuildResult } from '../../account/publicProfileSnapshot.js';
export type { PublicProfileSnapshotBuildResult } from '../../account/publicProfileSnapshot.js';

type ProjectSelection = z.infer<typeof ScmCredentialFreeRepositorySelectorV1Schema>;
type RepositoryObservation = ScmHostingRepositoryGetResponseV1 | ActionExecuteFailure;
type ReadRepository = (selector: ProjectSelection, context: ActionExecutorContext) => Promise<RepositoryObservation>;

/** A live host retains the canonical preview computation, never a caller-supplied snapshot. */
export type PublicProfilePreviewAdmission = (query: UsageQuery, policy: PublicProfilePolicyV1) => PublicProfileSnapshotBuildResult | undefined;

/** Hosts bind custody and real IO only. Snapshot computation remains a shared domain owner. */
export type PublicProfileActionPorts = Readonly<{
  assertCurrent(context: ActionExecutorContext): void | Promise<void>;
  read(context: ActionExecutorContext): Promise<PublicProfileOwnerReadV1 | ActionExecuteFailure>;
  dispatchPrepared(request: PublicProfilePreparedRequestV1, context: ActionExecutorContext): Promise<unknown>;
  usage?: UsageActionPorts;
  /** Only key-holding hosts bind the canonical public snapshot computation. */
  buildSnapshot?(input: Readonly<{ queryResult: UsageQueryResultSlice; policy: PublicProfilePolicyV1; nowMs: number }>): PublicProfileSnapshotBuildResult;
  openRepositoryReader?(context: ActionExecutorContext): ((selector: ProjectSelection) => Promise<RepositoryObservation>) | null;
}>;

/** Both key-holding hosts bind the incumbent captured Account HTTP port here. */
export function bindPublicProfileActionPorts(input: Readonly<{
  homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>;
  assertCurrent: PublicProfileActionPorts['assertCurrent'];
  usage?: UsageActionPorts;
  getRepository?: ReadRepository;
  resolveRepositoryContext?(context: ActionExecutorContext): ActionExecutorContext | null;
  buildSnapshot?: PublicProfileActionPorts['buildSnapshot'];
}>): PublicProfileActionPorts {
  const { getRepository, resolveRepositoryContext } = input;
  return {
    assertCurrent: input.assertCurrent, usage: input.usage, buildSnapshot: input.buildSnapshot,
    openRepositoryReader: getRepository ? context => {
      const placement = resolveRepositoryContext ? resolveRepositoryContext(context) : context;
      return placement ? selector => getRepository(selector, placement) : null;
    } : undefined,
    read: async context => {
      const raw = await input.homeDomainAction({ actionId: 'account.public_profile.get', input: {}, context,
        ...(context.signal ? { signal: context.signal } : {}) });
      const refused = readActionFailureEnvelope(raw);
      if (refused) return refused;
      const parsed = PublicProfileOwnerReadV1AnswerSchema.safeParse(raw);
      return parsed.success ? parsed.data : invalidActionOutputFailure(parsed.error);
    },
    dispatchPrepared: (request, context) => input.homeDomainAction({
      actionId: `account.public_profile.${request.operation}`, input: {}, preparedRequest: request, context,
      ...(context.signal ? { signal: context.signal } : {}),
    }),
  };
}

export type PreparedPublicProfileAction = Readonly<{
  actionId: PublicProfilePreparationActionIdV1;
  request: PublicProfilePreparedRequestV1;
  /** The same admitted owner read supplies this host-local review identity and destination. */
  publicationContext: PublicProfileContextV1;
  /** Private selection feedback is local to the Action, never a published field. */
  omittedPrivateProjectCount?: number;
}>;
/** Local result consumed only by the native refresh scheduler. */
export const PublicProfileRefreshSkippedSchema = z.strictObject({
  kind: z.literal('refresh_skipped'),
  nextAutomaticRunAfterMs: z.nullable(z.number()),
});

export type PublicProfileActionPreparation = Readonly<{ kind: 'prepared'; effect: PreparedPublicProfileAction }>
  | Readonly<{ kind: 'settled'; result: ActionExecuteResult }>
  | Readonly<z.infer<typeof PublicProfileRefreshSkippedSchema>>;

const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
/** A captured Account refusal has one typed meaning across both host bindings. */
export class PublicProfileAccountScopeError extends Error {
  readonly code = 'action_account_scope_changed';
  constructor() { super('action_account_scope_changed'); }
}
async function check(ports: PublicProfileActionPorts, context: ActionExecutorContext) {
  throwIfAborted(context.signal);
  try { await ports.assertCurrent(context); }
  catch (error) {
    throwIfAborted(context.signal);
    throw new PublicProfileAccountScopeError();
  }
  throwIfAborted(context.signal);
}

/** Interpret lookup failures without treating them as repository visibility. */
function readRepositoryLookupFailure(observation: ScmHostingRepositoryGetResponseV1 | ActionExecuteFailure): ActionExecuteFailure | null {
  const refused = readActionFailureEnvelope(observation);
  if (refused) return refused;
  return 'kind' in observation && observation.kind === 'failed' ? {
    ...failure(observation.code), ...(observation.failureCause ? { failureCause: observation.failureCause } : {}),
  } : null;
}

async function resolveMetadata(input: PublicProfileMetadataSelectionV1, policy: PublicProfilePolicyV1,
  ports: PublicProfileActionPorts, context: ActionExecutorContext, paused?: PublicProfileOwnerRecordV1) {
  const { projectSelections: selected = [], ...disclosure } = input;
  const metadata: PublicProfileMetadataV1 = {
    ...(policy.fields.bio && disclosure.bio !== undefined ? { bio: disclosure.bio } : {}),
    ...(policy.fields.links && disclosure.links !== undefined ? { links: disclosure.links } : {}),
    ...(policy.fields.avatar && disclosure.avatar !== undefined ? { avatar: disclosure.avatar } : {}),
  };
  const candidates = policy.fields.projects ? selected : [];
  const projectSelections: ProjectSelection[] = [];
  let omittedPrivateProjectCount = 0;
  if (!candidates.length) return { metadata, projectSelections, omittedPrivateProjectCount };
  // Removing choices from a hidden edition can reuse its admitted links. Resume checks them afresh.
  if (paused && candidates.every(candidate => paused.projectSelections.some(saved => sameStrictJsonValue(saved, candidate)))) {
    return { metadata, projectSelections: candidates, omittedPrivateProjectCount };
  }
  const readRepository = ports.openRepositoryReader?.(context);
  if (!readRepository) return null;
  const observed = await Promise.all(candidates.map(readRepository));
  throwIfAborted(context.signal);
  const projects: NonNullable<PublicProfileMetadataV1['projects']> = [];
  for (const [index, observation] of observed.entries()) {
    const failed = readRepositoryLookupFailure(observation);
    if (failed) return failed;
    if ('kind' in observation && observation.kind === 'private') {
      omittedPrivateProjectCount += 1;
      continue;
    }
    if (!('kind' in observation) || observation.kind !== 'public') return null;
    const link = PublicProfileLinkV1Schema.safeParse(observation.repository);
    if (!link.success) return null;
    projectSelections.push(candidates[index]!);
    projects.push(link.data);
  }
  return { metadata: { ...metadata, projects }, projectSelections, omittedPrivateProjectCount };
}

async function recheckProjects(record: PublicProfileOwnerRecordV1, ports: PublicProfileActionPorts,
  context: ActionExecutorContext): Promise<PublicProfileRefreshBodyV1['projectWithdrawals'] | ActionExecuteFailure> {
  const selections = record.projectSelections;
  if (!record.policy?.fields.projects || !selections.length) return undefined;
  const readRepository = ports.openRepositoryReader?.(context);
  const links = record.metadata?.projects ?? [];
  const observed = readRepository ? await Promise.all(selections.map(readRepository)) : [];
  throwIfAborted(context.signal);
  const withdrawn = new Set<string>();
  for (const [index, selector] of selections.entries()) {
    const observation = observed[index];
    const failed = observation && readRepositoryLookupFailure(observation);
    if (failed && failed.errorCode !== 'repository_unavailable' && failed.errorCode !== 'machine_unreachable') return failed;
    const url = links[index]?.url;
    if (observation && 'kind' in observation) {
      if (observation.kind === 'private' || observation.kind === 'not_found'
          || (observation.kind === 'public' && observation.repository.url !== url)) {
        if (url) withdrawn.add(url);
        continue;
      }
      if (observation.kind === 'public') continue;
    }
    if (record.state === 'paused') return {
      ...failure('repository_unavailable'),
      details: { repository: selector.repository.nameWithOwner },
      ...(failed && failed.failureCause ? { failureCause: failed.failureCause } : {}),
    };
  }
  return withdrawn.size ? [...withdrawn] : undefined;
}

async function snapshot(query: UsageQuery, policy: PublicProfilePolicyV1, ports: PublicProfileActionPorts,
  context: ActionExecutorContext): Promise<PublicProfileSnapshotBuildResult> {
  const demand = resolvePublicProfileUsageDemand(policy);
  if (!demand.includeAccounting) {
    const nowMs = Date.now();
    const period = resolvePublicProfileArtifactPeriod(resolveUsageQueryPeriod(query, nowMs), query.timeZoneOffsetMinutes);
    if (!period) {
      return { kind: 'unavailable', reason: 'period_unavailable' };
    }
    return { kind: 'ready', snapshot: { v: 1, computedAtMs: nowMs,
      period,
      coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: {} } };
  }
  if (!ports.usage || !ports.buildSnapshot) return { kind: 'unavailable', reason: 'usage_unavailable' };
  const requested = normalizeUsageQuery({ ...query, ...demand, includeSeries: false,
    includeInsights: false, includeLeaders: false, includeModelTimeline: false, includeEngineTimeline: undefined, includeMessageStats: false,
    includeQuotaHistory: false, includeTranscriptEvidence: false });
  const queried = await ports.usage.query({ queries: [requested] }, { ...context, usageQueryReadiness: 'public_profile' });
  throwIfAborted(context.signal);
  if (readActionFailureEnvelope(queried)) return { kind: 'unavailable', reason: 'usage_unavailable' };
  const batch = UsageQueryBatchResultSchema.safeParse(queried);
  const slice = batch.success && batch.data.results.length === 1 ? batch.data.results[0] : undefined;
  if (!slice || slice.key !== getUsageQueryKey(requested)) return { kind: 'unavailable', reason: 'usage_unavailable' };
  const built = ports.buildSnapshot({ queryResult: slice, policy, nowMs: Date.now() });
  throwIfAborted(context.signal);
  return built;
}

/** Public preparation never inherits the ordinary private-history population. */
function publicQuery(query: UsageQuery) {
  const { relative, startMs, endMs } = query.period;
  const period = relative === undefined && startMs === undefined && endMs === undefined ? { relative: 'all' } : query.period;
  return normalizeUsageQuery({ ...query, period, population: 'public_eligible_personal', includeAccounting: true,
    includeActivity: true, activityResolution: 'both', includeSessionEvidence: true, includeWorkEvidence: true,
    includeQuotaHistory: false, includeTranscriptEvidence: false });
}

/** Intent preparation always precedes approval and generic Home-domain dispatch. */
export async function preparePublicProfileAction(actionId: PublicProfilePreparationActionIdV1, value: unknown,
  ports: PublicProfileActionPorts | undefined, context: ActionExecutorContext,
  layoutDeps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'artifactAction' | 'widgetCatalog'> = {}): Promise<PublicProfileActionPreparation> {
  const unavailable = (reason: PublicProfilePreparationUnavailableReasonV1): PublicProfileActionPreparation => ({ kind: 'settled', result: actionId === 'account.public_profile.preview'
    ? { ok: true, result: { kind: 'unavailable', reason } }
    : { ok: false, errorCode: 'public_profile_preparation_unavailable', error: 'public_profile_preparation_unavailable', details: { reason } },
  });
  if (!ports) return unavailable('preparation_unavailable');
  await check(ports, context);
  const read = await ports.read(context);
  throwIfAborted(context.signal);
  const refused = readActionFailureEnvelope(read);
  if (refused) return { kind: 'settled', result: refused };
  const parsedRead = PublicProfileOwnerReadV1AnswerSchema.safeParse(read);
  if (!parsedRead.success) return unavailable('invalid_stored_content');
  const owner = parsedRead.data;
  const record = owner.kind === 'ready' ? owner.record : null;
  const intervalMs = actionId === 'account.public_profile.refresh' ? context.publicProfileRefreshIntervalMs : undefined;
  if (intervalMs !== undefined) {
    if (record?.state !== 'published' || record.restriction) {
      return { kind: 'refresh_skipped', nextAutomaticRunAfterMs: null };
    }
    if (record.snapshot) {
      const untilDueMs = record.snapshot.computedAtMs + intervalMs - Date.now();
      if (untilDueMs > 0) return { kind: 'refresh_skipped', nextAutomaticRunAfterMs: untilDueMs };
    }
  }
  if (record?.restriction) return unavailable('restricted');
  if (actionId === 'account.public_profile.update') {
    const intent = PublicProfileUpdateIntentV1Schema.parse(value);
    if (!record?.policy) return unavailable('not_published');
    const layout = intent.layout ? await preparePublicProfileLayout(intent.layout, layoutDeps, context) : undefined;
    throwIfAborted(context.signal);
    if (layout && 'ok' in layout) return { kind: 'settled', result: layout };
    const policy = mergePublicProfilePolicy(record.policy, intent.policy);
    const selection = intent.metadataSelection ?? intent.restoreMetadataSelection;
    const paused = intent.metadataSelection && record.state === 'paused' ? record : undefined;
    const metadata = selection ? await resolveMetadata(selection, policy, ports, context, paused) : undefined;
    if (metadata === null) return unavailable('project_visibility_unavailable');
    if (metadata && 'ok' in metadata) return { kind: 'settled', result: metadata };
    throwIfAborted(context.signal);
    const query = intent.query ? publicQuery(intent.query) : record.query ? publicQuery(record.query) : null;
    const needsSnapshot = hasWiderPublicProfileUsageFields(record.policy, policy)
      || intent.query !== undefined && (!record.query || getUsageQueryKey(publicQuery(record.query)) !== getUsageQueryKey(query));
    const built = needsSnapshot && query ? await snapshot(query, policy, ports, context) : undefined;
    if (needsSnapshot && !query) return unavailable('invalid_stored_content');
    if (built?.kind === 'unavailable') return unavailable(built.reason);
    return { kind: 'prepared', effect: { actionId, publicationContext: owner.context,
      ...(metadata?.omittedPrivateProjectCount ? { omittedPrivateProjectCount: metadata.omittedPrivateProjectCount } : {}),
      request: PublicProfilePreparedRequestV1Schema.parse({ operation: 'update', body: {
        ...(intent.policy ? { policy: intent.policy } : {}),
        ...(metadata && intent.metadataSelection ? { metadata: metadata.metadata, projectSelections: metadata.projectSelections } : {}),
        ...(metadata && intent.restoreMetadataSelection ? { restoreMetadata: metadata.metadata,
          ...(metadata.projectSelections.length ? { projectSelections: metadata.projectSelections } : {}) } : {}),
        ...(intent.query ? { query } : {}), ...(built?.kind === 'ready' ? { snapshot: built.snapshot } : {}),
        ...(layout ? { layout } : {}), ...(intent.appearance ? { appearance: intent.appearance } : {}),
      } }),
    } };
  }
  if (!owner.context.handle) return unavailable('username_required');
  // A local preview needs no public destination. Publishing and facts replacement
  // still require the canonical service and its configured Report destination.
  if (actionId !== 'account.public_profile.preview') {
    if (!owner.context.service) return unavailable('public_ingress_unconfigured');
    if (!owner.context.urls) return unavailable('report_contact_unconfigured');
  }
  if (actionId === 'account.public_profile.refresh' || actionId === 'account.public_profile.resume') {
    if (!record?.policy || !record.query || record.state !== (actionId === 'account.public_profile.resume' ? 'paused' : 'published')) {
      return unavailable('not_published');
    }
    const query = publicQuery(record.query);
    const built = await snapshot(query, record.policy, ports, context);
    if (built.kind === 'unavailable') return unavailable(built.reason);
    const projectWithdrawals = await recheckProjects(record, ports, context);
    throwIfAborted(context.signal);
    if (projectWithdrawals && 'ok' in projectWithdrawals) return { kind: 'settled', result: projectWithdrawals };
    return { kind: 'prepared', effect: { actionId, publicationContext: owner.context,
      request: PublicProfilePreparedRequestV1Schema.parse({ operation: actionId === 'account.public_profile.resume' ? 'resume' : 'refresh',
        body: { query, snapshot: built.snapshot, ...(projectWithdrawals ? { projectWithdrawals } : {}) } }),
    } };
  }
  const intent = actionId === 'account.public_profile.preview'
    ? PublicProfilePreviewIntentV1Schema.parse(value) : PublicProfilePublishIntentV1Schema.parse(value);
  const layout = await preparePublicProfileLayout(intent.layout, layoutDeps, context);
  throwIfAborted(context.signal);
  if ('ok' in layout) return { kind: 'settled', result: layout };
  const policy = PublicProfilePolicyV1Schema.parse(intent.policy);
  const metadata = await resolveMetadata(intent.metadataSelection, policy, ports, context);
  if (!metadata) return unavailable('project_visibility_unavailable');
  if ('ok' in metadata) return { kind: 'settled', result: metadata };
  const query = publicQuery(intent.query);
  const preview = actionId === 'account.public_profile.publish' ? await context.publicProfilePreviewAdmission : null;
  throwIfAborted(context.signal);
  const built = preview?.(query, policy) ?? await snapshot(query, policy, ports, context);
  if (built.kind === 'unavailable') return unavailable(built.reason);
  if (actionId === 'account.public_profile.preview') {
    const view = projectPublicProfilePreview({ context: owner.context, policy, metadata: metadata.metadata,
      snapshot: built.snapshot, layout, appearance: intent.appearance, relativePeriod: query.period.relative });
    if (!view) return unavailable('preparation_unavailable');
    context.capturePublicProfilePreview?.((nextQuery, nextPolicy) =>
      getUsageQueryKey(query) === getUsageQueryKey(nextQuery) && !hasWiderPublicProfileUsageFields(policy, nextPolicy)
        ? { kind: 'ready', snapshot: projectPublicProfileSnapshot(built.snapshot, nextPolicy) } : undefined);
    return { kind: 'settled', result: { ok: true, result: { kind: 'ready', view,
      ...(metadata.omittedPrivateProjectCount ? { omittedPrivateProjectCount: metadata.omittedPrivateProjectCount } : {}),
    } } };
  }
  throwIfAborted(context.signal);
  return { kind: 'prepared', effect: { actionId, publicationContext: owner.context,
    ...(metadata.omittedPrivateProjectCount ? { omittedPrivateProjectCount: metadata.omittedPrivateProjectCount } : {}),
    request: PublicProfilePreparedRequestV1Schema.parse({ operation: 'publish', body: { policy,
      metadata: metadata.metadata, projectSelections: metadata.projectSelections, query,
      snapshot: built.snapshot, layout, appearance: intent.appearance } }),
  } };
}

/** Dispatch the single prepared effect to its captured destination. */
export async function executePublicProfileAction(effect: PreparedPublicProfileAction, ports: PublicProfileActionPorts,
  context: ActionExecutorContext): Promise<ActionExecuteResult> {
  throwIfAborted(context.signal);
  const raw = await ports.dispatchPrepared(effect.request, context);
  const refused = readActionFailureEnvelope(raw);
  if (refused) return refused;
  const result = PublicProfileMutationResultV1Schema.safeParse(raw);
  if (!result.success) return invalidActionOutputFailure(result.error);
  return { ok: true, result: { ...result.data,
    ...(result.data.kind === 'updated' && effect.omittedPrivateProjectCount
      ? { omittedPrivateProjectCount: effect.omittedPrivateProjectCount } : {}),
  } };
}

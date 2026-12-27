import type { SentrySourceContext } from '../api/sentryApiClient.js';
import {
  TriageTaskWriteResultV1Schema,
  type TriageTaskWriteResultV1,
  type TriageSourceObservationV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
import { settleAtMostOnceProviderWrite } from '@happier-dev/triage-sources/runtime';

import { createSentryApiClient, type SentryApiClientV1, type SentryApiOutcomeV1, type SentryIssueUpdateV1 } from '../api/sentryApiClient.js';
import { classifySentryFailure } from '../api/sentryFailure.js';
import { readSentryIssue, type SentryGetOutcomeV1 } from '../entries/getIssueOutcome.js';
import { SENTRY_FAILURE_CODES } from '../sentryContracts.js';
import type { SentryInvokedInstanceV1 } from '../instances/sentryCollisionScope.js';
import { admitSentryEntryInvocation, listSentryInstances, resolveInstanceDeployment } from './operations.js';
import { toTriagePresentObservation, toTriageFailure } from './observation.js';
import { SentryIssueAssignInputV1Schema, SentryIssueStatusInputV1Schema, type SentryIssueStatusResultV1Schema, SentryIssueWriteInputV1Schema } from './writeContracts.js';

type Present = Extract<TriageSourceObservationV1, { kind: 'present' }>;
type Target = ReturnType<typeof SentryIssueWriteInputV1Schema.parse>;
type WriteTarget = Readonly<{ client: SentryApiClientV1; instance: SentryInvokedInstanceV1; issueId: string }>;

async function writeConfiguredSentryIssue(
  target: Target,
  update: SentryIssueUpdateV1,
  context: SentrySourceContext,
): Promise<TriageTaskWriteResultV1> {
  const admitted = admitSentryEntryInvocation({
    localInstanceKey: target.instance.localInstanceKey,
    configurationToken: target.instance.configuration.token,
    localRef: target.localRef,
  });
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  const client = await createSentryApiClient(context, {
    account: target.instance.binding.account, deployment: admitted.deployment, nowMs: Date.now,
  });
  return writeSentryIssue({ client, instance: admitted.instance, issueId: target.localRef.entryId }, update, context.signal);
}

async function writeSentryIssue(
  { client, instance, issueId }: WriteTarget,
  update: SentryIssueUpdateV1,
  signal: AbortSignal,
  observed?: SentryGetOutcomeV1,
): Promise<TriageTaskWriteResultV1> {
  const read = () => readSentryIssue(client, instance, issueId);
  const before = observed ?? await read();
  if (before.kind === 'merged') return { kind: 'refused', reason: 'sentry-issue-merged' };
  if (before.kind === 'unresolved') return { kind: 'failed', failure: toTriageFailure(before.failure) };
  if (signal.aborted) {
    return { kind: 'failed', failure: { class: 'transient', code: SENTRY_FAILURE_CODES.cancelled } };
  }

  const matches = (current: Extract<SentryGetOutcomeV1, { kind: 'present' }>) => (
    'status' in update
      ? current.nativeStatus === update.status
        && (update.status !== 'ignored' || current.nativeSubstatus === update.substatus)
      : update.assignedTo === null ? current.assignedTo === null
      : current.assignedTo !== null && current.assignedTo !== undefined
        && `${current.assignedTo.type}:${current.assignedTo.id}` === update.assignedTo
  );
  const settlement = await settleAtMostOnceProviderWrite<SentryApiOutcomeV1, Present, TriageSourceFailureV1>({
    dispatch: () => client.updateIssue({
      organizationId: instance.organizationId,
      issueId,
      update,
    }),
    // A successful response or an answer-lost/server failure requires a fresh read.
    // This invocation never replays even a naturally idempotent PUT.
    mayHaveChanged: (outcome) => outcome.kind === 'failed'
      || outcome.response.status >= 500
      || (outcome.response.status >= 200 && outcome.response.status < 300),
    confirm: async () => {
      const current = await read();
      if (current.kind === 'unresolved') return { kind: 'uncertain', failure: toTriageFailure(current.failure) };
      if (current.kind === 'merged') return { kind: 'uncertain' };
      const observation = toTriagePresentObservation(current.snapshot);
      return { kind: matches(current) ? 'applied' : 'uncertain', observation };
    },
  });
  if (settlement.kind !== 'settled') return TriageTaskWriteResultV1Schema.parse(settlement);
  const outcome = settlement.result;
  const failure = outcome.kind === 'failed' ? outcome.failure : classifySentryFailure({
    kind: 'status', operation: 'issue', nowMs: Date.now(), response: outcome.response,
  });
  return { kind: 'failed', failure: toTriageFailure(failure) };
}

export async function resolveSentryIssue(
  input: unknown, context: SentrySourceContext,
): Promise<ReturnType<typeof SentryIssueStatusResultV1Schema.parse>> {
  const target = SentryIssueStatusInputV1Schema.parse(input);
  if (!('issueId' in target)) return writeConfiguredSentryIssue(target, { status: 'resolved' }, context);

  const listed = await listSentryInstances({ v: 1 }, context);
  if (listed.kind === 'failed') return { kind: 'failed', failure: listed.failure };
  if (listed.kind === 'incomplete') return { kind: 'uncertain', ...(listed.failure ? { failure: listed.failure } : {}) };
  if (listed.failures.length) return { kind: 'failed', failure: listed.failures[0]!.failure };
  if (!listed.candidates.length) return { kind: 'not_connected', summary: 'No connected Sentry organization was available.' };

  // An incident's numeric ID does not identify a deployment or organization.
  let match: { target: WriteTarget; observed: SentryGetOutcomeV1; key: string } | undefined;
  for (const candidate of listed.candidates) {
    if (!('account' in candidate.binding)) continue;
    if (match?.key === candidate.localInstanceKey) continue;
    const routed = resolveInstanceDeployment(candidate.localInstanceKey);
    if (!routed.ok) return { kind: 'failed', failure: toTriageFailure(routed.failure) };
    const client = await createSentryApiClient(context, {
      account: candidate.binding.account, deployment: routed.deployment, nowMs: Date.now,
    });
    const observed = await readSentryIssue(client, routed.instance, target.issueId);
    if (observed.kind === 'unresolved') {
      if (observed.failure.code === SENTRY_FAILURE_CODES.notFoundUnverified) continue;
      return { kind: 'failed', failure: toTriageFailure(observed.failure) };
    }
    if (match) return { kind: 'uncertain' };
    match = { target: { client, instance: routed.instance, issueId: target.issueId }, observed, key: candidate.localInstanceKey };
  }
  if (!match) return { kind: 'uncertain', failure: { class: 'unknown', code: SENTRY_FAILURE_CODES.notFoundUnverified } };
  return writeSentryIssue(match.target, { status: target.status }, context.signal, match.observed);
}

export async function archiveSentryIssue(input: unknown, context: SentrySourceContext): Promise<TriageTaskWriteResultV1> {
  return writeConfiguredSentryIssue(SentryIssueWriteInputV1Schema.parse(input), { status: 'ignored', substatus: 'archived_forever' }, context);
}

export async function assignSentryIssue(input: unknown, context: SentrySourceContext): Promise<TriageTaskWriteResultV1> {
  const { assignee, ...target } = SentryIssueAssignInputV1Schema.parse(input);
  return writeConfiguredSentryIssue(target, { assignedTo: assignee === null ? null : `${assignee.type}:${assignee.id}` }, context);
}

/**
 * The three bound Triage source operations (`CONTRACT.md` §3.1, §5;
 * `SENTRY.md` §2.4, §3, §4).
 *
 * Each operation is the whole vertical for one Action invocation: it validates
 * the published input, resolves the exact account's route, materializes that
 * exact account inside one request closure, and projects the Sentry-owned
 * result into the published contract. It owns no registry, cache, scheduler, or
 * second route authority, and it never enumerates Actions or writes configured
 * state — Settings owns every configuration write through the target's
 * administration Action.
 */

import type { SentrySourceContext } from '../api/sentryApiClient.js';
import type {
  ConnectedAccountMetadataList,
  ConnectedAccountRef,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { readTriageSourceAccountListingV1 } from '@happier-dev/triage-sources/runtime';
import { fitActionResultSequenceV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import {
  TriageGetInputV1Schema,
  isTriageSourceConnectedAccountInstanceV1,
  TriageListInstancesInputV1Schema,
  TriageScanInputV1Schema,
  type TriageGetResultV1,
  type TriageListInstancesResultV1,
  type TriageScanResultV1,
  type TriageSourceEntryLocalRefV1,
  type TriageSourceFailureV1,
  type TriageSourceInstanceDraftV1,
} from '@happier-dev/triage-protocol/v1';

import {
  SENTRY_CONNECTED_ACCOUNT_PURPOSE,
  SENTRY_ENTRY_KIND_ID,
  SENTRY_FAILURE_CODES,
  SENTRY_ORGANIZATIONS_PAGE_SIZE,
  type SentryFailureV1,
} from '../sentryContracts.js';
import { createSentryApiClient, type SentryApiClientV1 } from '../api/sentryApiClient.js';
import { classifySentryFailure } from '../api/sentryFailure.js';
import { readSentryNextPageRelation } from '../api/sentryLinkHeader.js';
import { resolveSentryAccountRoute } from '../auth/sentryAccountRoute.js';
import type { SentryDeploymentV1 } from '../auth/sentryOrigin.js';
import { readSentryIssue } from '../entries/getIssueOutcome.js';
import {
  deriveSentryCollisionScope,
  isSentryNumericId,
  type SentryInvokedInstanceV1,
} from '../instances/sentryCollisionScope.js';
import {
  decodeSentryInstanceConfiguration,
  decodeSentryLocalInstanceKey,
  encodeSentryInstanceConfiguration,
  encodeSentryLocalInstanceKey,
} from '../instances/sentryInstanceConfiguration.js';
import {
  parseSentryOrganizationsPage,
  type SentryOrganizationV1,
} from '../instances/sentryOrganizations.js';
import { executeSentryScanPage } from '../scan/scanIssuesPage.js';

import {
  SENTRY_MOVING_SCAN_REASON,
  toTriageFailure,
  toTriageLocalRef,
  toTriagePresentObservation,
  toTriageScanEvidence,
  toTriageScanObservation,
} from './observation.js';

type SentryAccountBindingV1 = Readonly<{
  purpose: string;
  account: ConnectedAccountRef;
}>;

type SentryInstanceFailureV1 = Readonly<{
  binding: SentryAccountBindingV1;
  localInstanceKey?: string;
  failure: TriageSourceFailureV1;
}>;

const UNSUPPORTED_CONTRACT = 'unsupportedContract' as const;

export function sourceFailure(
  code: string,
  failureClass = UNSUPPORTED_CONTRACT,
): TriageSourceFailureV1 {
  return Object.freeze({ class: failureClass, code });
}

/**
 * The one admission rule every entry-scoped invocation shares.
 *
 * `get` and each detail read receive the same two values — a configured instance
 * and a local ref — and must answer the same question before a request exists:
 * does this ref actually belong to the instance that was invoked? Routing,
 * configuration agreement, scope agreement and id shape are checked here once,
 * so a detail read can never reach an issue through an instance whose scope
 * would have refused it.
 */
export function admitSentryEntryInvocation(input: Readonly<{
  localInstanceKey: string;
  configurationToken: string;
  localRef: Readonly<{ kindId: string; collisionScope: string; entryId: string }>;
}>): Readonly<{ ok: true; instance: SentryInvokedInstanceV1; deployment: SentryDeploymentV1 }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }> {
  const routed = resolveInstanceDeployment(input.localInstanceKey);
  if (!routed.ok) {
    return Object.freeze({ ok: false as const, failure: toTriageFailure(routed.failure) });
  }
  const configuration = decodeSentryInstanceConfiguration(input.configurationToken);
  if (
    !configuration.ok
    || configuration.configuration.organizationId !== routed.instance.organizationId
  ) {
    return Object.freeze({
      ok: false as const,
      failure: sourceFailure(SENTRY_FAILURE_CODES.invokedOrganizationMismatch),
    });
  }
  // A ref from another deployment or organization is refused before a request
  // is built, never re-scoped onto this instance.
  if (
    input.localRef.kindId !== SENTRY_ENTRY_KIND_ID
    || input.localRef.collisionScope !== deriveSentryCollisionScope(routed.instance)
  ) {
    return Object.freeze({
      ok: false as const,
      failure: sourceFailure(SENTRY_FAILURE_CODES.invokedOrganizationMismatch),
    });
  }
  if (!isSentryNumericId(input.localRef.entryId)) {
    return Object.freeze({
      ok: false as const,
      failure: sourceFailure(SENTRY_FAILURE_CODES.responseUnparseable),
    });
  }
  return Object.freeze({
    ok: true as const,
    instance: routed.instance,
    deployment: routed.deployment,
  });
}

/** The configured-instance route is the origin its durable local key encodes. */
export function resolveInstanceDeployment(
  localInstanceKey: string,
): Readonly<{ ok: true; instance: SentryInvokedInstanceV1; deployment: SentryDeploymentV1 }>
  | Readonly<{ ok: false; failure: SentryFailureV1 }> {
  const decoded = decodeSentryLocalInstanceKey(localInstanceKey);
  if (!decoded.ok) {
    return Object.freeze({
      ok: false as const,
      failure: Object.freeze({
        class: UNSUPPORTED_CONTRACT,
        code: SENTRY_FAILURE_CODES.regionOriginUndeclared,
      }),
    });
  }
  const route = resolveSentryAccountRoute([decoded.instance.deploymentOrigin]);
  return route.ok
    ? Object.freeze({ ok: true as const, instance: decoded.instance, deployment: route.deployment })
    : Object.freeze({ ok: false as const, failure: route.failure });
}

function organizationsUrl(origin: string, cursor?: string): string {
  const url = new URL('/api/0/organizations/', origin);
  url.searchParams.set('per_page', String(SENTRY_ORGANIZATIONS_PAGE_SIZE));
  if (cursor !== undefined) url.searchParams.set('cursor', cursor);
  return url.toString();
}

function organizationDisplayLabel(organization: SentryOrganizationV1): string {
  return organization.name ?? organization.slug ?? organization.organizationId;
}

function buildDraft(input: Readonly<{
  binding: SentryAccountBindingV1;
  deployment: SentryDeploymentV1;
  organization: SentryOrganizationV1;
}>): TriageSourceInstanceDraftV1 | null {
  const instance: SentryInvokedInstanceV1 = {
    deploymentOrigin: input.deployment.origin,
    organizationId: input.organization.organizationId,
  };
  try {
    return Object.freeze({
      v: 1 as const,
      binding: input.binding,
      localInstanceKey: encodeSentryLocalInstanceKey(instance),
      // An explicit origin or region change is reconfiguration, never a hidden
      // alias migration, so this key is locator-derived rather than stable.
      keyStability: 'locatorDerived' as const,
      configuration: Object.freeze({
        v: 1 as const,
        token: encodeSentryInstanceConfiguration({
          v: 1,
          organizationId: input.organization.organizationId,
          projectScope: { kind: 'all' },
          environmentScope: { kind: 'all' },
        }),
      }),
      locator: Object.freeze({
        v: 1 as const,
        displayLabel: organizationDisplayLabel(input.organization),
      }),
    }) as TriageSourceInstanceDraftV1;
  } catch {
    return null;
  }
}

/**
 * Walks one exact account's organization listing.
 *
 * Every page is bounded, same-origin, strictly forward, and carries the
 * invocation's signal through the shared client. A missing `Link` on this
 * cursor-capable endpoint is reported rather than read as a finished walk.
 */
async function collectAccountCandidates(input: Readonly<{
  client: SentryApiClientV1;
  binding: SentryAccountBindingV1;
  deployment: SentryDeploymentV1;
  nowMs: number;
}>): Promise<Readonly<{
  candidates: readonly TriageSourceInstanceDraftV1[];
  failures: readonly SentryInstanceFailureV1[];
  /**
   * The first reason this account's organizations are not all here.
   *
   * A skipped provider row and a walk that stopped before Sentry itself said
   * `results="false"` are the same fact for a reader: the candidate list is a
   * prefix, not the account's organizations. Discovery reports it as
   * `incomplete` rather than offering a partial list as the whole one (§2.4).
   */
  incompleteReason: TriageSourceFailureV1 | null;
}>> {
  const candidates: TriageSourceInstanceDraftV1[] = [];
  const failures: SentryInstanceFailureV1[] = [];
  const requestedCursors = new Set<string>();
  /**
   * The organizations already recorded by this walk, keyed the way a candidate is
   * actually identified — `localInstanceKey`, under this one account binding.
   *
   * A Sentry cursor is an OFFSET triple, so a concurrent create, delete or rename
   * shifts the window and the next page repeats a row this walk already has. Both
   * copies used to become candidates: Settings offered the same organization twice,
   * and each duplicate spent one of the draft slots a DISTINCT organization needed.
   * A repeat is provider paging, not a contract failure, so it is dropped silently
   * rather than reported.
  */
  const recordedInstanceKeys = new Set<string>();
  let cursor: string | undefined;
  let incompleteReason: TriageSourceFailureV1 | null = null;

  // Every failure this walk reports is also a reason its candidate list is a
  // prefix: a page it could not read, a row it could not parse, and a next
  // relation it will not follow all leave organizations unobserved.
  const fail = (failure: TriageSourceFailureV1): void => {
    failures.push(Object.freeze({ binding: input.binding, failure }));
    incompleteReason ??= failure;
  };

  for (;;) {
    const url = organizationsUrl(input.deployment.origin, cursor);
    const outcome = await input.client.request({ url, operation: 'organizations' });
    if (outcome.kind === 'failed') {
      fail(toTriageFailure(outcome.failure));
      break;
    }
    const { response } = outcome;
    if (response.status !== 200) {
      fail(toTriageFailure(classifySentryFailure({
        kind: 'status',
        operation: 'organizations',
        nowMs: input.nowMs,
        response,
      })));
      break;
    }

    let body: unknown;
    try {
      body = JSON.parse(response.bodyText);
    } catch {
      fail(toTriageFailure(classifySentryFailure({
        kind: 'unparseable',
        operation: 'organizations',
      })));
      break;
    }

    const page = parseSentryOrganizationsPage({ deployment: input.deployment, body });
    if (Array.isArray(body) && page.organizations.length < body.length && page.failure !== null) {
      incompleteReason ??= toTriageFailure(page.failure);
    }
    for (const organization of page.organizations) {
      const draft = buildDraft({
        binding: input.binding,
        deployment: input.deployment,
        organization,
      });
      if (draft === null) {
        fail(sourceFailure(SENTRY_FAILURE_CODES.malformedOrganizationRow));
        continue;
      }
      // A repeat is provider paging, not a second configured choice.
      if (recordedInstanceKeys.has(draft.localInstanceKey)) continue;
      recordedInstanceKeys.add(draft.localInstanceKey);
      candidates.push(draft);
    }
    if (page.failure !== null) fail(toTriageFailure(page.failure));

    const relation = readSentryNextPageRelation(response.headers);
    if (relation.kind === 'headerAbsent') {
      fail(sourceFailure(SENTRY_FAILURE_CODES.paginationHeaderAbsent));
      break;
    }
    // Pagination metadata this source cannot read stops discovery with its own
    // reason: the organizations already accepted stay candidates, and the result
    // stays explicitly incomplete rather than claiming a complete account walk.
    if (relation.kind === 'unusable') {
      fail(sourceFailure(SENTRY_FAILURE_CODES.paginationCursorMalformed));
      break;
    }
    if (relation.kind === 'exhausted') break;
    if (requestedCursors.has(relation.cursor)) {
      fail(sourceFailure(SENTRY_FAILURE_CODES.paginationCursorNotAdvancing));
      break;
    }
    requestedCursors.add(relation.cursor);
    cursor = relation.cursor;
  }

  return Object.freeze({
    candidates: Object.freeze(candidates),
    failures: Object.freeze(failures),
    incompleteReason,
  });
}

/**
 * Orders accounts by a separator no component can contain.
 *
 * The separator is written as the ESCAPE `\u0000`, not as a literal NUL byte. Two raw
 * NUL bytes made this file `data` rather than text, and `rg` reports such a file as
 * "binary file matches" WITHOUT printing the line — so every repository-absence proof
 * that greps this package silently skipped this module. The runtime value is identical.
 */
function compareAccounts(left: ConnectedAccountRef, right: ConnectedAccountRef): number {
  const leftKey = `${left.service.pluginId}\u0000${left.service.localId}\u0000${left.accountId}`;
  const rightKey = `${right.service.pluginId}\u0000${right.service.localId}\u0000${right.accountId}`;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

/**
 * `listInstances` returns Settings candidates only. It performs no
 * configured-instance lifecycle write on a matching, missing, newly observed or
 * no-longer-observed tuple.
 */
export async function listSentryInstances(
  input: unknown,
  context: SentrySourceContext,
): Promise<TriageListInstancesResultV1> {
  TriageListInstancesInputV1Schema.parse(input);
  const nowMs = Date.now();

  // A purpose with no selected account has an empty authorized set: the host
  // declines to list it, and calling that a Sentry failure would accuse a
  // deployment this source never contacted while hiding the one thing the reader
  // can act on. The shared owner is what decides that, so every source answers a
  // first run the same way; every other refusal keeps propagating exactly as before.
  const outcome = await readTriageSourceAccountListingV1({
    connectedAccounts: context.services.connectedAccounts,
    purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
    signal: context.signal,
  });
  if (outcome.kind === 'failed') throw outcome.error;
  const listed: ConnectedAccountMetadataList = outcome.kind === 'unbound'
    ? { status: 'complete', accounts: [] }
    : outcome.listing;

  const accounts = [...listed.accounts]
    .sort((left, right) => compareAccounts(left.account, right.account));

  const perAccount = await Promise.all(accounts.map(async (entry): Promise<Readonly<{
    candidates: readonly TriageSourceInstanceDraftV1[];
    failures: readonly SentryInstanceFailureV1[];
    incompleteReason: TriageSourceFailureV1 | null;
  }>> => {
    const binding: SentryAccountBindingV1 = Object.freeze({
      purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE,
      account: entry.account,
    });
    const route = resolveSentryAccountRoute(entry.connectedAccountOrigins);
    if (!route.ok) {
      return {
        candidates: [],
        failures: [Object.freeze({ binding, failure: toTriageFailure(route.failure) })],
        incompleteReason: null,
      };
    }
    const client = await createSentryApiClient(context, {
      account: entry.account,
      deployment: route.deployment,
      nowMs: () => nowMs,
    });
    return collectAccountCandidates({
      client,
      binding,
      deployment: route.deployment,
      nowMs,
    });
  }));

  const candidates: TriageSourceInstanceDraftV1[] = [];
  const failures: SentryInstanceFailureV1[] = [];
  let incompleteReason: TriageSourceFailureV1 | null = null;
  for (const walked of perAccount) {
    candidates.push(...walked.candidates);
    failures.push(...walked.failures);
    incompleteReason ??= walked.incompleteReason;
  }

  const frozenFailures = Object.freeze([...failures]);
  // Both an incomplete native walk and omission at the public response byte
  // boundary preserve useful candidates without claiming complete discovery.
  const listingFailure = listed.status === 'truncated'
    ? sourceFailure(SENTRY_FAILURE_CODES.accountListTruncated) : incompleteReason;
  return fitActionResultSequenceV1(candidates, (included, omittedCount): TriageListInstancesResultV1 => {
    const failure = listingFailure ?? (omittedCount > 0
      ? sourceFailure(SENTRY_FAILURE_CODES.instanceListResponseTruncated) : null);
    const retained = Object.freeze([...included]);
    if (failure !== null) return Object.freeze({
      kind: 'incomplete' as const, candidates: retained, failures: frozenFailures, failure,
    });
    return Object.freeze({ kind: 'complete' as const, candidates: retained, failures: frozenFailures });
  }).result;
}

/** One provider page of the V1 full scan for one exact configured instance. */
export async function scanSentrySource(
  input: unknown,
  context: SentrySourceContext,
): Promise<TriageScanResultV1> {
  const parsed = TriageScanInputV1Schema.parse(input);
  const failed = (failure: TriageSourceFailureV1): TriageScanResultV1 => Object.freeze({
    kind: 'failed' as const,
    failure,
  });

  if (!isTriageSourceConnectedAccountInstanceV1(parsed.instance)) {
    return failed(sourceFailure('unsupported-credential-source'));
  }

  const routed = resolveInstanceDeployment(parsed.instance.localInstanceKey);
  if (!routed.ok) return failed(toTriageFailure(routed.failure));

  const configuration = decodeSentryInstanceConfiguration(parsed.instance.configuration.token);
  if (
    !configuration.ok
    || configuration.configuration.organizationId !== routed.instance.organizationId
  ) {
    return failed(sourceFailure(SENTRY_FAILURE_CODES.invokedOrganizationMismatch));
  }

  const client = await createSentryApiClient(context, {
    account: parsed.instance.binding.account,
    deployment: routed.deployment,
    nowMs: () => Date.now(),
  });

  const page = await executeSentryScanPage({
    client,
    configured: routed.instance,
    ...(configuration.configuration.projectScope.kind === 'selected'
      ? { projectIds: configuration.configuration.projectScope.unitIds } : {}),
    // The mutable organization slug is locator presentation only and is never
    // recovered from configuration or a response to route a request.
    organizationSlug: null,
    page: parsed.page.kind === 'initial'
      ? { kind: 'initial', scanLimit: parsed.page.limit }
      : { kind: 'continuation', token: parsed.page.continuation.token },
    nowMs: Date.now(),
  });

  if (page.kind === 'failed') return failed(toTriageFailure(page.failure));

  const observations = Object.freeze(page.observations.map(toTriageScanObservation));
  if (page.continuation === null) {
    return Object.freeze({
      kind: 'complete' as const,
      observations,
      evidence: page.health === null
        ? Object.freeze({ kind: 'walkFinished' as const })
        : toTriageScanEvidence(page.health),
    });
  }
  return Object.freeze({
    kind: 'page' as const,
    observations,
    // A page in flight is not a finished walk. Sentry orders this pass by a
    // mutating clock, so an in-progress page is honestly `moving`.
    evidence: page.health === null
      ? Object.freeze({ kind: 'moving' as const, reason: SENTRY_MOVING_SCAN_REASON })
      : toTriageScanEvidence(page.health),
    continuation: Object.freeze({ v: 1 as const, token: page.continuation }),
  });
}

/** One authoritative read of one local ref through one exact configured instance. */
export async function getSentrySourceEntry(
  input: unknown,
  context: SentrySourceContext,
): Promise<TriageGetResultV1> {
  const parsed = TriageGetInputV1Schema.parse(input);
  const localRef: TriageSourceEntryLocalRefV1 = toTriageLocalRef({
    kindId: SENTRY_ENTRY_KIND_ID,
    collisionScope: parsed.localRef.collisionScope,
    entryId: parsed.localRef.entryId,
  });
  const unresolved = (failure: TriageSourceFailureV1): TriageGetResultV1 => Object.freeze({
    kind: 'unresolved' as const,
    localRef: Object.freeze({
      kindId: parsed.localRef.kindId,
      collisionScope: parsed.localRef.collisionScope,
      entryId: parsed.localRef.entryId,
    }),
    failure,
  });

  if (!isTriageSourceConnectedAccountInstanceV1(parsed.instance)) {
    return unresolved(sourceFailure('unsupported-credential-source'));
  }

  const routed = admitSentryEntryInvocation({
    localInstanceKey: parsed.instance.localInstanceKey,
    configurationToken: parsed.instance.configuration.token,
    localRef: parsed.localRef,
  });
  if (!routed.ok) return unresolved(routed.failure);

  const client = await createSentryApiClient(context, {
    account: parsed.instance.binding.account,
    deployment: routed.deployment,
    nowMs: () => Date.now(),
  });
  const resolved = await readSentryIssue(client, routed.instance, parsed.localRef.entryId, { includeOverview: true });

  switch (resolved.kind) {
    case 'present':
      return Object.freeze({
        ...toTriagePresentObservation(resolved.snapshot),
        ...(resolved.overview === undefined ? {} : { detailData: resolved.overview }),
      });
    case 'merged':
      return Object.freeze({
        kind: 'merged' as const,
        localRef,
        successor: toTriageLocalRef(resolved.successor),
      });
    case 'unresolved':
      return unresolved(toTriageFailure(resolved.failure));
  }
}

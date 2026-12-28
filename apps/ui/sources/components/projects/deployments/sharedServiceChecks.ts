import * as React from 'react';

import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import type { ConfiguredHealthResultsState } from '@/components/store/inventory/configuredHealthResults';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import type { ConfiguredCheckDefinitionFacts } from '@/components/store/inventory/useConfiguredCheckDefinitions';
import { resolveAccountActorPresentation, resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { serverAccountScopedResourceKey, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { describeActionExecutionPrerequisite, isMachineUnreachableFailureCode, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { observeDeploymentSavedChecks, type DeploymentSavedCheckSnapshot } from './observeDeploymentSavedChecks';
import { buildServiceCheckHref } from './deploymentNavigation';
import { projectSharedServiceCheckDefinition } from './serviceCheckPresentation';
import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentEnvironmentTitles } from './useDeploymentReads';

const m = 'projects.deployments.monitoring' as const;

export type SharedServiceCheckRead = NonNullable<DeploymentSavedCheckSnapshot['shared']>;
type SharedRead = SharedServiceCheckRead;
type SharedValue = Extract<SharedRead, { kind: 'ready' }>['value'];
type SharedItem = SharedValue['items'][number];
type SharedFailure = SharedValue['unavailable'][number] | Extract<SharedRead, { kind: 'failed' }>;

/**
 * A check a colleague set up on a shared Environment, in the saved Check row's own shape: the Checks list and the Check
 * detail draw it as they draw the person's own. It carries what its watcher discloses to a member (no address, cause,
 * alert or Automation), so nothing about it can be changed from here.
 */
export type SharedServiceCheckRow = Readonly<{
  kind: 'sharedCheck';
  key: string;
  scope: ServerAccountScope;
  automationId: string;
  triggerId: string;
  native: Readonly<{ name: string; enabled: boolean }>;
  definitionFacts: ConfiguredCheckDefinitionFacts;
  lastResults: ConfiguredHealthResultsState;
  environment: Readonly<{ id: string; title: string | null }>;
  /** Who set it up; null while their name is still being read. */
  setUpBy: string | null;
}>;
/** One row of the Checks list: the person's own saved check, or one shared with them through its Environment. */
export type ServiceCheckRow = ManagedConfiguredCheckRow | SharedServiceCheckRow;

/** Where a Check opens as its page: a colleague's is read through the Environment it belongs to. */
export function serviceCheckRowHref(row: ServiceCheckRow, checkId = row.kind === 'configuredCheck' ? row.checkId : undefined): string {
  return buildServiceCheckHref({ serverId: row.scope.serverId, automationId: row.automationId, triggerId: row.triggerId,
    ...(checkId === undefined ? {} : { checkId }),
    ...(row.kind === 'sharedCheck' ? { environmentId: row.environment.id } : {}) });
}

/** The row with one of its checks alone (a link that names a check); null when the source no longer has it. */
export function serviceCheckRowForCheck<Row extends ServiceCheckRow>(row: Row, checkId: string): Row | null {
  const { definitionFacts, lastResults } = row;
  const definition = definitionFacts.kind === 'available' ? definitionFacts.checks.find((check) => check.checkId === checkId) : undefined;
  if (definitionFacts.kind !== 'available' || !definition) return null;
  return { ...row, definitionFacts: { ...definitionFacts, checks: [definition] },
    lastResults: lastResults.kind === 'available'
      ? { ...lastResults, checks: lastResults.checks.filter((check) => check.checkId === checkId) } : lastResults };
}

/** Checks that could not be read, in words: one line for one cause, whoever and however many it covers. */
export type SharedServiceCheckIssue = Readonly<{ key: string; text: string; code: string; detail: string; retryable: boolean }>;
export type SharedServiceChecks = Readonly<{
  rows: readonly SharedServiceCheckRow[];
  issues: readonly SharedServiceCheckIssue[];
  /** Home has not yet said which checks there are, or their watchers have not answered. */
  pending: boolean;
  /** How many of the pending checks are known to come: a list reserves that many rows. */
  expected: number;
  retry: () => void;
  /** A further read is running over what is shown. */
  retrying: boolean;
}>;

const NO_IDS: readonly string[] = Object.freeze([]);
const NO_ROWS: readonly SharedServiceCheckRow[] = Object.freeze([]);
const NO_ISSUES: readonly SharedServiceCheckIssue[] = Object.freeze([]);
const NO_AUTHORS: ReadonlyMap<string, string> = new Map();
const NO_SCOPE: ServerAccountScope = Object.freeze({ serverId: '', accountId: '' });

/** One row per saved check source, as the owner's list has it, with each of its checks' results. */
function projectSharedRows(scope: ServerAccountScope, items: readonly SharedItem[], environmentNames: ReadonlyMap<string, string>,
  authors: ReadonlyMap<string, string>): readonly SharedServiceCheckRow[] {
  const sources = new Map<string, SharedItem[]>();
  for (const item of items) {
    const source = sources.get(item.triggerId);
    if (source) source.push(item);
    else sources.set(item.triggerId, [item]);
  }
  return [...sources.values()].map((checks): SharedServiceCheckRow => {
    const { automationId, triggerId, enabled, environmentId, machineId, authorAccountId } = checks[0]!;
    const observed = checks.flatMap(({ checkId, retained }) => retained ? [{ ...retained, checkId }] : []);
    return {
      kind: 'sharedCheck',
      key: serverAccountScopedResourceKey(scope, 'shared-check', automationId, triggerId),
      scope, automationId, triggerId, environment: { id: environmentId, title: environmentNames.get(environmentId) ?? null },
      native: { name: checks[0]!.name ?? '', enabled },
      definitionFacts: { kind: 'available', observerMachineId: machineId, environmentNames,
        checks: checks.map((check) => projectSharedServiceCheckDefinition(check, environmentId)) },
      lastResults: observed.length === 0 ? { kind: 'neverObserved' } : { kind: 'available', checks: observed },
      setUpBy: authors.get(authorAccountId) ?? null,
    };
  });
}
/** The refusal as the one Action failure presenter says it. */
const presentFailure = ({ code, requestId, failureCause, effectAttempted }: SharedFailure) => presentActionExecutionFailure({
  ok: false, errorCode: code, error: code, ...(requestId ? { requestId } : {}), ...(failureCause ? { failureCause } : {}),
  ...(effectAttempted === undefined ? {} : { effectAttempted }) });

function failureText(failure: SharedFailure, checks: number, author: string | null): string {
  const name = author ?? resolveUnknownAccountActorName('value');
  // The list itself could not be read: nothing is known about whose checks or how many.
  if (!('triggerIds' in failure)) return t(`${m}.sharedReadFailed`, { reason: presentFailure(failure).reason });
  if (failure.code === 'installation_key_unbound') return t(`${m}.sharedNotPublished`, { name, count: checks });
  if (failure.code === 'installation_key_mismatch') return t(`${m}.sharedNotVerified`, { name, count: checks });
  if (failure.code === 'target_unavailable' || isMachineUnreachableFailureCode(failure.code)) return t(`${m}.sharedWatcherUnreachable`, { name, count: checks });
  return t(`${m}.sharedChecksFailed`, { name, count: checks, reason: presentFailure(failure).reason });
}

/** The same cause for the same person is said once, over every Environment it covers. */
function projectIssues(read: SharedRead, authors: ReadonlyMap<string, string>): readonly SharedServiceCheckIssue[] {
  const causes = new Map<string, { failure: SharedFailure; checks: number; author: string | null }>();
  if (read.kind === 'failed') causes.set(read.code, { failure: read, checks: 0, author: null });
  if (read.kind === 'ready') for (const failure of read.value.unavailable) {
    const key = JSON.stringify([failure.code, failure.authorAccountId]);
    const known = causes.get(key);
    if (known) known.checks += failure.triggerIds.length;
    else causes.set(key, { failure, checks: failure.triggerIds.length, author: authors.get(failure.authorAccountId) ?? null });
  }
  return [...causes].map(([key, { failure, checks, author }]) => ({
    key, code: failure.code, text: failureText(failure, checks, author),
    detail: presentFailure(failure).technicalDetails.filter((line) => line.key !== 'code').map((line) => `${line.label} ${line.value}`).join('\n'),
    // Access is given by a person, so asking again changes nothing; every other cause can have cleared since.
    retryable: describeActionExecutionPrerequisite(failure.code) === null,
  }));
}

/** What one answer of the observer shows: its rows, the reasons some are missing, and how many are still to come. */
export function projectSharedServiceChecks(scope: ServerAccountScope, read: SharedRead | null, environmentNames: ReadonlyMap<string, string>,
  authors: ReadonlyMap<string, string>): Pick<SharedServiceChecks, 'rows' | 'issues' | 'pending' | 'expected'> {
  return {
    rows: read?.kind === 'ready' ? projectSharedRows(scope, read.value.items, environmentNames, authors) : NO_ROWS,
    issues: read ? projectIssues(read, authors) : NO_ISSUES,
    pending: read === null || read.kind === 'loading',
    expected: read?.kind === 'loading' ? read.triggerCount ?? 0 : 0,
  };
}

const idsOf = (value: SharedValue | null, of: (entry: SharedItem | SharedValue['unavailable'][number]) => string): readonly string[] =>
  value ? [...new Set([...value.items, ...value.unavailable].map(of))].sort() : NO_IDS;

/** Everyone who set one of these checks up, by name, through the one Account display owner. */
function useAuthorNames(lifetime: ServerAccountScopeLifetime | null, value: SharedValue | null): ReadonlyMap<string, string> {
  const scope = lifetime?.scope ?? NO_SCOPE;
  const accountIds = React.useMemo(() => idsOf(value, (entry) => entry.authorAccountId), [value]);
  const people = useDiscussionParticipantProfiles({ scope, roster: null, accountIds, enabled: accountIds.length > 0, accountLifetime: lifetime });
  return React.useMemo(() => accountIds.length === 0 ? NO_AUTHORS : new Map(accountIds.flatMap((id) => {
    const person = people.accounts.get(id);
    return person ? [[id, resolveAccountActorPresentation(person, scope).name] as const]
      : people.status === 'loading' ? [] : [[id, resolveUnknownAccountActorName('value')] as const];
  })), [accountIds, people.accounts, people.status, scope]);
}

/**
 * The checks other people set up on one Environment, or on every one the Account can open (null, Monitoring), as the one saved-check observer
 * reads them. It decides no permission: a check is here because Home and its watcher disclosed it, and a refusal keeps
 * its typed cause.
 */
export function useSharedServiceChecks(lifetime: ServerAccountScopeLifetime | null, environmentId: string | null,
  demanded: boolean, environmentTitle?: string | null): SharedServiceChecks {
  const active = demanded && lifetime !== null;
  const [observed, setObserved] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime; environmentId: string | null; read: SharedRead; reading: boolean;
  }> | null>(null);
  const observation = React.useRef<ReturnType<typeof observeDeploymentSavedChecks> | null>(null);
  React.useEffect(() => {
    if (!active || !lifetime) return;
    const held = observeDeploymentSavedChecks(lifetime, environmentId, ({ shared, pending: reading }) => {
      if (!shared) return;
      setObserved((current) => {
        const same = current?.lifetime === lifetime && current.environmentId === environmentId;
        // Coming back to the page reads again: what was shown stays until that answer, with the time it was observed.
        const read = same && shared.kind === 'loading' && current.read.kind !== 'loading' ? current.read : shared;
        return same && current.read === read && current.reading === reading ? current : { lifetime, environmentId, read, reading };
      });
    }, { definitions: false, shared: true });
    observation.current = held;
    return () => { held.dispose(); observation.current = null; };
  }, [active, environmentId, lifetime]);
  const current = observed && observed.lifetime === lifetime && observed.environmentId === environmentId
    ? observed : null;
  const read = current?.read ?? null;
  const value = read?.kind === 'ready' ? read.value : null;

  const authors = useAuthorNames(lifetime, value);
  const knownEnvironmentId = environmentTitle ? environmentId : null;
  const environmentIds = React.useMemo(() => {
    const ids = idsOf(value, (entry) => entry.environmentId);
    return knownEnvironmentId === null ? ids : ids.filter((id) => id !== knownEnvironmentId);
  }, [knownEnvironmentId, value]);
  const named = active && environmentIds.length > 0;
  const demand = React.useMemo(() => ({ mounted: named, visible: named, focused: named }), [named]);
  const loadedTitles = useDeploymentEnvironmentTitles(useDeploymentAccountController(lifetime, named, demand), environmentIds, demand);
  const titles = React.useMemo(() => knownEnvironmentId !== null && environmentTitle
    ? new Map(loadedTitles).set(knownEnvironmentId, environmentTitle) : loadedTitles,
  [environmentTitle, knownEnvironmentId, loadedTitles]);
  const scope = lifetime?.scope;
  const projected = React.useMemo(() => projectSharedServiceChecks(scope ?? NO_SCOPE, read, titles, authors), [authors, read, scope, titles]);
  const retry = React.useCallback(() => observation.current?.retry(), []);
  const pending = active && projected.pending;
  const retrying = !pending && active && current?.reading === true;
  return React.useMemo(() => ({ ...projected, pending, retry, retrying }), [pending, projected, retry, retrying]);
}

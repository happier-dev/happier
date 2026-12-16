import { PluginError } from '@happier-dev/plugin-sdk';
import type {
  PluginAccountCollectionForDefinition,
  PluginCollectionRow,
} from '@happier-dev/plugin-sdk/collections';
import type { ExceptionIssueEditV1 } from './contracts.js';
import type { CaptureExceptionGroup, createCaptureStore } from '../store/capture.js';
import {
  isQualifyingRecurrence,
  openExceptionIssue,
  refreshExceptionIssue,
  regressExceptionIssue,
  transitionExceptionIssue,
  TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX,
  TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
  type ExceptionIssuePhase,
  type ExceptionIssueRecord,
} from './issueRecord.js';

export type ExceptionIssueCollection = PluginAccountCollectionForDefinition<
  typeof TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1
>;
type Store = Pick<
  ReturnType<typeof createCaptureStore>,
  'exceptionGroups' | 'exceptionVersions' | 'exceptionRecurrence'
>;
export type ExceptionIssueRow = PluginCollectionRow<ExceptionIssueRecord>;
export type ExceptionIssueEnvironment = Readonly<{
  partition: string;
  environmentId: string;
}>;
/** Published only after the Account write committed; count-only changes never reach it. */
export type ExceptionIssueTransition = Readonly<{
  phase: ExceptionIssuePhase;
  row: ExceptionIssueRow;
  regressed: boolean;
}>;
export type ExceptionIssuePublicationBatch = () => (transition: ExceptionIssueTransition) => Promise<void>;
export type ExceptionIssueProjectionStatus = Readonly<
  { state: 'ready' } | { state: 'unavailable'; code: string }
>;
export type ExceptionIssueTransitionOutcome = Readonly<
  | { kind: 'absent' }
  | { kind: 'unchanged'; row: ExceptionIssueRow }
  | { kind: 'applied'; row: ExceptionIssueRow }
>;

type IssueRows = Map<string, ExceptionIssueRow>;

const UNAVAILABLE = 'telemetry_issue_projection_unavailable';
const CONFLICT = 'plugin_collection_conflict';

function issueNotFound(): PluginError {
  return new PluginError({
    code: 'telemetry_issue_not_found',
    message: 'The issue is not available on this collector.',
  });
}

function signalAborted(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function failureCode(error: unknown): string {
  return error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : UNAVAILABLE;
}

/**
 * The ONE native issue writer, on the collector daemon under its signed-in
 * Account. Ingest commits raw occurrences first; this writer then creates or
 * regresses Account records for affected groups only, and every lifecycle edit
 * (Resolve, Reopen, Ignore) arrives here through Machine Action transport.
 * Writes are serialized, so its own row projection stays current; a revision
 * conflict re-reads the row once from the Account owner.
 */
export function createExceptionIssueWriter(
  options: Readonly<{
    issues: ExceptionIssueCollection;
    store: Store;
    publicationBatch: ExceptionIssuePublicationBatch;
    /** D34: the Team owning the Environment's Project, from the collector assignment. */
    teamOf?: (environmentId: string) => string | undefined;
    now?: () => number;
  }>,
) {
  const now = options.now ?? Date.now;
  const createProjection = () => ({ rows: new Map<string, ExceptionIssueRow>(), ids: new Map<string, string>() });
  let known = new Map<string, ReturnType<typeof createProjection>>();
  type QueuedObservation = { fingerprints: Set<string>; result: Promise<void> };
  let queued = new Map<string, QueuedObservation>();
  let tail: Promise<unknown> = Promise.resolve();
  let status: ExceptionIssueProjectionStatus = { state: 'ready' };

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = tail.then(() => settle(operation));
    tail = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  async function settle<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation();
      status = { state: 'ready' };
      return result;
    } catch (error) {
      status = { state: 'unavailable', code: failureCode(error) };
      throw error;
    }
  }
  async function readIssue(environment: ExceptionIssueEnvironment, rowId: string, signal: AbortSignal) {
    const current = await options.issues.get(rowId, { signal });
    if (!current || current.value.environmentId !== environment.environmentId) throw issueNotFound();
    return current.value;
  }
  async function readRecurrence(environment: ExceptionIssueEnvironment, issue: ExceptionIssueRecord) {
    const resolution = issue.status === 'resolved' ? issue.resolution : undefined;
    return resolution ? options.store.exceptionRecurrence(
      environment.partition, issue.fingerprint, resolution.atMs, resolution.priorVersions,
    ) : null;
  }

  async function rowId(environmentId: string, fingerprint: string, ids?: Map<string, string>): Promise<string> {
    const knownId = ids?.get(fingerprint);
    if (knownId !== undefined) return knownId;
    // Row ids are server-readable; the Account-mode identity tag keeps app error text out of them.
    const id = await options.issues.identityTag({
      field: 'id',
      components: [environmentId, fingerprint],
    });
    ids?.set(fingerprint, id);
    return id;
  }
  async function write(
    id: string,
    initial: ExceptionIssueRow | null,
    rows: IssueRows | undefined,
    next: (current: ExceptionIssueRow | null) => ExceptionIssueRecord | null,
    readBeforeNoop = false,
  ): Promise<{ row: ExceptionIssueRow | null; changed: boolean }> {
    for (const retry of [false, true]) {
      const current = retry ? await options.issues.get(id) : initial;
      const value = next(current);
      if (value === null) {
        if (readBeforeNoop && !retry) continue;
        if (current) rows?.set(id, current);
        else rows?.delete(id);
        return { row: current, changed: false };
      }
      try {
        const row = await options.issues.put(value, {
          expectedRevision: current?.revision ?? 'absent',
        });
        rows?.set(id, row);
        return { row, changed: true };
      } catch (error) {
        rows?.delete(id);
        if (retry || failureCode(error) !== CONFLICT) throw error;
      }
    }
    return { row: null, changed: false };
  }

  /** Explicit demand can acknowledge the Collection owner's settled grant. */
  async function reconcileGrant(row: ExceptionIssueRow, rows: IssueRows | undefined): Promise<ExceptionIssueRow> {
    const failure = row.value.teamGrantFailure;
    if (failure === undefined) return row;
    const { grants } = await options.issues.sharing.listGrants(row.rowId);
    if (!grants.some(({ principal }) => principal.kind === 'team' && principal.teamId === failure.teamId)) return row;
    const cleared = await write(row.rowId, row, rows, (existing) => {
      if (!existing?.value.teamGrantFailure) return null;
      const { teamGrantFailure: _failure, ...value } = existing.value;
      return value;
    });
    return cleared.row ?? row;
  }

  async function observeGroups(
    environment: ExceptionIssueEnvironment,
    groups: readonly CaptureExceptionGroup[],
    refreshSummary: boolean,
  ): Promise<string | undefined> {
    const publish = options.publicationBatch();
    const projection = known.get(environment.environmentId);
    const rows = projection?.rows;
    const addresses = await Promise.all(groups.map(async group => ({
      id: await rowId(environment.environmentId, group.fingerprint, projection?.ids), group,
    })));
    const missingPrefixes: [string, string][] = [];
    for (const { id } of addresses) {
      if (!rows?.has(id)) missingPrefixes.push([environment.environmentId, id]);
    }

    // The existing Environment/ID index can fetch all requested cold rows
    // without listing unrelated issues. Each write still uses its row revision.
    const observed = new Map<string, ExceptionIssueRow>();
    const batchRead = missingPrefixes.length > 1;
    if (batchRead) {
      let cursor: string | undefined;
      do {
        const page = await options.issues.query({
          index: TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX,
          prefixes: missingPrefixes,
          order: 'asc',
          ...(cursor ? { cursor } : {}),
        });
        for (const row of page.rows) observed.set(row.rowId, row);
        cursor = page.nextCursor;
      } while (cursor);
    }

    const shareFailures = await Promise.all(addresses.map(async ({ id, group }): Promise<string | undefined> => {
      const current = rows?.get(id) ?? (batchRead ? observed.get(id) ?? null : await options.issues.get(id));
      if (current === null) {
        const { row, changed } = await write(id, current, rows, (existing) =>
          existing
            ? null
            : openExceptionIssue({
                id,
                environmentId: environment.environmentId,
                group,
                now: now(),
              }),
        );
        if (!changed || !row) return undefined;
        const teamId = options.teamOf?.(environment.environmentId);
        let diagnosticWrite: ReturnType<typeof write> | undefined;
        let localShareFailure: string | undefined;
        if (teamId !== undefined) {
          try {
            await options.issues.sharing.setGrant(id, {
              principal: { kind: 'team', teamId }, accessLevel: 'view', expectedRevision: row.revision,
            });
            rows?.delete(id); // Granting may re-key the row.
          } catch (error) {
            if (signalAborted(error)) throw error;
            const code = failureCode(error);
            localShareFailure = code;
            diagnosticWrite = write(id, row, rows, (existing) => existing && {
              ...existing.value,
              teamGrantFailure: { code, teamId },
            });
          }
        }
        await Promise.all([publish({ phase: 'open', row, regressed: false }), diagnosticWrite]);
        return localShareFailure;
      }
      rows?.set(id, current);
      const recurrence = await readRecurrence(environment, current.value);
      let regressed = false;
      const { row, changed } = await write(id, current, rows, (existing) => {
        regressed = false;
        if (!existing) return null;
        if (recurrence && isQualifyingRecurrence(existing.value, recurrence)) {
          regressed = true;
          return regressExceptionIssue(existing.value, group, now());
        }
        const value = existing.value;
        const browserOriginChanged = group.applicationOrigin === 'browser' && value.applicationOrigin !== 'browser';
        if (browserOriginChanged || (refreshSummary && (group.count !== value.count
          || group.firstAt !== value.firstSeenAtMs
          || group.lastAt > value.lastSeenAtMs))) {
          return refreshExceptionIssue(value, group, now());
        }
        return null;
      });
      if (row && changed && regressed) await publish({ phase: 'open', row, regressed: true });
      if (row && refreshSummary) {
        const settledRow = await reconcileGrant(row, rows);
        return settledRow.value.teamGrantFailure?.code;
      }
      return undefined;
    }));
    return shareFailures.find((code) => code !== undefined);
  }

  return {
    status: (): ExceptionIssueProjectionStatus => status,
    /** Resolve the issue inside the caller's already admitted Environment. */
    readIssue,
    /** Share the writer's retained occurrence query without changing the Account issue. */
    readRecurrence,
    reconcileEnvironments(environmentIds: readonly string[]) {
      // Only assigned Environments retain their Account row projection.
      // Work in flight can finish into a retired map without retaining it.
      known = new Map(environmentIds.map(id => [id, known.get(id) ?? createProjection()]));
    },
    /** Affected groups after a committed ingest batch. New → open; qualifying recurrence → regressed (phase open). */
    observe(
      environment: ExceptionIssueEnvironment,
      fingerprints: readonly string[],
    ): Promise<void> {
      if (fingerprints.length === 0) return Promise.resolve();
      const batch = queued;
      const existing = batch.get(environment.environmentId);
      if (existing) {
        for (const fingerprint of fingerprints) existing.fingerprints.add(fingerprint);
        return existing.result;
      }
      const pending = new Set(fingerprints);
      const result = serial(async () => {
        batch.delete(environment.environmentId);
        const code = await observeGroups(environment, await options.store.exceptionGroups({
          worktree: environment.partition, fingerprints: [...pending], limit: pending.size,
        }), false);
        if (code !== undefined) throw new PluginError({ code });
      });
      batch.set(environment.environmentId, { fingerprints: pending, result });
      return result;
    },
    /** A deliberate issue edit; a resolution records the releases already seen. */
    transition(
      input: ExceptionIssueEditV1 & Readonly<{
        environment: ExceptionIssueEnvironment;
        rowId: string;
      }>,
    ): Promise<ExceptionIssueTransitionOutcome> {
      queued = new Map();
      return serial(async (): Promise<ExceptionIssueTransitionOutcome> => {
        const rows = known.get(input.environment.environmentId)?.rows;
        const cached = rows?.get(input.rowId);
        const current = cached ?? await options.issues.get(input.rowId);
        if (!current || current.value.environmentId !== input.environment.environmentId) return { kind: 'absent' };
        rows?.set(input.rowId, current);
        const priorVersions =
          input.action === 'resolve'
            ? (
                await options.store.exceptionVersions(
                  input.environment.partition,
                  current.value.fingerprint,
                )
              ).filter((version): version is string => version !== null)
            : [];
        let phase: ExceptionIssuePhase | undefined;
        const { row, changed } = await write(input.rowId, current, rows, (existing) => {
          if (!existing) return null;
          const result = transitionExceptionIssue(
            existing.value,
            input,
            { now: now(), priorVersions },
          );
          phase = result?.phase;
          return result?.record ?? null;
        }, cached !== undefined);
        if (!row) return { kind: 'absent' };
        if (!changed) return { kind: 'unchanged', row };
        if (phase) await options.publicationBatch()({ phase, row, regressed: false });
        return { kind: 'applied', row };
      });
    },
    /** Demand refresh of one issue's counts with their as-of time; lifecycle untouched. */
    refresh(
      input: Readonly<{
        environment: ExceptionIssueEnvironment;
        rowId: string;
      }>,
    ): Promise<ExceptionIssueRow> {
      queued = new Map();
      return serial(async () => {
        const rows = known.get(input.environment.environmentId)?.rows;
        const cached = rows?.get(input.rowId);
        const current = cached ?? await options.issues.get(input.rowId);
        if (!current || current.value.environmentId !== input.environment.environmentId) throw issueNotFound();
        rows?.set(input.rowId, current);
        const [group] = await options.store.exceptionGroups({
          worktree: input.environment.partition,
          fingerprints: [current.value.fingerprint],
          limit: 1,
        });
        const { row } = await write(input.rowId, current, rows, (existing) => {
          if (!existing || !group) return null;
          const refreshed = refreshExceptionIssue(existing.value, group, now());
          return refreshed === existing.value ? null : refreshed;
        }, cached !== undefined);
        if (!row) throw issueNotFound();
        const settledRow = await reconcileGrant(row, rows);
        if (settledRow.value.teamGrantFailure) throw new PluginError({ code: settledRow.value.teamGrantFailure.code });
        return settledRow;
      });
    },
    /** Recovery after Account storage was unavailable: replay retained groups idempotently. */
    replay(
      environment: ExceptionIssueEnvironment,
      pageSize: number,
    ): Promise<void> {
      queued = new Map();
      return serial(async () => {
        // Every retained group, newest first, one host-bounded page at a time.
        let after: Readonly<{ lastAt: number; fingerprint: string }> | undefined;
        let failure: string | undefined;
        for (;;) {
          const page = await options.store.exceptionGroups({ worktree: environment.partition, limit: pageSize, ...(after ? { after } : {}) });
          const code = await observeGroups(environment, page, true);
          failure ??= code;
          const last = page.at(-1);
          if (!last || page.length < pageSize) break;
          after = { lastAt: last.lastAt, fingerprint: last.fingerprint };
        }
        if (failure !== undefined) throw new PluginError({ code: failure });
      });
    },
  };
}
export type ExceptionIssueWriter = ReturnType<
  typeof createExceptionIssueWriter
>;

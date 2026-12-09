import { PluginError } from '@happier-dev/plugin-sdk';
import type {
  PluginAccountCollectionForDefinition,
  PluginCollectionRow,
} from '@happier-dev/plugin-sdk/collections';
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
  type ExceptionIssueTransitionAction,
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
    /** D34: arms the Environment's Team grant on each record this writer creates. */
    share?: (row: ExceptionIssueRow) => Promise<boolean>;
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

  async function observeGroups(
    environment: ExceptionIssueEnvironment,
    groups: readonly CaptureExceptionGroup[],
    refreshSummary: boolean,
  ): Promise<void> {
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

    let shareFailure: string | undefined;
    for (const { id, group } of addresses) {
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
        if (!changed || !row) continue;
        if (options.share) {
          // A failed grant never withholds the owner's issue or its transition; the typed status reports it.
          try {
            // Arming a grant re-keys the row. Read its new revision on the next touch.
            if (await options.share(row)) rows?.delete(id);
          } catch (error) {
            if (signalAborted(error)) throw error;
            shareFailure = failureCode(error);
            rows?.delete(id);
          }
        }
        await publish({ phase: 'open', row, regressed: false });
        continue;
      }
      rows?.set(id, current);
      const resolution =
        current.value.status === 'resolved'
          ? current.value.resolution
          : undefined;
      const recurrence = resolution ? await options.store.exceptionRecurrence(
        environment.partition,
        group.fingerprint,
        resolution.atMs,
        resolution.priorVersions,
      ) : null;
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
    }
    if (shareFailure) throw new PluginError({ code: 'telemetry_issue_share_unavailable', message: `Team sharing failed: ${shareFailure}` });
  }

  return {
    status: (): ExceptionIssueProjectionStatus => status,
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
        await observeGroups(environment, await options.store.exceptionGroups({
          worktree: environment.partition, fingerprints: [...pending], limit: pending.size,
        }), false);
      });
      batch.set(environment.environmentId, { fingerprints: pending, result });
      return result;
    },
    /** A deliberate lifecycle edit; a resolution records the releases already seen. */
    transition(
      input: Readonly<{
        environment: ExceptionIssueEnvironment;
        rowId: string;
        action: ExceptionIssueTransitionAction;
        version?: string;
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
            input.action,
            { now: now(), version: input.version, priorVersions },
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
        const absent = () => new PluginError({
          code: 'telemetry_issue_not_found',
          message: 'The issue is not available on this collector.',
        });
        if (!current || current.value.environmentId !== input.environment.environmentId) throw absent();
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
        if (!row) throw absent();
        return row;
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
        for (;;) {
          const page = await options.store.exceptionGroups({ worktree: environment.partition, limit: pageSize, ...(after ? { after } : {}) });
          await observeGroups(environment, page, true);
          const last = page.at(-1);
          if (!last || page.length < pageSize) return;
          after = { lastAt: last.lastAt, fingerprint: last.fingerprint };
        }
      });
    },
  };
}
export type ExceptionIssueWriter = ReturnType<
  typeof createExceptionIssueWriter
>;

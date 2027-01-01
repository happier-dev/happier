import { isPluginError, PluginError, type JsonValue, type PluginCancellationOptions, type PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';

import { classifyTriageReadRefusalV1, TRIAGE_ENTRY_ABSENT_V1, triageExactReadContentWithheldError } from '../../sourceResourceFailure.js';
import type { CorpusQualifiedObservationV1 } from '../../corpus/fold/qualify.js';
import {
  foldTriagePostMutationObservation,
  type TriageListLaneV1,
  type TriageListRowV1,
} from '../../projection/listWindow.js';
import {
  TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
  TriageReobserveEntryResultV1Schema,
} from '../../actions/reobserveEntryProtocol.js';
import { deriveTriageDetailMountInstanceKey } from './mountKey.js';
import type { TriageSourceFailureV1, TriageTaskFieldChoicesV1, TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';

/** Transient values from the exact read; never part of a retained list row. */
export type TriageExactEntryReadV1 = Readonly<{ taskFields?: TriageTaskFieldsV1; taskVersion?: number; taskFieldChoices?: TriageTaskFieldChoicesV1; detailData?: JsonValue }>;

export type TriageExactEntryReadFailureV1 = Readonly<{
  failure?: PluginError;
  sourceFailure?: TriageSourceFailureV1;
  refusal: ReturnType<typeof classifyTriageReadRefusalV1>;
}>;

type TriagePostMutationHostV1 = Readonly<{
  executeAction(
    action: string,
    input: JsonValue,
    options?: PluginCancellationOptions,
  ): Promise<unknown>;
}>;

/**
 * The mounted target's complete post-mutation sequence.
 *
 * Source renderers signal only that a potentially changing Action settled. This target callback
 * invokes the exact configured-source `get` Action and feeds its qualified answer through the
 * canonical retained owner when that entry is already acquired. An exact-only surface uses the same
 * aggregate fold without creating list demand; no provider result or source-local fold participates. The mounted detail
 * must supply its lifetime signal so leaving or replacing that detail cancels the exact read and
 * makes a late answer inert.
 */
export async function reobserveTriagePostMutationRow(
  host: TriagePostMutationHostV1,
  row: TriageListRowV1 | Pick<TriageListRowV1, 'entryRef'>,
  lanes: readonly TriageListLaneV1[],
  sourceInstanceId: string,
  options: PluginCancellationOptions & Readonly<{
    sharedScope?: PluginEphemeralSharedScope | null;
    /** A mounted linked row borrows its opening read until it can hand it off to detail. */
    linkedRowLifetime?: AbortSignal;
    keepViewerFacts?: boolean;
    /** An unbound open can try another connection on a qualified absence. */
    unboundOpen?: boolean;
    sourceInstanceRowId?: string;
    /** The source declares a directory for this kind: the opened detail asks for it in this one read. */
    includeTaskFieldChoices?: boolean;
    /** A link's title and state. It is not the opened entry's answer, so its caller neither shares nor publishes it. */
    summaryOnly?: true;
    onReadFailure?: (failure: TriageExactEntryReadFailureV1) => void;
    onExactRead?: (read: TriageExactEntryReadV1, observation: CorpusQualifiedObservationV1) => void;
    publishObservation?: (observation: CorpusQualifiedObservationV1, keepViewerFacts?: boolean) => TriageListRowV1 | null;
  }>,
): Promise<TriageListRowV1 | null> {
  const { summaryOnly, keepViewerFacts, unboundOpen, includeTaskFieldChoices, onReadFailure, onExactRead, publishObservation, sharedScope, linkedRowLifetime, sourceInstanceRowId, ...cancellation } = options;
  const signal = linkedRowLifetime ?? cancellation.signal;
  const previous = 'observations' in row ? row : null;
  const prior = previous?.observations.find(
    (observation) => observation.sourceInstanceId === sourceInstanceId,
  );
  const lastKnownLocator = prior?.outcome.kind === 'present'
    ? prior.outcome.locator
    : previous?.content?.sourceInstanceId === sourceInstanceId
      ? previous.content.outcome.locator
      : undefined;
  let result: ReturnType<typeof TriageReobserveEntryResultV1Schema.parse>;
  try {
    const read = async (options: PluginCancellationOptions) => TriageReobserveEntryResultV1Schema.parse(await host.executeAction(
      TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1,
      {
        v: 1,
        entryRef: row.entryRef,
        sourceInstanceId,
        ...(sourceInstanceRowId === undefined ? {} : { sourceInstanceRowId }),
        ...(onExactRead === undefined && linkedRowLifetime === undefined ? {} : { includeTaskFields: true, ...(includeTaskFieldChoices === true ? { includeTaskFieldChoices: true } : {}) }),
        ...(lastKnownLocator === undefined ? {} : { lastKnownLocator }),
        ...(summaryOnly === undefined ? {} : { summaryOnly }),
      },
      options,
    ));
    if (sharedScope == null) {
      result = await read({ ...cancellation, signal });
    } else {
      signal?.throwIfAborted();
      // The host scope supplies Account and plugin generation identity, and
      // the mount key supplies the entry and its configured connection.
      // A visible linked row owns its successful opening result until it leaves.
      const lease = sharedScope.acquire(
        `triage.entry-read.v1:${deriveTriageDetailMountInstanceKey(row.entryRef, sourceInstanceId)}`,
        () => {
          const controller = new AbortController();
          return { value: read({ signal: controller.signal }), dispose: () => controller.abort() };
        },
      );
      if (lease == null) throw new PluginError({ code: 'unavailable' });
      const release = () => lease.release();
      signal?.addEventListener('abort', release, { once: true });
      let keepLease = false;
      try {
        result = await lease.value;
        keepLease = linkedRowLifetime !== undefined && result.kind === 'observed'
          && result.observation.outcome.kind === 'present';
      } finally {
        if (!keepLease) {
          signal?.removeEventListener('abort', release);
          release();
        }
      }
    }
  } catch (error) {
    const failure = isPluginError(error) ? error : undefined;
    onReadFailure?.({ failure, refusal: classifyTriageReadRefusalV1(failure?.code) });
    return null;
  }
  if (result.kind === 'present_content_withheld') {
    onReadFailure?.({ failure: triageExactReadContentWithheldError(result.reason), refusal: 'contentWithheld' });
    return null;
  }
  if (result.kind !== 'observed' || result.observation.outcome.kind === 'unresolved') {
    const sourceFailure = result.kind === 'unavailable' ? result.failure
      : result.kind === 'observed' && result.observation.outcome.kind === 'unresolved'
        ? result.observation.outcome.failure : undefined;
    const refusal = classifyTriageReadRefusalV1(sourceFailure?.code, sourceFailure);
    if (unboundOpen !== true && result.kind === 'observed' && !signal?.aborted && (prior?.outcome.kind !== 'present' || refusal !== undefined)) {
      publishObservation?.({ entryRef: result.entryRef, ...result.observation }, keepViewerFacts);
    }
    const failure = new PluginError({ code: sourceFailure?.code ?? (result.kind === 'rejected' ? 'denied' : result.kind),
      ...(sourceFailure?.detail === undefined ? {} : { message: sourceFailure.detail }),
      ...(sourceFailure?.requestId === undefined ? {} : { details: { requestId: sourceFailure.requestId } }),
    });
    onReadFailure?.({ failure, sourceFailure, refusal });
    return null;
  }
  const observation: CorpusQualifiedObservationV1 = {
    entryRef: result.entryRef,
    ...result.observation,
  };
  if (signal?.aborted) return null;
  const taskVersion = observation.outcome.kind === 'present' ? observation.outcome.snapshot.version : undefined;
  onExactRead?.({ ...(result.taskFields === undefined ? {} : { taskFields: result.taskFields }),
    ...(taskVersion === undefined ? {} : { taskVersion }),
    ...(result.taskFieldChoices === undefined ? {} : { taskFieldChoices: result.taskFieldChoices }),
    ...(result.detailData === undefined ? {} : { detailData: result.detailData }) }, observation);
  // Another connection may still have the entry, so one connection's absence stays with the open detail.
  const unboundAbsence = unboundOpen === true && observation.outcome.kind === 'absent';
  if (unboundAbsence) onReadFailure?.({ failure: new PluginError(TRIAGE_ENTRY_ABSENT_V1), refusal: 'absent' });
  const published = unboundAbsence ? null : publishObservation?.(observation, keepViewerFacts);
  if (published != null) return published;
  return foldTriagePostMutationObservation({
    row: previous,
    observation,
    lanes,
    // The reobserve owner just admitted this active instance, even when the list has no successful lane.
    activeSourceInstanceIds: [...lanes.map(lane => lane.sourceInstanceId), sourceInstanceId],
    assembledAtMs: result.observation.observedAtMs,
    ...(keepViewerFacts === true ? { keepViewerFacts } : {}),
  });
}

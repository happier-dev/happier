import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  EmptyState,
  LoadingState,
  defineUiSurface,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';

import { parseTriageEntryDetailLaunchInput } from '../../composer/entryDetailLaunchInput.js';
import type { TriageListLaneV1 } from '../../projection/listWindow.js';
import { readTriageResourceSubPathV1 } from '@happier-dev/triage-protocol/v1';
import { parseTriageRouteSubPathV1 } from '../navigation/location.js';
import { sameTriageEntryRefV1 } from '../state/surface.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { useTriageEntryDetail } from './useTriageEntryDetail.js';
import { useTriagePostMutationRow } from './useTriagePostMutationRow.js';
import { TriageLinkedSessionsAttention } from './linkedSessions.js';
import { TriageDetailReadFailure, TriageRetainedDetailReadFailure } from './region.js';
import { TriageSessionPanel } from './sessionPanel.js';

const EMPTY_LANES: readonly TriageListLaneV1[] = Object.freeze([]);

/**
 * The entry's linked Session beside its story (Plan T `both`): the detail's Session item opens this companion,
 * so the live chat sits next to the entry instead of replacing it.
 *
 * The opening page supplies its admitted selection privately through `openedFrom`. The location
 * confirms which entry the page is showing. The pane uses the existing exact entry and linked Session
 * readers, so it does not need its own list window or connection selection.
 */
function TriageEntrySessionCompanion(): React.ReactElement {
  const { openedFrom } = useSurfaceContext();
  const subPath = openedFrom?.subPath ?? null;
  const launchInput = openedFrom?.launchInput;
  const selection = React.useMemo(() => {
    const parsed = parseTriageEntryDetailLaunchInput(launchInput);
    if (parsed.status !== 'valid') return null;
    if (readTriageResourceSubPathV1(subPath) === null) {
      const selection = parseTriageRouteSubPathV1(subPath ?? undefined).selection;
      if (selection === null || !sameTriageEntryRefV1(selection, parsed.input.entryRef)) return null;
    }
    return { sectionId: null, entryRef: parsed.input.entryRef, sourceInstanceId: parsed.input.sourceInstance.sourceInstanceId };
  }, [launchInput, subPath]);
  const { row, readFailed, exactReadFailure, completePostMutation } = useTriagePostMutationRow(
    null, EMPTY_LANES, selection, undefined, undefined, { includeTaskFieldChoices: false },
  );
  const source = React.useMemo(() => {
    const selected =
      row === null ? null : readTriageSelectedObservationV1(row);
    return row === null || selected === null
      ? null
      : {
          selection: {
            entryRef: row.entryRef,
            sourceInstanceId: selected.sourceInstanceId,
            ...(selected.sourceInstanceRowId === undefined
              ? {}
              : { sourceInstanceRowId: selected.sourceInstanceRowId }),
          },
          observation: selected.observation,
        };
  }, [row]);
  const detail = useTriageEntryDetail(source);

  if (selection === null) {
    return (
      <EmptyState
        titleKey="plugins.triage.surface.detail.session.companion.noEntry"
        title="Open an entry to follow its Session here."
      />
    );
  }
  if (readFailed && detail === null) {
    return <TriageDetailReadFailure failure={exactReadFailure?.failure} sourceFailure={exactReadFailure?.sourceFailure} retry={completePostMutation} />;
  }
  if (row?.presence.kind === 'absent') {
    return <EmptyState titleKey="plugins.triage.surface.detail.entryAbsent" title="This entry is no longer at the source." />;
  }
  if (detail === null || detail.kind === 'reading') {
    return (
      <LoadingState
        layout="line"
        titleKey="plugins.triage.surface.detail.reading"
        title="Reading this entry"
      />
    );
  }
  if (detail.kind === 'unreachable') {
    return <TriageDetailReadFailure failure={detail.failure} retry={detail.retry} />;
  }
  if (detail.kind === 'unavailable') {
    return (
      <EmptyState
        titleKey="plugins.triage.surface.detail.removedConnection.title"
        title="This connection is no longer configured"
      />
    );
  }
  if (detail.kind === 'refused') {
    return (
      <EmptyState
        titleKey="plugins.triage.surface.detail.prepareError.title"
        title="These details could not be prepared"
      />
    );
  }
  const attention = detail.linkedSessionsAttention === true ? <TriageLinkedSessionsAttention /> : null;
  const notice = exactReadFailure?.stale === true
    ? <TriageRetainedDetailReadFailure readFailure={exactReadFailure} lastReadAtMs={source?.observation.observedAtMs} retry={completePostMutation} />
    : null;
  if (detail.linkedSessions.length === 0) {
    return <>{notice}{attention ?? (
      <EmptyState
        titleKey="plugins.triage.surface.detail.session.companion.none"
        title="No Session is linked to this entry."
      />
    )}</>;
  }
  return (
    <>
      {notice}
      {attention}
      <TriageSessionPanel
        sessions={detail.linkedSessions}
        entryRef={detail.input.observation.entryRef}
        sourceInstanceId={detail.input.instance.instance.sourceInstanceId}
        onUnlinked={detail.refreshLinkedSessions}
        canUnlink={source?.observation.snapshot.taskCapabilities?.editFields?.length !== 0}
        continuation={{ hasMore: detail.linkedSessionsNextCursor !== undefined,
          pageState: detail.linkedSessionsPageState, onLoadMore: detail.loadMoreLinkedSessions }}
        header="pane"
      />
    </>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(
  TriageEntrySessionCompanion,
);

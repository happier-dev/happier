import * as React from 'react';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageEntryDetailLaunchInputV1 } from '../../composer/entryDetailLaunchInput.js';
import type { CorpusExplicitOpenSelectionV1 } from '../../corpus/selection/selectObservationInstance.js';
import type { TriageListWindowSnapshotV1 } from '../../projection/listWindowStore.js';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { internalTaskRef } from '../../internalTasks/source.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import type { TriageListDisplayRowV1 } from '../marks/pinnedRows.js';
import { buildTriageRouteSubPathV1, parseTriageRouteSubPathV1, readTriageRouteLensV1 } from '../navigation/location.js';
import { sameTriageEntryRefV1, type TriageSurfaceActionV1, type TriageSurfaceStateV1 } from '../state/surface.js';

/** The effective canonical spelling of a host-settled page location. */
export function canonicalTriageSubPathV1(subPath: string | undefined): string {
  return buildTriageRouteSubPathV1(parseTriageRouteSubPathV1(subPath));
}

/** Admit the viewer-relative identity before the page opens or looks up the selected Task. */
export function admitTriagePageSubPathV1(subPath: string | undefined, viewer: string | undefined): string | undefined {
  if (subPath === undefined || viewer === undefined) return subPath;
  const lens = parseTriageRouteSubPathV1(subPath);
  const selected = lens.selection;
  if (selected === null || !isInternalTaskReferenceV1(selected)) return subPath;
  const owner = internalTaskOwnerAccountIdV1(selected, viewer);
  if (owner === null) return subPath;
  const entryRef = internalTaskRef(selected.entryId, owner, viewer);
  return selected.collisionScope === entryRef.collisionScope ? subPath : buildTriageRouteSubPathV1({ ...lens, selection: entryRef });
}

export type TriageSettledRouteV1 = Readonly<{
  subPath: string;
  state: TriageSurfaceStateV1;
}>;

export type TriageRouteRowIndexV1 = ReadonlyMap<
  string,
  Readonly<{ sectionId: string; row: TriageListDisplayRowV1 }>
>;

/**
 * Apply the location the host actually settled to one optimistic candidate.
 *
 * The route carries the canonical entry ref but never the selected connection,
 * so qualification is retained only when that exact ref already belongs to
 * the candidate/base, or is supplied by the current mounted window. No other
 * connection is guessed.
 */
export function applyTriageSettledSubPathV1(input: Readonly<{
  candidate: TriageSurfaceStateV1;
  previous: TriageSurfaceStateV1;
  subPath: string;
  rowsByKey: TriageRouteRowIndexV1;
}>): TriageSurfaceStateV1 {
  const lens = parseTriageRouteSubPathV1(input.subPath);
  const located = lens.selection;
  let selection: TriageSurfaceStateV1['selection'] = null;
  if (located !== null) {
    if (input.candidate.selection !== null
      && sameTriageEntryRefV1(input.candidate.selection.entryRef, located)) {
      selection = input.candidate.selection;
    } else if (input.previous.selection !== null
      && sameTriageEntryRefV1(input.previous.selection.entryRef, located)) {
      selection = input.previous.selection;
    } else {
      const hit = input.rowsByKey.get(triageEntryRowKey(located));
      if (hit !== undefined && sameTriageEntryRefV1(hit.row.entryRef, located)
        && hit.row.sourceInstanceId !== null) {
        selection = {
          sectionId: hit.sectionId,
          entryRef: hit.row.entryRef,
          sourceInstanceId: hit.row.sourceInstanceId,
        };
      }
    }
  }
  return {
    ...input.candidate,
    order: lens.order,
    sort: lens.sort,
    smartPolicy: lens.smartPolicy,
    // Own route settlement need not erase a client-local connection choice.
    // Copied/reloaded/external lenses still adopt their instance-free facets.
    filters: buildTriageRouteSubPathV1(readTriageRouteLensV1(input.candidate)) === input.subPath
      ? input.candidate.filters : lens.filters,
    selectedViewId: lens.selectedViewId,
    search: { query: lens.query, composing: null },
    selection,
  };
}

/**
 * Follow the entry this page was asked to show back into the reducer's
 * selection — whether the host settled it as a location or delivered it as a
 * launch argument.
 *
 * This is the other half of the route binding, and without it the shareable
 * location is write-only. Three things depend on it and all three are ordinary
 * product behavior rather than edge cases:
 *
 * - **Back closes the detail.** The route owner declares a page-internal Back
 *   step whose location has no selection. The host settles it, and the only
 *   thing that reaches this surface is a new `subPath` — so a mount that read
 *   its location once, at construction, left the reader on a detail screen the
 *   system Back button appeared to do nothing to.
 * - **A copied link opens the entry.** A listed row supplies its admitted
 *   connection. An off-window entry uses the same configured-source selector
 *   as an explicit open. Both apply the `rowActivated` the reader's press produces.
 * - **Composer View details opens the entry.** A launch names an entry the
 *   page's own location does not, so it takes precedence over the location for
 *   exactly as long as it is unadopted. Its private launch input carries the
 *   chosen connection, so it can select an entry outside the page's lens. That
 *   ref is not a bounded-window edge case: a page left carrying a query or a
 *   facet is an ordinary reader state, and `core/SURFACE.md` §3.2 with
 *   `core/COMPOSER.md` §7 require it to select behind the honest
 *   not-yet-materialized header rather than to produce nothing at all.
 *
 * The shell supplies the current route and preflights every resulting edit.
 * An unanswered launch takes priority over that route. A consumed launch can
 * no longer reopen the detail if the reader closes it before the prop clears.
 */
export function useTriageSettledLocation(input: Readonly<{
  subPath: string | undefined;
  launch: TriageEntryDetailLaunchInputV1 | undefined;
  pageLaunch: RenderContext['launch'];
  /** Admission can arrive after a settled window without changing its rows. */
  configuredSources: TriageListWindowSnapshotV1['configuredSources'];
  targetedContributions: RenderContext['surface']['targetedContributions'];
  readEntryActivation: (entryRef: TriageEntryRefV1, windowSettled: boolean) => Extract<TriageSurfaceActionV1, { kind: 'rowActivated' }>
    | Extract<CorpusExplicitOpenSelectionV1, { kind: 'none' }> | null;
  surface: TriageSurfaceStateV1;
  rowsByKey: ReadonlyMap<string, Readonly<{ sectionId: string; row: TriageListDisplayRowV1 }>>;
  /**
   * Whether a pass has answered for this mount. Before one has, an absent row
   * means "not read yet", not "this page's lens excludes it" — and only the
   * second is a launch this window will never materialize.
   */
  windowSettled: boolean;
  /** The shell's one preflighted lens-edit path; see `applyLensEdit`. */
  applyLensEdit: (
    action: TriageSurfaceActionV1,
    refusal: 'selection' | 'lens',
    options?: Readonly<{ omitBackLocation?: boolean }>,
  ) => void;
  observeRoute: (
    subPath: string | undefined, pendingOpen: boolean, visible: TriageSurfaceStateV1,
  ) => string | undefined;
}>): void {
  const {
    applyLensEdit,
    launch,
    pageLaunch,
    readEntryActivation,
    configuredSources,
    targetedContributions,
    observeRoute,
    rowsByKey,
    subPath,
    surface,
    windowSettled,
  } = input;
  const selection = surface.selection;
  const adoptedLaunch = React.useRef<TriageEntryDetailLaunchInputV1 | RenderContext['launch']>(undefined);

  React.useEffect(() => {
    const open = launch ?? pageLaunch;
    const pendingOpen = open !== undefined && adoptedLaunch.current !== open ? open : null;
    const pendingLaunch = pendingOpen !== null && 'entryRef' in pendingOpen ? pendingOpen : null;
    // An open that names no entry is an ordinary move to the list: it closes the detail like Back does.
    const opensEntry = pendingLaunch !== null
      || (pendingOpen !== null && parseTriageRouteSubPathV1(subPath).selection !== null);
    const currentSubPath = observeRoute(subPath, opensEntry, surface);
    const located = pendingLaunch?.entryRef ?? (
      currentSubPath === undefined ? null : parseTriageRouteSubPathV1(currentSubPath).selection
    );
    if (located === null) return;

    // A private launch names the exact connection the reader chose. The
    // launch-input parser already checked that it can observe this entry's source.
    const launchInstanceId = pendingLaunch?.sourceInstance.sourceInstanceId ?? null;

    const locatedKey = triageEntryRowKey(located);

    if (selection !== null && sameTriageEntryRefV1(selection.entryRef, located)) {
      // The reducer is showing the named entry, so a pending launch has done
      // its whole job and is retired HERE rather than where it is dispatched:
      // this is the one place both routes into the selection converge, and it
      // is also the truthful condition — an open that named the entry already
      // on screen is just as consumed as one that had to change it.
      //
      // "The named entry" is the entry AND its connection. Entry identity alone
      // retires a launch that still has to move the selection off another
      // account, leaving the reader on a detail the launch did not ask for.
      if (launchInstanceId === null || selection.sourceInstanceId === launchInstanceId) {
        adoptedLaunch.current = open;
        // A later page can exclude the selected entry without answering its
        // existence. Re-enter the same admitted exact-open path below, keeping
        // the selected connection; a null section already owns that read.
        if (!windowSettled || selection.sectionId === null
          || rowsByKey.has(locatedKey)) return;
      }
    }
    const hit = rowsByKey.get(locatedKey);
    if (hit !== undefined && sameTriageEntryRefV1(hit.row.entryRef, located)) {
      // A pin-only row records intent, so it supplies no window admission verdict.
      // For a location, let the settled exact-open path qualify it like a press.
      if (hit.row.materialized || pendingLaunch !== null) {
        // A row the window could not qualify carries no connection, and opening
        // one anyway would read somebody else's. That is a rule about a LOCATION,
        // which names no connection at all: the entry stays unadopted until a
        // pass qualifies it. A launch is not in that position — it carries its
        // own qualified connection — so it selects on its own authority here for
        // the same reason it does below.
        const sourceInstanceId = launchInstanceId ?? hit.row.sourceInstanceId;
        if (sourceInstanceId === null) return;
        applyLensEdit({
          kind: 'rowActivated',
          sectionId: hit.sectionId,
          entryRef: hit.row.entryRef,
          sourceInstanceId,
        }, 'selection', pendingLaunch?.originComposer !== undefined ? { omitBackLocation: true } : undefined);
        return;
      }
    }

    // A settled route names one exact entry. Qualify it through the same
    // configured-source admission as an explicit open; list coverage cannot
    // answer whether that entry is present, withdrawn or unreadable. The list's
    // visible Load more remains the only owner of continuation demand.
    if (pendingLaunch === null) {
      const action = readEntryActivation(located, windowSettled);
      if (action?.kind === 'none') {
        // A refusal answers the delivered open as fully as a selection does, so
        // it is retired here too. Left pending, it would keep this route
        // unsettled and re-run the refusal on every render it causes.
        adoptedLaunch.current = open;
      } else if (action !== null) applyLensEdit(action, 'selection');
      return;
    }
    // A launch carries its own qualified connection, already checked against
    // the entry's source by the launch-input parser. Once a pass answers,
    // selecting without a section enters the same exact-read owner. Until
    // then, a listed row can still supply its ordinary qualification.
    if (!windowSettled) return;
    applyLensEdit({
      kind: 'rowActivated',
      sectionId: null,
      entryRef: pendingLaunch.entryRef,
      sourceInstanceId: pendingLaunch.sourceInstance.sourceInstanceId,
    }, 'selection', pendingLaunch.originComposer !== undefined ? { omitBackLocation: true } : undefined);
  }, [
    applyLensEdit,
    launch,
    pageLaunch,
    readEntryActivation,
    configuredSources,
    targetedContributions,
    observeRoute,
    rowsByKey,
    surface,
    subPath,
    windowSettled,
  ]);
}

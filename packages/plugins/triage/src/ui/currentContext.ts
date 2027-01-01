import type {
  CurrentUiCommandDeclarationV1,
  CurrentUiContextBoundedIncompletenessV1,
  PluginUiContextEnrichmentV1,
} from '@happier-dev/plugin-sdk/ui';
import {
  CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1,
} from '@happier-dev/plugin-sdk/ui';

import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { triageEntryRowKey, type TriageListRowV1 } from '../projection/listWindow.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1, TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../composer/openEntryDetails.js';
import {
  createTriageEntryRoutePreflighterV1,
  readTriageRouteLensV1,
} from './navigation/location.js';
import { resolveTriageActionTargetV1 } from './state/actionTarget.js';
import { readTriageLensNarrowingV1 } from './state/narrowing.js';
import { projectTriageEntryDisplay } from './window/entryDisplay.js';
import { readTriageSelectedObservationV1 } from './window/selectedObservation.js';

type ContextDetailV1 = Readonly<{
  view: 'list' | 'selected-detail';
  scopeLabel?: string;
  /**
   * The reader's own lens is hiding rows from the set below.
   *
   * The commands this projection publishes are exactly the entries the lens
   * left, so without this a reading agent answers "what is on my plate" from a
   * narrowed list as though it were the whole one — the same failure as a bare
   * count printed beside a filtered list. It is deliberately NOT the
   * `incomplete` marker: that one means a route or selected display fact is
   * unavailable, and giving one flag two meanings would
   * leave nobody able to tell which happened.
   */
  filtered?: true;
  linkedSessionIds?: readonly string[];
  selectedLinkedSessionId?: string | null;
} & Partial<CurrentUiContextBoundedIncompletenessV1>>;

/**
 * Project complete data-only context for the mounted aggregate page.
 *
 * The action target comes from the aggregate selection. An opened entry can
 * name the detail from its own read before the list acquires that entry.
 * Command locations are built and preflighted by the route owner. The resulting commands
 * are declarative `openSurface`/`executeAction` data; this module owns no callback, resolver,
 * navigation effect, Voice hook or currentness store.
 */
export function projectTriageCurrentUiContextV1(input: Readonly<{
  surface: Parameters<typeof readTriageRouteLensV1>[0];
  visibleRows: readonly TriageListRowV1[];
  openDetail?: Readonly<{ entryRef: TriageEntryRefV1; row: TriageListRowV1 | null; fallbackLabel?: string }>;
  formatOpenEntryTitle: (title: string) => string;
  mountedCommands?: readonly CurrentUiCommandDeclarationV1[];
  mountedAction?: Readonly<{ action: Readonly<{ pluginId: string; localId: string }>; mountId: string }>;
  linkedSessions?: Readonly<{ ids: readonly string[]; selectedId: string | null }>;
}>): PluginUiContextEnrichmentV1 {
  const target = resolveTriageActionTargetV1(input.surface);
  const entryRef = input.openDetail?.entryRef ?? (target.kind === 'entry' ? target.entryRef : undefined);
  const selectedKey = entryRef === undefined ? null : triageEntryRowKey(entryRef);
  const displayedRows = input.visibleRows
    .filter((row) => row.selected.kind === 'selected')
    .map((row) => ({ row, display: projectTriageEntryDisplay(row) }))
    .sort((left, right) => (
      left.display.key < right.display.key ? -1 : left.display.key > right.display.key ? 1 : 0
    ));
  const detailRow = input.openDetail?.row;
  const detailSnapshot = detailRow == null
    ? undefined
    : readTriageSelectedObservationV1(detailRow)?.observation.snapshot;
  const selected = input.openDetail === undefined
    ? (selectedKey === null ? undefined : displayedRows.find(({ display }) => display.key === selectedKey)?.display)
    : detailSnapshot;
  const selectionHasNoDisplay = entryRef !== undefined && selected === undefined;
  const fallbackLabel = input.openDetail?.fallbackLabel;
  const base = entryRef === undefined ? Object.freeze({}) : Object.freeze({
    entity: Object.freeze({
      kind: entryRef.kindId,
      label: fallbackLabel !== undefined && (selected?.title === undefined || selected.title === entryRef.entryId)
        ? fallbackLabel
        : selected?.title ?? `${entryRef.kindId} ${entryRef.entryId}`,
      ...(selected?.summary == null ? {} : { summary: selected.summary }),
      reference: entryRef,
    }),
  });
  // Read from the one narrowing owner, so the page's published context and the
  // page's own empty slot cannot disagree about whether the list is narrowed.
  const narrowed = readTriageLensNarrowingV1({
    filters: input.surface.filters,
    query: input.surface.search.query,
  }).narrowed;
  const detail = entryRef === undefined
    ? Object.freeze({ view: 'list', ...(narrowed ? { filtered: true } as const : {}) })
    : Object.freeze({
        view: 'selected-detail',
        ...(selected === undefined ? {} : { scopeLabel: selected.scopeLabel }),
        ...(narrowed ? { filtered: true } as const : {}),
      }) satisfies ContextDetailV1;

  const lens = readTriageRouteLensV1(input.surface);
  const preflightEntryRoute = createTriageEntryRoutePreflighterV1(lens);
  const commands: CurrentUiCommandDeclarationV1[] = [...(input.mountedCommands ?? [])];
  const seen = new Set<string>();
  let routeOmitted = false;
  for (const { row, display } of displayedRows) {
    if (display.key === selectedKey || seen.has(display.key)) continue;
    seen.add(display.key);
    const location = preflightEntryRoute(row.entryRef);
    if (location.kind === 'refused') {
      routeOmitted = true;
      continue;
    }
    commands.push(Object.freeze({
      title: input.formatOpenEntryTitle(display.title),
      command: Object.freeze({
        kind: 'openSurface',
        destination: input.surface.filters.tasks === undefined ? TRIAGE_ENTRY_DETAIL_DESTINATION_V1 : TRIAGE_TASK_DETAIL_DESTINATION_V1,
        subPath: location.subPath,
      }),
    }));
  }

  const linkedSessionsDetail = input.linkedSessions === undefined || selectedKey === null ? undefined : {
    linkedSessionIds: [...input.linkedSessions.ids], selectedLinkedSessionId: input.linkedSessions.selectedId,
  };
  const mountedDetail = { ...detail,
    ...(input.mountedAction === undefined ? {} : { mountedAction: input.mountedAction }),
    ...linkedSessionsDetail,
  };
  return Object.freeze({
    ...base,
    detail: Object.freeze({
      ...mountedDetail,
      ...(routeOmitted || selectionHasNoDisplay ? CURRENT_UI_CONTEXT_BOUNDED_INCOMPLETENESS_V1 : {}),
    }),
    commands,
  });
}

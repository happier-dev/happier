import * as React from 'react';
import type { TriageEntryRefV1, TriagePagedPanelStateV1 } from '@happier-dev/triage-protocol/v1';

import { resolveTriageCrossCopyContext } from './crossCopyContext.js';

export type TriageDetailFixPullRequestNavigationV1 = Readonly<{
  entryRef: TriageEntryRefV1;
  title: string;
  url: string | null;
  open(options?: Readonly<{ signal?: AbortSignal }>): Promise<
    Readonly<{ kind: 'opened' }> | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'refused'; reason: 'invalidSelection' | 'unavailable'; code?: string }>
  >;
  openExternal(): Promise<void>;
}>;

/** The frame offers only an already-resolved primary fix. */
export function useTriageDetailFixPullRequestNavigation(): TriageDetailFixPullRequestNavigationV1 | null {
  return React.useContext(TriageDetailPanelNavigationContext)?.fixPullRequest ?? null;
}

/** The frame's manual Review start for this entry, or `null` where the frame offers none (a standalone page). */
export function useTriageDetailReviewAnyway(): (() => void) | null {
  return React.useContext(TriageDetailPanelNavigationContext)?.reviewAnyway ?? null;
}

/** Only the association owner can establish that an entry has no linked fix. */
export function useTriageDetailFixPullRequestsEmpty(): boolean {
  return React.useContext(TriageDetailPanelNavigationContext)?.fixPullRequestsEmpty === true;
}

/**
 * The child-to-parent half of the Triage detail frame's panel selection.
 *
 * In a framed detail the tab strip belongs to Triage, and the source renders one panel
 * at a time. A source control that points at a sibling panel ("Stack trace" under the
 * occurrence in Overview) therefore asks the frame's own selection owner rather than
 * keeping a second tab state. `panels` are the ids the frame currently offers, so a
 * source never draws a control whose press would select nothing.
 */
export type TriageDetailPanelNavigationV1 = Readonly<{
  panels: readonly string[];
  select(panel: string): void;
  /** The mounted source alone decides its conditional panels from its current detail reads. */
  publishVisiblePanels?(panels: readonly string[] | null): void;
  /** Already-read file total, published by the source's file-read owner. */
  publishFilesCount?(count: number | null): void;
  fixPullRequest?: TriageDetailFixPullRequestNavigationV1;
  /** The fix owner answered with no primary association; navigation readiness is independent. */
  fixPullRequestsEmpty?: boolean;
  /**
   * The frame's own manual Review start for this entry (its action row's Review press), offered only while that
   * press can start. A source never starts a Review itself; "Review anyway" on a skipped Review borrows this one.
   */
  reviewAnyway?: () => void;
  /** The entry's one Publish step: any of its panels can open it, the panel that holds the form shows it. */
  publication?: Readonly<{ open: boolean; onOpenChange(open: boolean): void }>;
}>;

/** A complete file walk supplies the badge without another provider request. */
export function useTriageDetailFilesCount(state: Pick<TriagePagedPanelStateV1<unknown, unknown, unknown>,
  'kind' | 'rows' | 'omittedRowCount' | 'canLoadMore' | 'incomplete' | 'failure'>): void {
  const publish = React.useContext(TriageDetailPanelNavigationContext)?.publishFilesCount;
  const count = state.kind === 'ready' && !state.canLoadMore && state.incomplete === null && state.failure === null
    ? state.rows.length + state.omittedRowCount : null;
  React.useEffect(() => { publish?.(count); }, [publish, count]);
  React.useEffect(() => () => { publish?.(null); }, [publish]);
}

/** Publish presentation through the existing frame seam; retirement withdraws this source's answer. */
export function useTriageDetailPanelVisibility(panels: readonly string[] | undefined): void {
  const publish = React.useContext(TriageDetailPanelNavigationContext)?.publishVisiblePanels;
  const current = React.useRef(panels);
  current.current = panels;
  const visibility = JSON.stringify(panels);
  React.useEffect(() => {
    publish?.(current.current ?? null);
  }, [visibility, publish]);
  React.useEffect(() => () => publish?.(null), [publish]);
}

/**
 * The parent installing this seam and the source reading it are separate plugin
 * artifacts, each with its own bundled copy of this module, so the context object
 * itself is agreed across copies. See `crossCopyContext.ts`.
 */
const TRIAGE_DETAIL_PANEL_NAVIGATION_CONTEXT_KEY = Symbol.for(
  'happier.triageSources.privateDetailPanelNavigationContext.v1',
);

const TriageDetailPanelNavigationContext = resolveTriageCrossCopyContext<TriageDetailPanelNavigationV1 | null>(
  TRIAGE_DETAIL_PANEL_NAVIGATION_CONTEXT_KEY,
  null,
);

export function TriageDetailPanelNavigationProvider(props: Readonly<{
  navigation: TriageDetailPanelNavigationV1;
  children: React.ReactNode;
}>): React.ReactElement {
  return (
    <TriageDetailPanelNavigationContext.Provider value={props.navigation}>
      {props.children}
    </TriageDetailPanelNavigationContext.Provider>
  );
}

/** Whether the Publish step is open. The frame keeps it across panels; a standalone page keeps its own. */
export function useTriageReviewPublicationOpenV1(): readonly [open: boolean, onOpenChange: (open: boolean) => void] {
  const shared = React.useContext(TriageDetailPanelNavigationContext)?.publication;
  const [open, setOpen] = React.useState(false);
  return shared === undefined ? [open, setOpen] : [shared.open, shared.onOpenChange];
}

/** Goes to the panel that holds the Publish step with the step open, or `undefined` when the frame cannot. */
export function useTriageReviewPublicationOpenerV1(panel: string): (() => void) | undefined {
  const publication = React.useContext(TriageDetailPanelNavigationContext)?.publication;
  const openPanel = useTriageDetailPanelOpener(panel);
  return publication === undefined || openPanel === undefined ? undefined : () => {
    openPanel();
    publication.onOpenChange(true);
  };
}

/** Opens `panel` through the frame, or `undefined` when no frame offers that panel. */
export function useTriageDetailPanelOpener(panel: string): (() => void) | undefined {
  const navigation = React.useContext(TriageDetailPanelNavigationContext);
  const offered = navigation !== null && navigation.panels.includes(panel);
  // A source may publish this opener back to its frame as a header action. Keep that
  // callback stable when the frame rebuilds its navigation, while using its latest selection.
  const select = React.useRef(navigation?.select);
  select.current = navigation?.select;
  return React.useMemo(
    () => (offered ? () => { select.current?.(panel); } : undefined),
    [offered, panel],
  );
}

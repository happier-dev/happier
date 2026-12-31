import * as React from 'react';
import type { HappierReviewSummaryHostProps } from '@happier-dev/plugin-ui/components';
import type { TriageEntryRefV1, TriagePagedPanelStateV1 } from '@happier-dev/triage-protocol/v1';

import { resolveTriageCrossCopyContext } from './crossCopyContext.js';
import type { TriageReviewPublicationReportV1 } from './reviewPublicationResult.js';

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

export function useTriageDetailReviewTask(): HappierReviewSummaryHostProps['task'] {
  return React.useContext(TriageDetailPanelNavigationContext)?.reviewTask;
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
  /** The admitted Review whose card, findings included, the mounted source draws; the frame then lists none itself. */
  reviewShown?: string | null;
  /** The Task associated with this entry's Review, selected by the detail frame. */
  reviewTask?: HappierReviewSummaryHostProps['task'];
  publishReviewShown?(reviewId: string): void;
  fixPullRequest?: TriageDetailFixPullRequestNavigationV1;
  /** The fix owner answered with no primary association; navigation readiness is independent. */
  fixPullRequestsEmpty?: boolean;
  /**
   * The frame's own manual Review start for this entry (its action row's Review press), offered only while that
   * press can start. A source never starts a Review itself; "Review anyway" on a skipped Review borrows this one.
   */
  reviewAnyway?: () => void;
  /** The entry's one Publish step: any of its panels can open it, the panel that holds the form shows it. */
  publication?: Readonly<{
    open: boolean;
    /** The step was opened from the Overview's Review card, so ending it returns there. */
    fromOverview?: boolean | undefined;
    /** What the last publication from that card put on the service, until the step opens again. */
    published?: TriageReviewPublicationReportV1 | undefined;
    /** Findings selected by the host Review route before the existing publication form opens. */
    initialCommentIds?: readonly string[];
    /** Review id carried by the host seed, used to reject a changed pull-request Review. */
    initialReviewId?: string;
    onOpenChange(open: boolean, change?: Readonly<{ fromOverview?: boolean; published?: TriageReviewPublicationReportV1 }>): void;
  }>;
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

/** The component that draws an admitted Review's card says so to the frame around it. */
export function usePublishTriageDetailReviewShown(reviewId: string): void {
  const publish = React.useContext(TriageDetailPanelNavigationContext)?.publishReviewShown;
  React.useEffect(() => { publish?.(reviewId); }, [publish, reviewId]);
}

/** The admitted Review whose card this entry's source draws, or `null` where it draws none. */
export function useTriageDetailReviewShown(): string | null {
  return React.useContext(TriageDetailPanelNavigationContext)?.reviewShown ?? null;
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

/** Opens or ends the Publish step; a finished publication ends it with its report. */
export type TriageReviewPublicationOpenChangeV1 = (open: boolean, published?: TriageReviewPublicationReportV1) => void;

/**
 * Whether the Publish step is open. The frame keeps it across panels; a standalone page keeps its own. A step the
 * person opened from the Overview's Review card ends back on the Overview, which then says what was published.
 * `offered` is whether the service still draws the step: once it does not (the request was merged or closed meanwhile),
 * the step ends, so the frame offers its own way out again.
 */
export function useTriageReviewPublicationOpenV1(offered: boolean): readonly [open: boolean, onOpenChange: TriageReviewPublicationOpenChangeV1] {
  const navigation = React.useContext(TriageDetailPanelNavigationContext);
  const shared = navigation?.publication;
  const [ownOpen, setOwnOpen] = React.useState(false);
  const open = shared?.open ?? ownOpen;
  const withdrawn = open && !offered;
  const end = React.useRef<() => void>(() => undefined);
  end.current = () => { if (shared === undefined) setOwnOpen(false); else shared.onOpenChange(false); };
  React.useLayoutEffect(() => { if (withdrawn) end.current(); }, [withdrawn]);
  if (shared === undefined) return [open && offered, (next) => { setOwnOpen(next); }];
  return [open && offered, (next, published) => {
    const returns = !next && shared.fromOverview === true;
    shared.onOpenChange(next, returns && published !== undefined ? { published } : undefined);
    if (returns) navigation?.select('overview');
  }];
}

/** The last publication made from the Overview's Review card, for that card to say. */
export function useTriageReviewPublicationReportV1(): TriageReviewPublicationReportV1 | undefined {
  return React.useContext(TriageDetailPanelNavigationContext)?.publication?.published;
}

/** Findings seeded by a host Review route, consumed once by the existing publication selection owner. */
export function useTriageReviewPublicationInitialCommentIdsV1(): readonly string[] | undefined {
  return React.useContext(TriageDetailPanelNavigationContext)?.publication?.initialCommentIds;
}

export function useTriageReviewPublicationInitialReviewIdV1(): string | undefined {
  return React.useContext(TriageDetailPanelNavigationContext)?.publication?.initialReviewId;
}

/** Goes to the panel that holds the Publish step with the step open, or `undefined` when the frame cannot. */
export function useTriageReviewPublicationOpenerV1(panel: string): (() => void) | undefined {
  const publication = React.useContext(TriageDetailPanelNavigationContext)?.publication;
  const openPanel = useTriageDetailPanelOpener(panel);
  return publication === undefined || openPanel === undefined ? undefined : () => {
    openPanel();
    publication.onOpenChange(true, { fromOverview: true });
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

import type { TriageDetailPanelScrollOwnerV1 } from '@happier-dev/triage-protocol/v1';
/**
 * The Bitbucket Cloud detail body's tab declarations.
 *
 * The shared tab primitive treats an omitted retention as `discard`, so a panel
 * that says nothing acquires a lifetime by accident. This module is the one
 * place that states each panel's lifetime, exactly what survives a leave, which
 * read owns its data, and which component owns its vertical scroll.
 *
 * There is exactly one entry kind on this forge — a pull request — so there is
 * one composition, and it declares NO Sessions plane. The Triage common header
 * is the one source-neutral owner of an entry's intent and of its Session
 * relationship (`core/SURFACE.md` §2.2); a forge's `Work Sessions` tab exists
 * only on an ISSUE composition, "because a PR's Session relationship is already
 * in the aggregate's common header and a second surface for it would be a
 * second owner" (`sources/SCM.md` §3.7.6). A source contributes capability and
 * provider Actions, never a second Session surface.
 *
 * `Diff` reads Bitbucket's redirected raw text and its JSON diffstat companion through one
 * source-owned Action. There is likewise no Issues affordance — Atlassian is
 * removing the Bitbucket Cloud issue tracker, so there is no durable product to
 * build a tab against.
 */

export type BitbucketDetailTabIdV1 =
  | 'overview'
  | 'activity'
  | 'diff'
  | 'builds'
  | 'review';

/** Which read a panel's content comes from. */
export type BitbucketDetailTabReadPlaneV1 =
  /** The native description and observation from one authoritative PR read. */
  | 'overview'
  /**
   * The activity collection (approvals, updates, comments) merged with the comment collection,
   * which owns each remark's resolution and controls, into one chronological stream.
   */
  | 'activity'
  /** The raw-diff redirect and diffstat collection. */
  | 'diff'
  /** The pull request's own build-status collection. */
  | 'builds'
  /** The admitted Review round, read by the host's one Review changes owner. */
  | 'admittedReview';

export type BitbucketDetailTabDeclarationV1 = Readonly<{
  id: BitbucketDetailTabIdV1;
  title: string;
  titleKey: string;
  /** Stated on every concrete tab; never inherited from the shared default. */
  retention: 'retain' | 'discard';
  /** Exactly what survives a tab leave, in this panel and nothing else. */
  retainedState: string;
  readPlane: BitbucketDetailTabReadPlaneV1;
  /** The single component that owns this panel's vertical scrolling. */
  scrollOwner: TriageDetailPanelScrollOwnerV1;
}>;

export const BITBUCKET_DETAIL_TABS_V1: readonly BitbucketDetailTabDeclarationV1[] = Object.freeze([
  Object.freeze({
    id: 'overview' as const,
    title: 'Overview',
    titleKey: 'plugins.bitbucket.ui.tabs.overview',
    retention: 'retain' as const,
    retainedState: 'the native description presentation and reader scroll anchor; inactive reads abort',
    readPlane: 'overview' as const,
    scrollOwner: 'scrollArea' as const,
  }),
  Object.freeze({
    id: 'activity' as const,
    title: 'Activity',
    titleKey: 'plugins.bitbucket.ui.tabs.activity',
    retention: 'discard' as const,
    retainedState: 'nothing: activity and comment rows, both opaque next links, scroll, reply'
      + ' expansion and any draft remount from defaults',
    readPlane: 'activity' as const,
    scrollOwner: 'list' as const,
  }),
  Object.freeze({
    id: 'diff' as const,
    title: 'Diff',
    titleKey: 'plugins.bitbucket.ui.tabs.diff',
    retention: 'retain' as const,
    retainedState: 'the bounded raw prefix, diffstat rows and reader scroll anchor',
    readPlane: 'diff' as const,
    scrollOwner: 'list' as const,
  }),
  Object.freeze({
    id: 'builds' as const,
    title: 'Builds',
    titleKey: 'plugins.bitbucket.ui.tabs.builds',
    retention: 'discard' as const,
    retainedState: 'nothing: status rows, the rollup, the opaque next link and scroll remount',
    readPlane: 'builds' as const,
    scrollOwner: 'list' as const,
  }),
  Object.freeze({
    id: 'review' as const,
    title: 'Review',
    titleKey: 'plugins.bitbucket.ui.tabs.review',
    retention: 'retain' as const,
    retainedState: 'the hosted Review changes view and its Walkthrough/Files choice; the host owns its reads',
    readPlane: 'admittedReview' as const,
    scrollOwner: 'list' as const,
  }),
] as const);

/** The tab a body opens on. */
export const BITBUCKET_DEFAULT_DETAIL_TAB_V1: BitbucketDetailTabIdV1 = 'overview';

/** The tabs one pull request offers; without an admitted Review its tab is absent, not empty. */
export function bitbucketVisibleDetailTabs(options: Readonly<{ admittedReview: boolean }>): readonly BitbucketDetailTabDeclarationV1[] {
  return BITBUCKET_DETAIL_TABS_V1.filter((tab) => tab.readPlane !== 'admittedReview' || options.admittedReview);
}

/** Read the one source declaration for this panel. */
export function bitbucketDetailTabDeclaration(id: BitbucketDetailTabIdV1): BitbucketDetailTabDeclarationV1 {
  return BITBUCKET_DETAIL_TABS_V1.find((tab) => tab.id === id)!;
}

import type { TriageSourceWriteSettlementV1 } from './sourceWrites.js';
import * as React from 'react';
import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { PluginUiActionControlController, PluginUiContributionIdentityV1 } from '@happier-dev/plugin-sdk/ui';
import type { SessionPullRequestNativeStatusV1, TriageRowFactStatusToneV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageDetailChecksRollupV1, TriageDetailFailingCheckV1 } from './detailStory.js';
import { resolveTriageCrossCopyContext } from './crossCopyContext.js';
import type { TriageMergeMessageChoiceV1 } from './mergeMessageDraft.js';
import type { TriageEvidenceCandidateV1, TriageSourcePanelOperationV1, TriageSourcePanelResultV1 } from './sourcePanelProtocol.js';
export type { TriageEvidenceCandidateV1 } from './sourcePanelProtocol.js';

export type TriageSourcePanelCommandV1 = Readonly<{ title: string; operation: TriageSourcePanelOperationV1 }>;
export type TriageSourcePanelHandlerV1 = (operation: TriageSourcePanelOperationV1, signal: AbortSignal) => Promise<TriageSourcePanelResultV1>;
export type TriageSourcePanelActionsV1 = Readonly<{
  bind(key: string, invoke: TriageSourcePanelHandlerV1, commands: readonly TriageSourcePanelCommandV1[]): () => void;
  execute(operation: TriageSourcePanelOperationV1, signal?: AbortSignal): Promise<TriageSourcePanelResultV1>;
}>;

/** An already-read failed-check observation for one exact pull request head. */
export type TriageFailedPullRequestChecksV1 = Readonly<{
  repository: string;
  repositoryLabel?: string;
  pullRequestNumber: number;
  head: string;
  checks: readonly Readonly<{ id: string; name: string; link?: string; excerpt?: string }>[];
}>;

/** A source's existing confirmed write, offered to its mounted detail header. */
export type TriageDetailPrimaryWriteV1 = Readonly<{
  /** Source-local control identity, not another Action registry. */
  id?: string;
  title: string;
  /** Null means offered; a reason keeps an unavailable write explainable. */
  disabledReason: string | null;
  pending: boolean;
  /** The source's own read of this entry is still out: every entry action waits with this one (it keeps its place). */
  reading?: boolean;
  /** Source-owned choices, with no implicit selection by the header. */
  methods?: readonly Readonly<{ id: string; title: string }>[];
  /** Original declared Action and operands, prepared unchanged for the host-owned press. */
  actionRef?: PluginUiContributionIdentityV1;
  inputFor?: (methodId?: string) => unknown;
  /** Host-owned press preparation and original settlement for source Actions. */
  controllerFor?: (methodId?: string) => PluginUiActionControlController;
  /** The draft's choice for a message-capable method. Omit the method to offer it before one is chosen. */
  mergeMessageChoice?: (methodId?: string) => TriageMergeMessageChoiceV1 | null;
  signal?: AbortSignal;
  /** Exact acknowledged requirements for the shared destructive confirmation. */
  unmetRequirements?: readonly Readonly<{ kind: string; id: string; label: string }>[];
  /** Native status and ordinary-action availability are deliberately distinct. */
  readiness?: Readonly<{ label: string; enabled: boolean; reason: string | null }>;
  /** Same native value/freshness contract as the Session Resource; never write authority. */
  nativeStatus?: SessionPullRequestNativeStatusV1;
  failedChecks?: TriageFailedPullRequestChecksV1;
  alternatives?: readonly TriageDetailPrimaryWriteV1[];
  /** Lazy provider policy explanation, called only when its disclosure opens. */
  readRequirements?: () => Promise<void>;
  /**
   * The source's existing re-read, offered while `disabledReason` says the write waits on a failed read. The header
   * draws it as Retry beside that reason; it is the same refresh, never a second read path.
   */
  retry?: () => unknown;
  /** Source-rendered settled feedback, through the incumbent write presenter. */
  feedback?: React.ReactNode;
  /** Automation entry or navigation-only offer. UI Actions use controllerFor through a host-owned control. */
  execute(methodId?: string): Promise<void>;
}>;

/** The facts already projected by a contributor's mounted detail. Null means the read did not supply the fact. */
export type TriageDetailSourceStatusV1 = Readonly<{
  kind: 'detail';
  merge: Readonly<{ value: string; tone: TriageRowFactStatusToneV1 }> | null;
  checks: 'reading' | 'empty' | Readonly<{
    rollup: TriageDetailChecksRollupV1;
    failing?: readonly TriageDetailFailingCheckV1[];
  }> | null;
  review?: 'reading' | Readonly<{ kind: 'approved' | 'reviewRequired'; people: readonly string[] }>;
}>;

/** The contributor's own status read is still out: the header's cells say "Reading…", never "not available". */
export type TriageDetailStatusReadingV1 = Readonly<{ kind: 'reading' }>;

export type TriageDetailStatusOfferV1 = SessionPullRequestNativeStatusV1 | TriageDetailSourceStatusV1 | TriageDetailStatusReadingV1;

export type TriageDetailPrimaryWriteHostV1 = Readonly<{
  /** Allows the source's existing actions panel to consume the same offer. */
  value?: TriageDetailPrimaryWriteV1 | null;
  offer(write: TriageDetailPrimaryWriteV1 | null): void;
  /**
   * The change request's live status for the header's facts row, offered whether or not a write is: a merged pull
   * request can still have checks. The contributor offers its native status or the facts its detail already reads.
   * `null` withdraws the offer.
   */
  offerStatus?(status: TriageDetailStatusOfferV1 | null): void;
}>;

/**
 * The child-to-parent half of Triage's selected-evidence disclosure seam.
 *
 * A source detail is the only surface that knows what "the thing the reader is
 * looking at" is in its own provider's terms, so it is the only surface that can
 * offer to put a reference to it into the message the reader was writing. It is
 * NOT the surface that may touch that message: the Composer the detail was
 * opened from is addressed by an exact `originComposer` carried in Triage's own
 * closed launch input, and handing that address down here would make every
 * source an independent Composer writer with its own read/apply/token rules.
 *
 * So the address never crosses this boundary. The source discloses one bounded
 * identity-only candidate and the already-mounted Triage parent performs the one
 * revision-checked transaction against the exact bound draft, exactly as the
 * post-mutation seam beside this one keeps the aggregate re-read with the parent.
 *
 * The resolver form is deliberate: the source's own selection or confirmation
 * runs INSIDE the parent's currentness fence, so a candidate that settles after
 * the reader moved to another entry — or after the detail unmounted — is aborted
 * and cannot reach the draft.
 */

/**
 * The source's own disclosure step. `null` means the reader cancelled it. The
 * signal belongs to this exact request and is aborted on replacement or unmount,
 * so a source that opens its own picker here must forward it.
 */
export type TriageEvidenceDisclosureResolverV1 = (
  signal: AbortSignal,
) => Promise<TriageEvidenceCandidateV1 | null>;

/**
 * What became of one disclosure, in terms a source can act on without learning
 * anything about the draft.
 *
 * `inert` is the honest answer for a request the parent superseded or that
 * arrived with no Triage parent mounted at all: nothing was applied and nothing
 * failed. It is distinct from `cancelled`, which is the reader's own withdrawal.
 */
export type TriageEvidenceDisclosureOutcomeV1 =
  | Readonly<{ kind: 'applied' }>
  /** The draft already holds this exact reference; nothing needed to change. */
  | Readonly<{ kind: 'settled' }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{ kind: 'inert' }>
  | Readonly<{ kind: 'refused'; reason: string }>;

/** The shared Action result describes the existing disclosure owner's settled outcome. */
export function triageEvidenceDisclosureActionResultV1(outcome: TriageEvidenceDisclosureOutcomeV1): TriageSourcePanelResultV1 {
  return { status: outcome.kind === 'applied' || outcome.kind === 'settled' ? 'applied'
    : outcome.kind === 'inert' ? 'unavailable' : 'rejected' };
}

type TriageIssueCommentLookup = 'present' | 'absent' | 'unmatchedOwn' | 'unknown';

/** The exact issue's incumbent comment Action and its source-owned recovery read. */
export type TriageIssueCommentAttemptV1 = Readonly<{
  post(signal: AbortSignal): Promise<TriageSourceWriteSettlementV1 | null>;
  find(signal: AbortSignal): Promise<TriageIssueCommentLookup>;
}>;

export type TriageIssueCommentOfferV1 = Readonly<{
  sourceName: string;
  prepare(body: string): TriageIssueCommentAttemptV1 | null;
}>;

/** Read the source's bounded comment pages before sending the comment. */
export async function findTriageIssueCommentV1(
  read: (cursor?: string) => Promise<Readonly<{
    match: boolean; incomplete: boolean; unmatchedOwn?: boolean; cursor?: string;
  }> | null>,
  signal: AbortSignal,
): Promise<TriageIssueCommentLookup> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  let incomplete = false;
  let unmatchedOwn = false;
  while (!signal.aborted) {
    const page = await read(cursor);
    if (signal.aborted || page === null) return 'unknown';
    if (page.match) return 'present';
    incomplete ||= page.incomplete;
    unmatchedOwn ||= page.unmatchedOwn === true;
    cursor = page.cursor;
    if (cursor === undefined) return incomplete ? 'unknown' : unmatchedOwn ? 'unmatchedOwn' : 'absent';
    if (seen.has(cursor)) return 'unknown';
    seen.add(cursor);
  }
  return 'unknown';
}

/** The detail stores the offer, so it is published once and reads the mounted source's newest inputs when used. */
export function useTriageIssueCommentOffer(offer: TriageIssueCommentOfferV1 | null): void {
  const publish = useTriageEvidenceDisclosure().offerIssueComment;
  const latest = React.useRef(offer);
  React.useEffect(() => { latest.current = offer; }, [offer]);
  const sourceName = offer?.sourceName;
  React.useEffect(() => {
    if (publish === undefined || sourceName === undefined) return;
    publish({ sourceName, prepare: body => latest.current?.prepare(body) ?? null });
    return () => publish(null);
  }, [sourceName, publish]);
}

export type TriageEvidenceDisclosureV1 = Readonly<{
  /** Mounted intents share the parent's existing Action address, never its draft authority. */
  panelActions?: TriageSourcePanelActionsV1;
  offerIssueComment?(offer: TriageIssueCommentOfferV1 | null): void;
  /** Optional header placement of a source-owned write; no new mutation authority. */
  primaryWrite?: TriageDetailPrimaryWriteHostV1;
  /**
   * Whether a Composer origin is currently addressable for this detail. A
   * source offers its disclosure control only while this is true: a control
   * whose one reachable outcome is a refusal is false availability.
   */
  available: boolean;
  disclose(
    resolve: TriageEvidenceDisclosureResolverV1,
    options?: PluginCancellationOptions,
  ): Promise<TriageEvidenceDisclosureOutcomeV1>;
}>;

const INERT: TriageEvidenceDisclosureOutcomeV1 = Object.freeze({ kind: 'inert' });

/**
 * No Triage parent is mounted, so there is no draft to disclose into. The
 * resolver is deliberately NOT invoked: running a source's own selection for a
 * disclosure that can reach nothing would show the reader a picker whose result
 * is discarded.
 */
const NO_EVIDENCE_DISCLOSURE: TriageEvidenceDisclosureV1 = Object.freeze({
  available: false,
  disclose: async () => INERT,
});

/**
 * The parent installing this seam and the source reading it are separate plugin
 * artifacts, each with its own bundled copy of this module, so the context
 * object itself is agreed across copies. See `crossCopyContext.ts`.
 */
const TRIAGE_EVIDENCE_DISCLOSURE_CONTEXT_KEY = Symbol.for(
  'happier.triageSources.privateEvidenceDisclosureContext.v1',
);

const TriageEvidenceDisclosureContext = resolveTriageCrossCopyContext<TriageEvidenceDisclosureV1>(
  TRIAGE_EVIDENCE_DISCLOSURE_CONTEXT_KEY,
  NO_EVIDENCE_DISCLOSURE,
);

export function TriageEvidenceDisclosureProvider(props: Readonly<{
  disclosure: TriageEvidenceDisclosureV1;
  children: React.ReactNode;
}>): React.ReactElement {
  return (
    <TriageEvidenceDisclosureContext.Provider value={props.disclosure}>
      {props.children}
    </TriageEvidenceDisclosureContext.Provider>
  );
}

/** The one disclosure a mounted source detail may make into the originating draft. */
export function useTriageEvidenceDisclosure(): TriageEvidenceDisclosureV1 {
  return React.useContext(TriageEvidenceDisclosureContext);
}

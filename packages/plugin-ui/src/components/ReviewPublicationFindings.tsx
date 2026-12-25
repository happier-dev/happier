import { buildReviewCommentPublicationPartsV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { reviewFindingSeverityGroup } from '@happier-dev/protocol/reviews/reviewFindingSeverityGroup';
import { memo, useCallback, useLayoutEffect, useRef, type ReactElement } from 'react';
import { View } from 'react-native';

import type { ReviewCommentProposalWithBodyV1 } from '../hostApi/reviewCommentProposals.public.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { HappierPageSheet } from '../presentation/layout/PageSection.js';
import { HAPPIER_WORK_PAGE_ROW_METRICS } from '../presentation/work/WorkRow.js';
import { resolveHappierWorkTheme } from '../presentation/work/workTheme.js';
import { Checkbox } from './Checkbox.js';
import { Markdown } from './Content.js';
import { CountedDisclosureItem } from './CountedDisclosureItem.js';
import { Field } from './Form.js';
import { Divider } from './Foundation.js';
import { Item } from './List.js';
import { usePluginTheme, usePluginTranslation, type PluginTranslate } from './PluginUiProvider.js';

function severityLabel(text: PluginTranslate, proposal: ReviewCommentProposalWithBodyV1): string | null {
  const severity = proposal.finding?.severity;
  if (severity === undefined) return null;
  switch (reviewFindingSeverityGroup(severity)) {
    case 'blockers': return text('happier.plugin-ui.reviewPublication.severity.blocker', 'Blocker');
    case 'nits': return text('happier.plugin-ui.reviewPublication.severity.nit', 'Nit');
    case 'shouldFix': return text('happier.plugin-ui.reviewPublication.severity.shouldFix', 'Should fix');
  }
}

function locationLabel(proposal: ReviewCommentProposalWithBodyV1): string | null {
  const anchor = proposal.anchor;
  const path = proposal.finding?.filePath ?? ('filePath' in anchor ? anchor.filePath : null);
  if (!path) return null;
  const name = path.slice(path.lastIndexOf('/') + 1);
  const line = proposal.finding?.startLine ?? (anchor.kind === 'line'
    ? anchor.line : anchor.kind === 'range' ? anchor.startLine : null);
  return line ? `${name}:${line}` : name;
}

/** A proposed finding's one-line name: its finding's title, or the first line of its comment without its bold marks. */
export function reviewPublicationFindingTitle(proposal: ReviewCommentProposalWithBodyV1): string {
  return proposal.finding?.title ?? proposal.body.split('\n', 1)[0]!.replace(/^\*\*(.+)\*\*$/u, '$1');
}

/** The comment stands on its row's title edge, so the checkbox column stays a column. */
const COMMENT_STYLE = {
  paddingLeft: HAPPIER_WORK_PAGE_ROW_METRICS.textInsetPx,
  paddingRight: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
  paddingBottom: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
} as const;
/** The fold is a row with its own padding: hung back by it, its word starts under the comment's. */
const DETAILS_STYLE = { marginHorizontal: -HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx } as const;
const DETAILS_TEXT_STYLE = { paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx } as const;
const LEFT_OUT_COMMENT_STYLE = { ...COMMENT_STYLE, opacity: 0.6 } as const;

/** One finding and the comment it posts: the row already says its severity and title, so only the words below follow. */
const ReviewPublicationFinding = memo(function ReviewPublicationFinding(props: Readonly<{
  proposal: ReviewCommentProposalWithBodyV1;
  posted: boolean;
  /** Posted, but not on its line: the sheet's notice says where it goes. */
  unplaced: boolean;
  /** Set by the sheet: a hairline before the next finding. */
  showDivider?: boolean;
  onIncludedChange: (id: string, included: boolean) => void;
}>): ReactElement {
  const text = usePluginTranslation();
  const title = reviewPublicationFindingTitle(props.proposal);
  const facts = [
    severityLabel(text, props.proposal),
    locationLabel(props.proposal),
    props.proposal.published ? text('happier.plugin-ui.reviewPublication.published', 'already published')
      : props.posted ? props.unplaced ? null : text('happier.plugin-ui.reviewPublication.inlineComment', 'inline comment') : text('happier.plugin-ui.reviewPublication.notPosted', 'not posted'),
  ];
  const comment = buildReviewCommentPublicationPartsV1(props.proposal);
  return <><Item
    testID={`review-publication-finding-${props.proposal.id}`}
    title={title}
    subtitle={facts.filter((fact): fact is string => fact !== null).join(' · ')}
    titleNumberOfLines={2}
    showDivider={false}
    tone={props.posted ? undefined : 'secondary'}
    icon={<Checkbox checked={props.posted} accessibilityLabel={title}
      onChange={(included) => props.onIncludedChange(props.proposal.id, included)} />}
  />
    <View testID={`review-publication-comment-${props.proposal.id}`} style={props.posted ? COMMENT_STYLE : LEFT_OUT_COMMENT_STYLE}>
      <Markdown value={comment.bodyMarkdown} />
      {comment.details ? <View style={DETAILS_STYLE}><CountedDisclosureItem title={comment.details.title}>
        <View style={DETAILS_TEXT_STYLE}><Markdown value={comment.details.markdown} /></View>
      </CountedDisclosureItem></View> : null}
    </View>
    {props.showDivider ? <Divider /> : null}
  </>;
});

type ReviewPublicationFindingsProps = Readonly<{
  proposals: readonly ReviewCommentProposalWithBodyV1[];
  selectedIds: readonly string[];
  unplacedIds?: readonly string[] | undefined;
  onSelectedIdsChange: (ids: readonly string[]) => void;
}>;

export const ReviewPublicationFindings = memo(function ReviewPublicationFindings(
  props: ReviewPublicationFindingsProps,
): ReactElement | null {
  const text = usePluginTranslation();
  const { palette } = resolveHappierWorkTheme(usePluginTheme());
  // Rows receive one stable intent, not the whole changing selection. Resolve that intent against
  // the committed draft at the click, so consecutive choices never use a sibling's old selection.
  const draft = useRef(props);
  useLayoutEffect(() => { draft.current = props; }, [props]);
  const onIncludedChange = useCallback((id: string, included: boolean) => {
    const current = draft.current;
    const selected = new Set(current.selectedIds);
    current.onSelectedIdsChange(included
      ? current.proposals.filter((proposal) => proposal.id === id || selected.has(proposal.id)).map((proposal) => proposal.id)
      : current.selectedIds.filter((selectedId) => selectedId !== id));
  }, []);
  if (props.proposals.length === 0) return null;
  const selected = new Set(props.selectedIds);
  return <Field
    label={text('happier.plugin-ui.reviewPublication.findings', 'Findings')}
    description={text('happier.plugin-ui.reviewPublication.findingsCount', '{selected} of {total} · ignored ones are never posted', {
      selected: props.selectedIds.length, total: props.proposals.length,
    })}
  >
    <HappierPageSheet colors={palette}>
      {props.proposals.map((proposal) => <ReviewPublicationFinding key={proposal.id}
        proposal={proposal} posted={selected.has(proposal.id)} unplaced={props.unplacedIds?.includes(proposal.id) ?? false}
        onIncludedChange={onIncludedChange} />)}
    </HappierPageSheet>
  </Field>;
});

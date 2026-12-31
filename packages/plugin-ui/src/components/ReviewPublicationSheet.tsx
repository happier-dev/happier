import { useCallback, useId, useLayoutEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import type { ReviewPublicationSummaryPartsV1 } from '@happier-dev/plugin-sdk/reviews';

import type { ReviewCommentProposalWithBodyV1 } from '../hostApi/reviewCommentProposals.public.js';
import { useHappierPageBarFrame } from '../presentation/layout/pageBarFrame.js';
import { Button } from './Button.js';
import { DetailsPaneFooter } from './DetailsPane.js';
import { Heading } from './Foundation.js';
import { Field, Select, Toggle } from './Form.js';
import { Item } from './List.js';
import { Row, Stack } from './Layout.js';
import {
  usePluginTranslation,
  type PluginTranslate,
} from './PluginUiProvider.js';
import { ReviewPublicationSummaryPreview } from './ReviewPublicationSummaryPreview.js';
import { ReviewPublicationFindings } from './ReviewPublicationFindings.js';
import { SettingRow } from './Setting.js';
import { usePluginUiSurfaceBridge } from './surfaceBridge.js';
import { Card } from './Surface.js';
import { Text } from './Text.js';

export { reviewPublicationFindingTitle } from './ReviewPublicationFindings.js';

export type ReviewPublicationSheetProps = Readonly<{
  /** The forge's name as the person knows it ("GitHub", "GitLab"). */
  forgeName: string;
  /** The account the plan posts with, as the forge names it ("@octocat"); left out while the forge did not say. */
  accountName?: string;
  verdict: Readonly<{
    options: readonly Readonly<{ value: string; label: string }>[];
    value: string;
    onChange: (value: string) => void;
  }>;
  /** The forge's own summary editor (plain field or Markdown editor); the sheet names it "Summary". `null` while the plan posts none. */
  summary: ReactNode;
  /** The proposed findings the person can post or leave out. */
  proposals: readonly ReviewCommentProposalWithBodyV1[];
  /**
   * The proposals the publication plan posts. The forge owns this list and builds its plan (the input of its
   * Publish Action) from it, so what is checked here is exactly what is sent.
   */
  selectedIds: readonly string[];
  onSelectedIdsChange: (ids: readonly string[]) => void;
  /** Checked proposals the plan posts without a line, in the summary or on the whole change. */
  unplacedIds?: readonly string[];
  /** Present only when the round has a saved Walkthrough to fold under the summary. */
  walkthrough?: Readonly<{
    included: boolean;
    onChange: (included: boolean) => void;
    stopCount: number;
  }> | null;
  /** The producer's typed parts for the summary the plan posts; null while the plan carries no summary. */
  preview: ReviewPublicationSummaryPartsV1 | null;
  /** Inline comments the plan posts (its entries), for the preview's header. */
  inlineCommentCount: number;
  /** Read states and warnings the forge owns (proposals loading or failed, summary required). */
  notices?: ReactNode;
  /** The forge's Publish control(s), titled by {@link reviewPublicationPublish}. */
  actions: ReactNode;
  /** What the last press did, beside the control that did it. */
  result?: ReactNode;
  /** Why the forge's Publish control is disabled, decided by the forge from its plan; null while it can publish. */
  blocked: ReviewPublicationBlockedCause | null;
  /** One line under the title about where the review goes, when the forge has more to say than its name. */
  description?: string;
  /** Ends the Publish step and returns to the entry's other changes; the draft stays as it is. */
  onCancel: () => void;
  testID?: string;
}>;

/**
 * Why Publish cannot run yet, in the order a person meets it. Each forge decides the cause from the plan it builds;
 * the sheet says it beside the control, with what to do.
 */
export type ReviewPublicationBlockedCause =
  | 'proposalsLoading'
  | 'proposalsFailed'
  | 'revisionUnknown'
  | 'reviewMoved'
  | 'reviewHeadUnknown'
  | 'reviewRoundUnavailable'
  | 'reviewReplaced'
  | 'selectionUnavailable'
  | 'nothingToPublish'
  | 'noFindingChecked'
  | 'summaryMissing'
  | 'pendingDrafts'
  | 'planRejected';

/**
 * The Publish control's title, from the plan the forge built: "Publish 2 comments" counts the plan's entries. With none
 * checked the review still publishes its verdict and summary alone ("Publish review").
 */
export function reviewPublicationPublish(
  text: PluginTranslate,
  plan: Readonly<{ entryCount: number }>,
): Readonly<{ title: string }> {
  if (plan.entryCount === 0) return { title: text('happier.plugin-ui.reviewPublication.publishReview', 'Publish review') };
  return {
    title:
      plan.entryCount === 1
        ? text('happier.plugin-ui.reviewPublication.publishOne', 'Publish 1 comment')
        : text('happier.plugin-ui.reviewPublication.publishMany', 'Publish {count} comments', {
            count: plan.entryCount,
          }),
  };
}

export function reviewPublicationBlockedReason(text: PluginTranslate, cause: ReviewPublicationBlockedCause, forge: string): string {
  switch (cause) {
    case 'proposalsLoading': return text('happier.plugin-ui.reviewPublication.blocked.proposalsLoading', 'Publishing waits for the proposed findings to load.');
    case 'proposalsFailed': return text('happier.plugin-ui.reviewPublication.blocked.proposalsFailed', 'Publishing needs the proposed findings, which could not be read.');
    case 'revisionUnknown': return text('happier.plugin-ui.reviewPublication.blocked.revisionUnknown', 'Publishing waits until {forge} reports the latest commit.', { forge });
    case 'reviewMoved': return text('happier.plugin-ui.reviewPublication.blocked.reviewMoved', 'The pull request has new commits. Review the current commit before publishing this verdict.');
    case 'reviewHeadUnknown': return text('happier.plugin-ui.reviewPublication.blocked.reviewHeadUnknown', 'Publishing waits until the review’s commit can be verified.');
    case 'reviewRoundUnavailable': return text('happier.plugin-ui.reviewPublication.blocked.reviewRoundUnavailable', 'This review round is not ready to publish.');
    case 'reviewReplaced': return text('happier.plugin-ui.reviewPublication.blocked.reviewReplaced', 'The pull request has another Review now. Open that one to publish.');
    case 'selectionUnavailable': return text('happier.plugin-ui.reviewPublication.blocked.selectionUnavailable', 'A checked finding is no longer open for publishing. Check the findings again.');
    case 'nothingToPublish': return text('happier.plugin-ui.reviewPublication.blocked.nothingToPublish', 'Choose a review type or check a finding to publish.');
    case 'noFindingChecked': return text('happier.plugin-ui.reviewPublication.blocked.noFindingChecked', 'Check at least one finding to publish.');
    case 'summaryMissing': return text('happier.plugin-ui.reviewPublication.blocked.summaryMissing', 'Write a summary to publish.');
    case 'pendingDrafts': return text('happier.plugin-ui.reviewPublication.blocked.pendingDrafts', 'Decide what happens to your existing {forge} drafts below.', { forge });
    case 'planRejected': return text('happier.plugin-ui.reviewPublication.blocked.planRejected', '{forge} cannot take these comments as they are.', { forge });
  }
}

/**
 * The entry's way into the Publish step: a row among the entry's other changes, saying what is ready to post.
 * Publishing is one task, so its sheet replaces those changes rather than standing among them.
 */
export function ReviewPublicationEntry(props: Readonly<{
  forgeName: string;
  proposalCount: number;
  selectedCount: number;
  onPress: () => void;
  testID?: string;
}>): ReactElement {
  const text = usePluginTranslation();
  const title = text('happier.plugin-ui.reviewPublication.title', 'Publish review');
  // With no finding checked there is nothing to post, so the row only names the step.
  const subtitle = props.proposalCount > 0 && props.selectedCount === 0 ? undefined : props.proposalCount === 0
    ? text('happier.plugin-ui.reviewPublication.entry.verdictOnly', 'A verdict and summary on {forge}', { forge: props.forgeName })
    : text('happier.plugin-ui.reviewPublication.entry.findings', '{selected} of {total} findings to post on {forge}', {
      selected: props.selectedCount, total: props.proposalCount, forge: props.forgeName,
    });
  // On its own sheet, like the entry's other change cards.
  return (
    <Card padding="none">
      <Item
        testID={props.testID}
        title={title}
        {...(subtitle === undefined ? {} : { subtitle, accessibilityHint: subtitle })}
        accessibilityLabel={title}
        showChevron
        onPress={props.onPress}
      />
    </Card>
  );
}

/** A proposal the person has not chosen yet starts checked unless it is a nit; one they accepted or published is offered unchecked. */
function includedByDefault(proposal: ReviewCommentProposalWithBodyV1): boolean {
  return proposal.state === 'proposed' && proposal.finding?.severity !== 'nit' && !proposal.published;
}

const INITIAL_SELECTION: Readonly<{ choices: ReadonlyMap<string, boolean>; cleared: boolean; initialIds?: ReadonlySet<string> }> = {
  choices: new Map(),
  cleared: false,
};

/** Keep explicit choices across pages. Clearing the draft leaves later proposals unchecked too. */
export function useReviewPublicationSelection(
  proposals: readonly ReviewCommentProposalWithBodyV1[],
  initialSelectedIds?: readonly string[],
): readonly [selectedIds: readonly string[], setSelectedIds: (ids: readonly string[]) => void, uncheck: (ids: readonly string[]) => void] {
  const [selection, setSelection] = useState(() => initialSelectedIds === undefined
    ? INITIAL_SELECTION
    : { choices: new Map<string, boolean>(), cleared: true, initialIds: new Set(initialSelectedIds) });
  const selectedIds = useMemo(
    () => proposals.filter((proposal) => selection.choices.get(proposal.id)
      ?? (selection.initialIds === undefined
        ? (!selection.cleared && includedByDefault(proposal))
        : selection.initialIds.has(proposal.id) && !proposal.published)).map((proposal) => proposal.id),
    [selection, proposals],
  );
  const setSelectedIds = useCallback((ids: readonly string[]) => {
    const chosen = new Set(ids);
    setSelection((current) => {
      const choices = new Map(current.choices);
      for (const proposal of proposals) choices.set(proposal.id, chosen.has(proposal.id));
      return { choices, cleared: current.cleared || chosen.size === 0 };
    });
  }, [proposals]);
  /** Uncheck what was just published; it says nothing about proposals that arrive later. */
  const uncheck = useCallback((ids: readonly string[]) => {
    setSelection((current) => ({ ...current, choices: new Map([...current.choices, ...ids.map((id) => [id, false] as const)]) }));
  }, []);
  return [selectedIds, setSelectedIds, uncheck];
}

/**
 * The sheet's one action bar, at the foot of the page or pane that shows it, so Publish stays in reach however long the
 * comments are. Outside such a frame (a dialog) it stands under the form.
 */
function PublicationBar({ children, testID }: Readonly<{ children: ReactNode; testID?: string | undefined }>): ReactElement | null {
  const frame = useHappierPageBarFrame();
  const bridge = usePluginUiSurfaceBridge();
  const id = useId();
  useLayoutEffect(() => {
    frame?.setPortalNode(id, bridge(<DetailsPaneFooter testID={testID}>{children}</DetailsPaneFooter>));
  });
  useLayoutEffect(() => () => { frame?.removePortalNode(id); }, [frame, id]);
  return frame === null ? <>{children}</> : null;
}

/**
 * The Publish sheet's body, shared by every forge (lab ideas-1118-reviews scene 4 "Publish sheet"): review type,
 * summary, the findings to post (the ones left out stay listed as not posted), the folded Walkthrough, and the
 * exact preview of what will be posted. It draws the forge's plan inputs and owns no selection of its own.
 */
export function ReviewPublicationSheet(
  props: ReviewPublicationSheetProps,
): ReactElement {
  const text = usePluginTranslation();
  const walkthrough = props.walkthrough;
  return (
    <Stack gap="medium" testID={props.testID}>
      <Stack gap="small">
        <Heading level={2} value={text('happier.plugin-ui.reviewPublication.title', 'Publish review')} />
        <Text variant="meta" tone="secondary"
          value={props.accountName === undefined
            ? text('happier.plugin-ui.reviewPublication.lead', 'Nothing is posted to {forge} until you press Publish.', { forge: props.forgeName })
            : text('happier.plugin-ui.reviewPublication.leadAs', 'Posts on {forge} as {account}. Nothing is posted until you press Publish.',
              { forge: props.forgeName, account: props.accountName })} />
        {props.description ? <Text variant="meta" tone="secondary" value={props.description} /> : null}
      </Stack>
      <Field label={text('happier.plugin-ui.reviewPublication.reviewType', 'Review type')}>
        <Select
          label={text('happier.plugin-ui.reviewPublication.reviewType', 'Review type')}
          presentation="segmented"
          fill
          options={props.verdict.options}
          value={props.verdict.value}
          onChange={(value) => {
            if (typeof value === 'string') props.verdict.onChange(value);
          }}
        />
      </Field>
      {props.summary === null ? null
        : <Field label={text('happier.plugin-ui.reviewPublication.summary', 'Summary')}>{props.summary}</Field>}
      {props.notices}
      <ReviewPublicationFindings proposals={props.proposals} selectedIds={props.selectedIds} unplacedIds={props.unplacedIds}
        onSelectedIdsChange={props.onSelectedIdsChange} />
      {walkthrough ? (
        <SettingRow
          title={text('happier.plugin-ui.reviewPublication.includeWalkthrough', 'Include the walkthrough')}
          hint={walkthrough.stopCount === 1
            ? text('happier.plugin-ui.reviewPublication.includeWalkthroughHintOne', 'Folded under the summary · 1 stop, its title and first sentence')
            : text('happier.plugin-ui.reviewPublication.includeWalkthroughHintMany', 'Folded under the summary · {count} stops, titles and first sentences',
              { count: walkthrough.stopCount })}
          onPress={() => walkthrough.onChange(!walkthrough.included)}
          control={
            <Toggle
              label={text(
                'happier.plugin-ui.reviewPublication.includeWalkthrough',
                'Include the walkthrough',
              )}
              value={walkthrough.included}
              onChange={walkthrough.onChange}
            />
          }
        />
      ) : null}
      {props.preview ? (
        <Field label={text('happier.plugin-ui.reviewPublication.preview', 'Preview')}>
          <Card
            padding="medium"
            testID={
              props.testID === undefined ? undefined : `${props.testID}-preview`
            }
          >
            <Stack gap="small">
              <Row gap="small" justify="space-between" wrap>
                <Text
                  variant="meta"
                  tone="secondary"
                  valueKey={'happier.plugin-ui.reviewPublication.previewOn'}
                  fallback="Preview of the summary on {forge}"
                  values={{ forge: props.forgeName }}
                />
                <Text
                  variant="meta"
                  tone="secondary"
                  valueKey={
                    props.inlineCommentCount === 1
                      ? 'happier.plugin-ui.reviewPublication.inlineCommentsOne'
                      : 'happier.plugin-ui.reviewPublication.inlineCommentsMany'
                  }
                  fallback={
                    props.inlineCommentCount === 1
                      ? '1 inline comment'
                      : '{count} inline comments'
                  }
                  values={{ count: props.inlineCommentCount }}
                />
              </Row>
              <ReviewPublicationSummaryPreview parts={props.preview} />
            </Stack>
          </Card>
        </Field>
      ) : null}
      <PublicationBar testID={props.testID === undefined ? undefined : `${props.testID}-bar`}>
        <Stack gap="small">
          {props.result}
          {/* A reason stands beside the controls it is about, above them on a phone; the lead already says when it posts. */}
          <Row gap="small" align="center" justify={props.blocked === null ? 'flex-end' : 'space-between'} wrap>
            {props.blocked === null ? null : <Text
              variant="meta"
              tone="secondary"
              testID={props.testID === undefined ? undefined : `${props.testID}-publish-note`}
              value={reviewPublicationBlockedReason(text, props.blocked, props.forgeName)}
            />}
            <Row gap="small" justify="flex-end" wrap>
              <Button variant="plain" title={text('happier.plugin-ui.common.cancel', 'Cancel')} onPress={props.onCancel} />
              {props.actions}
            </Row>
          </Row>
        </Stack>
      </PublicationBar>
    </Stack>
  );
}

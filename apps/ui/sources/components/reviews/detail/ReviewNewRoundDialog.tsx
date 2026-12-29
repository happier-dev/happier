import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { ReviewNewRoundRefusalV1Schema, type ReviewNewRoundRefusalV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import type { ExpandableItemHeaderState } from '@/components/ui/lists/ExpandableItem';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card';
import type {
  CustomModalChromeCardConfig,
  CustomModalInjectedProps,
} from '@/modal/types';
import { t } from '@/text';
import { ReviewCostConsentRows, type ReviewCostConsentText } from '../start/ReviewCostConsentRows';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { useSessionProjectScmSummarySnapshot, useWorkspaceScmSummarySnapshot } from '@/sync/store/scmHooks';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { REVIEW_CREW_WORDS, type ReviewRoundCrew } from '../reviewRoundReviewers';
import { ExecutionRunProfileOptionFields, ExecutionRunProfileOptionsDisclosure } from '@/components/sessions/runs/launcher/ExecutionRunLauncherOptions';

/** A reviewer of the round being repeated, with what happens to it in the new round (from the round owner). */
export type ReviewNewRoundReviewer = Readonly<{
  id: string;
  label: string;
  mark: React.ReactNode | null;
  /** Null while the round's owner has not said yet (its preview is loading or its Machine did not answer). */
  continuity: 'continues' | 'continues_saved_work' | 'fresh' | 'asked_again' | 'unavailable' | null;
  required?: boolean;
  costConsent?: ReviewCostConsentText;
  /** Its model on a chip that picks another Agent or model for the new round; absent for a person. */
  engine?: React.ReactNode;
  profileOptions?: Omit<React.ComponentProps<typeof ExecutionRunProfileOptionFields>, 'editable'>;
}>;

export type ReviewNewRoundStart = (costConsent: boolean) => Promise<
  Readonly<{ ok: true } | { ok: false; message: string | null } | { ok: false; returnedToOffer: true }>
>;

export function projectReviewNewRoundStart(result: { ok: true } | { ok: false; errorCode: string },
  onRangeRefusal?: (refusal: ReviewNewRoundRefusalV1) => void): Awaited<ReturnType<ReviewNewRoundStart>> {
  if (result.ok) return { ok: true };
  const refusal = ReviewNewRoundRefusalV1Schema.safeParse(result.errorCode);
  if (refusal.success && onRangeRefusal) {
    onRangeRefusal(refusal.data);
    return { ok: false, returnedToOffer: true };
  }
  return { ok: false, message: resolveActionExecutionErrorMessage(result, t('common.error')) };
}
/** The pull request a round reads from its host, and the checkout it was started from: a Session's, or its folder's own. */
export type ReviewNewRoundPullRequest = Readonly<{ number: number; reviewedHead?: string; serverId: string; sessionId?: string; folder?: WorkspaceScopeBase }>;

/** Work the reviewers won't see: a pull request round reads what was pushed. The checkout is read once, on open. */
function UnpushedWorkNote(props: Readonly<{ pullRequest: ReviewNewRoundPullRequest }>) {
  const { sessionId = null, serverId, folder = null, number, reviewedHead } = props.pullRequest;
  React.useEffect(() => {
    const target = sessionId ?? folder;
    if (target) fireAndForget(scmStatusSync.invalidateFromUserAndAwait(target, serverId), { tag: 'ReviewNewRoundDialog.unpushed' });
  }, [folder, serverId, sessionId]);
  const sessionCheckout = useSessionProjectScmSummarySnapshot(sessionId, serverId);
  const folderCheckout = useWorkspaceScmSummarySnapshot(sessionId ? null : folder);
  const checkout = sessionId ? sessionCheckout : folderCheckout;
  if (!checkout) return null;
  const { branch: { ahead, headOid, upstreamOid }, totals } = checkout;
  // A Machine that can't ask the forge which pull request is open knows the pushed commit the last round read.
  const open = checkout.pullRequestStatus?.openPullRequest;
  if (open ? open.number !== number : !reviewedHead || ![headOid, upstreamOid].includes(reviewedHead)) return null;
  const unseen = [
    ...(ahead > 0 ? [t('reviewWalkthrough.detail.newRoundUnpushed', { count: ahead })] : []),
    ...(totals.includedFiles + totals.pendingFiles > 0 ? [t('reviewWalkthrough.detail.newRoundUncommitted')] : []),
  ];
  return unseen.length ? <Text variant="body" testID="review-new-round:unpushed" style={styles.unpushed}>{unseen.join(' ')}</Text> : null;
}

type ReviewNewRoundDialogProps = CustomModalInjectedProps &
  Readonly<{
    previousRound: number;
    reviewers: readonly ReviewNewRoundReviewer[];
    onStart: ReviewNewRoundStart;
    ready?: boolean;
    loading?: boolean;
    reason?: string | null;
    reasonCode?: string;
    onRetry?: () => void;
    /** The reviewers being retried (they didn't finish), by the page's names: the dialog says only they run again. */
    retrying?: readonly string[];
    /** The retry runs every reviewer of the round, so no "others" keep their results ("Retry both"). */
    retryingEveryone?: boolean;
    /** Who runs in the new round: reviewers, testers or both. */
    crew?: ReviewRoundCrew;
    pullRequest?: ReviewNewRoundPullRequest;
  }>;

function continuityLabel(reviewer: ReviewNewRoundReviewer): string | null {
  if (reviewer.continuity === null) return null;
  if (reviewer.continuity === 'unavailable') return t('common.unavailable');
  if (reviewer.continuity === 'continues')
    return t('reviewWalkthrough.detail.continuesSession');
  if (reviewer.continuity === 'continues_saved_work')
    return t('reviewWalkthrough.detail.continuesSavedWork');
  if (reviewer.continuity === 'fresh')
    return t('reviewWalkthrough.detail.startsFresh');
  return reviewer.required === false
    ? `${t('reviewWalkthrough.detail.askedAgain')} · ${t('reviewWalkthrough.detail.optional')}`
    : `${t('reviewWalkthrough.detail.askedAgain')} · ${t('reviewWalkthrough.detail.required')}`;
}

function sentenceStart(label: string | null): string | undefined {
  return label ? `${label.charAt(0).toLocaleUpperCase()}${label.slice(1)}` : undefined;
}

/**
 * New round (lab `detail-newround`): the reviewers, or another Agent or model in a reviewer's place, read the updated code inside this Review. Each
 * reviewer says in words whether it continues its session, starts fresh or is asked again; earlier verdicts
 * stay with their round, and the person decides what is fixed.
 */
export function ReviewNewRoundDialog(
  props: ReviewNewRoundDialogProps,
): React.ReactElement {
  const [acceptedCosts, setAcceptedCosts] = React.useState<ReadonlySet<string>>(() => new Set());
  const costs = props.reviewers.flatMap(reviewer => reviewer.costConsent ? [{ id: reviewer.id, engine: reviewer.label,
    ...reviewer.costConsent, accepted: acceptedCosts.has(reviewer.id), onAcceptedChange: (accepted: boolean) =>
      setAcceptedCosts(previous => { const next = new Set(previous); if (accepted) next.add(reviewer.id); else next.delete(reviewer.id); return next; }) }] : []);
  const costsAccepted = costs.every(cost => cost.accepted);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const { onStart, onClose } = props;
  const retried = props.retrying && props.retrying.length > 0 ? props.retrying : null;
  // Strings, so a caller's new array of the same names does not publish new chrome.
  const crew = props.crew ?? 'reviewers';
  const title = !retried ? t('reviewWalkthrough.detail.newRound') : retried.length === 1
    ? t('reviewWalkthrough.detail.retryReviewer', { name: retried[0]! }) : t(REVIEW_CREW_WORDS.retry[crew], { count: retried.length });
  const unavailable = Boolean(props.reason);
  const subtitle = t(!retried ? props.pullRequest && crew === 'reviewers' ? 'reviewWalkthrough.detail.newRoundPullRequestDescription' : REVIEW_CREW_WORDS.newRoundDescription[crew]
    : REVIEW_CREW_WORDS[props.retryingEveryone && retried.length > 1 ? 'retryAllDescription'
      : retried.length === 1 ? 'retryOneDescription' : 'retryManyDescription'][crew]);
  const start = React.useCallback(async () => {
    setBusy(true);
    setFailure(null);
    const result = await onStart(costs.length > 0 && costsAccepted);
    setAcceptedCosts(new Set());
    setBusy(false);
    if (result.ok || 'returnedToOffer' in result) onClose();
    else setFailure(result.message);
  }, [costs.length, costsAccepted, onClose, onStart]);
  const chrome = React.useMemo(
    (): CustomModalChromeCardConfig => ({
      kind: 'card',
      material: 'solid',
      title,
      subtitle,
      subtitleLines: 2,
      testID: 'review-new-round',
      scrollHost: 'bounded',
      // The unavailable notice is its own screen: once a retry clears it, the card fits its rows again instead of
      // keeping the taller notice height (U8 R8 R6d).
      screenKey: unavailable ? 'unavailable' : 'reviewers',
      dimensions: {
        width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide,
        maxHeightRatio: 0.86,
      },
      phonePresentation: 'sheet',
      footer: (
        <ModalCardFooterActions
          cancel={{
            onPress: onClose,
            testID: 'review-new-round:cancel',
            disabled: busy,
          }}
          note={failure}
          noteTestID="review-new-round:failure"
        >
          <RoundButton
            testID="review-new-round:start"
            title={t('reviewWalkthrough.detail.startRound')}
            loading={busy}
            disabled={busy || props.ready === false || !costsAccepted}
            onPress={() => {
              void start();
            }}
          />
        </ModalCardFooterActions>
      ),
    }),
    [busy, costsAccepted, failure, onClose, props.ready, start, subtitle, title, unavailable],
  );
  useModalCardChrome(props.setChrome, chrome);
  return (
    <View style={styles.body}>
      {/* Rows already known (a retry names its reviewers) hold their place while the preview reads; the loading panel is
          only for a dialog with nothing to show yet, so nothing collapses when the preview arrives (U8 R6). */}
      {props.loading && props.reviewers.length === 0 ? <SurfaceStateCard kind="loading" title={t('common.loading')} /> : null}
      {/* Why the round can't start yet, and its one way forward, on one line above the rows it is about. */}
      {props.reason ? <SurfaceStateCard testID="review-new-round:unavailable" kind="unavailable" size="line" title={props.reason}
        diagnosticCode={props.reasonCode}
        {...(props.onRetry ? { action: { label: t('common.retry'), testID: 'review-new-round:retry', onPress: props.onRetry } } : {})} /> : null}
      <ItemGroup header="none" testID="review-new-round:reviewers">
        {props.reviewers.map((reviewer) => {
          const id = `review-new-round:reviewer:${reviewer.id}`;
          const renderRow = (headerProps?: ExpandableItemHeaderState['headerProps']) => <Item
            {...headerProps}
            testID={headerProps ? `${id}:header` : id}
            title={reviewer.label}
            icon={reviewer.mark ?? undefined}
            // While the preview reads, the row says it is being checked where "starts fresh" lands (U8 R7 R6c).
            loading={continuityLabel(reviewer) === null && props.loading === true}
            // The chip takes the end of the row, so what happens to this reviewer reads under its name.
            subtitle={reviewer.engine ? sentenceStart(continuityLabel(reviewer)) : undefined}
            rightElement={reviewer.engine ?? (continuityLabel(reviewer) === null ? props.loading ? (
              <Text testID={`review-new-round:reviewer:${reviewer.id}:checking`} variant="meta" style={[styles.continuity, styles.checking]}>
                {t('reviewWalkthrough.detail.checkingReviewer')}
              </Text>
            ) : undefined : (
              <Text variant="meta" style={styles.continuity}>
                {continuityLabel(reviewer)}
              </Text>
            ))}
          />;
          return reviewer.profileOptions ? <ExecutionRunProfileOptionsDisclosure key={reviewer.id} testID={id}
            header={({ headerProps }) => renderRow(headerProps)}>
            <ExecutionRunProfileOptionFields {...reviewer.profileOptions} editable={!busy} />
          </ExecutionRunProfileOptionsDisclosure> : <React.Fragment key={reviewer.id}>{renderRow()}</React.Fragment>;
        })}
      </ItemGroup>
      <ReviewCostConsentRows costs={costs} disabled={busy} />
      {props.pullRequest ? <UnpushedWorkNote pullRequest={props.pullRequest} /> : null}
      <Text variant="body" style={styles.note}>
        {t('reviewWalkthrough.detail.newRoundNote', {
          round: props.previousRound,
        })}
      </Text>
    </View>
  );
}

export function showReviewNewRoundDialog(
  input: Readonly<{
    previousRound: number;
    reviewers: readonly ReviewNewRoundReviewer[];
    onStart: ReviewNewRoundStart;
    pullRequest?: ReviewNewRoundPullRequest;
  }>,
): void {
  Modal.show({ component: ReviewNewRoundDialog, props: input });
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s12, paddingBottom: theme.space.s8 },
  continuity: { color: theme.colors.text.secondary },
  // The row's pending spinner sits just before its word.
  checking: { marginLeft: theme.space.s6 },
  unpushed: { color: theme.colors.text.primary, paddingHorizontal: theme.space.s16 },
  note: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s16,
  },
}));

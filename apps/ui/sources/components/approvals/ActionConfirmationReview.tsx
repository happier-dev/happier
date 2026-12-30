import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { SharePrincipalNamesContext } from '@/components/sharing/sharePrincipalNames';
import { isDeploymentRolloutActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { ApprovalSessionTagNamesContext } from './approvalReferenceReading';
import { ApprovalReviewFacts, type ApprovalReviewFactsInput } from './ApprovalReviewFacts';
import { describeDeploymentBackupConfigureDecision, describeDeploymentReviewDecision, describePlatformDeployDecision,
  readDeploymentReviewApproval, readSoleDeploymentReviewMachineId, useDeploymentEnvironmentDecision } from './DeploymentReviewApprovalFacts';
import { readPlatformDeploySubject } from '@/components/projects/deployments/deploymentSetupDeployReview';

/** The exact review a receiving executor carried back for the person's own press (`{ review, reviewDigest }`). */
export type ActionConfirmationReviewInput = Pick<ApprovalReviewFactsInput, 'actionId' | 'actionArgs' | 'preview' | 'authoredCompose'> & Readonly<{
  principalNames?: ReadonlyMap<string, string>;
  sessionTagNames?: ReadonlyMap<string, string>;
  presetSubject?: React.ComponentProps<typeof ApprovalReviewFacts>['presetSubject'];
}>;

type TypedConfirmation = Readonly<{ text: string; placeholder?: string; instruction?: string }>;
type ReviewNotice = Readonly<{ title: string; body: string }>;
type ReviewRetryResult = Readonly<{ ok: true; preview: unknown; summary: string | null }>
  | Readonly<{ ok: false; notice: ReviewNotice }>;
type ReviewRecovery = Readonly<{ notice: ReviewNotice; retry: () => Promise<ReviewRetryResult> }>;

/**
 * The same family facts as a retained approval, without requiring an Artifact. The person confirming their own press
 * reads facts and diagnostics; the identifiers behind them stay out (owner ruling 2026-12-15).
 */
export const ActionConfirmationReviewFacts = React.memo(function ActionConfirmationReviewFacts(
  props: ActionConfirmationReviewInput & Readonly<{ serverId: string | null; testID: string; summaryPlacement?: 'body' | 'host' }>,
) {
  const principalNamesContext = React.useMemo(
    () => (props.principalNames ? { serverId: props.serverId, names: props.principalNames } : null),
    [props.principalNames, props.serverId],
  );
  const sessionTagNamesContext = React.useMemo(
    () => (props.sessionTagNames ? { serverId: props.serverId, names: props.sessionTagNames } : null),
    [props.sessionTagNames, props.serverId],
  );
  return <SharePrincipalNamesContext.Provider value={principalNamesContext}>
    <ApprovalSessionTagNamesContext.Provider value={sessionTagNamesContext}>
      <ApprovalReviewFacts {...props} technical="diagnostics" />
    </ApprovalSessionTagNamesContext.Provider>
  </SharePrincipalNamesContext.Provider>;
});

/** The caller's own part of the question. While `onHold` has a reason, the question stays open and can only be cancelled. */
type RenderConfirmationDetails = (onHold: (reason: string | null) => void) => React.ReactNode;

type ConfirmationReviewModalProps = CustomModalInjectedProps &
  ActionConfirmationReviewInput &
  Readonly<{
    serverId: string | null;
    confirmLabel: string;
    irreversible: boolean;
    /** A removal the person can recover from still confirms with a destructive verb, without the irreversible note. */
    destructive?: boolean;
    summaryPlacement?: 'body' | 'host';
    typedConfirmation?: TypedConfirmation;
    reviewRecovery?: ReviewRecovery;
    renderDetails?: RenderConfirmationDetails;
    onAnswer: (confirmed: boolean) => void;
  }>;

function ConfirmationReviewModal(props: ConfirmationReviewModalProps) {
  const { onAnswer, onClose, setChrome, irreversible, destructive, typedConfirmation, reviewRecovery, renderDetails } = props;
  // An Environment update or a preview Create says what it does once its Project and Environment are read
  // ("Turn on previews for field-guide-site Production"): the card's title and its verb, never the Action's name.
  const decision = useDeploymentEnvironmentDecision(props, props.serverId);
  const environmentDecision = decision?.title ?? null;
  const confirmLabel = decision?.approve ?? props.confirmLabel;
  const [typedValue, setTypedValue] = React.useState('');
  const [retryResult, setRetryResult] = React.useState<ReviewRetryResult | null>(null);
  const [retrying, setRetrying] = React.useState(false);
  const notice = retryResult ? (retryResult.ok ? null : retryResult.notice) : reviewRecovery?.notice;
  const retryReview = React.useCallback(async () => {
    if (!reviewRecovery || retrying) return;
    setRetrying(true);
    try {
      setRetryResult(await reviewRecovery.retry());
    } finally {
      setRetrying(false);
    }
  }, [reviewRecovery, retrying]);
  // Until the exact word stands there the question stays open: a wrong word is never taken for a Cancel.
  const awaitingWord = typedConfirmation !== undefined && typedValue !== typedConfirmation.text;
  const [hold, setHold] = React.useState<string | null>(null);
  const answer = React.useCallback(
    (confirmed: boolean) => {
      if (confirmed && (awaitingWord || hold !== null)) return;
      onAnswer(confirmed && !notice);
      onClose();
    },
    [awaitingWord, hold, notice, onAnswer, onClose],
  );
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      ...(environmentDecision ? { title: environmentDecision } : {}),
      ...(retryResult?.ok && retryResult.summary ? { subtitle: retryResult.summary } : {}),
      footer: (
        // The same footer as every other confirmation card: Cancel, then the Action's verb, trailing.
        <ModalCardFooterActions
          cancel={{ onPress: () => answer(false), testID: 'actions.confirmation-review.decision-reject' }}
          note={!notice && irreversible ? t('approvals.irreversibleNote') : null}
          noteTestID="approvals.irreversible-note"
          status={notice ? null : hold}
        >
          {notice ? <RoundButton
            testID="actions.confirmation-review.retry-review"
            size="normal"
            title={t('common.retry')}
            onPress={retryReview}
            loading={retrying}
            disabled={retrying}
          /> : <RoundButton
            testID="actions.confirmation-review.decision-approve"
            size="normal"
            display={irreversible || destructive ? 'destructive' : 'default'}
            title={confirmLabel}
            onPress={() => answer(true)}
            disabled={awaitingWord || hold !== null}
            disabledReason={hold ?? typedConfirmation?.instruction}
          />}
        </ModalCardFooterActions>
      ),
    });
  }, [answer, awaitingWord, confirmLabel, destructive, environmentDecision, hold, irreversible, notice, retryResult, retryReview, retrying, setChrome, typedConfirmation]);
  return (
    // A dialog body is a column under its card head: its sections stand at the column heading rhythm, and a review with
    // nothing to show draws nothing, so the footer follows the head (owner 2026-12-15).
    <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
      <View testID="actions.confirmation-review" style={styles.body}>
        {/* A typed challenge answers the card's lead, so it sits right under it; the request's facts and their Technical
            details close the card rather than standing between the question and its answer (R19-D6). */}
        {typedConfirmation && !notice ? <View style={styles.challenge}>
          {typedConfirmation.instruction ? <Text variant="body" style={styles.ink}>{typedConfirmation.instruction}</Text> : null}
          <FieldTextInput testID="actions.confirmation-review.typed-confirmation"
            accessibilityLabel={typedConfirmation.text} value={typedValue} onChangeText={setTypedValue}
            placeholder={typedConfirmation.placeholder ?? typedConfirmation.text} autoCapitalize="none"
            onSubmitEditing={() => answer(true)} returnKeyType="done" />
        </View> : null}
        {notice ? null : renderDetails?.(setHold)}
        {notice ? <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.challenge}>
          <Text variant="body" emphasis="semiBold" style={styles.ink}>{notice.title}</Text>
          <Text variant="body" style={styles.secondaryInk}>{notice.body}</Text>
        </View> : <ActionConfirmationReviewFacts
          actionId={props.actionId}
          actionArgs={props.actionArgs}
          preview={retryResult?.ok ? retryResult.preview : props.preview}
          principalNames={props.principalNames}
          sessionTagNames={props.sessionTagNames}
          presetSubject={props.presetSubject}
          serverId={props.serverId}
          testID="actions.confirmation-review"
          summaryPlacement={props.summaryPlacement}
        />}
      </View>
    </ListPresentationProvider>
  );
}

/**
 * The person's native confirmation of a receiving executor's carried review: the Action's question and consequence
 * lead, the reviewed facts fill the body, and the decision stays in the card's footer (a bottom sheet on a phone).
 * Closing it is a cancel.
 */
export function confirmActionReview(
  input: ActionConfirmationReviewInput &
    Readonly<{
      title: string;
      summary: string | null;
      /** Custom hosts keep local annotations in chrome; the default presenter already places the review sentence there. */
      summaryPlacement?: 'body' | 'host';
      typedConfirmation?: TypedConfirmation;
      reviewRecovery?: ReviewRecovery;
      renderDetails?: RenderConfirmationDetails;
      confirmLabel: string;
      irreversible: boolean;
      destructive?: boolean;
      serverId: string | null;
      signal?: AbortSignal;
    }>,
): Promise<boolean> {
  const deployment = isDeploymentRolloutActionIdV1(input.actionId) ? readDeploymentReviewApproval(input) : null;
  const machineId = readSoleDeploymentReviewMachineId(deployment);
  const machine = machineId ? resolveServerScopedMachine(storage.getState(), input.serverId, machineId) : null;
  const decision = describeDeploymentReviewDecision(deployment, input.actionId, machine ? getMachineSentenceName(machine) : null,
    null, input.actionArgs)
    ?? describePlatformDeployDecision(readPlatformDeploySubject(input))
    ?? describeDeploymentBackupConfigureDecision(input.actionId, input.actionArgs);
  const summary = (decision && 'description' in decision ? decision.description : null) ?? input.summary;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener('abort', onAbort);
      resolve(confirmed);
    };
    const onAbort = () => {
      Modal.hide(id);
      settle(false);
    };
    const id = Modal.show({
      component: ConfirmationReviewModal,
      props: {
        actionId: input.actionId,
        actionArgs: input.actionArgs,
        preview: input.preview,
        principalNames: input.principalNames,
        sessionTagNames: input.sessionTagNames,
        presetSubject: input.presetSubject,
        serverId: input.serverId,
        confirmLabel: decision?.approve ?? input.confirmLabel,
        irreversible: input.irreversible,
        destructive: input.destructive === true,
        summaryPlacement: input.summaryPlacement,
        typedConfirmation: input.typedConfirmation,
        reviewRecovery: input.reviewRecovery,
        renderDetails: input.renderDetails,
        onAnswer: settle,
      },
      onRequestClose: () => settle(false),
      onHostUnmount: () => settle(false),
      // A stray click outside never answers a consent; Close, Escape and the decisions do.
      closeOnBackdrop: false,
      chrome: {
        kind: 'card',
        title: decision?.title ?? input.title,
        ...(summary ? { subtitle: summary } : {}),
        testID: 'actions.confirmation-review.modal',
        phonePresentation: 'sheet',
        scrollHost: 'bounded',
        bodyScroll: 'auto',
        dimensions: {
          width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide,
          maxHeightRatio: 0.9,
          size: 'md',
        },
      },
    });
    if (input.signal?.aborted) onAbort();
    else input.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const styles = StyleSheet.create((theme) => ({
  // Card chrome pads only its header and footer; the body aligns with the title's edge, and each section carries
  // its own lead, so the body adds no gap or trailing room of its own.
  body: { paddingHorizontal: theme.space.s16 },
  challenge: { gap: theme.space.s8 },
  ink: { color: theme.colors.text.primary },
  secondaryInk: { color: theme.colors.text.secondary },
}));

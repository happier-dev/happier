import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  HappierDecisionBar,
  type HappierDecisionAction,
  type HappierDecisionBarProps,
  type HappierDecisionButtonProps,
} from '@happier-dev/plugin-ui/presentation';

import type { HappierHitReach } from '@happier-dev/plugin-ui/environment';

import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';

type ApprovalDecisionAction = Omit<HappierDecisionAction, 'label'> & Readonly<{ label?: string }>;

export type ApprovalDecisionBarProps = Omit<HappierDecisionBarProps, 'Button' | 'approve' | 'reject' | 'dismiss' | 'compact'> & Readonly<{
  /** The approved Action declares it cannot be undone: the approval reads as destructive and says so once. */
  irreversible?: boolean;
  /** Apply the destructive button tone independently of the consequence note. */
  destructive?: boolean;
  /** Optional note rendered in the existing slot above the decision buttons (e.g. why Approve is disabled). */
  note?: string | null;
  noteTestID?: string;
  /** Where the surface has no room under the buttons (an Inbox row), it carries the sentence itself. */
  hideIrreversibleNote?: boolean;
  /** A bar inside a pressable row keeps its buttons' hit areas to the row's gaps; the row owns the rest. */
  hitReach?: HappierHitReach;
  /**
   * A row in a long list of requests (the Inbox): the one-shot answer is a bordered button and Deny is plain text, so a
   * page of requests doesn't shout with a filled button on every row (lab P4). A single request keeps the filled primary.
   * `reject`: only the refusal is plain text, as beside a permission's filled answer in the composer.
   * `rejectSecondary`: that plain refusal in the secondary ink, as beside a private draft's "Post" (lab 11-5).
   */
  quiet?: boolean | 'reject' | 'rejectSecondary';
  /** On a phone the plain refusal keeps its word's width and the answer takes the rest of the line. */
  primaryFills?: boolean;
  approve?: ApprovalDecisionAction;
  reject?: ApprovalDecisionAction;
  dismiss?: ApprovalDecisionAction;
}>;

/** Host button/font/focus boundary only; the shared bar owns all decision presentation. */
function ApprovalDecisionButton(props: Omit<HappierDecisionButtonProps, 'emphasis'> & Readonly<{ emphasis: HappierDecisionButtonProps['emphasis'] | 'destructive' | 'quietDestructive' | 'ghost' }>) {
  return <RoundButtonSizeScope size={props.size} presentation="uniform">
    <RoundButton size={props.size} title={props.label} accessibilityLabel={props.label}
      accessibilityHint={props.accessibilityHint} titleNumberOfLines="complete"
      display={props.emphasis === 'destructive' || props.emphasis === 'quietDestructive' || props.emphasis === 'ghost' ? props.emphasis : props.emphasis === 'primary' ? 'default' : props.emphasis === 'plain' ? 'inverted' : 'secondary'}
      disabled={props.disabled} loading={props.busy} testID={props.testID} controlRef={props.controlRef}
      onPress={props.onPress} />
  </RoundButtonSizeScope>;
}

/** The same host button with the destructive treatment, for an approval the Action declares irreversible. */
function IrreversibleApprovalDecisionButton(props: HappierDecisionButtonProps) {
  return <ApprovalDecisionButton {...props} emphasis={props.emphasis === 'primary' ? 'destructive' : props.emphasis} />;
}

/** A row's answer: the same host button, one step quieter (bordered Allow, plain Deny). */
function QuietApprovalDecisionButton(props: HappierDecisionButtonProps) {
  return <ApprovalDecisionButton {...props} emphasis={props.emphasis === 'primary' ? 'secondary' : props.emphasis === 'secondary' ? 'plain' : props.emphasis} />;
}

/** One request in the composer: the answer keeps its filled button, the refusal is plain text. */
function QuietRejectApprovalDecisionButton(props: HappierDecisionButtonProps) {
  return <ApprovalDecisionButton {...props} emphasis={props.emphasis === 'secondary' ? 'plain' : props.emphasis} />;
}

/** A private draft: declining it is the quiet way out, in the secondary ink. */
function SecondaryRejectApprovalDecisionButton(props: HappierDecisionButtonProps) {
  return <ApprovalDecisionButton {...props} emphasis={props.emphasis === 'secondary' ? 'ghost' : props.emphasis} />;
}

/**
 * A row's answer to an irreversible request: the approval keeps its danger ink without an outline, so a
 * list of such requests doesn't read as a column of alarms and nothing on the row invites the press.
 * Its line says what the verb means; the request's own page keeps the full destructive button.
 */
function QuietIrreversibleApprovalDecisionButton(props: HappierDecisionButtonProps) {
  return <ApprovalDecisionButton {...props} emphasis={props.emphasis === 'primary' ? 'quietDestructive' : props.emphasis === 'secondary' ? 'plain' : props.emphasis} />;
}

/** Localized host defaults; request-specific consequence labels remain with their existing owners. */
export function ApprovalDecisionBar({ approve, reject, dismiss, irreversible, destructive, note, noteTestID, hideIrreversibleNote, hitReach, quiet, layout, ...props }: ApprovalDecisionBarProps) {
  const inSheet = useIsBottomSheet();
  // A `row` of short answers stays one line, in a sheet too.
  const stacked = layout !== 'row' && (inSheet || layout === 'stacked');
  const compact = useDeviceType(!stacked) === 'phone';
  const decisionBar = <HappierDecisionBar {...props} layout={stacked ? 'stacked' : layout === 'row' ? 'row' : 'inline'} compact={compact} Button={quiet === 'reject' ? QuietRejectApprovalDecisionButton : quiet === 'rejectSecondary' ? SecondaryRejectApprovalDecisionButton : quiet
      ? (destructive || irreversible ? QuietIrreversibleApprovalDecisionButton : QuietApprovalDecisionButton)
      : (destructive || irreversible ? IrreversibleApprovalDecisionButton : ApprovalDecisionButton)}
    approve={approve ? { ...approve, label: approve.label ?? t('approvals.approve') } : undefined}
    reject={reject ? { ...reject, label: reject.label ?? t('common.decline') } : undefined}
    dismiss={dismiss ? { ...dismiss, label: dismiss.label ?? t('approvals.dismiss') } : undefined} />;
  // On a phone's own line the pair stands at the touch height, as in a phone's footer.
  const bar = compact && props.primaryFills ? <RoundButtonSizeScope size="sheet">{decisionBar}</RoundButtonSizeScope>
    : hitReach === undefined ? decisionBar : <RoundButtonSizeScope size={props.size ?? 'normal'} hitReach={hitReach}>{decisionBar}</RoundButtonSizeScope>;
  const resolvedNote = note ?? (irreversible && approve && !hideIrreversibleNote ? t('approvals.irreversibleNote') : null);
  const resolvedNoteTestID = note ? (noteTestID ?? 'approvals.decision-note') : 'approvals.irreversible-note';
  if (!resolvedNote) return bar;
  return <View style={styles.withNote}>
    <Text variant="meta" style={styles.note} testID={resolvedNoteTestID}>{resolvedNote}</Text>
    {bar}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  withNote: { gap: theme.space.s8 },
  note: { color: theme.colors.text.secondary },
}));

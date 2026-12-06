import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierMetadata,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HomeBillingPersonGetResultV1 } from '@happier-dev/protocol/home/governance';

import { PLAN_FACT_GLYPHS } from '@/components/plans/offer/PlanUpgradeSheet';
import {
  planCompareRows,
  planShortName,
  type PlanLadderColumn,
} from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { HomeGovernanceValueMutationOutcome } from '@/sync/ops/home/homeGovernanceOperations';
import { t } from '@/text';

import { homeGovernanceFailureNotice } from '../homeGovernanceLabels';
import {
  homeBillingPlanName,
} from '../../billing/homeBillingPresentation';
import {
  homeBillingFacts,
  type HomeBillingPlanChoice,
} from './homeBillingPresentation';

/** Who an owner's billing sheet acts on, and what the page re-reads once it has. */
export type HomeBillingSheetSubject = Readonly<{
  scope: ServerAccountScope;
  accountId: string;
  name: string;
  avatarUrl: string | null;
  /** Their billing as the page last read it. */
  person: HomeBillingPersonGetResultV1;
  /** The plans this Home sells, as the page last read them; null until it has (Set plan and Cancel wait for them). */
  plans: HomePlans | null;
  /** Re-reads the person after a change landed. */
  onChanged: () => void;
  /** Hands an approval the Home asked for to the console's approval flow. */
  requestApproval?: (artifactId: string) => void;
}>;

export type HomeBillingSheetProps = Readonly<{
  subject: HomeBillingSheetSubject;
}>;

/**
 * One write from a billing sheet: the Home's answer stays in the sheet. A typed refusal reads as the Home put it
 * (through the one failure presenter); a change the Home sends for approval closes the sheet into the console's
 * approval flow; a success re-reads the person.
 */
export function useHomeBillingWrite(
  subject: HomeBillingSheetSubject,
  onClose: () => void,
) {
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);
  const run = React.useCallback(
    async <T,>(
      operation: () => Promise<HomeGovernanceValueMutationOutcome<T>>,
    ): Promise<T | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(true);
      setMessage(null);
      try {
        const outcome = await operation();
        if (outcome.kind === 'succeeded') {
          subject.onChanged();
          return outcome.value;
        }
        if (outcome.kind === 'approval_pending') {
          subject.requestApproval?.(outcome.artifactId);
          onClose();
          return null;
        }
        if (!isActionApprovalDeclinedErrorCode(outcome.failure.code)) {
          setMessage(
            homeGovernanceFailureNotice(outcome.failure, { effect: 'write' })
              .body,
          );
        }
        return null;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [onClose, subject],
  );
  return { busy, message, setMessage, run };
}

/** The person the sheet is about: their mark and name over their plan and who bills it. */
export function HomeBillingSheetWho(
  props: Readonly<{ subject: HomeBillingSheetSubject; line?: string }>,
) {
  const { subject } = props;
  const line =
    props.line ??
    [
      homeBillingPlanName(subject.person.effective.planId, subject.plans),
      ...homeBillingFacts(subject.person, subject.plans, { namePayer: true }),
    ].join(' · ');
  return (
    <View style={styles.who} testID="home-billing-sheet-who">
      <Avatar
        id={subject.accountId}
        size={28}
        imageUrl={subject.avatarUrl}
        monogram={subject.name}
      />
      <View style={styles.whoText}>
        <Text variant="label" emphasis="medium" style={styles.primary}>
          {subject.name}
        </Text>
        <Text variant="meta" style={styles.secondary}>
          {line}
        </Text>
      </View>
    </View>
  );
}

function compareColumn(
  plan: HomeBillingPlanChoice,
  current: boolean,
): PlanLadderColumn {
  return {
    id: plan.id ?? 'free',
    name: plan.name,
    // The compare reads limits only.
    price: null,
    limits: plan.limits,
    current,
  };
}

/**
 * "What changes": this Home's limits for the plan they're on beside the plan they'd have, through the one compare
 * the user's own upgrade sheet uses. Set plan names the new plan's column; Cancel names when Cloud Free starts.
 */
export function HomeBillingPlanChanges(
  props: Readonly<{
    from: HomeBillingPlanChoice;
    to: HomeBillingPlanChoice;
    /** The second column's head: "With Plus", "From today". */
    toColumn: string;
    testID: string;
  }>,
) {
  const { from, to } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const rows = planCompareRows([compareColumn(from, true), compareColumn(to, false)]);
  return (
    <View style={styles.block} testID={props.testID}>
      <Text style={styles.blockTitle}>{t('planSurface.whatChanges')}</Text>
      <HappierMetadata
        presentation="compare"
        theme={pluginTheme}
        title={t('planSurface.whatChanges')}
        columns={[
          t('planSurface.nowColumn', { plan: planShortName(from.name) }),
          props.toColumn,
        ]}
        entries={rows.map((row) => ({
          label: row.key,
          value: row.value(from.limits),
          nextValue: row.value(to.limits),
          glyph: (
            <Icon
              name={PLAN_FACT_GLYPHS[row.id]}
              size={13}
              color={theme.colors.text.secondary}
            />
          ),
          testID: `${props.testID}-fact-${row.id}`,
        }))}
      />
    </View>
  );
}

/** "Note · optional": why, for the record. It goes with the change into Activity. */
export function HomeBillingNoteField(
  props: Readonly<{
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <HappierField
      label={t('homeGovernance.billing.sheets.note')}
      aside={t('homeGovernance.billing.sheets.noteOptional')}
      theme={pluginTheme}
    >
      <HappierTextField
        label={t('homeGovernance.billing.sheets.note')}
        value={props.value}
        placeholder={t('homeGovernance.billing.sheets.notePlaceholder')}
        disabled={props.disabled}
        onChangeText={props.onChange}
        theme={pluginTheme}
        testID="home-billing-sheet-note"
      />
    </HappierField>
  );
}

/** The trimmed note, or nothing: the Home records only a real reason. */
export function homeBillingReason(note: string): Readonly<{ reason?: string }> {
  const reason = note.trim();
  return reason ? { reason } : {};
}

/** The Home's refusal, in the sheet beside the choice it refused. */
export function HomeBillingSheetMessage(
  props: Readonly<{ message: string | null }>,
) {
  return props.message ? (
    <SurfaceStateCard
      kind="error"
      size="line"
      testID="home-billing-sheet-refusal"
      title={props.message}
    />
  ) : null;
}

/**
 * The sheet's footer: "Recorded in Activity", Cancel, and the one primary that names the effect; `status` says why the
 * primary can't be pressed yet. Once the change landed, a single Done.
 */
export function HomeBillingSheetFooter(props: Readonly<{
  done: boolean;
  busy: boolean;
  primary: string;
  primaryDisplay?: 'default' | 'destructive';
  /** Why the primary can't be pressed yet; it disables it. */
  status?: string | null;
  cancelLabel?: string;
  onPrimary: () => void;
  onClose: () => void;
}>) {
  if (props.done) {
    return (
      <ModalCardFooterActions>
        <RoundButton
          size="small"
          title={t('homeGovernance.billing.sheets.done')}
          onPress={props.onClose}
          testID="home-billing-sheet-done"
        />
      </ModalCardFooterActions>
    );
  }
  return (
    <ModalCardFooterActions
      cancel={{
        onPress: props.onClose,
        testID: 'home-billing-sheet-cancel',
        ...(props.cancelLabel ? { title: props.cancelLabel } : {}),
      }}
      note={t('homeGovernance.billing.sheets.recorded')}
      noteTestID="home-billing-sheet-recorded"
      status={props.status ?? null}
      statusTestID="home-billing-sheet-status"
    >
      <RoundButton
        size="small"
        display={props.primaryDisplay ?? 'default'}
        title={props.primary}
        titleNumberOfLines="complete"
        disabled={Boolean(props.status) || props.busy}
        loading={props.busy}
        onPress={props.onPrimary}
        testID="home-billing-sheet-primary"
      />
    </ModalCardFooterActions>
  );
}

/** The sheet body's frame: the flow gutter, one gap between its parts. */
export function HomeBillingSheetBody(
  props: Readonly<{ gutter: number; testID: string; children: React.ReactNode }>,
) {
  return (
    <View
      style={[styles.body, { paddingHorizontal: props.gutter }]}
      testID={props.testID}
    >
      {props.children}
    </View>
  );
}

/** Opens an owner's billing sheet as a flow sheet (`md`, a bottom sheet on phones). */
export function showHomeBillingSheet(
  component: (
    props: HomeBillingSheetProps & CustomModalInjectedProps,
  ) => React.ReactElement,
  props: HomeBillingSheetProps,
): void {
  Modal.show({
    component,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      dimensions: { size: 'md' },
    },
    props,
  });
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.space.s20,
    paddingBottom: theme.space.s16,
  },
  who: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
  },
  whoText: {
    flex: 1,
    gap: theme.space.s2,
  },
  primary: {
    color: theme.colors.text.primary,
  },
  secondary: {
    color: theme.colors.text.secondary,
  },
  block: {
    gap: theme.space.s6,
  },
  blockTitle: {
    ...Typography.variant('label'),
    color: theme.colors.text.primary,
  },
}));

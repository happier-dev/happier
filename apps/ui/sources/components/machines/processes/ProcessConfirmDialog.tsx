import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

export type ProcessConfirmFact = Readonly<{
  label: string;
  value: string;
  mono?: boolean;
}>;

/** What a fresh identity check found (`machines.processes.check`): it decides whether the kill may go ahead. */
export type ProcessRecheck = Readonly<
  ({ kind: 'same'; line: string } | { kind: 'blocked'; line: string }) & {
    /** The evidence the fresh read carries, when the dialog opened without it. */
    evidence?: Readonly<{ title: string; detail: string }> | null;
  }
>;

export type ProcessConfirmContent = Readonly<{
  /** The question, naming the thing ("Kill the type checker?"). */
  title: string;
  /** The consequence in words, one paragraph each. */
  paragraphs: readonly string[];
  facts: readonly ProcessConfirmFact[];
  /** The one piece of evidence the decision rests on (Ask first · likely). */
  evidence?: Readonly<{ title: string; detail: string }> | null;
  /** A fresh pid + start check, run while the dialog is open; the destructive button waits for it unless `proven`. */
  recheck?: () => Promise<ProcessRecheck>;
  /** Already known to be Happier's: the check only informs until it finds the process gone or changed. */
  proven?: boolean;
  /** A quiet line beside the buttons when there is no re-check ("Happier never does this on its own."). */
  note?: string;
  /** The gentler way ("Stop session instead"). */
  alternative?: string;
  confirmLabel: string;
  testID: string;
}>;

export type ProcessConfirmDecision = 'confirm' | 'alternative' | null;

type DialogProps = CustomModalInjectedProps &
  Readonly<{
    content: ProcessConfirmContent;
    onResolve: (decision: ProcessConfirmDecision) => void;
  }>;

/**
 * The destructive pattern (lab `rp` KF): a question that names the thing, the consequence in words, the facts
 * it rests on, Cancel, then one destructive button. One process is checked again while the dialog is open, and
 * the line says what that check found; a changed or vanished process cannot be killed.
 */
function ProcessConfirmDialog(props: DialogProps) {
  const { theme } = useUnistyles();
  const { content, onResolve, onClose } = props;
  const phoneSheet = useIsBottomSheet();
  const [recheck, setRecheck] = React.useState<
    ProcessRecheck | 'checking' | null
  >(content.recheck ? 'checking' : null);
  React.useEffect(() => {
    if (!content.recheck) return;
    let live = true;
    content.recheck().then(
      (result) => {
        if (live) setRecheck(result);
      },
      () => {
        if (live)
          setRecheck({
            kind: 'blocked',
            line: t('common.requestFailed'),
          });
      },
    );
    return () => {
      live = false;
    };
  }, [content]);
  const resolve = React.useCallback(
    (decision: ProcessConfirmDecision) => {
      onResolve(decision);
      onClose();
    },
    [onClose, onResolve],
  );
  const blocked =
    recheck === 'checking' ? !content.proven : recheck?.kind === 'blocked';
  const evidence = content.evidence ?? (recheck !== null && recheck !== 'checking' ? recheck.evidence ?? null : null);
  const note =
    recheck === 'checking'
      ? t('machineProcesses.kill.checking')
      : (recheck?.line ?? content.note ?? null);
  return (
    <View testID={content.testID} style={styles.body}>
      {content.paragraphs.map((paragraph) => (
        <Text key={paragraph} style={styles.paragraph}>
          {paragraph}
        </Text>
      ))}
      {content.facts.length > 0 ? (
        // Facts about the one thing being killed (lab r3 `tab-killtree`): label and value parted by hairlines. The
        // body owns its inset, so the rows stand on the paragraphs' edge and end on the buttons'.
        <View style={styles.facts}>
        <ListPresentationProvider value="page" pageInsets="contained">
        <ItemGroupDefaultSurfaceProvider value="flat">
        <ItemGroup header="none" rows="facts">
          {content.facts.map((fact) => (
            <Item
              key={fact.label}
              title={fact.label}
              detail={fact.value}
              mode="info"
              showChevron={false}
              density="compact"
              titleStyle={styles.factLabel}
              detailStyle={[styles.factValue, fact.mono ? styles.mono : null]}
            />
          ))}
        </ItemGroup>
        </ItemGroupDefaultSurfaceProvider>
        </ListPresentationProvider>
        </View>
      ) : null}
      {evidence ? (
        <View style={styles.evidence}>
          <View style={styles.evidenceMark}><Icon name="check" size={14} color={theme.colors.text.primary} /></View>
          <View style={styles.evidenceText}>
            <Text style={styles.evidenceTitle}>{evidence.title}</Text>
            <Text style={styles.paragraph}>{evidence.detail}</Text>
          </View>
        </View>
      ) : null}
      <View style={styles.footer}>
        <View style={styles.footerLead}>
          {content.alternative ? (
            <TextLinkButton
              testID={`${content.testID}-alternative`}
              label={content.alternative}
              tone="strong"
              onPress={() => resolve('alternative')}
            />
          ) : note ? (
            <Text
              testID={`${content.testID}-note`}
              accessibilityLiveRegion="polite"
              style={styles.note}
            >
              {note}
            </Text>
          ) : null}
        </View>
        {/* A phone sheet's actions stand at the touch height, as in every sheet's footer. */}
        <RoundButtonSizeScope size={phoneSheet ? 'sheet' : 'normal'} presentation="uniform">
        <RoundButton
          testID={`${content.testID}-cancel`}
          size="normal"
          display="secondary"
          title={t('common.cancel')}
          style={styles.footerButton}
          onPress={() => resolve(null)}
        />
        <RoundButton
          testID={`${content.testID}-confirm`}
          size="normal"
          display="destructive"
          title={content.confirmLabel}
          style={styles.footerButton}
          disabled={blocked}
          onPress={() => resolve('confirm')}
        />
        </RoundButtonSizeScope>
      </View>
      {content.alternative && note ? (
        <Text
          testID={`${content.testID}-note`}
          accessibilityLiveRegion="polite"
          style={styles.note}
        >
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** Open the confirmation; resolves to the person's decision, `null` for every way of backing out. */
export function showProcessConfirmDialog(
  content: ProcessConfirmContent,
): Promise<ProcessConfirmDecision> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (decision: ProcessConfirmDecision) => {
      if (!settled) {
        settled = true;
        resolve(decision);
      }
    };
    Modal.show({
      component: ProcessConfirmDialog,
      props: { content, onResolve: settle },
      onRequestClose: () => settle(null),
      chrome: {
        kind: 'card',
        title: content.title,
        testID: `${content.testID}-modal`,
        phonePresentation: 'sheet',
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.86, size: 'md' },
      },
      closeOnBackdrop: true,
    });
  });
}

const styles = StyleSheet.create((theme) => ({
  // The card draws no body inset: the content stands on the header's text edge and its buttons keep the card footer's
  // room below them.
  body: {
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    paddingBottom: theme.space.s12,
  },
  paragraph: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  // Ruled above the first fact and under the last (lab r3 `tab-kill`).
  facts: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.subtle,
  },
  factLabel: {
    ...Typography.variant('body'),
  },
  // Values end on the buttons' edge (lab r3b `tab-kill`).
  factValue: {
    ...Typography.variant('body'),
    textAlign: 'right',
  },
  mono: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
  },
  evidence: {
    flexDirection: 'row',
    gap: theme.space.s8,
    alignItems: 'flex-start',
  },
  // The mark stands on the first line's middle.
  evidenceMark: {
    marginTop: theme.space.s2,
  },
  evidenceText: {
    flex: 1,
  },
  evidenceTitle: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.primary,
  },
  // On a phone the note or gentler way stands above two buttons that share the width (lab r3b `tab-kill`, 390).
  footer: {
    flexDirection: 'row',
    flexWrap: { xs: 'wrap', md: 'nowrap' },
    alignItems: 'center',
    gap: theme.space.s8,
    marginTop: theme.space.s4,
  },
  footerLead: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: { xs: '100%', md: 0 },
    minWidth: 0,
  },
  footerButton: {
    flexGrow: { xs: 1, md: 0 },
    flexBasis: { xs: 0, md: 'auto' },
  },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));

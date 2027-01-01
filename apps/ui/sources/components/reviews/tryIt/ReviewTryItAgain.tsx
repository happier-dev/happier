import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItRoundScopeV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatCodeCommitShortOid } from '@/components/projects/files/code/codeEntryHistoryPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { useReviewNextCommit, type ReviewNextCode } from '../detail/useReviewCheckout';
import { projectTryItAgain, type TryItExpectation, type TryItTester } from './tryItReport';
import { tryItExpectationTitle } from './ReviewTryItOutline';

/** Lab `report/retry`. */
const PANEL_WIDTH = 380;
const EDGE = 8;

/** Another round of the same testers, for whoever may start one. */
export type TryItAgain = Readonly<{
  /** The round it becomes. */
  round: number;
  code: ReviewNextCode | null;
  /** One is on its way already. */
  starting: boolean;
  start: (scope: ReviewTryItRoundScopeV1) => Promise<Readonly<{ ok: true } | { ok: false; message: string }>>;
}>;

export function useReviewTryItAgain(again: TryItAgain | null, testers: readonly TryItTester[], expectations: readonly TryItExpectation[]) {
  const anchor = React.useRef<View>(null);
  const [open, setOpen] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  const show = React.useCallback(() => setOpen(true), []);
  const enabled = again !== null;
  const choices = React.useMemo(() => enabled ? projectTryItAgain(testers, expectations) : null, [enabled, expectations, testers]);
  return {
    anchor,
    button: again ? <RoundButton size="small" display="ghost" testID="review-try-it:again"
      title={t('reviewWalkthrough.detail.tryIt.tryAgain')} leading={<Icon name="arrow-clockwise" size={14} />}
      loading={again.starting} disabled={again.starting} style={open ? styles.open : undefined}
      expanded={open} onPress={() => setOpen(value => !value)} /> : null,
    openFailed: again && !again.starting && choices?.failedCount ? show : undefined,
    panel: open && again && !again.starting && choices ? <ReviewTryItAgainPanel again={again} choices={choices} anchor={anchor} onClose={close} /> : null,
  };
}

/** What is tried again (lab `report/retry`): beside its button, on a phone the sheet. */
function ReviewTryItAgainPanel(props: Readonly<{
  again: TryItAgain; choices: ReturnType<typeof projectTryItAgain>; anchor: React.RefObject<View | null>; onClose: () => void;
}>) {
  return <Popover open autoFocusOnOpen anchorRef={props.anchor} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet" accessibilityLabel={t('reviewWalkthrough.detail.tryIt.tryAgain')}
    gap={10} edgePadding={{ horizontal: EDGE, vertical: EDGE }} portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }} maxWidthCap={PANEL_WIDTH + 2 * EDGE}
    onRequestClose={props.onClose}>
    {({ maxHeight, maxWidth, presentation }) => <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme"
      containerStyle={presentation === 'sheet' ? undefined : { width: Math.min(maxWidth, PANEL_WIDTH) }}>
      <TryAgainChoices {...props} sheet={presentation === 'sheet'} />
    </FloatingOverlay>}
  </Popover>;
}

function TryAgainChoices(props: Omit<React.ComponentProps<typeof ReviewTryItAgainPanel>, 'anchor'> & Readonly<{ sheet: boolean }>) {
  const { again, choices: { failed, failedCount, everythingCount }, onClose, sheet } = props;
  const { theme } = useUnistyles();
  const listTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const counts = { failed_only: failedCount, everything: everythingCount };
  const [chosen, setChosen] = React.useState<ReviewTryItRoundScopeV1>(failed.length > 0 ? 'failed_only' : 'everything');
  const scope = failed.length > 0 ? chosen : 'everything';
  const [state, setState] = React.useState<Readonly<{ busy: boolean; failure: string | null }>>({ busy: false, failure: null });
  const pending = React.useRef(false);
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const commit = useReviewNextCommit(again.code);
  const start = async () => {
    if (pending.current) return;
    pending.current = true;
    setState({ busy: true, failure: null });
    const result = await again.start(scope);
    pending.current = false;
    if (!mounted.current) return;
    if (result.ok) { onClose(); return; }
    setState({ busy: false, failure: result.message });
  };
  const runs = commit ? t('reviewWalkthrough.detail.tryIt.runsAsOn', { round: again.round, sha: formatCodeCommitShortOid(commit) })
    : t('reviewWalkthrough.detail.tryIt.runsAs', { round: again.round });
  const size = sheet ? 'normal' : 'small';
  return <View testID="review-try-it:again-panel" style={sheet ? null : styles.panel}>
    <HappierRadioChoiceList<ReviewTryItRoundScopeV1> presentation="menu" theme={listTheme} testIDPrefix="review-try-it:again" accessibilityLabel={t('reviewWalkthrough.detail.tryIt.tryAgain')}
      value={scope} disabled={state.busy} onChange={next => { setChosen(next); setState({ busy: false, failure: null }); }} options={[
        ...(failed.length > 0 ? [{ id: 'failed_only' as const, title: t('reviewWalkthrough.detail.tryIt.failedOnly'), tag: String(counts.failed_only),
          description: joinList([...new Set(failed.map(({ title, row }) => tryItExpectationTitle({ title, row })))]) }] : []),
        { id: 'everything' as const, title: t('reviewWalkthrough.detail.tryIt.everything'), tag: String(counts.everything),
          description: t('reviewWalkthrough.detail.tryIt.everythingLine', { count: counts.everything }) },
      ]} />
    <View style={[styles.foot, sheet ? styles.footSheet : null]}>
      <Text variant="meta" testID="review-try-it:again-runs" style={styles.runs}>{runs}</Text>
      {state.failure === null ? null : <FieldErrorText testID="review-try-it:again-failure">{state.failure}</FieldErrorText>}
      <View style={styles.actions}>
        {sheet ? <View style={styles.third} /> : null}
        <RoundButton size={size} display="ghost" title={t('common.cancel')} testID="review-try-it:again-cancel" onPress={onClose} style={sheet ? styles.third : undefined} />
        <RoundButton size={size} title={t('reviewWalkthrough.detail.tryIt.tryCountAgain', { count: counts[scope] })} testID="review-try-it:again-start"
          loading={state.busy} disabled={state.busy} onPress={() => { void start(); }} style={sheet ? styles.third : undefined} />
      </View>
    </View>
  </View>;
}

const styles = StyleSheet.create(theme => ({
  open: { backgroundColor: theme.colors.surface.selected },
  panel: { paddingVertical: theme.space.s4 },
  foot: { gap: theme.space.s8, marginTop: theme.space.s6, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s8, paddingBottom: theme.space.s6,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  footSheet: { gap: theme.space.s12, paddingTop: theme.space.s12 },
  runs: { color: theme.colors.text.tertiary },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s6 },
  // A phone parts the row in three: nothing, Cancel, and what starts.
  third: { flex: 1 },
}));

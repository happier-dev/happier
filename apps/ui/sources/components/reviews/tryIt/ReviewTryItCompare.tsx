import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ReviewTryItStepResultV1, ReviewTryItTargetV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { DefaultBackButton } from '@/components/navigation/Header';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { formatCodeCommitShortOid } from '@/components/projects/files/code/codeEntryHistoryPresentation';
import { FieldErrorText, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { ImageCompare, type ImageCompareContent } from '@/components/workspaces/scm/review/imageCompare/ImageCompare';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { readAppAddress } from '../start/ReviewTryItApp';
import { TryItWindow } from './ReviewTryItPlayer';
import { TryItVerdictGlyph, tryItVerdictInk } from './tryItVerdict';
import type { TryItComparison, useTryItBeforeAfter } from './useReviewTryItComparison';

/** Lab `player/cmpbase`. */
const OUTLINE_WIDTH = 340;
const CARD_MIN_HEIGHT = 500;
/** Lab `player/cmpmenu`, wide enough for an address. */
const PANEL_WIDTH = 380;
const EDGE = 8;

/** Lab `q-xbar`: opens the comparison, or says what the report is compared with and closes it. */
export function TryItCompareButton(props: Readonly<{ comparison: TryItComparison; comparing: boolean; onOpen: () => void; onClose: () => void; testID: string }>) {
  const { comparison, comparing, onClose, onOpen } = props;
  const { theme } = useUnistyles();
  const anchor = React.useRef<View>(null);
  const [asking, setAsking] = React.useState(false);
  if (!comparison.link && !comparison.start) return null;
  // With nothing to look at yet, the button leads to the question first.
  const asks = !comparing && !comparison.link;
  return <View ref={anchor} collapsable={false}>
    <RoundButton size="small" display="secondary" testID={props.testID} title={t(comparing ? 'reviewWalkthrough.detail.tryIt.compare.comparedWith' : 'reviewWalkthrough.detail.tryIt.compare.open')}
      leading={<Icon name="square-split-horizontal" size={14} />} {...(comparing ? { trailing: <Icon name="x" size={12} color={theme.colors.text.secondary} />, selected: true } : asks
        ? { trailing: <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />, expanded: asking } : {})}
      style={comparing || asking ? styles.buttonOn : undefined}
      onPress={comparing ? onClose : asks ? () => setAsking(open => !open) : onOpen} />
    {asking ? <TryItCompareForm comparison={comparison} anchor={anchor} onClose={() => setAsking(false)} onStarted={onOpen} /> : null}
  </View>;
}

/** Where the app from before the change runs: beside its button, on a phone the sheet. */
export function TryItCompareForm(props: Readonly<{ comparison: TryItComparison; anchor: React.RefObject<View | null>; onClose: () => void; onStarted?: () => void }>) {
  const { start } = props.comparison;
  return start === null ? null : <Popover open autoFocusOnOpen anchorRef={props.anchor} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet"
    accessibilityLabel={t('reviewWalkthrough.detail.tryIt.compare.title')} gap={10} edgePadding={{ horizontal: EDGE, vertical: EDGE }}
    portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }} maxWidthCap={PANEL_WIDTH + 2 * EDGE} onRequestClose={props.onClose}>
    {({ maxHeight, maxWidth, presentation }) => <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" keyboardShouldPersistTaps="handled"
      containerStyle={presentation === 'sheet' ? undefined : { width: Math.min(maxWidth, PANEL_WIDTH) }}>
      <CompareFields start={start} onClose={props.onClose} onStarted={props.onStarted} sheet={presentation === 'sheet'} />
    </FloatingOverlay>}
  </Popover>;
}

function CompareFields(props: Readonly<{ start: NonNullable<TryItComparison['start']>; onClose: () => void; onStarted?: () => void; sheet: boolean }>) {
  const { onClose, onStarted, sheet } = props;
  const [address, setAddress] = React.useState('');
  const [invalid, setInvalid] = React.useState(false);
  const [state, setState] = React.useState<Readonly<{ busy: boolean; failure: string | null }>>({ busy: false, failure: null });
  const pending = React.useRef(false);
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const start = async () => {
    if (pending.current) return;
    const url = readAppAddress(address);
    setInvalid(url === null);
    if (url === null) return;
    pending.current = true;
    setState({ busy: true, failure: null });
    const result = await props.start(url);
    pending.current = false;
    if (!mounted.current) return;
    if (!result.ok) { setState({ busy: false, failure: result.message }); return; }
    onClose();
    onStarted?.();
  };
  const size = sheet ? 'normal' : 'small';
  return <View testID="review-try-it:compare-panel" style={[styles.panel, sheet ? styles.panelSheet : null]}>
    <View style={styles.words}>
      {/* A sheet has its own head. */}
      {sheet ? null : <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.primary}>{t('reviewWalkthrough.detail.tryIt.compare.title')}</Text>}
      <Text variant="body" style={styles.secondary}>{t('reviewWalkthrough.detail.tryIt.compare.line')}</Text>
    </View>
    <FieldTextInput testID="review-try-it:compare-address" value={address} onChangeText={next => { setAddress(next); setInvalid(false); }} placeholder="localhost:5174"
      accessibilityLabel={t('reviewWalkthrough.start.tryIt.address')} autoFocus autoCapitalize="none" autoComplete="off" keyboardType="url" returnKeyType="go" editable={!state.busy}
      error={invalid ? t('reviewWalkthrough.start.tryIt.addressInvalid') : null} onSubmitEditing={() => { void start(); }} />
    {state.failure === null ? null : <FieldErrorText testID="review-try-it:compare-failure">{state.failure}</FieldErrorText>}
    <View style={styles.actions}>
      <RoundButton size={size} display="ghost" title={t('common.cancel')} testID="review-try-it:compare-cancel" onPress={onClose} style={sheet ? styles.half : undefined} />
      <RoundButton size={size} title={t('reviewWalkthrough.detail.tryIt.compare.open')} testID="review-try-it:compare-start" loading={state.busy} disabled={state.busy}
        onPress={() => { void start(); }} style={sheet ? styles.half : undefined} />
    </View>
  </View>;
}

/** Lab `player/cmpbase`: the same step before and after the change, and the outline that chooses it for both. */
export function TryItCompareCard(props: Readonly<{
  comparison: TryItComparison; pictures: ReturnType<typeof useTryItBeforeAfter>; step: ReviewTryItStepResultV1; expectationTitle: string; target: ReviewTryItTargetV1 | undefined;
  /** The page the tester was on. */
  address: string | null;
  /** The commit that was tried, where it is known. */
  commit: string | null; maxPictureHeight: number; outline: React.ReactNode; onClose: () => void;
}>) {
  const { comparison, pictures, step } = props;
  const phone = useDeviceType() === 'phone';
  const insets = useChromeSafeAreaInsets();
  const sawBefore = pictures.beforeCheck?.observed || (pictures.beforeCheck?.met ? t('reviewWalkthrough.detail.tryIt.asExpected') : null);
  const saw = step.observed ?? step.reason ?? (step.verdict === 'passed' ? t('reviewWalkthrough.detail.tryIt.asExpected') : null);
  // Where that app stands; which of its pages a step ended on is not recorded.
  const beforeAddress = comparison.link ? URL.parse(comparison.link.baseUrl)?.host ?? null : null;
  const base = comparison.read?.base;
  const version = base && 'revision' in base ? base.revision ? formatCodeCommitShortOid(base.revision) : t('reviewWalkthrough.detail.tryIt.compare.unknownVersion') : null;
  // A picture has the address in its window.
  const beforeDetail = joinHappierFacts(version, base && 'revision' in base && base.revision || pictures.before.kind !== 'without' ? null : beforeAddress);
  const frame = (side: 'before' | 'after' | null, content: ImageCompareContent) => {
    const words = typeof content !== 'function';
    if (words && phone) return <View style={[styles.stageWords, styles.stageBleed]}>{content}</View>;
    return <TryItWindow testID="review-try-it:compare-stage" target={props.target} address={side === 'before' ? beforeAddress : props.address}
      maxStageHeight={props.maxPictureHeight} style={phone ? styles.stageBleed : styles.stage} empty={words}>{content}</TryItWindow>;
  };
  const compare = <ImageCompare key="compare" testID="review-try-it:before-after" filePath={step.title} kind="image" alphaCapable={false} {...(phone ? { opensOn: 'swipe' } : { title: step.title })}
    before={pictures.before} after={pictures.after} beforePreviewInput={pictures.beforeInput} afterPreviewInput={pictures.afterInput}
    frame={frame} sides={{
      // Its commit where that is known; an address alone doesn't prove one.
      before: { detail: beforeDetail ? <Text variant="meta" numberOfLines={1} style={styles.detail}>{beforeDetail}</Text> : null,
        action: comparison.settled && comparison.start ? <TryItCompareAgain comparison={comparison} /> : null,
        // Lab `player/cmpbase`: what was there, without a verdict. Only the change is judged.
        note: sawBefore ? <Text variant="body" selectable testID="review-try-it:compare-before" style={styles.primary}>{sawBefore}</Text> : null },
      after: { mark: <TryItVerdictGlyph verdict={step.verdict} />, detail: props.commit ? <Text variant="meta" numberOfLines={1} style={styles.detail}>{props.commit}</Text> : null,
        note: saw ? <Text variant="body" selectable emphasis={step.verdict === 'failed' ? 'medium' : undefined}
        testID="review-try-it:compare-after" style={step.verdict === 'failed' ? tryItVerdictInk('failed') : styles.primary}>{saw}</Text> : null },
    }} />;
  if (phone) return <View style={[StyleSheet.absoluteFill, { paddingTop: insets.top }]}>
    <View style={styles.back}><DefaultBackButton testID="review-try-it:compare-back" label={t('reviewWalkthrough.detail.tryIt.compare.report')} onPress={props.onClose} /></View>
    <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom }}>
      <Text variant="heading" accessibilityRole="header" style={[styles.primary, styles.phoneTitle]}>{props.expectationTitle}</Text>
      {compare}
      <View style={styles.outlineBelow}>{props.outline}</View>
    </ScrollView>
  </View>;
  return <SurfaceCard padding="none" tone="surface" style={styles.card}>
    <View style={styles.row}>
      <View style={styles.main}>{compare}</View>
      <View style={styles.outline}><ScrollView style={StyleSheet.absoluteFill} showsVerticalScrollIndicator={false}>{props.outline}</ScrollView></View>
    </View>
  </SurfaceCard>;
}

/** Another address, once the comparison on screen has ended. */
function TryItCompareAgain(props: Readonly<{ comparison: TryItComparison }>) {
  const anchor = React.useRef<View>(null);
  const [asking, setAsking] = React.useState(false);
  return <View ref={anchor} collapsable={false}>
    <TextLinkButton testID="review-try-it:compare-another" size="meta" label={t('reviewWalkthrough.detail.tryIt.compare.another')} expanded={asking} onPress={() => setAsking(open => !open)} />
    {asking ? <TryItCompareForm comparison={props.comparison} anchor={anchor} onClose={() => setAsking(false)} /> : null}
  </View>;
}

const styles = StyleSheet.create(theme => ({
  primary: { color: theme.colors.text.primary },
  secondary: { color: theme.colors.text.secondary },
  buttonOn: { backgroundColor: theme.colors.surface.selected },
  panel: { gap: theme.space.s12, padding: theme.space.s12 },
  panelSheet: { gap: theme.space.s16, paddingTop: 0 },
  words: { gap: theme.space.s4 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s6 },
  half: { flex: 1 },
  card: { width: 'auto', overflow: 'hidden' },
  row: { flexDirection: 'row', minHeight: CARD_MIN_HEIGHT },
  main: { flex: 1, minWidth: 0 },
  outline: { width: OUTLINE_WIDTH, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.default },
  detail: { ...Typography.mono(), flexShrink: 1, color: theme.colors.text.secondary },
  stage: { borderRadius: theme.borderRadius.md, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
  stageBleed: { width: 'auto', marginHorizontal: -theme.space.s16, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
  stageWords: { minHeight: 120, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
  back: { height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.s8 },
  phoneTitle: { paddingHorizontal: theme.space.s16 },
  outlineBelow: { marginTop: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
}));

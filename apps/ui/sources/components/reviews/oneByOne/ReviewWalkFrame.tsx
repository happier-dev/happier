import * as React from 'react';
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { NavigationChromeTitle, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { useHardwareKeyboard } from '@/components/ui/selectionList/useHardwareKeyboard';
import { Text } from '@/components/ui/text/Text';
import { useBottomFooterReport } from '@/modal/components/card/bottomFooterExtent';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useWindowHeight } from '@/utils/platform/useWindowHeight';

import { ReviewWalkDeck, type ReviewWalkSwipe, type ReviewWalkWay } from './ReviewWalkDeck';

/** The deck's column on a computer: the card is a sheet of paper on the page, not the page. */
const DECK_MAX_WIDTH_PX = 940;
/** Two halves need this much; a narrower page stacks them as a phone does. */
const TWO_HALVES_MIN_WIDTH_PX = 700;
/** More findings than this and single bars become dashes, so one bar fills up instead. */
const BARS_MAX = 14;

/** Whether the page holds the card's two halves side by side; a phone and a narrow pane stack them. */
export const ReviewWalkNarrowContext = React.createContext(false);

export type ReviewWalkAnswer = Readonly<{ id: string; label: string; onPress: () => unknown; letter?: string;
    primary?: boolean; selected?: boolean; disabled?: boolean; busy?: boolean }>;

/** What became of one finding, for its bar: decided for good, put aside, in front of the person, or still to come. */
export type ReviewWalkBar = Readonly<{ key: string; state: 'decided' | 'aside' | 'current' | 'open'; label: string;
    /** Opens it again to decide otherwise. */
    onPress?: () => void }>;

/**
 * The walk's page: where it stands, the card with the next one's edge behind it, and the answers under it. On a
 * computer the three stand together in the middle of the page; on a phone the card fills the room between them.
 */
export function ReviewWalkFrame(props: React.PropsWithChildren<Readonly<{
    title: string; line: string; onBack: () => void; undo: Readonly<{ disabled: boolean; onPress: () => void }> | null;
    bars: readonly ReviewWalkBar[]; above?: React.ReactNode;
    cardKey: string; wentBy: ReviewWalkWay | null;
    /** Another card waits behind this one. */
    more: boolean;
    /** What a finger's swipe answers; `null` where nothing is decided by one. */
    swipe: ReviewWalkSwipe | null;
    answers: readonly ReviewWalkAnswer[];
    /** A question being written takes the answers' place. */
    question?: React.ReactNode;
}>>) {
    const phone = useDeviceType() === 'phone';
    const [narrowPage, setNarrowPage] = React.useState(false);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setNarrowPage(event.nativeEvent.layout.width < TWO_HALVES_MIN_WIDTH_PX), []);
    const narrow = phone || narrowPage;
    // A passing notice stands above the answers at the window's bottom edge, never on one of them.
    const reportAnswers = useBottomFooterReport(narrow ? 0 : null);
    const height = useWindowHeight();
    const chromeShowsTitle = useNavigationTitleChromeShowsTitle();
    const undo = props.undo ? <IconButton testID="review-one:undo" iconName="arrow-arc-left" variant="plain" accessibilityLabel={t('reviewOneByOne.undo')}
        tooltip={t('reviewOneByOne.undo')} disabled={props.undo.disabled} onPress={props.undo.onPress} /> : null;
    const answers = props.question ?? <WalkAnswers answers={props.answers} narrow={narrow} />;
    // With a mouse a drag selects the card's words.
    const swipe = phone || Platform.OS !== 'web' ? props.swipe : null;
    // One card height for every finding, so the answers under it never move.
    const cardHeight = Math.min(500, Math.max(380, height - 370));
    return <ReviewWalkNarrowContext.Provider value={narrow}>
        <View testID="review-one" onLayout={onLayout} style={[styles.page, phone ? styles.phonePage : null]}>
            {chromeShowsTitle ? <>
                <PageHeader title={props.title} alwaysShowBack navigationTrailing={undo} testID="review-one:header" />
                <RouteBarTitle title={props.title} subtitle={props.line} />
            </> : <>
                <NavigationChromeTitle title={props.title} pageTitle={props.title} />
                <View testID="review-one:header" style={[styles.head, narrow ? styles.headNarrow : [styles.column, { paddingTop: Math.min(64, Math.max(18, height * 0.06)) }]]}>
                    <IconButton testID="review-one:back" iconName="arrow-left" variant="plain" accessibilityLabel={t('common.back')} onPress={props.onBack} />
                    <View style={[styles.headWords, narrow ? null : styles.headWordsWide]}>
                        <Text variant="heading" accessibilityRole="header" numberOfLines={1} style={styles.headTitle}>{props.title}</Text>
                        <Text testID="review-one:position" variant={narrow ? 'meta' : 'body'} numberOfLines={1} style={styles.quiet}>{props.line}</Text>
                    </View>
                    {undo}
                </View>
            </>}
            {props.above ? <View style={[narrow ? styles.aboveNarrow : styles.column, narrow && chromeShowsTitle ? styles.aboveUnderBar : null, styles.above]}>{props.above}</View> : null}
            <WalkBars bars={props.bars} narrow={narrow} />
            <View style={[styles.deck, narrow ? styles.deckNarrow : [styles.column, { height: cardHeight }]]}>
                <ReviewWalkDeck cardKey={props.cardKey} wentBy={props.wentBy} more={props.more} swipe={swipe}>{props.children}</ReviewWalkDeck>
            </View>
            {narrow ? <View testID="review-one:answers-foot" onLayout={reportAnswers}><PagePinnedBar testID="review-one:answers" edge="none" style={styles.answersNarrow}>{answers}</PagePinnedBar></View>
                : <View testID="review-one:answers" style={[styles.answersWide, props.question ? styles.questionWide : null]}>{answers}</View>}
        </View>
    </ReviewWalkNarrowContext.Provider>;
}

/** A bar is thin, so a finger gets the room above and below it. */
const BAR_HIT_SLOP = { top: 18, bottom: 18 } as const;

/** One bar for each finding: full once it is decided, half full for the one in front. */
function WalkBars(props: Readonly<{ bars: readonly ReviewWalkBar[]; narrow: boolean }>) {
    const { bars } = props;
    const done = bars.filter(bar => bar.state === 'decided' || bar.state === 'aside').length;
    if (bars.length < 2) return <View style={styles.noBars} />;
    const place = [styles.bars, props.narrow ? styles.barsNarrow : styles.column];
    const label = t('welcome.stepProgressAccessibilityLabel', { current: Math.min(bars.length, done + 1), total: bars.length });
    if (bars.length > BARS_MAX) return <View testID="review-one:bars" accessibilityRole="progressbar" accessibilityLabel={label} style={place}>
        <View style={[styles.bar, styles.barPlace]}><View style={[styles.fill, styles.fillDecided, { width: `${(done / bars.length) * 100}%` }]} /></View>
    </View>;
    return <View testID="review-one:bars" accessibilityLabel={label} style={place}>{bars.map(bar => {
        const fill = <View style={styles.bar}><View testID={`review-one:bar:${bar.state}`} style={[styles.fill, bar.state === 'decided' ? styles.fillDecided : bar.state === 'aside' ? styles.fillAside
            : bar.state === 'current' ? styles.fillCurrent : styles.fillOpen]} /></View>;
        return bar.onPress ? <Pressable key={bar.key} testID={`review-one:bar-press:${bar.key}`} accessibilityRole="button" accessibilityLabel={bar.label} hitSlop={BAR_HIT_SLOP}
            onPress={bar.onPress} style={styles.barPlace}>{fill}</Pressable> : <View key={bar.key} style={styles.barPlace}>{fill}</View>;
    })}</View>;
}

/** The answers side by side and each always in sight. */
function WalkAnswers(props: Readonly<{ answers: readonly ReviewWalkAnswer[]; narrow: boolean }>) {
    const { theme } = useUnistyles();
    // A narrow page needs the room for the words; the keys work there all the same.
    const showsLetters = useHardwareKeyboard() && !props.narrow;
    const four = props.answers.length === 4;
    // Two on a phone share the width by their words, so the longer one is read whole.
    const byWords = props.narrow && props.answers.length === 2;
    return <RoundButtonSizeScope size={props.narrow ? 'answerTouch' : 'answer'} presentation="uniform">
        <View style={[styles.answers, props.narrow || props.answers.length > 1 ? null : styles.oneAnswer]}>{props.answers.map((answer, index) => {
            const filled = answer.primary === true || answer.selected === true;
            return <View key={answer.id} style={[styles.answer, byWords ? styles.answerByWords : null, { flexGrow: four ? FOUR_ANSWERS[index] : 1 }]}>
                <RoundButton testID={`review-one:${answer.id}`} display={filled ? 'default' : 'secondary'} title={answer.label}
                    selected={answer.selected} disabled={answer.disabled} loading={answer.busy} onPress={() => { void answer.onPress(); }}
                    trailing={answer.letter && showsLetters ? <Text variant="micro" style={[styles.letter, filled ? { color: theme.colors.button.primary.tint } : null]}>{answer.letter.toUpperCase()}</Text> : undefined} />
            </View>;
        })}</View>
    </RoundButtonSizeScope>;
}

/** Leave it · Later · Ask · Fix it: as wide as their words ask for, the one that does something the widest. */
const FOUR_ANSWERS = [1, 0.82, 0.74, 1.15] as const;

/** One finding: what came out, else the lines it is about, over its name and meaning, and beside them how it is known. */
export function ReviewWalkFindingCard(props: Readonly<{
    testID: string;
    /** Left out where the words that follow have no name of their own. */
    title: string | null; facts: readonly string[];
    /** A picture leads the card in the place of the lines. */
    picture?: React.ReactNode;
    code: React.ReactNode; why: React.ReactNode;
    /** Everything beside the finding itself; `null` leaves the card to the finding. */
    beside: React.ReactNode;
}>) {
    const narrow = React.useContext(ReviewWalkNarrowContext);
    const words = <View style={[styles.words, narrow ? styles.wordsNarrow : null]}>
        {props.title === null ? null : <Text variant="title" accessibilityRole="header" selectable>{props.title}</Text>}
        {props.why}
        {props.facts.length > 0 ? <Text variant="meta" selectable style={styles.quiet}>{props.facts.join(' · ')}</Text> : null}
    </View>;
    if (narrow) return <ScrollView testID={props.testID} style={styles.scroll} contentContainerStyle={styles.stacked}>
        {props.picture ?? (props.code ? <View style={styles.codeNarrow}>{props.code}</View> : null)}
        {words}
        {props.beside ? <View style={styles.besideNarrow}>{props.beside}</View> : null}
    </ScrollView>;
    const finding = <ScrollView style={styles.scroll} contentContainerStyle={[styles.half, props.picture || props.code ? null : styles.halfCentered]}>
        {props.picture ?? (props.code ? <View style={styles.code}>{props.code}</View> : null)}
        {words}
    </ScrollView>;
    return <View testID={props.testID} style={styles.halves}>
        <View style={[styles.left, props.beside ? null : styles.leftAlone]}>{finding}</View>
        {props.beside ? <ScrollView style={styles.right} contentContainerStyle={styles.beside}>{props.beside}</ScrollView> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, minHeight: 0 },
    phonePage: { backgroundColor: theme.colors.background.canvas },
    column: { width: '100%', maxWidth: DECK_MAX_WIDTH_PX + 2 * theme.space.s32, paddingHorizontal: theme.space.s32, alignSelf: 'center' },
    quiet: { color: theme.colors.text.secondary },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingBottom: theme.space.s12 },
    headNarrow: { paddingHorizontal: theme.space.s12, paddingTop: theme.space.s12 },
    headWords: { flex: 1, minWidth: 0 },
    headWordsWide: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s10 },
    headTitle: { flexShrink: 1 },
    noBars: { height: theme.space.s8 },
    bars: { flexDirection: 'row', gap: 5, paddingTop: theme.space.s8, paddingBottom: 22 },
    barsNarrow: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s10, paddingBottom: 18 },
    barPlace: { flex: 1 },
    bar: { height: 4, borderRadius: 2, backgroundColor: theme.colors.border.strong, overflow: 'hidden' },
    fill: { height: '100%' },
    fillDecided: { width: '100%', backgroundColor: theme.colors.text.primary },
    fillAside: { width: '100%', backgroundColor: theme.colors.text.tertiary },
    fillCurrent: { width: '50%', backgroundColor: theme.colors.text.primary, opacity: 0.55 },
    fillOpen: { width: 0 },
    above: { gap: theme.space.s8, paddingBottom: theme.space.s8 },
    aboveUnderBar: { paddingTop: theme.space.s8 },
    aboveNarrow: { paddingHorizontal: theme.space.s12 },
    // The next card's edge shows in the room under the pile.
    deck: { minHeight: 0, paddingBottom: theme.space.s14 },
    deckNarrow: { flex: 1, paddingHorizontal: theme.space.s12 },
    answersNarrow: { paddingTop: theme.space.s8 },
    answersWide: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingTop: theme.space.s10, paddingBottom: theme.space.s32 },
    questionWide: { maxWidth: 620 },
    answers: { flexDirection: 'row', gap: theme.space.s8 },
    oneAnswer: { width: '100%', maxWidth: 300, alignSelf: 'center' },
    answer: { flexBasis: 0, flexShrink: 1, minWidth: 0 },
    answerByWords: { flexBasis: 'auto' },
    letter: { opacity: 0.55, marginLeft: theme.space.s4 },
    scroll: { flex: 1 },
    halves: { flex: 1, flexDirection: 'row' },
    left: { flex: 43, minWidth: 0, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: theme.colors.border.divider },
    leftAlone: { borderRightWidth: 0 },
    right: { flex: 57, minWidth: 0 },
    half: { flexGrow: 1 },
    halfCentered: { justifyContent: 'center' },
    code: { flexGrow: 1, justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
    codeNarrow: { flexShrink: 0, paddingVertical: theme.space.s8, backgroundColor: theme.colors.surface.inset },
    words: { gap: theme.space.s4, paddingHorizontal: theme.space.s24, paddingVertical: theme.space.s20 },
    wordsNarrow: { paddingHorizontal: 18, paddingTop: theme.space.s14, paddingBottom: 0 },
    beside: { flexGrow: 1, gap: theme.space.s16, paddingHorizontal: theme.space.s24, paddingVertical: theme.space.s20 },
    stacked: { flexGrow: 1, paddingBottom: theme.space.s16 },
    besideNarrow: { gap: theme.space.s16, paddingHorizontal: 18, paddingTop: theme.space.s14, flexGrow: 1 },
}));

import { Fragment, useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { Image, useWindowDimensions, View } from 'react-native';
import {
    Button, ContentInset, Divider, HappierHeading, HappierPressable, HappierText, Icon, Item, ItemGroup, PageHeader, PagePinnedBar, Row, ScrollArea, HAPPIER_PAGE_METRICS, HAPPIER_VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX, happierFocusRingStyle,
    usePluginTheme, usePluginTranslation, type HappierFocusable,
} from '@happier-dev/plugin-ui';

import type { AppFeature } from './appMap.js';
import { capitalised, isRedTest, pictureWords, testResultWords, worksWhenPieces, type AppMapClock } from './appMapWords.js';
import { AppPicture, InkWash, type AppPictures } from './AppPicture.js';
import { useRoom } from './AppMapView.js';
import type { QaVerdictRun } from './overview.js';
import { StatusMark } from './QaStatusMark.js';
import type { QaOpen } from './qaTests.js';
import { failureWords } from './qaWords.js';

/** Lab `qmap:written` (`.qm-one`, `.qm-sd`, `.qm-ol`, `.qm-way`, `.qm-note`). */
const PAGE = { picture: 664, side: 360, gap: 48, wideFromPx: 860, top: 24, wayGap: 30, sideGap: 28, phoneTop: 14, stepPx: 148, phoneStepPx: 128, stepGap: 16, noteRadius: 14 } as const;

export type AppFeaturePageProps = Readonly<{
    feature: AppFeature;
    pictures: AppPictures;
    /** The screen of every written step, in their order. Without them the steps stand as words. */
    stepPictures?: readonly string[];
    clock: AppMapClock;
    phone: boolean;
    /** What went wrong with the last thing pressed here. */
    notice?: ReactNode;
    onBack: () => void;
    onOpenTest: (open: QaOpen) => void;
    onOpenRun: (run: QaVerdictRun) => void;
    onMakeTest?: (feature: AppFeature) => void | Promise<void>;
    onTryNow?: (feature: AppFeature) => void | Promise<void>;
    /** Opens the page where it is corrected. Missing while it is known that nothing could be kept. */
    onEdit?: (feature: AppFeature) => void | Promise<void>;
}>;

function WorksWhen({ words, large }: Readonly<{ words: string; large?: boolean }>): ReactElement {
    const [before, after] = worksWhenPieces(usePluginTranslation());
    return <HappierText variant={large ? 'display' : 'title'} tone="secondary" emphasis="regular">
        {before}<HappierText variant={large ? 'display' : 'title'} emphasis="medium" tone="neutral">{words}</HappierText>{after}
    </HappierText>;
}

function WayIn({ steps, pictures, phone }: Readonly<{ steps: readonly string[]; pictures: readonly string[] | undefined; phone: boolean }>): ReactElement | null {
    const t = usePluginTranslation();
    const { colors } = usePluginTheme();
    if (steps.length === 0) return null;
    const width = phone ? PAGE.phoneStepPx : PAGE.stepPx;
    return (
        <View style={{ marginTop: PAGE.wayGap }} testID="qa.feature.way">
            <HappierHeading level={2}>{t('plugins.qa.map.way', 'The way in')}</HappierHeading>
            {pictures?.length === steps.length ? (
                <ScrollArea horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 12 }} contentContainerStyle={{ gap: PAGE.stepGap }}>
                    {steps.map((step, index) => (
                        <View key={index} style={{ width, gap: 9 }}>
                            <Image source={{ uri: pictures[index]! }} resizeMode="cover" aria-hidden
                                style={{ width, height: Math.round(width / 1.6), borderRadius: 8, borderWidth: 1, borderColor: colors.border }} />
                            <HappierText variant="body" tone="secondary">{step}</HappierText>
                        </View>
                    ))}
                </ScrollArea>
            ) : (
                <View role="list" style={{ marginTop: 8 }}>
                    {steps.map((step, index) => (
                        <View key={index} role="listitem" style={{ flexDirection: 'row', gap: 14, paddingVertical: 9 }}>
                            <View style={{ minWidth: 10 }}><HappierText variant="reading" tone="muted" tabularNumbers>{index + 1}</HappierText></View>
                            <View style={{ flex: 1, minWidth: 0 }}><HappierText variant="reading" tone="neutral">{step}</HappierText></View>
                        </View>
                    ))}
                </View>
            )}
        </View>
    );
}

function Note({ children, testID }: Readonly<{ children: ReactNode; testID: string }>): ReactElement {
    return (
        <View style={{ paddingVertical: 14, paddingHorizontal: 16 }} testID={testID}>
            <InkWash opacity={.04} radius={PAGE.noteRadius} />
            <HappierText variant="body" tone="secondary">{children}</HappierText>
        </View>
    );
}

/** Its tests, what failed first. A row opens the test, as it does in the list. */
function FeatureTests({ feature, clock, onOpenTest }: Readonly<{ feature: AppFeature; clock: AppMapClock; onOpenTest: AppFeaturePageProps['onOpenTest'] }>): ReactElement {
    const t = usePluginTranslation();
    const tests = [...feature.tests].sort((left, right) => Number(isRedTest(right)) - Number(isRedTest(left)));
    const title = tests.length > 1 ? t('plugins.qa.map.tests', 'Its tests') : t('plugins.qa.map.test', 'Its test');
    if (tests.length === 0) return <View style={{ gap: 8 }}>
        <HappierHeading level={2}>{title}</HappierHeading>
        <HappierText variant="reading" tone="secondary" testID="qa.feature.noTest">{t('plugins.qa.map.noTestSentence', 'No test linked yet.')}</HappierText>
    </View>;
    return (
        <View style={{ gap: 4 }}>
            <HappierHeading level={2}>{title}</HappierHeading>
            {/* The rows start on the heading's edge; only their fills reach into the margin. */}
            <ItemGroup accessibilityLabel={title} testID="qa.feature.tests" style={{ marginHorizontal: -HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx }}>
                {tests.map((entry, index) => {
                    const { test, path } = entry;
                    const failure = test ? failureWords(t, test) : null;
                    const missing = test ? null : entry.unavailable === 'unread' ? t('plugins.qa.map.test.unread', '{file} can’t be read in this project', { file: path })
                        : t('plugins.qa.map.test.moved', 'It was moved or renamed');
                    const result = testResultWords(t, entry, clock);
                    return <Fragment key={path}>
                        {index === 0 ? null : <View style={{ marginHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx }}><Divider /></View>}
                        <Item testID={`qa.feature.test.${path}`} title={test?.title || entry.title} titleNumberOfLines={2} density="compact"
                        icon={<StatusMark status={test?.status ?? 'not_run'} />} showChevron={false}
                        accessory={result === null ? undefined : <HappierText variant="meta" tone="muted">{result}</HappierText>}
                        {...(missing === null ? {} : { subtitle: missing, subtitleNumberOfLines: 2 })}
                        {...(test ? { onPress: () => onOpenTest(test.open) } : {})}>
                        {failure === null ? null : <HappierText variant="meta" tone="danger" numberOfLines={2}>{failure}</HappierText>}
                        </Item>
                    </Fragment>;
                })}
            </ItemGroup>
        </View>
    );
}

/** A page for one thing the app can do: its picture, how one knows that it works, its tests and the way in. */
export function AppFeaturePage(props: AppFeaturePageProps): ReactElement {
    const t = usePluginTranslation();
    const { colors } = usePluginTheme();
    const { feature, phone, clock } = props;
    const { page } = feature;
    const [wide, onLayout] = useRoom(PAGE.wideFromPx, !phone);
    const back = useRef<HappierFocusable | null>(null);
    // Below this width the App has its phone bar, whose own arrow leads back to the map.
    const barLeadsBack = useWindowDimensions().width < HAPPIER_VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.tabletMin;
    // The control that opened this page is gone, so the keyboard goes on from the way back.
    useEffect(() => { back.current?.focus?.(); }, []);

    const red = feature.tests.find(entry => isRedTest(entry) && entry.test?.lastRun !== undefined)?.test?.lastRun;
    const makes = props.onMakeTest !== undefined && feature.tests.length === 0 && page.notReached === undefined;
    const size = phone ? { singleLine: true } as const : {};
    const buttons = [
        props.onEdit ? <Button key="edit" title={t('plugins.qa.map.edit', 'Edit')} testID="qa.feature.edit" variant="secondary" {...size} onPress={() => props.onEdit?.(feature)} /> : null,
        props.onTryNow ? <Button key="try" title={t('plugins.qa.map.tryNow', 'Try it now')} testID="qa.feature.try" {...size}
            variant={makes || red || page.notReached !== undefined ? 'secondary' : 'primary'} onPress={() => props.onTryNow?.(feature)} /> : null,
        makes ? <Button key="make" title={t('plugins.qa.map.makeTest', 'Make a test')} testID="qa.feature.make" {...size} onPress={() => props.onMakeTest?.(feature)} /> : null,
        red ? <Button key="red" title={t('plugins.qa.map.seeFailure', 'See what failed')} testID="qa.feature.failure" {...size} onPress={() => props.onOpenRun(red)} /> : null,
    ].filter(button => button !== null);
    const bar = <Row gap="small">{buttons.map(button => <View key={button.key} style={{ flex: 1 }}>{button}</View>)}</Row>;

    const saysItself = page.picture === undefined && page.notReached === undefined && page.worksWhen !== undefined;
    const under = pictureWords(t, feature, clock);
    const hero = page.picture === undefined && !saysItself ? null : (
        <View testID="qa.feature.picture">
            {saysItself ? (
                <View style={{ aspectRatio: phone ? undefined : 1.6, minHeight: phone ? 220 : undefined, justifyContent: 'flex-end', padding: '6%' }}>
                    <InkWash opacity={.035} radius={14} />
                    <WorksWhen words={page.worksWhen!} large={!phone} />
                </View>
            ) : <View style={{ borderRadius: 14, boxShadow: '0 1px 2px rgba(0,0,0,.04), 0 8px 24px rgba(0,0,0,.06)' }}>
                <AppPicture feature={feature} pictures={props.pictures} size="hero" phone={phone} />
            </View>}
            {under === null ? null : <View style={{ marginTop: 10 }}><HappierText variant="meta" tone="muted">{under}</HappierText></View>}
        </View>
    );
    const moved = feature.tests.filter(entry => entry.unavailable === 'moved');
    const side = (
        <View style={{ gap: PAGE.sideGap }}>
            {page.notReached !== undefined ? <Note testID="qa.feature.notReached">
                <HappierText variant="body" emphasis="semiBold" tone="neutral">{t('plugins.qa.map.notReachedLead', 'Not reached.')}</HappierText>{' '}{capitalised(page.notReached, clock.locale)}
            </Note> : feature.state !== 'moved' ? null : moved.map(entry => <Note key={entry.path} testID="qa.feature.moved">
                {t('plugins.qa.map.test.gone', 'No test is called “{title}” any more.', { title: entry.title })}
            </Note>)}
            {page.worksWhen === undefined || saysItself || page.notReached !== undefined ? null : <WorksWhen words={page.worksWhen} />}
            {page.alsoTry === undefined ? null : <View style={{ gap: 8 }}>
                <HappierHeading level={2}>{t('plugins.qa.map.alsoTry', 'Also try')}</HappierHeading>
                <HappierText variant="reading" tone="secondary">{page.alsoTry}</HappierText>
            </View>}
            <FeatureTests feature={feature} clock={clock} onOpenTest={props.onOpenTest} />
        </View>
    );
    const way = <WayIn steps={page.way} pictures={props.stepPictures} phone={phone} />;
    return (
        <View style={{ flex: 1, minHeight: 0 }} testID="qa.feature">
            <ScrollArea>
                <View style={{ alignSelf: 'center', width: '100%', maxWidth: HAPPIER_PAGE_METRICS.columnMaxWidthPx.dashboard, paddingTop: phone ? 4 : PAGE.top,
                    paddingBottom: HAPPIER_PAGE_METRICS.pagePaddingBottomPx }}>
                    {barLeadsBack ? null : <ContentInset>
                        <HappierPressable onPress={props.onBack} controlRef={control => { back.current = control; }} testID="qa.feature.back"
                            style={{ alignSelf: 'flex-start', paddingVertical: 4 }}>
                            {({ hovered, focused }) => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 6,
                                ...happierFocusRingStyle({ visible: focused, color: colors.focus }) }}>
                                <Icon name="back" size="small" tone="secondary" />
                                <HappierText variant="body" tone={hovered ? 'neutral' : 'secondary'}>{t('plugins.qa.map.app', 'Your app')}</HappierText>
                            </View>}
                        </HappierPressable>
                    </ContentInset>}
                    <PageHeader title={page.title} {...(phone || buttons.length === 0 ? {} : { actions: <Row gap="small" align="center">{buttons}</Row> })} />
                    {props.notice}
                    <ContentInset>
                        <View onLayout={onLayout} style={{ marginTop: phone ? PAGE.phoneTop : PAGE.top }}>
                            {wide ? (
                                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: PAGE.gap }}>
                                    <View style={{ flexGrow: PAGE.picture, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>{hero}{way}</View>
                                    <View style={{ flexGrow: PAGE.side, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>{side}</View>
                                </View>
                            ) : <>{hero}<View style={{ marginTop: hero === null ? 0 : PAGE.sideGap }}>{side}</View>{way}</>}
                        </View>
                    </ContentInset>
                </View>
            </ScrollArea>
            {phone && buttons.length > 0 ? <PagePinnedBar testID="qa.feature.bar" fallback={<View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.divider }}>{bar}</View>}>{bar}</PagePinnedBar> : null}
        </View>
    );
}

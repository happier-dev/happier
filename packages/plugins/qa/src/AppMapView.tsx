import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import {
    ContentInset, HAPPIER_PAGE_METRICS, HappierHeading, HappierPressable, HappierSkeletonBlock, HappierText, HappierTextLinkButton, ScrollArea,
    SurfaceState, usePluginTheme, usePluginTranslation, useSurfaceContext, type HappierFocusable,
} from '@happier-dev/plugin-ui';

import type { AppFeature, AppMap, AppMapGroup } from './appMap.js';
import { bySay, capitalised, changedWords, featureLine, featuresOf, isQuiet, mapSentence, sayOf, speaks, type AppFeatureSay, type AppMapClock } from './appMapWords.js';
import { AppPicture, type AppPictures } from './AppPicture.js';
import { StatusMark } from './QaStatusMark.js';

/** Where the pages of a Project stand. A map that was read before stays on the page beside every one of these. */
export type AppMapRead = 'loading' | 'ready' | 'offline' | 'no_checkout' | 'not_answered' | 'unreadable';

/** Lab `qmap` (`.qm-g`, `.qm-gr`, `.qm-t`, `.qm-nr`, `.qm-say`). */
const MAP = {
    /** From this many features on, the quiet ones get small and what speaks keeps its size. */
    manyFrom: 13,
    /** Under this room three large pictures side by side are no longer pictures. */
    wideFromPx: 720,
    columnGap: 20, rowGap: 24, manyRowGap: 20, sectionGap: 32, headingGap: 12, /** On top of the room the list keeps under its header. */ sentenceGap: 8, footGap: 40, troubleGap: 16, notReachedPx: 162,
    phone: { columnGap: 14, rowGap: 18, sectionGap: 24, sentenceGap: 0, notReachedPx: 128, stripPx: 128, stripGap: 12 },
    sentenceWidthPx: 700,
} as const;

/** Whether there is room for the wide layout. Before the first layout the window's own answer stands. */
export function useRoom(fromPx: number, assumed: boolean): readonly [boolean, (event: LayoutChangeEvent) => void] {
    const [room, setRoom] = useState<boolean | null>(null);
    const onLayout = useCallback((event: LayoutChangeEvent) => {
        const { width } = event.nativeEvent.layout;
        if (width > 0) setRoom(width >= fromPx);
    }, [fromPx]);
    return [room ?? assumed, onLayout];
}

const LINK_LINE = { lineHeight: 18 } as const;
function LinkText({ children, style }: ComponentProps<ComponentProps<typeof HappierTextLinkButton>['Text']>): ReactElement {
    return <HappierText variant="body" emphasis="medium" tone="neutral" style={{ textDecorationLine: style.textDecorationLine }}>{children}</HappierText>;
}

/** A quiet action inside the page's own words. */
export function QuietLink({ label, onPress, testID }: Readonly<{ label: string; onPress: () => void; testID?: string }>): ReactElement {
    const { colors } = usePluginTheme();
    return <HappierTextLinkButton label={label} onPress={onPress} presentation="inline" Text={LinkText} labelStyle={LINK_LINE}
        hoverColor={colors.text} focusColor={colors.focus} {...(testID === undefined ? {} : { testID })} />;
}

type TileContext = Readonly<{
    clock: AppMapClock; quiet: boolean; phone: boolean; pictures: AppPictures; onOpen: (feature: AppFeature) => void;
    /** The control of each feature on the page, so focus can go back to the one that was open. */
    controls: Map<string, HappierFocusable>;
}>;

const keepControl = (controls: TileContext['controls'], name: string) => (control: HappierFocusable | null) => {
    if (control) controls.set(name, control);
    else controls.delete(name);
};

function Line({ feature, context }: Readonly<{ feature: AppFeature; context: TileContext }>): ReactElement | null {
    const t = usePluginTranslation();
    const say = sayOf(feature);
    const line = speaks(say, context.quiet) ? featureLine(t, feature, context.clock) : null;
    if (line === null) return null;
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 }}>
            {say === 'failed' ? <StatusMark status="failed" /> : null}
            <View style={{ flexShrink: 1 }}>
                <HappierText variant="body" tone={say === 'failed' ? 'danger' : say === 'no_test' ? 'attention' : 'secondary'}>{line}</HappierText>
            </View>
        </View>
    );
}

function useFeatureName(context: TileContext) {
    const t = usePluginTranslation();
    return (feature: AppFeature) => [feature.page.title, speaks(sayOf(feature), context.quiet) ? featureLine(t, feature, context.clock) : null].filter(Boolean).join(', ');
}

function Tile({ feature, small = false, context }: Readonly<{ feature: AppFeature; small?: boolean; context: TileContext }>): ReactElement {
    const nameOf = useFeatureName(context);
    const { page } = feature;
    const control = useMemo(() => keepControl(context.controls, page.name), [context.controls, page.name]);
    return (
        <HappierPressable onPress={() => context.onOpen(feature)} accessibilityLabel={nameOf(feature)} testID={`qa.map.${page.name}`} controlRef={control}
            style={{ width: '100%' }}>
            {({ hovered, focused, pressed }) => <>
                <AppPicture feature={feature} pictures={context.pictures} size={small ? 'small' : 'tile'} phone={context.phone}
                    hovered={hovered} focused={focused} pressed={pressed} />
                <View style={{ marginTop: small ? 7 : 9 }}>
                    <HappierText variant={small ? 'meta' : 'label'} tone={small ? 'secondary' : 'neutral'}>{page.title}</HappierText>
                </View>
                {small ? null : <Line feature={feature} context={context} />}
            </>}
        </HappierPressable>
    );
}

function chunk<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
    return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

/** One line of equal places. The ones nobody fills keep their room, so a picture has the same size in every line. */
function TileRow({ features, places, small, gap, context }: Readonly<{ features: readonly AppFeature[]; places: number; small?: boolean; gap: number; context: TileContext }>): ReactElement {
    return (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap }}>
            {Array.from({ length: places }, (_, index) => {
                const feature = features[index];
                return <View key={feature?.page.name ?? `free:${index}`} style={{ flex: 1, minWidth: 0 }}>
                    {feature ? <Tile feature={feature} small={small ?? false} context={context} /> : null}
                </View>;
            })}
        </View>
    );
}

/** Two pictures beside each other; an odd one leads across the page. */
function PhoneRows({ features, context }: Readonly<{ features: readonly AppFeature[]; context: TileContext }>): ReactElement {
    const lead = features.length % 2 === 1 ? features[0] : undefined;
    return (
        <View style={{ gap: MAP.phone.rowGap }}>
            {lead ? <Tile feature={lead} context={context} /> : null}
            {chunk(lead ? features.slice(1) : features, 2).map(row => <TileRow key={row[0]!.page.name} features={row} places={2} gap={MAP.phone.columnGap} context={context} />)}
        </View>
    );
}

/** The large ones first. The small ones go on beside them to the edge of the page, two lines high, and then in lines of their own. */
function ManyRows({ loud, calm, columns, context }: Readonly<{ loud: readonly AppFeature[]; calm: readonly AppFeature[]; columns: number; context: TileContext }>): ReactElement {
    const gap = MAP.columnGap;
    const bands = chunk(loud, columns);
    const last = bands[bands.length - 1];
    const free = last ? 2 * (columns - last.length) : 0;
    const beside = calm.slice(0, 2 * free);
    return (
        <View style={{ gap: MAP.manyRowGap }}>
            {bands.map(band => (
                <View key={band[0]!.page.name} style={{ flexDirection: 'row', alignItems: 'flex-start', gap }}>
                    {/* A large one is two small ones and the gap between them. */}
                    {band.map(feature => <View key={feature.page.name} style={{ flexGrow: 2, flexShrink: 0, flexBasis: gap, minWidth: 0 }}><Tile feature={feature} context={context} /></View>)}
                    {band === last && free > 0 ? (
                        <View style={{ flexGrow: free, flexShrink: 0, flexBasis: gap * (free - 1), minWidth: 0, gap: MAP.manyRowGap }}>
                            {chunk(beside, free).map(row => <TileRow key={row[0]!.page.name} features={row} places={free} small gap={gap} context={context} />)}
                        </View>
                    ) : null}
                </View>
            ))}
            {chunk(calm.slice(beside.length), 2 * columns).map(row => <TileRow key={row[0]!.page.name} features={row} places={2 * columns} small gap={gap} context={context} />)}
        </View>
    );
}

function Section({ title, phone, children }: Readonly<{ title?: string; phone: boolean; children: ReactNode }>): ReactElement {
    return (
        <View role="group" {...(title === undefined ? {} : { 'aria-label': title })} style={{ marginTop: phone ? MAP.phone.sectionGap : MAP.sectionGap, gap: MAP.headingGap }}>
            {title === undefined ? null : <HappierHeading level={2}>{title}</HappierHeading>}
            {children}
        </View>
    );
}

function Group({ group, many, columns, context }: Readonly<{ group: AppMapGroup; many: boolean; columns: number; context: TileContext }>): ReactElement {
    const features = context.quiet ? group.features : [...group.features].sort(bySay);
    const { phone } = context;
    let body: ReactNode;
    if (!many) {
        body = phone ? <PhoneRows features={features} context={context} /> : <View style={{ gap: MAP.rowGap }}>
            {chunk(features, columns).map(row => <TileRow key={row[0]!.page.name} features={row} places={columns} gap={MAP.columnGap} context={context} />)}
        </View>;
    } else {
        const loud: AppFeature[] = [];
        const calm: AppFeature[] = [];
        for (const feature of features) (speaks(sayOf(feature), context.quiet) ? loud : calm).push(feature);
        body = !phone ? <ManyRows loud={loud} calm={calm} columns={columns} context={context} /> : <View style={{ gap: MAP.phone.rowGap }}>
            {loud.length === 0 ? null : <PhoneRows features={loud} context={context} />}
            {calm.length === 0 ? null : (
                <ScrollArea horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -HAPPIER_PAGE_METRICS.sheetInsetPx }}
                    contentContainerStyle={{ gap: MAP.phone.stripGap, paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx }}>
                    {calm.map(feature => <View key={feature.page.name} style={{ width: MAP.phone.stripPx }}><Tile feature={feature} small context={context} /></View>)}
                </ScrollArea>
            )}
        </View>;
    }
    return <Section title={group.name} phone={phone}>{body}</Section>;
}

function NotReached({ features, context }: Readonly<{ features: readonly AppFeature[]; context: TileContext }>): ReactElement {
    const t = usePluginTranslation();
    const nameOf = useFeatureName(context);
    const { phone } = context;
    return (
        <Section title={t('plugins.qa.map.notReached', 'Not reached')} phone={phone}>
            {features.map(feature => (
                <HappierPressable key={feature.page.name} onPress={() => context.onOpen(feature)} testID={`qa.map.${feature.page.name}`}
                    accessibilityLabel={[nameOf(feature), feature.page.notReached].filter(Boolean).join(', ')} controlRef={keepControl(context.controls, feature.page.name)}>
                    {({ hovered, focused, pressed }) => (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}>
                            <View style={{ width: phone ? MAP.phone.notReachedPx : MAP.notReachedPx }}>
                                <AppPicture feature={feature} pictures={context.pictures} size="tile" phone={phone} hovered={hovered} focused={focused} pressed={pressed} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <HappierText variant="label" tone="neutral">{feature.page.title}</HappierText>
                                <HappierText variant="body" tone="secondary">{capitalised(feature.page.notReached ?? '', context.clock.locale)}</HappierText>
                                <Line feature={feature} context={context} />
                            </View>
                        </View>
                    )}
                </HappierPressable>
            ))}
        </Section>
    );
}

/** What is true for how many, in one sentence. Pressing a part of it leaves only those; pressing it again shows all. */
function Sentence({ map, clock, only, onOnly, retry, resultsComplete, reading }: Readonly<{
    map: AppMap; clock: AppMapClock; resultsComplete: boolean; reading: boolean; only: AppFeatureSay | null; onOnly: (say: AppFeatureSay | null) => void; retry: ReactNode;
}>): ReactElement {
    const t = usePluginTranslation();
    const { colors } = usePluginTheme();
    return (
        <View style={{ maxWidth: MAP.sentenceWidthPx }} testID="qa.map.sentence">
            <HappierText variant="lead" tone="secondary">
                {mapSentence(t, map, clock, resultsComplete).map(({ text, say }) => say === undefined ? text : (
                    <HappierPressable key={say} selected={only === say} onPress={() => onOnly(only === say ? null : say)} testID={`qa.map.only.${say}`}
                        hitReach={{ left: 0, right: 0 }}
                        style={({ hovered, focused }) => ({ borderBottomWidth: 1, borderBottomColor: only === say ? 'transparent' : hovered ? colors.text : colors.mutedText,
                            borderRadius: only === say || focused ? 6 : 0, ...(only === say ? { backgroundColor: colors.control, boxShadow: `0 0 0 5px ${colors.control}` } : {}),
                            ...(focused ? { outlineWidth: 2, outlineStyle: 'solid', outlineColor: colors.focus, outlineOffset: 3 } : {}) })}>
                        <HappierText variant="lead" emphasis="medium" tone="neutral">{text}</HappierText>
                    </HappierPressable>
                ))}
                {resultsComplete || reading ? null : <>{' '}{t('plugins.qa.needs.incompleteAlone', 'Not every result was read, so a test may need you.')}</>}
                {retry ? <>{' '}{retry}</> : null}
            </HappierText>
        </View>
    );
}

export type AppMapViewProps = Readonly<{
    /** The last map that was read. */
    map: AppMap | undefined;
    read: AppMapRead;
    /** The Project the map belongs to, by its name. */
    project: string;
    pictures: AppPictures;
    /** Some of the Project's tests couldn't be read, so the sentence may still change. */
    testsPartial: boolean;
    resultsComplete: boolean;
    /** Results are still on their way, so a missing one says nothing yet. */
    reading: boolean;
    clock: AppMapClock;
    phone: boolean;
    query: string;
    only: AppFeatureSay | null;
    onOnly: (say: AppFeatureSay | null) => void;
    onShowAll: () => void;
    onOpen: (feature: AppFeature) => void;
    /** The feature whose page was just closed: focus goes back to it. */
    returnTo: string | undefined;
    onRetry: () => void;
    onMakeMap?: () => void;
    onGoAgain?: () => void;
}>;

/** What the app can do, each thing as a picture of its real screen. */
export function AppMapView(props: AppMapViewProps): ReactElement {
    const t = usePluginTranslation();
    const theme = usePluginTheme();
    const { map, phone, project, returnTo } = props;
    const [wide, onLayout] = useRoom(MAP.wideFromPx, true);
    const controls = useRef(new Map<string, HappierFocusable>()).current;
    useEffect(() => { if (returnTo !== undefined) controls.get(returnTo)?.focus?.(); }, [controls, returnTo]);

    const retryLabel = t('plugins.qa.action.retry', 'Try again');
    const action = { label: retryLabel, onPress: props.onRetry };
    const trouble = props.read === 'offline' ? <SurfaceState kind="warning" size="line" testID="qa.map.offline" action={action}
        title={t('plugins.qa.map.state.offline', 'Your app can’t be read while the computer with {project} is offline.', { project })} />
        : props.read === 'no_checkout' ? <SurfaceState kind="warning" size="line" testID="qa.map.noCheckout"
            title={t('plugins.qa.map.state.noCheckout', 'Your app can’t be shown, because no computer has the folder of {project}.', { project })} />
            : props.read === 'not_answered' ? <SurfaceState kind="error" size="line" testID="qa.map.notAnswered" action={action}
                title={t('plugins.qa.map.state.notAnswered', 'The computer with {project} didn’t give QA its files, so Your app can’t be shown.', { project })} />
            : props.read === 'unreadable' ? <SurfaceState kind="error" size="line" testID="qa.map.unreadable" action={action}
                title={t('plugins.qa.map.state.unreadable', 'The files of {project} couldn’t be read, so Your app can’t be shown.', { project })} /> : null;
    const columns = wide ? 3 : 2;

    let body: ReactNode = null;
    if (map === undefined) {
        body = trouble !== null || props.read !== 'loading' ? null : (
            <View style={{ flexDirection: 'row', gap: phone ? MAP.phone.columnGap : MAP.columnGap }} testID="qa.map.loading"
                role="status" aria-label={t('plugins.qa.map.state.loading', 'Reading your app')}>
                {Array.from({ length: phone ? 2 : columns }, (_, index) => <View key={index} style={{ flex: 1, minWidth: 0, gap: 9 }}>
                    <View style={{ aspectRatio: 1.6 }}><HappierSkeletonBlock color={theme.colors.control} width="100%" height={0} radius={12} style={{ height: '100%' }} /></View>
                    <HappierSkeletonBlock color={theme.colors.control} width="55%" height={14} radius={4} />
                </View>)}
            </View>
        );
    } else if (map.groups.length === 0 && map.notReached.length === 0) {
        body = map.unreadable > 0 ? null : <SurfaceState kind="empty" placement="start" testID="qa.map.empty"
            title={t('plugins.qa.map.empty', 'Nobody has gone through your app yet')}
            description={t('plugins.qa.map.empty.description', 'Everything it can do stands here as a picture, with the tests that check it.')}
            {...(props.onMakeMap ? { action: { label: t('plugins.qa.map.make', 'See what your app can do'), onPress: props.onMakeMap, testID: 'qa.map.empty.make' } } : {})} />;
    } else {
        const words = props.query.trim().toLocaleLowerCase();
        // A part of the sentence that is true for nobody any more can't be pressed again, so it narrows nothing either.
        const only = featuresOf(map).some(feature => sayOf(feature) === props.only) ? props.only : null;
        const keep = (feature: AppFeature) => (words === '' || feature.page.title.toLocaleLowerCase().includes(words)) && (only === null || sayOf(feature) === only);
        const groups = map.groups.map(group => ({ ...group, features: group.features.filter(keep) })).filter(group => group.features.length > 0);
        const missed = map.notReached.filter(keep);
        const many = groups.reduce((sum, group) => sum + group.features.length, 0) >= MAP.manyFrom;
        const context: TileContext = { clock: props.clock, quiet: isQuiet(map), phone, pictures: props.pictures, onOpen: props.onOpen, controls };
        body = groups.length === 0 && missed.length === 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 4 }} testID="qa.map.noMatch" role="status">
                <View style={{ flexGrow: 1, flexShrink: 1 }}>
                    <HappierText variant="body" tone="secondary">{t('plugins.qa.map.noMatch', 'Nothing in your app is called “{query}”.', { query: props.query.trim() })}</HappierText>
                </View>
                <QuietLink label={t('plugins.qa.map.showAll', 'Show all')} onPress={props.onShowAll} testID="qa.map.showAll" />
            </View>
        ) : <>
            <Sentence map={map} clock={props.clock} only={only} onOnly={props.onOnly} resultsComplete={props.resultsComplete} reading={props.reading}
                retry={props.testsPartial ? <QuietLink label={retryLabel} onPress={props.onRetry} testID="qa.map.testsRetry" /> : null} />
            {groups.map((group, index) => <Group key={group.name ?? `group:${index}`} group={group} many={many} columns={columns} context={context} />)}
            {missed.length === 0 ? null : <NotReached features={missed} context={context} />}
            {map.changed || props.onGoAgain ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 4, marginTop: MAP.footGap }}>
                    {map.changed ? <HappierText variant="body" tone="secondary" testID="qa.map.changed">{changedWords(t, map.changed, props.clock)}</HappierText> : null}
                    {props.onGoAgain ? <QuietLink label={t('plugins.qa.map.goAgain', 'Go through it again')} onPress={props.onGoAgain} testID="qa.map.goAgain" /> : null}
                </View>
            ) : null}
        </>;
    }
    const lostFile = map?.unreadable === 1 ? map.unreadableFiles?.[0] : undefined;
    const lost = map === undefined || map.unreadable === 0 ? null : <SurfaceState kind="warning" size="line" testID="qa.map.lost"
        description={[lostFile ? undefined : map.unreadableFiles?.join(', '),
            map.groups.length + map.notReached.length > 0 ? t('plugins.qa.map.lostOthers', 'The others are shown') : undefined].filter(Boolean).join(' · ') || undefined} action={action}
        title={lostFile ? t('plugins.qa.map.lostNamed', '{file} couldn’t be read', { file: lostFile })
            : map.unreadable === 1 ? t('plugins.qa.map.lostOne', '1 page of your app couldn’t be read')
            : t('plugins.qa.map.lost', '{count} pages of your app couldn’t be read', { count: map.unreadable })} />;
    return (
        <ContentInset>
            <View onLayout={onLayout} style={{ paddingTop: phone ? MAP.phone.sentenceGap : MAP.sentenceGap }} testID="qa.map">
                {trouble || lost ? <View style={{ gap: 6, marginBottom: body === null ? 0 : MAP.troubleGap }}>{trouble}{lost}</View> : null}
                {body}
            </View>
        </ContentInset>
    );
}

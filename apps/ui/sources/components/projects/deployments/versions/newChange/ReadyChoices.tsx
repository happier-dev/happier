import * as React from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import type { DeploymentChangeView, DeploymentVersionView } from '../deploymentVersionViews';
import { VersionBadge } from '../VersionBadge';
import { VersionPicture } from '../VersionPicture';
import { changeTitle, versionValueWords } from '../versionWords';
import type { FinishedDesign } from './useFinishedDesigns';

export type ReadyChange = Readonly<{ change: DeploymentChangeView; version: DeploymentVersionView }>;

/** Changes of one Environment that could be tested as they are: two or more versions, and no test yet. */
export function readyChanges(changes: readonly DeploymentChangeView[], environmentId: string): readonly ReadyChange[] {
    return changes.flatMap((change) => {
        const version = change.environments.find((candidate) => candidate.environmentId === environmentId);
        return version && version.test === null && version.choices.length > 1 ? [{ change, version }] : [];
    });
}

/** The texts and numbers the website already asks for. */
export function askedValues(changes: readonly DeploymentChangeView[], environmentId: string): readonly ReadyChange[] {
    return changes.flatMap((change) => {
        const version = change.environments.find((candidate) => candidate.environmentId === environmentId);
        const kind = version?.choices[0]?.value.kind;
        return version && (kind === 'text' || kind === 'number') ? [{ change, version }] : [];
    });
}

const PHONE_COLUMN_PX = 640;
const PICTURES_WIDTH_PX = 336;
const CARD_GAP_PX = 12;
/** Numbers take turns between two colours; words stand on paper. The tiles are pictures, so they stay as they are in dark. */
const NUMBER_TONES = [{ paper: '#e8b088', ink: '#38281f' }, { paper: '#b5c3d6', ink: '#38281f' }] as const;
const WORDS_TONE = { paper: '#ebe3d6', ink: '#38281f' } as const;

function useMeasuredWidth() {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    return { onLayout, wide: width >= PHONE_COLUMN_PX, half: Math.floor((width - CARD_GAP_PX) / 2) };
}

export type UseReadyShown = (entry: ReadyChange) => ReadyChange['version'];
const asItIs: UseReadyShown = (entry) => entry.version;

/** What waits already: its versions beside each other, one press from the start of a test. */
export const ReadyTests = React.memo(function ReadyTests({ ready, designs, useShown = asItIs, onStart, onBuild }: Readonly<{
    ready: readonly ReadyChange[];
    /** Pictures of a change that lies over the live page; read while its row is on screen. */
    useShown?: UseReadyShown;
    /** Finished designs. An agent still has to build one before visitors can get it. */
    designs: readonly FinishedDesign[];
    onStart: (entry: ReadyChange) => void;
    onBuild: (designId: string) => void;
}>) {
    const { onLayout, wide } = useMeasuredWidth();
    if (ready.length === 0 && designs.length === 0) return <Text variant="body" style={styles.none}>{t('pageChanges.nothingReady')}</Text>;
    return (
        <View style={styles.sections} onLayout={onLayout}>
            {ready.length > 0 ? (
                <Section title={t('pageChanges.readyToStart')}>{ready.map((entry) => <ReadyRow key={entry.change.key} entry={entry} useShown={useShown} wide={wide} onStart={onStart} />)}</Section>
            ) : null}
            {designs.length > 0 ? (
                <Section title={t('pageChanges.builtFirst')}>{designs.map((design) => (
                    <Row key={design.id} testID={`new-change.design.${design.id}`} wide={wide} title={design.title} sentence={t('pageChanges.designFrom', { when: formatRelativeTime(design.updatedAt) })} onPress={() => onBuild(design.id)}
                        icon={design.pictureUris.length > 0 ? undefined : 'pencil-simple'}>
                        {design.pictureUris.map((uri, index) => (
                            <View key={index} style={styles.picture}><VersionPicture version={{ value: { kind: 'text', text: design.title }, picture: { uri } }} heightPx={design.pictureUris.length > 2 ? 78 : 120} /></View>
                        ))}
                    </Row>
                ))}</Section>
            ) : null}
        </View>
    );
});

function ReadyRow({ entry, useShown, wide, onStart }: Readonly<{ entry: ReadyChange; useShown: UseReadyShown; wide: boolean; onStart: (entry: ReadyChange) => void }>) {
    const { choices } = useShown(entry);
    const pictured = choices.some((choice) => choice.picture);
    return (
        <Row testID={`new-change.ready.${entry.change.key}`} wide={wide} title={changeTitle(entry.change)} sentence={entry.change.sentence} onPress={() => onStart(entry)}>
            {choices.slice(0, 3).map((choice, index) => (
                <View key={choice.id} style={styles.picture}>
                    <VersionPicture version={choice} heightPx={pictured ? (choices.length > 2 ? 78 : 120) : 96} />
                    {pictured ? <View style={styles.badge}><VersionBadge original={choice.original} index={index} /></View> : null}
                </View>
            ))}
        </Row>
    );
}

function numbersBefore(values: readonly ReadyChange[], index: number): number {
    return values.slice(0, index).filter((entry) => entry.version.choices[0]?.value.kind === 'number').length;
}

/** The value itself is the picture: it is what the person came to change. */
export const ValueChoice = React.memo(function ValueChoice({ values, wish, onWish, onOpen, onAsk }: Readonly<{
    values: readonly ReadyChange[];
    /** Which value to make, as typed so far. */
    wish: string;
    onWish: (wish: string) => void;
    onOpen: (entry: ReadyChange) => void;
    onAsk: (wish: string) => void;
}>) {
    const { onLayout, wide, half } = useMeasuredWidth();
    const ask = () => { if (wish.trim()) onAsk(wish.trim()); };
    return (
        <View style={[styles.sections, styles.valueSections]} onLayout={onLayout}>
            {values.length > 0 ? <View style={styles.grid}>{values.map((entry, index) => {
                const now = entry.version.choices[0]!;
                return <ValueCard key={entry.change.key} testID={`new-change.value.${entry.change.key}`} width={wide ? half : undefined} title={changeTitle(entry.change)} value={now.value} tone={now.value.kind === 'number' ? NUMBER_TONES[numbersBefore(values, index) % NUMBER_TONES.length]! : WORDS_TONE} onPress={() => onOpen(entry)} />;
            })}</View> : null}
            <View>
                {values.length > 0 ? <Text variant="title" emphasis="semiBold" style={styles.title} accessibilityRole="header">{t('pageChanges.anotherValue')}</Text> : null}
                <Text variant="body" style={styles.words}>{t('pageChanges.anotherValueBody')}</Text>
                <View style={[styles.ask, wide ? null : styles.askNarrow]}>
                    <View style={wide ? styles.askField : null}><FieldTextInput testID="new-change.value-wish" value={wish} onChangeText={onWish} onSubmitEditing={ask}
                        accessibilityLabel={t('pageChanges.firstValue')} placeholder={t('pageChanges.anotherValuePlaceholder')} /></View>
                    <RoundButton testID="new-change.value-ask" size={wide ? 'normal' : 'sheet'} display="secondary" title={t('pageChanges.letAgent')} disabled={!wish.trim()} onPress={ask} />
                </View>
            </View>
        </View>
    );
});

function Section({ title, children }: React.PropsWithChildren<Readonly<{ title: string }>>) {
    return <View><Text variant="heading" emphasis="semiBold" style={styles.sectionTitle} accessibilityRole="header">{title}</Text><View style={styles.rows}>{children}</View></View>;
}

/** The versions first, then what it is. Above each other on a phone. */
function Row({ title, sentence, onPress, children, icon, testID, wide }: React.PropsWithChildren<Readonly<{ title: string; sentence: string | null; onPress: () => void; icon?: IconName; testID: string; wide: boolean }>>) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={[title, sentence].filter(Boolean).join('. ')} onPress={onPress}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, wide || icon ? styles.rowWide : styles.rowNarrow, hovered ? styles.hovered : null]}>
            {icon ? <View style={styles.mark}><Icon name={icon} size={20} color={theme.colors.text.primary} /></View> : <View style={[styles.pictures, wide ? styles.picturesWide : null]}>{children}</View>}
            <View style={styles.foot}>
                <View style={styles.cardWords}>
                    <Text variant="label" emphasis="semiBold" style={styles.name} numberOfLines={2}>{title}</Text>
                    {sentence ? <Text variant="body" style={styles.words} numberOfLines={2}>{sentence}</Text> : null}
                </View>
                <Icon name="caret-right" size={16} color={theme.colors.text.secondary} />
            </View>
        </Pressable>
    );
}

function ValueCard({ title, value, tone, onPress, width, testID }: Readonly<{ title: string; value: ReadyChange['version']['choices'][number]['value']; tone: Readonly<{ paper: string; ink: string }>; onPress: () => void; width: number | undefined; testID: string }>) {
    const { theme } = useUnistyles();
    const now = t('pageChanges.valueNow', { value: value.kind === 'text' ? t('pageChanges.quoted', { text: value.text }) : versionValueWords(value) });
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${title}. ${now}`} onPress={onPress}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.valueCard, { width: width ?? '100%' }, hovered ? styles.hovered : null]}>
            <View style={width ? styles.valuePicture : styles.valuePicturePhone}><VersionPicture version={{ value, picture: null }} heightPx={width ? 86 : 71} tone={tone} /></View>
            <View style={styles.cardWords}>
                <Text variant="label" emphasis="semiBold" style={styles.name} numberOfLines={2}>{title}</Text>
                <Text variant="body" style={styles.words} numberOfLines={2}>{now}</Text>
            </View>
            <Icon name="caret-right" size={16} color={theme.colors.text.secondary} />
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    sections: { width: '100%', maxWidth: 820, alignSelf: 'center', gap: 34, paddingBottom: theme.space.s40 },
    valueSections: { gap: theme.space.s24 },
    sectionTitle: { color: theme.colors.text.primary, marginBottom: theme.space.s12 },
    rows: { gap: CARD_GAP_PX },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: CARD_GAP_PX },
    row: { borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    rowWide: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24, padding: theme.space.s14, paddingRight: 18 },
    rowNarrow: { gap: theme.space.s12, padding: theme.space.s12 },
    hovered: { boxShadow: '0 8px 26px rgba(40, 25, 10, 0.1)' },
    pictures: { flexDirection: 'row', gap: theme.space.s8 },
    picturesWide: { width: PICTURES_WIDTH_PX },
    picture: { flex: 1, minWidth: 0 },
    badge: { position: 'absolute', left: 6, bottom: 6, borderRadius: 7, backgroundColor: theme.colors.edge.cardFill },
    mark: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset, marginRight: -8 },
    foot: { flexGrow: 1, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    cardWords: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    valueCard: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, padding: theme.space.s14, paddingRight: 18, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    valuePicture: { width: 116 },
    valuePicturePhone: { width: 96 },
    name: { color: theme.colors.text.primary, fontSize: 16, lineHeight: 22, letterSpacing: -0.2 },
    title: { color: theme.colors.text.primary },
    words: { color: theme.colors.text.secondary },
    none: { color: theme.colors.text.secondary, paddingVertical: theme.space.s24, textAlign: 'center' },
    ask: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginTop: theme.space.s12, maxWidth: 620 },
    askNarrow: { flexDirection: 'column', alignItems: 'stretch' },
    askField: { flex: 1, minWidth: 0 },
}));

import * as React from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentChangeView, DeploymentVersionView } from '../deploymentVersionViews';
import { VersionPicture } from '../VersionPicture';
import { changeTitle, versionValueWords } from '../versionWords';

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

const TWO_COLUMNS_PX = 640;
const LYING_PICTURE_PX = 84;
const CARD_GAP_PX = 16;

function useColumns() {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    return { onLayout, item: { width: width >= TWO_COLUMNS_PX ? Math.floor((width - CARD_GAP_PX) / 2) : '100%' as const } };
}

/** What waits already: two versions beside each other, one press from the start of a test. */
export const ReadyTests = React.memo(function ReadyTests({ ready, designs, onStart, onBuild }: Readonly<{
    ready: readonly ReadyChange[];
    /** Finished designs. An agent still has to build one before visitors can get it. */
    designs: readonly Readonly<{ id: string; title: string; pictureUri: string | null }>[];
    onStart: (entry: ReadyChange) => void;
    onBuild: (designId: string) => void;
}>) {
    const { onLayout, item } = useColumns();
    if (ready.length === 0 && designs.length === 0) return <Text variant="body" style={styles.none}>{t('pageChanges.nothingReady')}</Text>;
    return (
        <View style={styles.sections} onLayout={onLayout}>
            {ready.length > 0 ? (
                <View style={styles.section}>
                    <Text variant="heading" emphasis="semiBold" style={styles.title} accessibilityRole="header">{t('pageChanges.readyToStart')}</Text>
                    <View style={styles.grid}>{ready.map((entry) => (
                        <Card key={entry.change.key} testID={`new-change.ready.${entry.change.key}`} style={item} title={changeTitle(entry.change)} sentence={entry.change.sentence} onPress={() => onStart(entry)}>
                            {entry.version.choices.slice(0, 3).map((choice) => <View key={choice.id} style={styles.picture}><VersionPicture version={choice} heightPx={entry.version.choices.some((known) => known.picture) ? 132 : 96} /></View>)}
                        </Card>
                    ))}</View>
                </View>
            ) : null}
            {designs.length > 0 ? (
                <View style={styles.section}>
                    <Text variant="heading" emphasis="semiBold" style={styles.title} accessibilityRole="header">{t('pageChanges.builtFirst')}</Text>
                    <View style={styles.grid}>{designs.map((design) => (
                        <Card key={design.id} testID={`new-change.design.${design.id}`} style={item} lying title={design.title} sentence={null} onPress={() => onBuild(design.id)}>
                            <View style={styles.picture}><VersionPicture version={{ value: { kind: 'text', text: design.title }, picture: design.pictureUri ? { uri: design.pictureUri } : null }} heightPx={LYING_PICTURE_PX} /></View>
                        </Card>
                    ))}</View>
                </View>
            ) : null}
        </View>
    );
});

/** The value itself is the picture: it is what the person came to change. */
export const ValueChoice = React.memo(function ValueChoice({ values, wish, onWish, onOpen, onAsk }: Readonly<{
    values: readonly ReadyChange[];
    /** Which value to make, as typed so far. */
    wish: string;
    onWish: (wish: string) => void;
    onOpen: (entry: ReadyChange) => void;
    onAsk: (wish: string) => void;
}>) {
    const { onLayout, item } = useColumns();
    const ask = () => { if (wish.trim()) onAsk(wish.trim()); };
    return (
        <View style={styles.sections} onLayout={onLayout}>
            {values.length > 0 ? <View style={styles.grid}>{values.map((entry) => {
                const now = entry.version.choices[0]!;
                return (
                    <Card key={entry.change.key} testID={`new-change.value.${entry.change.key}`} style={item} lying title={changeTitle(entry.change)}
                        sentence={t('pageChanges.valueNow', { value: versionValueWords(now.value) })} onPress={() => onOpen(entry)}>
                        <View style={styles.picture}><VersionPicture version={{ value: now.value, picture: null }} heightPx={LYING_PICTURE_PX} /></View>
                    </Card>
                );
            })}</View> : null}
            <View style={styles.section}>
                <Text variant="heading" emphasis="semiBold" style={styles.title} accessibilityRole="header">{t(values.length > 0 ? 'pageChanges.anotherValue' : 'pageChanges.firstValue')}</Text>
                <Text variant="body" style={styles.words}>{t('pageChanges.anotherValueBody')}</Text>
                <View style={styles.ask}>
                    <View style={styles.askField}><FieldTextInput testID="new-change.value-wish" value={wish} onChangeText={onWish} onSubmitEditing={ask}
                        accessibilityLabel={t('pageChanges.anotherValue')} placeholder={t('pageChanges.anotherValuePlaceholder')} /></View>
                    <RoundButton testID="new-change.value-ask" size="normal" title={t('pageChanges.letAgent')} disabled={!wish.trim()} onPress={ask} />
                </View>
            </View>
        </View>
    );
});

/** Two versions stand above their words; one picture lies beside them. */
function Card({ title, sentence, onPress, children, style, testID, lying = false }: React.PropsWithChildren<Readonly<{ lying?: boolean; title: string; sentence: string | null; onPress: () => void; style: object; testID: string }>>) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={[title, sentence].filter(Boolean).join('. ')} onPress={onPress}
            style={({ hovered }: { hovered?: boolean }) => [styles.card, lying ? styles.cardLying : null, style, hovered ? styles.cardHovered : null]}>
            <View style={[styles.pictures, lying ? styles.picturesLying : null]}>{children}</View>
            <View style={[styles.cardFoot, lying ? styles.footLying : null]}>
                <View style={styles.cardWords}>
                    <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={2}>{title}</Text>
                    {sentence ? <Text variant="body" style={styles.words} numberOfLines={2}>{sentence}</Text> : null}
                </View>
                <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    sections: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
    section: { gap: theme.space.s10 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: CARD_GAP_PX },
    card: { borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, padding: theme.space.s14, gap: theme.space.s14 },
    cardHovered: { borderColor: theme.colors.text.tertiary },
    pictures: { flexDirection: 'row', gap: theme.space.s8 },
    picture: { flex: 1, minWidth: 0 },
    cardLying: { flexDirection: 'row', alignItems: 'center' },
    picturesLying: { width: 124 },
    footLying: { flex: 1, minWidth: 0 },
    cardFoot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: theme.space.s4 },
    cardWords: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    title: { color: theme.colors.text.primary },
    words: { color: theme.colors.text.secondary },
    none: { color: theme.colors.text.secondary, paddingVertical: theme.space.s24 },
    ask: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, marginTop: theme.space.s4 },
    askField: { flexGrow: 1, flexBasis: 260, minWidth: 0 },
}));

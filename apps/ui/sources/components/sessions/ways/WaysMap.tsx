import * as React from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

const MORE_HEIGHT_PX = 44;

/** One place it may look. */
export type WaysPlace = Readonly<{
    id: string;
    icon: React.ReactNode;
    name: string;
    /** Its name inside a sentence, where another place is called the same. */
    said?: string;
    detail: string;
    /** The account it is read with, and whose that is. */
    account?: string;
    chosen: boolean;
    /** What became of reading it, once it was asked for. */
    read?: 'reading' | 'complete' | 'partial' | 'refused';
    /** Why it wasn't read, or can't be. */
    reason?: string;
    /** Absent while it can't be left out (the Session the question is about) or after it was read. */
    onChange?: (chosen: boolean) => void;
}>;

/** Whoever looks, and a line to every place it may look: solid to what was chosen, dotted to what stays closed. */
export function WaysMap({ testID, face, places, phone, more }: Readonly<{ testID: string; face: React.ReactNode; places: readonly WaysPlace[]; phone: boolean;
    /** Where further places come from. */
    more?: Readonly<{ title: string; onPress: () => void }> }>) {
    const { theme } = useUnistyles();
    const [box, setBox] = React.useState({ width: 0, height: 0 });
    const [centers, setCenters] = React.useState<Readonly<Record<string, number>>>({});
    const middle = box.height / 2;
    return <View testID={testID} style={styles.map}>
        <View style={[styles.face, phone ? styles.facePhone : null, more ? styles.aboveMore : null]} accessible={false} aria-hidden importantForAccessibility="no-hide-descendants">{face}</View>
        <View style={[phone ? styles.linesPhone : styles.lines, more ? styles.aboveMore : null]} aria-hidden pointerEvents="none"
            onLayout={({ nativeEvent: { layout } }) => setBox({ width: layout.width, height: layout.height })}>
            {box.width > 0 ? <Svg width={box.width} height={box.height}>
                {[...places].sort((a, b) => Number(a.chosen) - Number(b.chosen)).map((place) => {
                    const y = centers[place.id] ?? (places.indexOf(place) + 0.5) * box.height / places.length;
                    return <Path key={place.id} d={`M0 ${middle} C${box.width * 0.55} ${middle} ${box.width * 0.45} ${y} ${box.width} ${y}`} fill="none" strokeLinecap="round"
                        stroke={place.chosen ? theme.colors.text.primary : theme.colors.border.strong} strokeWidth={place.chosen ? 1.75 : 1.5}
                        {...(place.chosen ? {} : { strokeDasharray: '2 5' })} />;
                })}
            </Svg> : null}
        </View>
        <View style={styles.places}>{places.map(place => <View key={place.id} style={styles.slot}
            onLayout={({ nativeEvent: { layout } }) => setCenters(current => ({ ...current, [place.id]: layout.y + layout.height / 2 }))}>
            <PlaceRow testID={`${testID}.${place.id}`} place={place} />
        </View>)}
            {more ? <HappierPressable testID={`${testID}.more`} accessibilityRole="button" accessibilityLabel={more.title} onPress={more.onPress}
                style={({ focused }) => [styles.more, focusRingStyle({ focused, color: theme.colors.border.focus })]}>
                <View style={styles.icon}><Icon name="plus" size={18} color={theme.colors.text.secondary} /></View>
                <Text variant="body" style={styles.quiet}>{more.title}</Text>
            </HappierPressable> : null}
        </View>
    </View>;
}

function PlaceRow({ testID, place }: Readonly<{ testID: string; place: WaysPlace }>) {
    const { theme } = useUnistyles();
    const { chosen, onChange, read } = place;
    const body = <>
        <View style={[styles.icon, chosen ? null : styles.closed]}>{place.icon}</View>
        <View style={[styles.words, chosen ? null : styles.closed]}>
            <Text variant="label" emphasis="medium" numberOfLines={1}>{place.name}</Text>
            <Text variant="body" numberOfLines={1} style={styles.quiet}>{place.detail}</Text>
            {place.reason ? <Text testID={`${testID}.reason`} variant="meta" numberOfLines={3}>{place.reason}</Text> : null}
            {place.account ? <Text testID={`${testID}.account`} variant="meta" numberOfLines={2} style={styles.quiet}>{place.account}</Text> : null}
        </View>
        {read === 'reading' ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
            : read === 'refused' || read === 'partial' ? <Icon name="warning-circle" size={18} color={theme.colors.state.attention.foreground} />
                : <ListSelectionMark selected={chosen} />}
    </>;
    return onChange
        ? <HappierPressable testID={testID} accessibilityRole="checkbox" checked={chosen}
            accessibilityLabel={[place.name, place.detail, place.reason, place.account].filter(Boolean).join(', ')} onPress={() => onChange(!chosen)}
            style={({ focused }) => [styles.place, chosen ? styles.chosen : styles.open, focusRingStyle({ focused, color: theme.colors.border.focus })]}>{body}</HappierPressable>
        : <View testID={testID} style={[styles.place, chosen ? styles.chosen : styles.open]}>{body}</View>;
}

const styles = StyleSheet.create((theme) => ({
    map: { flexDirection: 'row', alignItems: 'stretch' },
    face: { width: 88, alignItems: 'center', justifyContent: 'center' },
    facePhone: { width: 60, alignItems: 'flex-start' },
    lines: { width: 92 },
    linesPhone: { width: 30 },
    places: { flex: 1, minWidth: 0 },
    slot: { flexGrow: 1 },
    place: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 54, marginVertical: 4, paddingHorizontal: 14, paddingVertical: 8, borderRadius: theme.borderRadius.xl },
    chosen: { backgroundColor: theme.colors.surface.selected },
    open: { borderWidth: 1, borderColor: theme.colors.border.default },
    // The last row leads elsewhere, so no line comes to it.
    more: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: MORE_HEIGHT_PX, paddingHorizontal: 14, borderRadius: theme.borderRadius.xl },
    aboveMore: { marginBottom: MORE_HEIGHT_PX },
    icon: { width: 20, alignItems: 'center' },
    closed: { opacity: 0.62 },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));

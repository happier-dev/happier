import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

/** One whole word, cell, clock or name on a pill's line. */
export type VoicePillItem = Readonly<{ key: string; node: React.ReactNode }>;

/** What a tight line shows: the room its hidden items leave empty, and whether its first item, the state's word, stands there. */
export type VoicePillFit = Readonly<{ sparePx: number; worded: boolean }>;

/** Below this a shortened state word says nothing ("M…"). */
const SHORTENED_WORD_LEAST_WIDTH_PX = 32;

/**
 * The one line of a Voice pill. What does not fit wraps out of sight, whole, last item first.
 *
 * In the title strip (`onFitChange`) the state's word is never cut: where it does not fit, its stand-in shows instead,
 * and the line reports the room nothing stands in, so the pill can close around what is left. The line itself keeps
 * that room, so what it reports never changes what fits. Elsewhere the first item may shorten.
 */
export function VoicePillLine(props: Readonly<{
    /** In reading order; the first is the state's word. */
    items: readonly VoicePillItem[];
    /** Takes the line where the word does not fit: one of `items` or a shorter word. */
    standIn?: VoicePillItem | null;
    height: number;
    gap: number;
    onFitChange?: (fit: VoicePillFit) => void;
    testID?: string;
}>): React.ReactElement {
    const { items, standIn, height, gap, onFitChange } = props;
    const fitted = onFitChange !== undefined;
    const [room, setRoom] = React.useState<number | null>(null);
    const [widths, setWidths] = React.useState<Readonly<Record<string, number>>>({});
    const measure = React.useCallback((key: string, width: number) => {
        setWidths(current => current[key] === width ? current : { ...current, [key]: width });
    }, []);
    const word = items[0];
    const wordWidth = word ? widths[word.key] : undefined;
    const measured = fitted && room !== null && wordWidth !== undefined;
    const worded = !measured || wordWidth <= room;
    const order = worded || !standIn ? items : [standIn, ...items.filter(item => item.key !== standIn.key)];

    let sparePx = 0;
    if (measured) {
        let used = 0;
        for (const [index, item] of order.entries()) {
            const end = used + (index > 0 ? gap : 0) + (widths[item.key] ?? 0);
            // Measured widths are whole pixels: each may be half a pixel off.
            if (end > room + (index > 0 ? (index + 2) / 2 : 0)) { sparePx = Math.max(0, room - used); break; }
            used = end;
        }
    }
    React.useLayoutEffect(() => { onFitChange?.({ sparePx, worded }); }, [onFitChange, sparePx, worded]);

    return (
        <View testID={props.testID} style={[styles.line, { gap, height }]}
            onLayout={fitted ? event => setRoom(event.nativeEvent.layout.width) : undefined}>
            {/* An empty first item, so that even the word can wrap away. */}
            <View style={{ height, marginEnd: -gap }} />
            {order.map(item => (
                <View key={item.key} style={[styles.item, { height }, item === word && !fitted ? styles.shortens : null]}
                    onLayout={fitted ? (event: LayoutChangeEvent) => measure(item.key, event.nativeEvent.layout.width) : undefined}>
                    {item.node}
                </View>
            ))}
        </View>
    );
}

const styles = StyleSheet.create({
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minWidth: 0, flexShrink: 1, overflow: 'hidden' },
    item: { justifyContent: 'center', flexShrink: 0 },
    shortens: { maxWidth: '100%', minWidth: SHORTENED_WORD_LEAST_WIDTH_PX, flexShrink: 1 },
});

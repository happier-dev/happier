import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable, happierFocusRingStyle } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';

export type ModalChoice = Readonly<{
    text: string;
    testID?: string;
    /** `cancel` reads quieter (regular weight); `quiet` is a disclosure (regular weight, secondary ink); `destructive` takes the danger ink. */
    role?: 'default' | 'cancel' | 'destructive' | 'quiet';
    onPress: () => void;
    disabled?: boolean;
    /** A choice that must read input before the dialog's own dismissal can race it (a prompt's confirm). */
    onPressIn?: () => void;
}>;

/**
 * The alert idiom's choices: full-bleed text rows under a hairline, two side by side, three or more
 * stacked in the caller's order (DESIGN-9 N33). The one owner for the web alert and prompt cards.
 * A pair whose label wraps beside the other ("Sign out everywhere" on a phone) stacks the way the
 * system alert does: the decision on top, Cancel last, each on one line. Once stacked it stays
 * stacked for the dialog's life, so the measurement cannot flip it back and forth.
 * Each choice is the shared pressable (focus ring, press lifecycle) drawn at the row's own height;
 * under a finger its hit area reaches the touch target above and below a side-by-side pair, and the
 * stacked rows, which tile their column, stay on their drawn boxes.
 */
export function ModalChoiceRow(props: Readonly<{ choices: readonly ModalChoice[] }>) {
    const { theme } = useUnistyles();
    const pair = props.choices.length === 2;
    const [pairWrapped, setPairWrapped] = React.useState(false);
    const labelHeights = React.useRef<number[]>([]);
    const column = props.choices.length > 2 || pairWrapped;
    // Side by side, a label taller than its neighbour has wrapped: one line is the shorter one's height.
    const measureLabel = (index: number, height: number) => {
        if (!pair || pairWrapped) return;
        labelHeights.current[index] = height;
        const [first, second] = labelHeights.current;
        if (first && second && Math.max(first, second) > Math.min(first, second) * 1.5) setPairWrapped(true);
    };
    const ordered = pairWrapped ? [...props.choices].reverse() : props.choices;
    return (
        <View style={[styles.container, column ? styles.column : styles.row]}>
            {ordered.map((choice, index) => (
                <React.Fragment key={props.choices.indexOf(choice)}>
                    {index > 0 ? <View style={column ? styles.separatorHorizontal : styles.separatorVertical} /> : null}
                    <HappierPressable
                        testID={choice.testID}
                        accessibilityLabel={choice.text}
                        onPressIn={choice.onPressIn}
                        onPress={choice.onPress}
                        disabled={choice.disabled}
                        // Choices are flush, so nothing reaches sideways; a stacked column is flush above and below too.
                        hitReach={column ? 0 : { left: 0, right: 0 }}
                        style={({ pressed, focused }) => [
                            styles.choice,
                            pressed ? styles.choicePressed : null,
                            happierFocusRingStyle({ visible: focused, color: theme.colors.border.focus, placement: 'inset' }),
                        ]}
                    >
                        <Text
                            variant="label"
                            onLayout={pair && !pairWrapped ? (event) => measureLabel(index, event.nativeEvent.layout.height) : undefined}
                            emphasis={choice.role === 'cancel' || choice.role === 'quiet' ? 'regular' : 'semiBold'}
                            style={[styles.text, choice.role === 'destructive' ? styles.destructiveText
                                : choice.role === 'quiet' ? styles.quietText : null]}
                        >
                            {choice.text}
                        </Text>
                    </HappierPressable>
                </React.Fragment>
            ))}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
    },
    row: {
        flexDirection: 'row',
    },
    column: {
        flexDirection: 'column',
    },
    choice: {
        flex: 1,
        paddingVertical: theme.space.s10,
        paddingHorizontal: theme.space.s12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    choicePressed: {
        backgroundColor: theme.colors.border.default,
    },
    separatorVertical: {
        width: 1,
        backgroundColor: theme.colors.border.default,
    },
    separatorHorizontal: {
        height: 1,
        backgroundColor: theme.colors.border.default,
    },
    text: {
        color: theme.colors.text.primary,
        textAlign: 'center',
        flexShrink: 1,
        paddingHorizontal: theme.space.s2,
    },
    quietText: {
        color: theme.colors.text.secondary,
    },
    destructiveText: {
        color: theme.colors.state.danger.textForeground,
    },
}));

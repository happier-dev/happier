import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { resolveStepTransitionDirection, StepTransitionFrame } from '@/components/ui/motion/StepTransitionFrame';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import { Text } from '@/components/ui/text/Text';

type Arrivals = Readonly<{ line: string; action: string; onAdd: () => void;
    /** What happens without it. The offer then stands as a card over a card walk; on its own it is one quiet line. */
    hint?: string }>;

export function OneByOneArrivals({ line, action, onAdd, hint, testID = 'one-by-one.arrived', actionTestID = 'one-by-one.add-arrived' }: Arrivals & Readonly<{ testID?: string; actionTestID?: string }>) {
    if (hint) return (
        <View testID={testID} accessibilityLiveRegion="polite" style={styles.arrivedCard}>
            <View style={styles.arrivedWords}>
                <Text variant="body" emphasis="semiBold">{line}</Text>
                <Text variant="body" style={styles.hint}>{hint}</Text>
            </View>
            <RoundButton testID={actionTestID} size="small" display="secondary" title={action} onPress={onAdd} />
        </View>
    );
    return (
        <View testID={testID} accessibilityLiveRegion="polite" style={styles.arrived}>
            <Text variant="meta" style={styles.arrivedLine}>{line}</Text>
            <TextLinkButton testID={actionTestID} size="meta" tone="strong" label={action} onPress={onAdd} />
        </View>
    );
}

/**
 * Going through several things one at a time: the one thing, and an offer for what came meanwhile, so nothing joins the
 * walk by itself. Right or Enter goes on, Left goes back and a host's own answers have their letters; a field being typed
 * in keeps its keys. How far, Previous, Skip, Next and the answers belong to the host's own head and foot.
 */
export function OneByOne(props: React.PropsWithChildren<Readonly<{
    /** The thing shown; a new one starts at its own top. */
    itemKey: string;
    /** Where the thing stands among them: going on enters from the right, going back from the left. */
    position: number;
    onNext: () => void;
    onPrevious?: () => void;
    /** The host's own answers by letter (web), `{ f: fix, d: later }`; the host draws each letter on its button with `KeyHint`. */
    keys?: Readonly<Record<string, () => void>>;
    arrived?: Arrivals;
}>>) {
    const { arrived, itemKey, position } = props;
    const [shown, setShown] = React.useState({ itemKey, position, direction: resolveStepTransitionDirection({ previousIndex: null, nextIndex: position }) });
    if (shown.itemKey !== itemKey) setShown({ itemKey, position, direction: resolveStepTransitionDirection({ previousIndex: shown.position, nextIndex: position }) });
    return (
        <View style={styles.walk}>
            <StoryDeckKeyboardShortcuts onAdvance={props.onNext} onBack={props.onPrevious} allowNavigationRepeat={false} keys={props.keys} />
            {arrived ? <OneByOneArrivals {...arrived} /> : null}
            <StepTransitionFrame transitionKey={itemKey} direction={shown.direction}>{props.children}</StepTransitionFrame>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    walk: { gap: theme.space.s16 },
    arrived: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    arrivedCard: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingLeft: theme.space.s14, paddingRight: theme.space.s8, paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.edge.default, backgroundColor: theme.colors.edge.cardFill },
    arrivedWords: { flex: 1, minWidth: 0 },
    hint: { color: theme.colors.text.secondary },
    arrivedLine: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
}));

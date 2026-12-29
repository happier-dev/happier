import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import { Text } from '@/components/ui/text/Text';

type Arrivals = Readonly<{ line: string; action: string; onAdd: () => void }>;

export function OneByOneArrivals({ line, action, onAdd }: Arrivals) {
    return (
        <View testID="one-by-one.arrived" accessibilityLiveRegion="polite" style={styles.arrived}>
            <Text variant="meta" style={styles.arrivedLine}>{line}</Text>
            <TextLinkButton testID="one-by-one.add-arrived" size="meta" tone="strong" label={action} onPress={onAdd} />
        </View>
    );
}

/**
 * Going through several things one at a time: the one thing, and an offer for what came meanwhile, so nothing joins the
 * walk by itself. Right or Enter goes on and Left goes back; a field being typed in keeps its keys. How far, Previous,
 * Skip and Next belong to the host's own head and foot.
 */
export function OneByOne(props: React.PropsWithChildren<Readonly<{
    /** The thing shown; a new one starts at its own top. */
    itemKey: string;
    onNext: () => void;
    onPrevious?: () => void;
    arrived?: Arrivals;
}>>) {
    const { arrived } = props;
    return (
        <View style={styles.walk}>
            <StoryDeckKeyboardShortcuts onAdvance={props.onNext} onBack={props.onPrevious} allowNavigationRepeat={false} />
            {arrived ? <OneByOneArrivals {...arrived} /> : null}
            <React.Fragment key={props.itemKey}>{props.children}</React.Fragment>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    walk: { gap: theme.space.s16 },
    arrived: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    arrivedLine: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
}));

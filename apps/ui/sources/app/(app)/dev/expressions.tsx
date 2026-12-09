import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ExpressionsSpecimen, type ExpressionsSpecimenState } from '@/components/dev/expressions/ExpressionsSpecimen';

const STATES: readonly ExpressionsSpecimenState[] = ['emoji', 'stickers', 'gifs', 'consent', 'noGifs', 'react', 'noPacks', 'postedGif'];

/** Dev-only: the Expression picker and a posted linked GIF in Design Lab 4's states, credential-free. */
export default function ExpressionsDevScreen() {
    const params = useLocalSearchParams<{ state?: string }>();
    const state = STATES.find((candidate) => candidate === params.state) ?? 'emoji';
    return (
        <View style={styles.container} testID="dev-expressions-screen">
            <ExpressionsSpecimen state={state} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: { flex: 1, backgroundColor: theme.colors.background.canvas },
}));

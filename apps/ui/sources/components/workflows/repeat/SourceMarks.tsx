import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { asIconName } from '@/components/ui/icons/asIconName';
import { Icon } from '@/components/ui/icons/Icon';
import type { RepeatResultSource } from './repeatResultSources';

/** One small mark for each kind of thing the work was given; their names stand in the window's own line. */
export function SourceMarks(props: Readonly<{ sources?: readonly RepeatResultSource[] }>) {
    const { theme } = useUnistyles();
    const icons = [...new Set((props.sources ?? []).map(source => asIconName(source.icon) ?? 'plug'))];
    if (icons.length === 0) return null;
    return <View style={styles.marks} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
        {icons.map(name => <Icon key={name} name={name} size={15} color={theme.colors.text.secondary} />)}
    </View>;
}

const styles = StyleSheet.create(() => ({ marks: { flexDirection: 'row', gap: 8 } }));

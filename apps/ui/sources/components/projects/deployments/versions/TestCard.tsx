import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { versionLetter } from './versionWords';

export const VERSION_COLUMN_PX = 48;
export const VERSION_COLUMN_PHONE_PX = 40;

/** One question about a test, with a column for each version. */
export function TestCard({ title, end, children, testID }: Readonly<{ title: string; end?: React.ReactNode; children: React.ReactNode; testID?: string }>) {
    return (
        <View testID={testID} style={styles.card}>
            <View style={styles.head}>
                <Text variant="label" emphasis="semiBold" style={styles.title} accessibilityRole="header">{title}</Text>
                {end}
            </View>
            {children}
        </View>
    );
}

/** The names of the columns: today's version, then a letter for each other one. */
export function VersionColumns({ label, choices, columnPx, replaced = false }: Readonly<{ label: string; choices: readonly DeploymentVersionChoiceView[]; columnPx: number; replaced?: boolean }>) {
    return (
        <View style={styles.columns}>
            <Text variant="meta" style={styles.label} numberOfLines={1}>{label}</Text>
            {choices.map((choice, index) => (
                <Text key={choice.id} variant="meta" style={[styles.column, { width: columnPx }]} numberOfLines={1}>
                    {choice.original ? t(replaced ? 'visitorVersions.before' : 'visitorVersions.today') : versionLetter(index)}
                </Text>
            ))}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    card: { minWidth: 0, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, paddingTop: theme.space.s12, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s10 },
    head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s10, minHeight: 32, marginBottom: theme.space.s6 },
    title: { color: theme.colors.text.primary },
    columns: { flexDirection: 'row', alignItems: 'center', minHeight: 28 },
    label: { flex: 1, color: theme.colors.text.secondary },
    column: { color: theme.colors.text.secondary, textAlign: 'right' },
}));

import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { VersionEffectNote } from './useVersionEffect';

export type VersionNote = Readonly<{ id: string; icon: IconName; text: string; action?: Readonly<{ label: string; onPress: () => void }> }>;

/** What is good to know below the versions: two beside each other where there is room. */
export const VersionNotes = React.memo(function VersionNotes({ notes }: Readonly<{ notes: readonly VersionNote[] }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.notes}>
            {notes.map((note) => (
                <View key={note.id} testID={`visitor-versions.note.${note.id}`} style={styles.note}>
                    <View style={styles.icon}><Icon name={note.icon} size={16} color={theme.colors.text.secondary} /></View>
                    <View style={styles.words}>
                        <Text variant="body" style={styles.text}>{note.text}</Text>
                        {note.action ? <TextLinkButton testID={`visitor-versions.note.${note.id}.action`} label={note.action.label} onPress={note.action.onPress} /> : null}
                    </View>
                </View>
            ))}
        </View>
    );
});

/** What came of a press that didn't go through at once, beside the thing that was pressed. */
export const VersionEffectLine = React.memo(function VersionEffectLine({ note, onOpenApproval, children }: Readonly<{
    note: VersionEffectNote | null;
    onOpenApproval?: (approvalId: string) => void;
    /** Ways to go on. */
    children?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    if (!note) return null;
    const approvalId = note.approvalId;
    return (
        <View testID="visitor-versions.effect" accessibilityLiveRegion="polite" style={styles.effect}>
            <View style={styles.icon}>
                <Icon name={note.tone === 'waits' ? 'clock' : 'warning-circle'} size={16}
                    color={note.tone === 'waits' ? theme.colors.text.secondary : theme.colors.state.warning.foreground} />
            </View>
            <View style={styles.words}>
                <Text variant="body" style={styles.effectText}>{note.text}</Text>
                {approvalId && onOpenApproval ? <TextLinkButton testID="visitor-versions.effect.approval" label={t('visitorVersions.openApproval')} onPress={() => onOpenApproval(approvalId)} /> : null}
                {children ? <View style={styles.ways}>{children}</View> : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    notes: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.s16, columnGap: theme.space.s40 },
    note: { flexDirection: 'row', gap: theme.space.s10, flexGrow: 1, flexShrink: 1, flexBasis: 300 },
    icon: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: theme.space.s2 },
    text: { color: theme.colors.text.secondary },
    effect: { flexDirection: 'row', gap: theme.space.s10, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s14, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    ways: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, paddingTop: theme.space.s8 },
    effectText: { color: theme.colors.text.primary },
}));

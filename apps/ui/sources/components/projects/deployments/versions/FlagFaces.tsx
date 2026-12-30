import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionAudienceView } from './deploymentVersionViews';

/** We, and the people and groups who get it by name; a press takes one out again. */
export const FlagFaces = React.memo(function FlagFaces({ audience, disabled, onRemove, onRemoveUs }: Readonly<{
    audience: DeploymentVersionAudienceView;
    disabled: boolean;
    onRemoveUs: () => void;
    onRemove: (kind: 'people' | 'groups', id: string) => void;
}>) {
    const { theme } = useUnistyles();
    const entries = [...(audience.us ? [{ kind: 'us' as const, id: 'us', name: t('visitorVersions.us') }] : []),
        ...audience.people.map((person) => ({ kind: 'people' as const, id: person.id, name: person.name ?? person.id })),
        ...audience.groups.map((group) => ({ kind: 'groups' as const, id: group.id, name: group.name }))];
    if (entries.length === 0) return null;
    return (
        <View testID="visitor-flag.chosen" style={styles.root}>
            {entries.map((entry) => (
                <Pressable key={`${entry.kind}:${entry.id}`} testID={`visitor-flag.chosen.${entry.id}`} disabled={disabled} accessibilityRole="button" accessibilityLabel={t('visitorVersions.takeOut', { name: entry.name })}
                    onPress={() => entry.kind === 'us' ? onRemoveUs() : onRemove(entry.kind, entry.id)} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.face, hovered ? styles.faceHovered : null]}>
                    {entry.kind === 'people' ? <Avatar id={entry.id} monogram={entry.name.slice(0, 1).toLocaleUpperCase()} size={20} /> : <Icon name="users" size={14} color={theme.colors.text.secondary} />}
                    <Text variant="body" style={styles.name} numberOfLines={1}>{entry.name}</Text>
                    <Icon name="x" size={11} color={theme.colors.text.secondary} />
                </Pressable>
            ))}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    face: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 30, maxWidth: '100%', paddingHorizontal: theme.space.s8, borderRadius: 15, backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.border.default },
    faceHovered: { borderColor: theme.colors.text.tertiary },
    name: { color: theme.colors.text.primary, flexShrink: 1, maxWidth: 170 },
}));

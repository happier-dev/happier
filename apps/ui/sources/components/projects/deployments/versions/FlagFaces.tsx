import * as React from 'react';
import { Pressable } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionAudienceView } from './deploymentVersionViews';

/** The people and groups who get it by name, beside us; a press takes one out again. */
export const FlagFaces = React.memo(function FlagFaces({ audience, disabled, phone, onRemove }: Readonly<{
    audience: DeploymentVersionAudienceView;
    disabled: boolean;
    phone: boolean;
    onRemove: (kind: 'people' | 'groups', id: string) => void;
}>) {
    const { theme } = useUnistyles();
    const entries = [...audience.people.map((person) => ({ kind: 'people' as const, id: person.id, name: person.name ?? person.id })),
        ...audience.groups.map((group) => ({ kind: 'groups' as const, id: group.id, name: group.name }))];
    return (
        <>
            {entries.map((entry) => (
                <Pressable key={`${entry.kind}:${entry.id}`} testID={`visitor-flag.chosen.${entry.id}`} disabled={disabled} accessibilityRole="button" accessibilityLabel={t('visitorVersions.takeOut', { name: entry.name })}
                    onPress={() => onRemove(entry.kind, entry.id)} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.face, hovered ? styles.faceHovered : null]}>
                    {entry.kind === 'people' ? <Avatar id={entry.id} monogram={entry.name.slice(0, 1).toLocaleUpperCase()} size={18} /> : <Icon name="users" size={14} color={theme.colors.text.secondary} />}
                    {phone ? null : <Text variant="body" style={styles.name} numberOfLines={1}>{entry.name}</Text>}
                    <Icon name="x" size={11} color={theme.colors.text.secondary} />
                </Pressable>
            ))}
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    face: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 26, maxWidth: '100%', paddingHorizontal: theme.space.s8, borderRadius: 13, backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.border.default },
    faceHovered: { borderColor: theme.colors.text.tertiary },
    name: { color: theme.colors.text.primary, flexShrink: 1, maxWidth: 170 },
}));

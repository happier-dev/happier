import * as React from 'react';
import { Pressable } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { visitorSelectionKey } from './deploymentVersionAudienceRules';
import type { DeploymentVersionAudienceView } from './deploymentVersionViews';
import { conditionWords, sentenceStart } from './versionWords';

/** The people, groups and chosen visitors who get it, beside us; a press takes one out again. */
export const FlagFaces = React.memo(function FlagFaces({ audience, disabled, phone, onRemove }: Readonly<{
    audience: DeploymentVersionAudienceView;
    disabled: boolean;
    phone: boolean;
    /** Takes who stays. */
    onRemove: (audience: DeploymentVersionAudienceView) => void;
}>) {
    const { theme } = useUnistyles();
    const { people, groups, visitors = [], restricted = [] } = audience;
    const entries = [...people.map((person) => ({ kind: 'people', id: person.id, name: person.name ?? person.id, without: { people: people.filter((other) => other !== person) } })),
        ...groups.map((group) => ({ kind: 'groups', id: group.id, name: group.name, without: { groups: groups.filter((other) => other !== group) } })),
        ...visitors.map((selection) => ({ kind: 'visitors', id: visitorSelectionKey(selection), name: sentenceStart(conditionWords({ visitors: [selection] }).join()), without: { visitors: visitors.filter((other) => other !== selection) } })),
        ...restricted.map((entry) => ({ kind: 'restricted', id: entry.rule.id, name: sentenceStart(conditionWords({ restricted: [entry] }).join()), without: { restricted: restricted.filter((other) => other !== entry) } }))];
    return (
        <>
            {entries.map((entry) => (
                <Pressable key={`${entry.kind}:${entry.id}`} testID={`visitor-flag.chosen.${entry.id}`} disabled={disabled} accessibilityRole="button" accessibilityLabel={t('visitorVersions.takeOut', { name: entry.name })}
                    onPress={() => onRemove({ ...audience, ...entry.without })} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.face, hovered ? styles.faceHovered : null]}>
                    {entry.kind === 'people' ? <Avatar id={entry.id} monogram={entry.name.slice(0, 1).toLocaleUpperCase()} size={18} /> : <Icon name="users" size={14} color={theme.colors.text.secondary} />}
                    {/* A person has a face of their own; the groups and visitors all look alike, so a phone names them too. */}
                    {phone && entry.kind === 'people' ? null : <Text variant="body" style={styles.name} numberOfLines={entry.kind === 'people' ? 1 : undefined}>{entry.name}</Text>}
                    <Icon name="x" size={11} color={theme.colors.text.secondary} />
                </Pressable>
            ))}
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    face: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 26, maxWidth: '100%', paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s2, borderRadius: 13, backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.border.default },
    faceHovered: { borderColor: theme.colors.text.tertiary },
    name: { color: theme.colors.text.primary, flexShrink: 1 },
}));

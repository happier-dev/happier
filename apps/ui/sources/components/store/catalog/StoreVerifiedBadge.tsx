import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

import { isStorePublisherVerified, storeVerificationLabel } from './storeCommunityFacts';

type Publisher = RegistryItemSummaryV1['publisher'];

/** The blue check of a verified creator. It always stands directly after the creator's name (`storePublisherLine`). */
export function StoreVerifiedBadge(props: Readonly<{ publisher?: Publisher; testID?: string }>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const label = storeVerificationLabel(props.publisher);
    if (!label) return null;
    return <View accessible accessibilityRole="image" accessibilityLabel={label} testID={props.testID} style={styles.check}>
        <Icon name="seal-check" weight="fill" size={ICON_SIZE.xs} color={theme.colors.accent.blue}
            testID={props.testID ? `${props.testID}.checkmark` : undefined} />
    </View>;
}

/**
 * A line that opens with the creator's name ("Ana Ruiz · 1.2k uses"), with the check directly after the name when the
 * creator is verified. Any other line stays the plain text its slot already draws.
 */
export function storePublisherLine(publisher: Publisher, line: string, testID?: string, style?: StyleProp<TextStyle>): React.ReactNode {
    if (!publisher || !isStorePublisherVerified(publisher) || !line.startsWith(publisher.name)) return line;
    const rest = line.slice(publisher.name.length);
    return <View style={styles.line}>
        <Text variant="meta" numberOfLines={1} style={[styles.name, style]}>{publisher.name}</Text>
        <StoreVerifiedBadge publisher={publisher} testID={testID} />
        {rest ? <Text variant="meta" numberOfLines={1} style={[styles.rest, style]}>{rest.trimStart()}</Text> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minWidth: 0, flexShrink: 1 },
    check: { flexShrink: 0 },
    name: { color: theme.colors.text.tertiary, flexShrink: 0, maxWidth: '70%' },
    rest: { color: theme.colors.text.tertiary, flexShrink: 1, minWidth: 0 },
}));

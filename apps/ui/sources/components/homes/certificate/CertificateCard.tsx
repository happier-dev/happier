import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

/**
 * A client certificate as one card (labs home-client-certificates r2 "Certificate first", certificate-sign-in-1217
 * as1): its mark, its name, quiet lines under the name, and an optional control at the end. The card only draws; a
 * Home's address step, its "This device" section and the Account's connect review each say what the lines are.
 */
export function CertificateCard(props: Readonly<{
    label: string;
    /** The quiet lines under the name (`CertificateCardLine`). */
    children?: React.ReactNode;
    /** A control at the card's end, such as its ⋯ menu. */
    trailing?: React.ReactNode;
    accessibilityHint?: string;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    return (
        <SurfaceCard padding="sm" testID={props.testID}>
            <View style={styles.row}>
                <View style={styles.mark}>
                    <Icon name="seal-check" size={18} color={theme.colors.text.secondary} />
                </View>
                <View style={styles.text} accessible accessibilityHint={props.accessibilityHint}>
                    <Text variant="body" emphasis="semiBold" style={styles.primary} numberOfLines={2}>{props.label}</Text>
                    {props.children}
                </View>
                {props.trailing ?? null}
            </View>
        </SurfaceCard>
    );
}

/** One quiet line under a certificate's name; `warning` for a date that has passed. */
export function CertificateCardLine(props: Readonly<{
    children: string;
    tone?: 'secondary' | 'warning';
    ellipsizeMode?: 'tail' | 'middle';
    accessibilityLiveRegion?: 'polite';
}>) {
    return (
        <Text
            variant="meta"
            style={props.tone === 'warning' ? styles.warning : styles.secondary}
            numberOfLines={1}
            ellipsizeMode={props.ellipsizeMode ?? 'tail'}
            accessibilityLiveRegion={props.accessibilityLiveRegion}
        >
            {props.children}
        </Text>
    );
}

const styles = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    mark: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.surface.inset,
    },
    text: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    primary: {
        color: theme.colors.text.primary,
    },
    secondary: {
        color: theme.colors.text.secondary,
    },
    warning: {
        color: theme.colors.state.warning.textForeground,
    },
}));

import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

/** A page snapshot as words and links: the same facts for somebody, or a device, that can't open the page. */
export function VisualSnapshotWords({ words, maxHeight, testID }: Readonly<{
    words: Readonly<{ text: string; links: readonly Readonly<{ label: string; href: string }>[] }>;
    maxHeight?: number;
    testID: string;
}>) {
    return (
        <ScrollView testID={testID} style={maxHeight === undefined ? undefined : { maxHeight }} contentContainerStyle={styles.content}>
            <Text variant="body" selectable style={styles.text}>{words.text}</Text>
            {words.links.map((link, index) => (
                <View key={`${index}:${link.href}`} style={styles.link}>
                    <TextLinkButton testID={`${testID}.link:${index}`} label={link.label} size="body" tone="link"
                        onPress={() => { void requestOpenExternalUrl(link.href); }} />
                    {link.label === link.href ? null : <Text variant="meta" selectable style={styles.address}>{link.href}</Text>}
                </View>
            ))}
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    content: { gap: theme.space.s10 },
    link: { alignItems: 'flex-start' },
    text: { color: theme.colors.text.primary },
    address: { color: theme.colors.text.secondary },
}));

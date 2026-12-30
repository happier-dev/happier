import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentPagePicture } from '../useDeploymentPagePictures';
import { weekWords } from './PageChoice';
import { PagePicture } from './PagePicture';

/** The page it is about, and the ordinary composer under it. */
export const SayWhat = React.memo(function SayWhat({ host, page, picture, onAnotherPage, children }: Readonly<{
    host: string | null;
    page: Readonly<{ path: string; title: string | null; visitorsPerWeek: number | null }> | null;
    picture: DeploymentPagePicture | null | undefined;
    onAnotherPage: () => void;
    children: React.ReactNode;
}>) {
    const phone = useDeviceType() === 'phone';
    const name = page?.title ?? picture?.title;
    const week = page && !phone ? weekWords(page) : null;
    return (
        <View style={styles.root}>
            {page ? (
                <View style={[styles.page, phone ? null : styles.pageWide]}>
                    <PagePicture address={`${host ?? ''}${page.path === '/' && host ? '' : page.path}`} picture={picture && picture.uri} size="large" />
                    <View style={styles.line}>
                        {name ? <Text variant="body" emphasis="semiBold" style={styles.name} numberOfLines={1}>{name}</Text> : null}
                        <Text variant="meta" style={styles.path} numberOfLines={1}>{page.path}</Text>
                        {week ? <Text variant="body" style={styles.quiet} numberOfLines={1}>{week}</Text> : null}
                        <View style={styles.end}><TextLinkButton testID="new-change.another-page" size="body" tone="strong" presentation="inline" label={t('pageChanges.anotherPage')} onPress={onAnotherPage} /></View>
                    </View>
                </View>
            ) : null}
            {children}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { width: '100%', maxWidth: 700, alignSelf: 'center' },
    page: { width: '100%', maxWidth: 500, alignSelf: 'center', marginBottom: 10 },
    pageWide: { marginTop: -8 },
    line: { flexDirection: 'row', alignItems: 'baseline', gap: 9, marginTop: 11 },
    end: { marginLeft: 'auto', flexShrink: 0 },
    name: { color: theme.colors.text.primary, flexShrink: 1 },
    path: { ...Typography.mono(), color: theme.colors.text.secondary, flexShrink: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, flexShrink: 0 },
}));

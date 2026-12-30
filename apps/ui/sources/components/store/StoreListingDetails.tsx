import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { RegistryItemV1 } from '@happier-dev/protocol/registries';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** The publisher's long description and tags, on the listing and in an operator's report about it. */
export function StoreListingDetails({ details }: Readonly<{ details: RegistryItemV1['listingDetails'] }>) {
    if (!details) return null;
    return <>
        {details.markdownDescription.trim() ? <View style={styles.block}>
            <Text variant="meta">{t('capabilities.store.community.publish.descriptionLabel')}</Text>
            <MarkdownView markdown={details.markdownDescription} profile="document" />
        </View> : null}
        {details.tags.length > 0 ? <View style={styles.block}>
            <Text variant="meta">{t('capabilities.store.community.publish.tagsLabel')}</Text>
            <View style={styles.tags}>{details.tags.map((tag, index) =>
                <StatusPill key={`${tag}-${index}`} variant="neutral" hideDot label={tag} />)}</View>
        </View> : null}
    </>;
}

const styles = StyleSheet.create(theme => ({
    block: { marginTop: theme.space.s24, gap: theme.space.s8 },
    tags: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));

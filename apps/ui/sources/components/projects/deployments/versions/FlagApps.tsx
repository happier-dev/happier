import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionView } from './deploymentVersionViews';

type FlagApp = NonNullable<DeploymentVersionView['askedBy']>[number];
const ICONS = { website: 'globe', phone: 'device-mobile', server: 'hard-drives' } as const;

export function flagAppName(app: FlagApp): string {
    switch (app) {
        case 'website': return t('visitorVersions.appWebsite');
        case 'phone': return t('visitorVersions.appPhone');
        case 'server': return t('visitorVersions.appServer');
    }
}

/** Which apps ask for a flag, and who changed it last. */
export const FlagApps = React.memo(function FlagApps({ version: { askedBy = [], changedByName }, line = false }: Readonly<{
    version: Pick<DeploymentVersionView, 'askedBy' | 'changedByName'>;
    /** Both in one line. */
    line?: boolean;
}>) {
    const { theme } = useUnistyles();
    const [first] = askedBy;
    if (!first && !changedByName) return null;
    const names = askedBy.map(flagAppName).join(', ');
    return (
        <View style={styles.root}>
            {first ? <Icon name={ICONS[first]} size={15} color={theme.colors.text.secondary} /> : null}
            {line ? <Text variant="body" style={styles.name} numberOfLines={1}>{names}{changedByName ? <Text variant="meta" style={styles.person}>{names ? `, ${changedByName}` : changedByName}</Text> : null}</Text>
                : <View style={styles.lines}>
                    {names ? <Text variant="body" style={styles.name} numberOfLines={1}>{names}</Text> : null}
                    {changedByName ? <Text variant="meta" style={styles.person} numberOfLines={1}>{changedByName}</Text> : null}
                </View>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
    lines: { flexShrink: 1, gap: theme.space.s2 },
    name: { flexShrink: 1, color: theme.colors.text.primary },
    person: { color: theme.colors.text.secondary },
}));

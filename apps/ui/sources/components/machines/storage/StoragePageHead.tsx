import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';

import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/**
 * The head of a page behind the Storage tab (lab `rs` `subHead`): the machine tab sub-head with Storage's way back.
 * Worktrees, Suggestions, a kind's page and Protected folders share it.
 */
export function StoragePageHead(props: Readonly<{ title: string; onBack: () => void; children?: React.ReactNode }>) {
    return (
        <MachineTabSubHead title={props.title} back={{ label: t('machineStorage.page.back'), onPress: props.onBack, testID: 'machine-storage-page-back' }}>
            {props.children ? <View style={styles.sentence}>{props.children}</View> : null}
        </MachineTabSubHead>
    );
}

/**
 * A quiet line of reassurance under a Storage list, on the rows' edge (lab `rs` `hint`): what Happier
 * reads, what a scan skips, when a suggestion appears. An action ends the line it belongs to ("… leave soon. Review").
 */
export function StorageHint(props: Readonly<{ icon: IconName; text: string; action?: Readonly<{ label: string; onPress: () => void; testID?: string }> }>) {
    const { theme } = useUnistyles();
    return (
        <ItemGroup surface="none" header="none">
            <View style={styles.hint}>
                <Icon name={props.icon} size={14} color={theme.colors.text.tertiary} />
                <Text style={[styles.hintText, props.action ? styles.hintTextWithAction : null]}>{props.text}</Text>
                {props.action ? <TextLinkButton {...props.action} size="meta" tone="strong" /> : null}
            </View>
        </ItemGroup>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The sentence stands with the title, a step in from the sheets.
    sentence: { paddingLeft: PAGE_LIST_METRICS.headingOpticalInsetPx },
    hint: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        // Words, not a control: it starts where the rows' and the head's text does.
        paddingLeft: PAGE_LIST_METRICS.headingOpticalInsetPx,
    },
    hintText: {
        ...Typography.default(),
        ...happierPageTextMetrics('meta'),
        color: theme.colors.text.tertiary,
        flex: 1,
    },
    hintTextWithAction: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
}));

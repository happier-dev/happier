import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { WorkFootTray } from './WorkFootTray';

/** The line at the foot of a folder's Work right after an agent took the lead: who leads now, and that nothing was lost. */
export function WorkLeadStarted(props: Readonly<{
    phone: boolean;
    leadTitle: string;
    agentId: string | null;
    count: number;
    onRead: () => void;
    onClose: () => void;
}>) {
    const read = <RoundButton testID="folder-work-lead-read" size="small" display="secondary" title={t('sessionWork.folder.leadReadMore')} onPress={props.onRead} />;
    return (
        <WorkFootTray testID="folder-work-lead-started">
            {props.agentId ? <AgentMarkGlyph agentId={props.agentId} size={18} /> : null}
            <View style={styles.words}>
                <Text variant="body" emphasis="semiBold" accessibilityLiveRegion="polite">{t('sessionWork.folder.leadsNow', { lead: props.leadTitle, count: props.count })}</Text>
                <Text variant="meta" style={styles.quiet}>{t('sessionWork.folder.leadKept')}</Text>
                {props.phone ? <View style={styles.under}>{read}</View> : null}
            </View>
            {props.phone ? null : read}
            <IconButton testID="folder-work-lead-started-close" iconName="x" variant="plain" accessibilityLabel={t('common.close')} onPress={props.onClose} />
        </WorkFootTray>
    );
}

const styles = StyleSheet.create(theme => ({
    words: { flex: 1, minWidth: 0 },
    under: { flexDirection: 'row', marginTop: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
}));

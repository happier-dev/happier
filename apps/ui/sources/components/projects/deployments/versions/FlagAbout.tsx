import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentVersionHistoryView } from './deploymentVersionViews';
import { whoWords } from './versionWords';

export type FlagCodeLine = Readonly<{ path: string; line: number; text: string }>;

function historyWords({ kind, audience }: DeploymentVersionHistoryView): string {
    switch (kind) {
        case 'created': return t('visitorVersions.histCreated');
        case 'started': return t('visitorVersions.histStarted');
        case 'paused': return t('visitorVersions.histPaused');
        case 'resumed': return t('visitorVersions.histResumed');
        case 'stopped': return t('visitorVersions.histStopped');
        case 'turnedOff': return t('visitorVersions.histOff');
        case 'kept': return t('visitorVersions.histKept');
        case 'value': return t('visitorVersions.histValue');
        case 'other': return t('visitorVersions.histOther');
        case 'audience': return audience ? whoWords(audience) : t('visitorVersions.histOther');
    }
}

/** Who changed a flag and when, and where the code asks for it. */
export const FlagAbout = React.memo(function FlagAbout({ history, historyAgain, code, asked, flagKey, nowMs, onWhy }: Readonly<{
    history: readonly DeploymentVersionHistoryView[];
    /** It couldn't be read; asks for it again. */
    historyAgain?: () => void;
    /** Null when no computer with the code can be reached. */
    code: readonly FlagCodeLine[] | null;
    /** When the app last asked for it in the Environment shown; null while that one's name isn't known yet. */
    asked: Readonly<{ where: string; when: string }> | null;
    flagKey: string;
    nowMs: number;
    onWhy?: () => void;
}>) {
    const { theme } = useUnistyles();
    const [all, setAll] = React.useState(false);
    const shown = all ? history : history.slice(0, 5);
    return (
        <View style={styles.root}>
            {history.length > 0 || historyAgain ? (
                <View testID="visitor-flag.history" style={styles.part}>
                    <Text variant="heading" emphasis="semiBold" style={styles.head} accessibilityRole="header">{t('visitorVersions.whoChanged')}</Text>
                    {historyAgain ? <View testID="visitor-flag.history.away" accessibilityLiveRegion="polite" style={styles.away}>
                        <Text variant="body" style={styles.quiet}>{t('visitorVersions.notRead')}</Text>
                        <TextLinkButton testID="visitor-flag.history.again" label={t('common.retry')} onPress={historyAgain} />
                    </View> : null}
                    {shown.map((entry, index) => (
                        <View key={entry.id} style={styles.entry}>
                            <View style={styles.rail}><View style={styles.dot} />{index < shown.length - 1 ? <View style={styles.line} /> : null}</View>
                            <View style={styles.words}>
                                <Text variant="body" emphasis="medium" style={styles.title}>{historyWords(entry)}</Text>
                                <Text variant="meta" style={styles.quiet}>{[entry.byName, formatMoment(entry.atMs, nowMs)].filter(Boolean).join(', ')}</Text>
                            </View>
                        </View>
                    ))}
                    {!all && history.length > shown.length ? <TextLinkButton testID="visitor-flag.history.all" label={t('visitorVersions.showAll')} onPress={() => setAll(true)} /> : null}
                </View>
            ) : null}
            <View testID="visitor-flag.code" style={styles.part}>
                <Text variant="heading" emphasis="semiBold" style={styles.head} accessibilityRole="header">{t('visitorVersions.inTheCode')}</Text>
                <Text style={styles.key} selectable>{flagKey}</Text>
                {code === null ? null : code.length === 0 ? <Text variant="body" style={styles.quiet}>{t('visitorVersions.notInCode')}</Text>
                    : code.slice(0, 6).map((line) => (
                        <View key={`${line.path}:${line.line}`} style={styles.file} accessible accessibilityLabel={`${line.path}:${line.line}`}>
                            <Icon name="code" size={15} color={theme.colors.text.secondary} />
                            <Text variant="body" style={styles.title} numberOfLines={1} ellipsizeMode="middle">{line.path.split('/').at(-1)}</Text>
                            <Text variant="meta" style={styles.quiet}>{line.line}</Text>
                        </View>
                    ))}
                {onWhy ? <TextLinkButton testID="visitor-flag.why" label={t('visitorVersions.whyThis')} onPress={onWhy} /> : null}
                {asked ? <View testID="visitor-flag.asked" style={styles.asked}>
                    <Text variant="body" style={[styles.quiet, styles.askedWhere]}>{t('visitorVersions.lastAskedIn', { environment: asked.where })}</Text>
                    <Text variant="body" emphasis="medium" style={styles.title}>{asked.when}</Text>
                </View> : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s32 },
    part: { flexGrow: 1, flexShrink: 1, flexBasis: 300, alignItems: 'flex-start' },
    title: { color: theme.colors.text.primary },
    head: { color: theme.colors.text.primary, fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
    quiet: { color: theme.colors.text.secondary },
    away: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8, marginTop: theme.space.s8 },
    entry: { flexDirection: 'row', gap: theme.space.s12, alignSelf: 'stretch' },
    rail: { width: 9, alignItems: 'center' },
    dot: { width: 9, height: 9, borderRadius: 5, marginTop: theme.space.s14, backgroundColor: theme.colors.text.primary },
    line: { flex: 1, width: 1, marginBottom: -theme.space.s14, backgroundColor: theme.colors.border.divider },
    words: { flex: 1, paddingTop: theme.space.s8, paddingBottom: theme.space.s6 },
    key: { ...Typography.mono(), fontSize: 13, lineHeight: 20, color: theme.colors.text.primary, marginTop: theme.space.s8, marginBottom: theme.space.s6 },
    file: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 34, maxWidth: '100%' },
    asked: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 34, marginTop: theme.space.s6, paddingTop: theme.space.s6, borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    askedWhere: { flex: 1 },
}));

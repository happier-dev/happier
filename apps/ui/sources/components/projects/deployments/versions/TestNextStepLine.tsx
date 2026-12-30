import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { Text } from '@/components/ui/text/Text';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { t } from '@/text';

import type { TestNextStep } from './useTestNextStep';

type KnownStep = Extract<TestNextStep, Readonly<{ open: unknown }>>;

const WORDS = {
    pullRequestOpen: { icon: 'git-pull-request', button: 'visitorVersions.putOnlineHidden', line: 'visitorVersions.nextMergeFirst' },
    merged: { icon: 'check', button: 'visitorVersions.openDeployments', line: 'visitorVersions.nextMerged' },
    closed: { icon: 'warning-circle', button: 'visitorVersions.buildAgain', line: 'visitorVersions.nextClosed' },
} as const satisfies Record<KnownStep['kind'], Readonly<{ icon: IconName; button: string; line: string }>>;

const known = (step: TestNextStep): step is KnownStep => step.kind === 'pullRequestOpen' || step.kind === 'merged' || step.kind === 'closed';

/** The page's one button while a test is being made: what comes next, or nothing while that isn't known. */
export function testNextStepAction(step: TestNextStep) {
    return known(step) ? { title: t(WORDS[step.kind].button), testID: 'visitor-next', onPress: () => { void step.open(); } } : undefined;
}

/** What that button is about, beside it. After the merge the test can start, and this says when a version really arrives. */
export const TestNextStepLine = React.memo(function TestNextStepLine({ step, startable = false, action }: Readonly<{
    step: TestNextStep;
    /** There is something to start on this page. */
    startable?: boolean;
    /** The step's button under its words, where the page's header has no room for it. */
    action?: ReturnType<typeof testNextStepAction>;
}>) {
    const { theme } = useUnistyles();
    if (step.kind === 'refused') {
        const { error, errorCode } = step.result;
        const notRead = t('visitorVersions.nextNotRead');
        const why = getScmUserFacingError({ error, errorCode, fallback: notRead, subject: 'pullRequest' });
        return (
            <View testID="visitor-next.refused" accessibilityLiveRegion="polite" style={styles.root}>
                <View style={styles.icon}><Icon name="warning-circle" size={16} color={theme.colors.state.warning.foreground} /></View>
                <View style={styles.words}>
                    <Text variant="body" style={styles.line}>{notRead}</Text>
                    {why === notRead ? null : <Text variant="body" style={styles.more}>{why}</Text>}
                    <TextLinkButton testID="visitor-next.retry" label={t('common.retry')} onPress={step.retry} />
                </View>
            </View>
        );
    }
    if (!known(step)) return null;
    const { icon, line } = WORDS[step.kind];
    return (
        <View testID={`visitor-next.${step.kind}`} accessibilityLiveRegion="polite" style={styles.root}>
            <View style={styles.icon}><Icon name={icon} size={16} color={step.kind === 'closed' ? theme.colors.state.warning.foreground : theme.colors.text.secondary} /></View>
            <View style={styles.words}>
                <Text variant="body" style={styles.line}>{t(line)}</Text>
                {step.kind === 'merged' && startable ? <Text variant="body" style={styles.more}>{t('visitorVersions.startOnlyWhereOnline')}</Text> : null}
                {action ? <View style={styles.action}><RoundButton testID={action.testID} title={action.title} onPress={action.onPress} /></View> : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', gap: theme.space.s10 },
    icon: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: theme.space.s2 },
    line: { color: theme.colors.text.primary },
    action: { marginTop: theme.space.s8 },
    more: { color: theme.colors.text.secondary },
}));

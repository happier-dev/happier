import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { Text } from '@/components/ui/text/Text';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { deploymentHistoryLead, readDeploymentReadRefusalRecovery } from '../deploymentPresentation';
import type { TestMakingFacts } from './TestMaking';
import type { TestNextStep } from './useTestNextStep';

type Step<Kind extends TestNextStep['kind']> = Extract<TestNextStep, Readonly<{ kind: Kind }>>;
type Refused = Step<'refused' | 'deploymentRefused'>;
type Failed = Pick<Step<'failed'>, 'receipt' | 'reason'>;
type LineProps = Readonly<{ id: string; icon: IconName; warns?: boolean; line: string; more?: string | null; children?: React.ReactNode }>;

/** The page's one button while a test is being made: what comes next, or nothing while that isn't known. */
export function testNextStepAction(step: TestNextStep) {
    const button = (title: string, press: () => void) => ({ title, testID: 'visitor-next', onPress: () => { press(); } });
    switch (step.kind) {
        case 'pullRequestOpen': return button(t('visitorVersions.putOnlineHidden'), step.open);
        case 'merged': return button(t('visitorVersions.openDeployments'), step.open);
        case 'closed': return button(t('visitorVersions.buildAgain'), step.open);
        case 'not_deployed': return button(t('visitorVersions.putOnlineHidden'), step.openDeployment);
        case 'failed': return button(t('visitorVersions.seeWhatHappened'), step.openReceipt);
        case 'cannot_compare': return button(t('visitorVersions.openDeployments'), step.openReceipt);
        case 'approval_request_created': return button(t('visitorVersions.openApproval'), step.openApproval);
        case 'deployed': return step.start ? button(t('visitorVersions.start'), step.start) : undefined;
        default: return undefined;
    }
}

/** Where a built change stands, in one sentence. Undefined for what needs more than that, and for what isn't known. */
export function testNextStepSentence({ nextStep: step, links }: TestMakingFacts): string | undefined {
    switch (step.kind) {
        case 'merged':
        case 'cannot_compare': return t('visitorVersions.nextMerged');
        case 'not_deployed': return t('visitorVersions.nextNotOnline');
        case 'deployed': {
            const release = links.find((link) => link.kind === 'release' && link.id === step.receipt.id);
            // A link without a title has only its id for one.
            return release && release.title !== release.id ? t('visitorVersions.nextOnlineRelease', { title: release.title }) : t('visitorVersions.nextOnline');
        }
        default: return undefined;
    }
}

/** Where a test is being made; the release in it is the one that is online. */
export function testMakingLinks({ nextStep: step, links }: TestMakingFacts): TestMakingFacts['links'] {
    if (step.kind !== 'deployed' || links.some((link) => link.kind === 'release' && link.id === step.receipt.id)) return links;
    const { id } = step.receipt;
    return [...links.filter((link) => link.kind !== 'release'), { kind: 'release', id, title: id, open: step.openReceipt }];
}

function refusalWords(step: Refused, fallback: string): string {
    const { result } = step;
    if ('success' in result) {
        const { error, errorCode } = result;
        const actionErrorCode = 'actionErrorCode' in result && typeof result.actionErrorCode === 'string' ? result.actionErrorCode : undefined;
        return getScmUserFacingError({ error, errorCode, actionErrorCode, fallback, subject: 'pullRequest' });
    }
    const code = 'errorCode' in result && result.errorCode ? result.errorCode : result.error;
    return readDeploymentReadRefusalRecovery(code, result)?.remedy ?? resolveActionExecutionFailureMessage(result, fallback) ?? fallback;
}

/** What the failed release recorded; null when it recorded nothing. */
const failureWords = ({ receipt, reason }: Failed) => reason === 'deployment_failed' ? null : deploymentHistoryLead(receipt, reason)?.text ?? null;

/** In place of the button while the release goes online. */
export const TestGoingOnline = React.memo(function TestGoingOnline({ step }: Readonly<{ step: TestNextStep }>) {
    const { theme } = useUnistyles();
    if (step.kind !== 'running') return null;
    return (
        <View testID="visitor-next.running" accessibilityLiveRegion="polite" style={styles.going}>
            <ActivitySpinner size="small" color={theme.colors.text.secondary} />
            <TextLinkButton testID="visitor-next" size="body" label={t('visitorVersions.nextGoingOnline')} onPress={step.openReceipt} />
        </View>
    );
});

function Line({ id, icon, warns = false, line, more, children }: LineProps) {
    const { theme } = useUnistyles();
    return (
        <View testID={`visitor-next.${id}`} accessibilityLiveRegion="polite" style={styles.root}>
            <View style={styles.icon}><Icon name={icon} size={16} color={warns ? theme.colors.state.warning.foreground : theme.colors.text.secondary} /></View>
            <View style={styles.words}>
                <Text variant="body" style={styles.line}>{line}</Text>
                {more && more !== line ? <Text variant="body" style={styles.more}>{more}</Text> : null}
                {children}
            </View>
        </View>
    );
}

/** What that button is about, beside it: where the change stands on its way online, and why it doesn't get there. */
export const TestNextStepLine = React.memo(function TestNextStepLine({ making, stated = false, startable = false, action }: Readonly<{
    making: TestMakingFacts;
    /** The page says the step's sentence at its top. */
    stated?: boolean;
    /** There is something to start on this page. */
    startable?: boolean;
    /** The step's button under its words, where the page's header has no room for it. */
    action?: ReturnType<typeof testNextStepAction>;
}>) {
    const { nextStep: step } = making;
    const button = action ? <View style={styles.action}><RoundButton testID={action.testID} title={action.title} onPress={action.onPress} /></View> : null;
    switch (step.kind) {
        case 'none':
        case 'reading': return null;
        case 'unknown': return startable ? <Line id={step.kind} icon="info" line={t('visitorVersions.startOnlyWhereOnline')} /> : null;
        case 'running': return stated ? null : <TestGoingOnline step={step} />;
        case 'refused':
        case 'deploymentRefused': {
            const notRead = t(step.kind === 'refused' ? 'visitorVersions.nextNotRead' : 'visitorVersions.nextOnlineNotRead');
            return (
                <Line id="refused" icon="warning-circle" warns line={notRead} more={refusalWords(step, notRead)}>
                    <TextLinkButton testID="visitor-next.retry" label={t('common.retry')} onPress={step.retry} />
                </Line>
            );
        }
        case 'pullRequestOpen': return <Line id={step.kind} icon="git-pull-request" line={t('visitorVersions.nextMergeFirst')}>{button}</Line>;
        case 'closed': return <Line id={step.kind} icon="warning-circle" warns line={t('visitorVersions.nextClosed')}>{button}</Line>;
        case 'failed': return <Line id={step.kind} icon="warning-circle" warns line={t('visitorVersions.nextFailed')} more={failureWords(step)}>{button}</Line>;
        case 'approval_request_created': return <Line id={step.kind} icon="shield-check" line={t('visitorVersions.nextOnlineAsks')}>{button}</Line>;
        case 'merged':
        case 'not_deployed':
        case 'cannot_compare':
        case 'deployed': {
            const sentence = stated ? undefined : testNextStepSentence(making);
            const newer = step.kind === 'deployed' ? step.newerFailure : undefined;
            return <>
                {sentence ? <Line id={step.kind} icon="check" line={sentence}
                    more={step.kind === 'cannot_compare' && startable ? t('visitorVersions.startOnlyWhereOnline') : null}>{button}</Line> : null}
                {newer ? <Line id="newerFailure" icon="warning-circle" warns line={t('visitorVersions.nextNewerFailed')} more={failureWords(newer)} /> : null}
            </>;
        }
    }
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', gap: theme.space.s10 },
    going: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    icon: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: theme.space.s2 },
    line: { color: theme.colors.text.primary },
    action: { marginTop: theme.space.s8 },
    more: { color: theme.colors.text.secondary },
}));

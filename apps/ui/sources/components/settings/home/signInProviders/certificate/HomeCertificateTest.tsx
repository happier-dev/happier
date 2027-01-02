import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HomeMtlsTestResultV1 } from '@happier-dev/protocol/home/governance';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { testHomeMtls } from '@/sync/ops/home/homeGovernanceOperations';
import { t } from '@/text';

import type { HomeAdministrationContext } from '../../governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '../../governance/homeGovernanceLabels';
import { homeCertificateSectionTitle, homeCertificateTestAnswer } from './homeCertificatePresentation';
import { homeCertificateSetupKey, type HomeCertificateEntries, type HomeCertificateSectionId } from './homeCertificateSettings';

type TestState =
    | Readonly<{ kind: 'idle' }>
    | Readonly<{ kind: 'testing'; setup: string }>
    | Readonly<{ kind: 'answered'; setup: string; result: HomeMtlsTestResultV1 }>
    | Readonly<{ kind: 'failed'; setup: string; title: string; body: string; section?: HomeCertificateSectionId }>;

/**
 * Test my certificate (Plan 2 HC6, lab hc6): the Home checks the certificate on this connection against its saved setup
 * (`home.mtls.test`, a read). One answer per result, a link to the setting it points to, and what the test covered.
 * Unavailable while the card has unsaved changes or a restart is pending; an answer belongs to the setup it checked.
 */
export function HomeCertificateTest(props: Readonly<{
    context: HomeAdministrationContext;
    entries: HomeCertificateEntries;
    onOpenSection: (section: HomeCertificateSectionId) => void;
    /** The last certificate answer and the saved setup it checked. */
    onLastFailure?: (title: string | null, setup: string) => void;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const { context, entries, onOpenSection, testID } = props;
    const setup = React.useMemo(() => homeCertificateSetupKey(entries, context.projection), [entries, context.projection]);
    const [state, setState] = React.useState<TestState>({ kind: 'idle' });
    const attempt = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => attempt.current?.abort(), [setup]);
    if (state.kind !== 'idle' && state.setup !== setup) setState({ kind: 'idle' });

    const run = React.useCallback(async () => {
        attempt.current?.abort();
        const controller = new AbortController();
        attempt.current = controller;
        setState({ kind: 'testing', setup });
        const outcome = await testHomeMtls({ scope: context.scope, signal: controller.signal }).catch(() => ({
            kind: 'failed',
            failure: { kind: 'unknown', retryable: true, code: null },
        } as const));
        if (controller.signal.aborted) return;
        if (outcome.kind === 'succeeded') {
            const result = outcome.value;
            // Both the local stop and the Home's gateway refusal use this result. Neither examined a certificate.
            if (result.status === 'unavailable' && result.reason === 'connection_required') {
                const notice = homeCertificateTestAnswer(result, context.homeName, context.scope.serverId);
                setState({ kind: 'failed', setup, title: notice.title, body: notice.body, section: notice.section ?? undefined });
            } else {
                setState({ kind: 'answered', setup, result });
            }
            return;
        }
        const details = 'details' in outcome.failure ? outcome.failure.details : null;
        const gatewayUrl = details && typeof details === 'object' && 'gatewayUrl' in details
            && typeof details.gatewayUrl === 'string' ? details.gatewayUrl : null;
        const notice = homeGovernanceFailureNotice(outcome.failure, { effect: 'read' });
        setState({
            kind: 'failed',
            setup,
            title: notice.title,
            body: gatewayUrl ? t('homesJourneys.certificate.gatewayElsewhere', { address: gatewayUrl }) : notice.body,
        });
    }, [context.homeName, context.scope, setup]);

    // An answer about another setup says nothing about this one.
    const current = state.kind === 'answered' && state.setup === setup ? state : null;
    const failure = state.kind === 'failed' && state.setup === setup ? state : null;
    const answer = current ? homeCertificateTestAnswer(current.result, context.homeName, context.scope.serverId) : null;
    const answerSection = answer?.section ?? failure?.section;
    const testing = state.kind === 'testing';
    // Only an answer about the certificate counts; a read that never reached the Home says nothing about it, and a
    // Test not yet run this time (the row was closed and opened again) keeps what the row already says.
    const lastFailure = answer ? (answer.tone === 'success' ? null : answer.title) : undefined;
    const { onLastFailure } = props;
    React.useEffect(() => {
        if (lastFailure !== undefined) onLastFailure?.(lastFailure, setup);
    }, [lastFailure, onLastFailure, setup]);
    const footnote = testing
        ? t('homeGovernance.certificate.testing')
        : current ? t('homeGovernance.certificate.testScope') : t('homeGovernance.certificate.testOptional');

    return (
        <>
            {answer || failure ? (
                <View style={styles.inner}>
                    <ItemGroup header="none" accessibilityLabel={t('homeGovernance.certificate.testAction')}>
                        <Item
                            testID={`${testID}.answer`}
                            icon={<Icon
                                name={answer?.tone === 'success' ? 'check-circle' : 'warning-circle'}
                                color={answer?.tone === 'success' ? theme.colors.state.success.foreground : theme.colors.state.warning.foreground}
                            />}
                            title={answer?.title ?? failure?.title ?? ''}
                            subtitle={answer?.body ?? failure?.body}
                            subtitleLines={0}
                            showChevron={false}
                            accessibilityLiveRegion="polite"
                            bottomElement={answerSection ? (
                                <TextLinkButton
                                    testID={`${testID}.answer.open`}
                                    label={homeCertificateSectionTitle(answerSection)}
                                    size="meta"
                                    onPress={() => onOpenSection(answerSection)}
                                />
                            ) : undefined}
                            bottomElementInset="text"
                        />
                    </ItemGroup>
                </View>
            ) : null}
            <SectionContentRow showDivider={false} inset="text">
                <SectionButtonRow
                    trailing={(
                        <RoundButton
                            testID={`${testID}.test`}
                            size="small"
                            display="secondary"
                            title={t(current || failure ? 'homeGovernance.certificate.testAgain' : 'homeGovernance.certificate.testAction')}
                            loading={testing}
                            disabled={testing}
                            onPress={() => { void run(); }}
                        />
                    )}
                >
                    <Text style={styles.footnote}>{footnote}</Text>
                </SectionButtonRow>
            </SectionContentRow>
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The answer stands on the row's text edge, under the settings card it tested.
    inner: {
        marginTop: theme.space.s12,
        marginLeft: PAGE_LIST_METRICS.rowPaddingHorizontalPx + PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx,
        marginRight: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    },
    footnote: {
        flexShrink: 1,
        ...Typography.default('regular'),
        ...ITEM_SUBTITLE_TEXT_METRICS.comfortable,
        color: theme.colors.text.secondary,
    },
}));

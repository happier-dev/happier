import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { resolveSessionActionDefaultBackendTitle } from '@/sync/domains/session/resolveSessionActionDefaultBackendTitle';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

export type VersionChecks = NonNullable<ArtifactRevisionProvenanceV1['checks']>;

const ORDER: Readonly<Record<ReturnedCheckV1['outcome'], number>> = { failed: 0, passed: 1, skipped: 2 };
const MARKS: Readonly<Record<ReturnedCheckV1['outcome'], IconName>> = { passed: 'check-circle', failed: 'warning-circle', skipped: 'circle' };

/** One that failed or was left out says so: its name alone would read as if it had passed. */
function checkWords({ name, outcome }: ReturnedCheckV1): string {
    return outcome === 'passed' ? name : t(`sessionWork.cameBack.checks.${outcome}`, { name });
}

/** What was checked on a result, in one line of words: a failed check first. Null when nothing was. */
export function describeResultChecks(checks: readonly ReturnedCheckV1[] | undefined): readonly Readonly<{ words: string; failed: boolean }>[] | null {
    if (!checks?.length) return null;
    return [...checks].sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome])
        .map(check => ({ words: checkWords(check), failed: check.outcome === 'failed' }));
}

/** What its maker checked on this version, under an opened result (lab agents-at-work, story 2 "Look at one"). */
export const ResultChecks = React.memo(function ResultChecks(props: Readonly<{
    checks: VersionChecks | undefined;
    bodyVersion: number;
    /** The Home the result is kept at, and who reads it there. */
    serverId: string | null;
    readerAccountId: string | null;
}>) {
    const { theme } = useUnistyles();
    const { checks, bodyVersion: n } = props;
    const by = checks?.by;
    const agent = useSessionSelector(by?.kind === 'agent' ? by.sessionId ?? '' : '', props.serverId, session => session
        ? resolveSessionActionDefaultBackendTitle({ session, fallbackTitle: resolveAgentCatalogTitle(resolveAgentIdFromSessionMetadata(session.metadata) ?? '') }) : '');
    if (!checks) return null;
    const heading = by?.kind === 'person' && by.accountId === props.readerAccountId ? t('sessionWork.cameBack.checks.byYou', { n })
        : agent ? t('sessionWork.cameBack.checks.by', { name: agent, n }) : t('sessionWork.cameBack.checks.onVersion', { n });
    const color = { passed: theme.colors.state.success.textForeground, failed: theme.colors.state.danger.textForeground, skipped: theme.colors.text.secondary };
    return <View testID="artifact:checks" style={styles.checks}>
        <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.heading}>{heading}</Text>
        {checks.items.map((check, index) => <View key={index} testID={`artifact:check:${index}`} accessible accessibilityLabel={checkWords(check)} style={styles.check}>
            <View style={styles.mark}><Icon name={MARKS[check.outcome]} size={16} color={color[check.outcome]} /></View>
            <Text variant="body" style={[styles.words, check.outcome === 'skipped' ? styles.heading : null]}>
                {check.outcome === 'skipped' ? checkWords(check) : check.name}
            </Text>
        </View>)}
    </View>;
});

const styles = StyleSheet.create((theme) => ({
    checks: { marginTop: theme.space.s16 },
    heading: { color: theme.colors.text.secondary },
    check: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingVertical: theme.space.s6 },
    // As tall as the first line of its words, so the mark stands beside that line when they wrap.
    mark: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
}));

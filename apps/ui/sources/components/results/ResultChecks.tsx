import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { resolveSessionActionDefaultBackendTitle } from '@/sync/domains/session/resolveSessionActionDefaultBackendTitle';
import { useSessionListPreferredMetadata, useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

import { describeAcceptance } from './resultAcceptance';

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

/** One check: its mark says how it ended, beside its name. One look wherever a check has a line of its own. */
export function ResultCheckLine({ check, testID }: Readonly<{ check: ReturnedCheckV1; testID: string }>) {
    const { theme } = useUnistyles();
    const { name, outcome } = check;
    const color = outcome === 'passed' ? theme.colors.state.success.textForeground : outcome === 'failed' ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    return <View testID={testID} accessible accessibilityLabel={checkWords(check)} style={styles.check}>
        <View style={styles.mark}><Icon name={MARKS[outcome]} size={16} color={color} /></View>
        <Text variant="body" style={[styles.words, outcome === 'skipped' ? styles.heading : null]}>{outcome === 'skipped' ? checkWords(check) : name}</Text>
    </View>;
}

/**
 * Who accepted the version that is open, between the work and what can be done with it (lab agents-at-work, story 3
 * "The results"). Nothing when nobody did, or when the Home doesn't say.
 */
export function ResultAccepted({ acceptance, bodyVersion, actionsFollow }: Readonly<{
    acceptance: ArtifactRevisionAcceptanceV1 | null | undefined;
    bodyVersion: number;
    /** Its buttons stand right under it and bring their own distance; pinned at a phone's foot they don't. */
    actionsFollow: boolean;
}>) {
    const { theme } = useUnistyles();
    if (!acceptance) return null;
    return <View testID="artifact:accepted" style={[styles.check, styles.accepted, actionsFollow ? styles.beforeActions : null]}>
        <View style={styles.mark}><Icon name={MARKS.passed} size={16} color={theme.colors.state.success.textForeground} /></View>
        <Text variant="body" emphasis="medium" style={styles.words}>{describeAcceptance(acceptance, bodyVersion)}</Text>
    </View>;
}

/** What its maker checked on this version, under an opened result (lab agents-at-work, story 2 "Look at one"). */
export const ResultChecks = React.memo(function ResultChecks(props: Readonly<{
    checks: VersionChecks | undefined;
    bodyVersion: number;
    /** The Home the result is kept at. */
    serverId: string | null;
}>) {
    const { checks, bodyVersion: n } = props;
    const by = checks?.by;
    const sessionId = by?.kind === 'agent' ? by.sessionId ?? '' : '';
    // A device that has only listed the Session knows its Agent too, not only one that has opened it.
    const agentId = resolveAgentIdFromSessionMetadata(useSessionListPreferredMetadata(sessionId && props.serverId ? { serverId: props.serverId, sessionId } : null));
    const agent = useSessionSelector(sessionId, props.serverId, session => resolveSessionActionDefaultBackendTitle({ session }))
        || (agentId ? resolveAgentCatalogTitle(agentId) : '');
    if (!checks) return null;
    // Who checked is only what the document's writers say. An Agent's name is as strong as "Made by" on the same page; a person is never named, least of all the reader.
    const heading = agent ? t('sessionWork.cameBack.checks.by', { name: agent, n }) : t('sessionWork.cameBack.checks.onVersion', { n });
    return <View testID="artifact:checks" style={styles.checks}>
        <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.heading}>{heading}</Text>
        {checks.items.map((check, index) => <ResultCheckLine key={index} testID={`artifact:check:${index}`} check={check} />)}
    </View>;
});

const styles = StyleSheet.create((theme) => ({
    checks: { marginTop: theme.space.s16 },
    heading: { color: theme.colors.text.secondary },
    check: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingVertical: theme.space.s6 },
    accepted: { marginTop: theme.space.s8 },
    beforeActions: { paddingBottom: 0 },
    // As tall as the first line of its words, so the mark stands beside that line when they wrap.
    mark: { height: 20, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
}));

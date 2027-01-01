import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SharedChartCheckConsentNoticeSourceV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';

import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { sharedCheckProblemText, useSharedCheckChange, type SharedCheckProblem } from '@/components/workflows/checks/useSharedCheckConsent';
import { readCheckedViewId } from '@/components/workflows/checks/viewCheck';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

/** The row is itself a target: its buttons keep to their own gaps (as the approval rows' answers do). */
const ROW_BUTTON_REACH = { top: 0, bottom: 0 } as const;
const ACCOUNT_CHECKS = { scope: 'account_all' } as const;
const NO_VIEWS: readonly string[] = [];

export type SharedCheckQuestion = Readonly<{
    /** The chart its check reads; null until it is known. */
    chart: string | null;
    /** Over once answered here or anywhere else; the Home takes the row away. */
    open: boolean;
    pending: string | null;
    problem: SharedCheckProblem | null;
    answer: (decision: 'accept' | 'decline') => void;
}>;

/** Somebody asks to be told by a check of this person. The notice holds only ids, so its chart is named from the person's own checks. */
export function useSharedCheckQuestion(question: SharedChartCheckConsentNoticeSourceV1, serverId: string): SharedCheckQuestion {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const { sets } = useWorkflowTriggerSets(ACCOUNT_CHECKS, binding);
    const { checkRef, requestId } = question;
    const set = sets.find(({ automationId }) => automationId === checkRef.automationId);
    const viewId = set ? readCheckedViewId(set) : null;
    const [chart] = useArtifactTitleProjections(binding?.scope ?? null, viewId ? [viewId] : NO_VIEWS, viewId !== null, null, binding ?? undefined);
    const [answered, setAnswered] = React.useState(false);
    const { change, pending, problem } = useSharedCheckChange(checkRef, binding?.scope ?? null, outcome => {
        if (outcome.ok || outcome.error === 'check_not_found' || outcome.error === 'request_not_found') setAnswered(true);
    });
    return { chart: chart ?? null, open: !answered, pending, problem,
        answer: decision => { void change(decision, { kind: 'answer', requestId, decision }); } };
}

export function SharedCheckAnswer(props: Readonly<{ question: SharedCheckQuestion; testID: string }>) {
    const { open, pending, answer } = props.question;
    if (!open) return null;
    return <View style={styles.answers}>{(['accept', 'decline'] as const).map(decision => <RoundButton key={decision} testID={`${props.testID}.${decision}`} size="small"
        display={decision === 'accept' ? 'default' : 'secondary'} hitReach={ROW_BUTTON_REACH} title={t(`sharedChecks.${decision}`)}
        loading={pending === decision} disabled={pending !== null} onPress={() => answer(decision)} />)}</View>;
}

export function SharedCheckProblemLine(props: Readonly<{ problem: SharedCheckProblem; testID: string }>) {
    return <Text testID={props.testID} variant="meta" accessibilityLiveRegion="polite" style={styles.wrong}>{sharedCheckProblemText(props.problem)}</Text>;
}

const styles = StyleSheet.create(theme => ({
    answers: { flexDirection: 'row', gap: theme.space.s8 },
    wrong: { color: theme.colors.state.danger.textForeground },
}));

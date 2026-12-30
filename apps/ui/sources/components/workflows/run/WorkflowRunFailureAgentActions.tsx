import * as React from 'react';
import { View } from 'react-native';
import type { TriageFailureSubjectV1 } from '@happier-dev/triage-protocol/v1';

import { InvestigationAgentActionButtons, type InvestigationAgentActionButtonModel } from '@/components/inbox/detail/InvestigationAgentActionButtons';
import { defaultInvestigateAction } from '@/components/inbox/detail/healthNoticeInvestigation';
import { InvestigationOutcomeBanner } from '@/components/inbox/detail/InvestigationOutcomeBanner';
import { useInvestigateFailure } from '@/hooks/inbox/useInvestigateFailure';
import { useInvestigationSessionResult } from '@/hooks/inbox/useInvestigationSessionResult';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { OperationsOutcomeGroup } from './OperationsOutcomeGroup';
import { useDeviceType } from '@/utils/platform/responsive';

import { workflowRunStyles as styles } from './workflowRunStyles';

export type WorkflowRunInvestigationSubject = Extract<TriageFailureSubjectV1, { kind: 'workflowRun' }>;

/** Run failures borrow the Account's configured handoff and its shared controls. */
export function WorkflowRunFailureAgentActions(props: Readonly<{
    subject: WorkflowRunInvestigationSubject;
    testIDPrefix: string;
    /** Whether Investigate leads its card or the card's recovery action does (one filled action per card). */
    emphasis?: 'primary' | 'secondary';
    /**
     * The card's other recovery actions, drawn in the same row at their own widths: before Investigate when one of
     * them leads, after it when Investigate leads.
     */
    actions?: React.ReactNode;
}>) {
    // A Run's own Investigate ("Investigate this Run") stands for the Account's task default on this page, so the page
    // offers Investigate once (DESIGN-ACCEPT-7 NF-10); with no Run action of its own, the default launches.
    const accountLifetime = useWorkflowAccountLifetime();
    const investigation = useInvestigateFailure(props.subject, { agentActions: 'subjectOnly', accountLifetime });
    const started = investigation.outcome?.kind === 'started' ? investigation.outcome : null;
    const linked = useInvestigationSessionResult(investigation.owner,
        investigation.catalogOutcome === null || started ? props.subject : null, started);
    const result = React.useMemo(() => linked ? {
        subject: props.subject, finding: { kind: 'investigate' as const, ...linked }, produced: linked.produced,
    } : null, [linked, props.subject]);
    const compact = useDeviceType() === 'phone';
    const fallback: readonly InvestigationAgentActionButtonModel[] = [defaultInvestigateAction()];
    const investigate = (
        <InvestigationAgentActionButtons
            actions={investigation.actions?.length ? investigation.actions : fallback}
            pending={investigation.pending}
            catalogOutcome={investigation.catalogOutcome}
            onRetry={investigation.retryCatalog}
            onEditRefusal={investigation.reportRefusal}
            compact={compact}
            {...(props.emphasis === undefined ? {} : { emphasis: props.emphasis })}
            onLaunch={(mode, actionId) => { void investigation.launch(mode, actionId); }}
        />
    );
    const leads = props.emphasis !== 'secondary';
    return <>
        {/* Always the one actions row, so a lone Investigate keeps its own width at every size (FIN-DESIGN-ACCEPT-10 P4b). */}
        <View style={styles.actions}>
            {leads ? investigate : props.actions}
            {leads ? props.actions : investigate}
        </View>
        {investigation.showOutcome && investigation.outcome ? <InvestigationOutcomeBanner
            outcome={investigation.outcome}
            serverId={props.subject.serverId}
            testID={`${props.testIDPrefix}-investigate`}
            pending={investigation.pending}
            onChoosePlacement={investigation.investigateWithPlacement}
        /> : null}
        {result ? <OperationsOutcomeGroup input={result} testID={`${props.testIDPrefix}-investigation`} /> : null}
    </>;
}

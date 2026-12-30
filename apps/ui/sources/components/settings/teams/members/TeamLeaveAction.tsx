import * as React from 'react';

import { describeScopedKeyHandoffRefusal } from '@/components/artifacts/teamArtifactCustodyCopy';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { leaveTeam } from '@/sync/ops/teams/teamMemberOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

import type { TeamSectionContext } from '../teamSectionContext';
import { teamMutationFailureLabel } from '../teamMutationPresentation';

/** One Action and approval continuation for the two self-removal entry points. */
export const TeamLeaveAction = React.memo(function TeamLeaveAction(props: Readonly<{
    context: TeamSectionContext;
    testID: string;
    presentation?: 'row' | 'button';
}>) {
    const { context } = props;
    const [busy, setBusy] = React.useState(false);
    const inFlight = React.useRef(false);
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const leave = React.useCallback(async () => {
        if (inFlight.current || !context.mutationsAvailable || context.approvalPending) return;
        inFlight.current = true;
        const finish = () => context.settleLeave({ kind: 'succeeded' });
        const failure = (message: string | null) => context.settleLeave({ kind: 'failed', message });
        const showFailure = async (result: HomeDomainFailure<string>) => {
            const handoff = await describeScopedKeyHandoffRefusal(context.scope, result.code, result.details);
            return failure(handoff ?? teamMutationFailureLabel(result));
        };
        try {
            if (!mounted.current) return;
            setBusy(true);
            const outcome = await leaveTeam({
                scope: context.scope,
                address: context.address,
                onSucceeded: finish,
                onApprovalFailed: (code, refusal) => {
                    void showFailure(homeDomainFailureFromActionFailure(refusal ?? { errorCode: code }, 'teams.members.leave'));
                },
            });
            if (outcome.kind === 'failed') await showFailure(outcome.failure);
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
            else failure(t('teams.errors.generic'));
        } finally {
            inFlight.current = false;
            if (mounted.current) setBusy(false);
        }
    }, [context]);

    if (!context.team.capabilities.leave) return null;
    const button = <RoundButton
        testID={props.testID}
        size="small"
        display="destructive"
        title={t('teams.leave.action')}
        titleNumberOfLines="complete"
        loading={busy}
        disabled={busy || !context.mutationsAvailable || context.approvalPending}
        onPress={(event) => { event?.stopPropagation?.(); void leave(); }}
    />;
    return props.presentation === 'button' ? button : (
        <ItemGroup surface="none">
            <SectionButtonRow footnote={t('teams.leave.description')} trailing={button}>
                {null}
            </SectionButtonRow>
        </ItemGroup>
    );
});

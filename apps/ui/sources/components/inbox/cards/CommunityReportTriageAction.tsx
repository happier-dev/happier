import * as React from 'react';
import { View } from 'react-native';

import { openCommunityReportTriage } from '@/components/settings/home/governance/communityReportTriage';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { listCommunityIndexReports } from '@/sync/ops/home/communityIndexModerationOperations';
import { t } from '@/text';

/** The report page's Triage, from the notice's own row. A report no longer in the queue opens its page, which says so. */
export function CommunityReportTriageAction(props: Readonly<{
    serverId: string; reportId: string; onOpen: () => void; testID: string;
}>) {
    const { serverId, reportId, onOpen } = props;
    const triage = React.useCallback(async () => {
        const account = await resolveServerCredentialAccountScope(serverId);
        if (account.kind !== 'bound') { onOpen(); return; }
        const lifetime = captureServerCredentialAccountScopeLifetime(account);
        const outcome = await listCommunityIndexReports({ scope: lifetime.scope });
        if (!lifetime.isCurrent()) return;
        if (outcome.kind === 'failed') {
            await Modal.alertAsync(t('common.error'), homeGovernanceFailureNotice(outcome.failure, { effect: 'read' }).body);
            return;
        }
        const report = outcome.value.reports.find(candidate => candidate.id === reportId);
        if (report) await openCommunityReportTriage(report, lifetime);
        else onOpen();
    }, [onOpen, reportId, serverId]);
    return <View style={{ alignItems: 'flex-start' }}>
        <RoundButton testID={props.testID} size="small" display="secondary" title={t('homeGovernance.communityReports.triage')}
            hitReach={{ top: 0, bottom: 0 }} action={triage} />
    </View>;
}

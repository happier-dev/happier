import { reportComputeSpendingLimitNotice } from '@/app/activity/managedComputerNoticeEpisodes';
import { readHomeSettingsManagerIdsInTx } from '@/app/home/governance/homeCapabilities';
import { readTeamCredentialManagerIdsInTx } from '@/app/teams/memberships/capabilities';
import { inReadSnapshot } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { isHomeComputeDeploymentLocked } from './homeComputeSettings';
import { SandboxCreditError } from './sandboxLedger';

export function readComputeNoticeRecipients(teamId?: string): Promise<string[]> {
    return inReadSnapshot(tx => teamId ? readTeamCredentialManagerIdsInTx(tx, teamId) : readHomeSettingsManagerIdsInTx(tx));
}

/** The refusal has settled. Deliver the deciding owner's limit beside the original result. */
export function reportRefusedComputeSpendingLimit(serverId: string, error: unknown): void {
    if (!(error instanceof SandboxCreditError) || !error.spendingLimit) return;
    const limit = error.spendingLimit;
    const teamId = limit.period === 'month' ? limit.teamId : undefined;
    if (!teamId && isHomeComputeDeploymentLocked(process.env)) return;
    void readComputeNoticeRecipients(teamId).then(async recipients => {
        for (const recipientAccountId of recipients) {
            await reportComputeSpendingLimitNotice({ ...limit, serverId, recipientAccountId, phase: 'open' });
        }
    }).catch(() => warn({ module: 'home-compute' }, 'Could not deliver a spending limit notice'));
}

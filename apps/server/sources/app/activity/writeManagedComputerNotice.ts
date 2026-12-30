import type { ManagedComputerNoticeSourceV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { Tx } from '@/storage/inTx';
import { writeAccountNoticeInTx } from './writeAccountNotice';

export const STOPPED_COMPUTER_FILES_DELETION_NOTICE_TITLE = 'Files on a stopped computer will be deleted';

const titles: Record<Exclude<ManagedComputerNoticeSourceV1['cause'], 'spending_limit'>, string> = {
    went_offline: 'A machine you follow went offline',
    back_online: 'A machine you follow is back online',
    automatic_repair_completed: 'A computer came back after automatic repair',
    missed_restart: "A computer didn’t come back after a restart",
    repeated_restarts: "A computer restarted too often",
    stopped_files_delete: STOPPED_COMPUTER_FILES_DELETION_NOTICE_TITLE,
    ssh_host_key_changed: "A computer’s SSH identity changed",
    provider_sign_in: "A provider sign-in needs attention",
    unmatched_provider_resource: "A provider has a computer that is missing from this Home",
};

type SpendingLimitTarget = Extract<ManagedComputerNoticeSourceV1, { cause: 'spending_limit' }>['target'];

/** The App says the same in the reader's language (`inboxItems.ts`). */
function spendingLimitTitle(target: SpendingLimitTarget): string {
    const { period, teamId } = target;
    if (period === 'day') return teamId ? 'Team’s daily cloud limit reached' : 'Daily cloud limit reached';
    if (target.providerId) return 'Monthly provider limit reached';
    return teamId ? 'Team’s monthly cloud limit reached' : 'Monthly cloud limit reached';
}

export function writeManagedComputerNoticeInTx(tx: Tx, accountId: string, source: ManagedComputerNoticeSourceV1,
    presentation?: Readonly<{ automaticRestartNowAsks: true }>,
) {
    return writeAccountNoticeInTx(tx, {
        accountId, logModule: 'managed-computer-notice',
        title: source.cause === 'spending_limit'
            ? spendingLimitTitle(source.target)
            : titles[source.cause],
        body: { v: 1, type: 'update', resolved: false, source, ...presentation },
    });
}

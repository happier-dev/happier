import type { ManagedComputerNoticeSourceV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { Tx } from '@/storage/inTx';
import { writeAccountNoticeInTx } from './writeAccountNotice';

const titles: Record<Exclude<ManagedComputerNoticeSourceV1['cause'], 'spending_limit'>, string> = {
    automatic_repair_completed: 'A computer came back after automatic repair',
    missed_restart: "A computer didn’t come back after a restart",
    repeated_restarts: "A computer restarted too often",
    stopped_files_delete: 'Files on a stopped computer will be deleted',
    ssh_host_key_changed: "A computer’s SSH identity changed",
    provider_sign_in: "A provider sign-in needs attention",
    unmatched_provider_resource: "A provider has a computer that is missing from this Home",
};

export function writeManagedComputerNoticeInTx(tx: Tx, accountId: string, source: ManagedComputerNoticeSourceV1,
    presentation?: Readonly<{ automaticRestartNowAsks: true }>,
) {
    return writeAccountNoticeInTx(tx, {
        accountId, logModule: 'managed-computer-notice',
        title: source.cause === 'spending_limit'
            ? (source.target.period === 'day' ? 'Daily cloud limit reached'
                : source.target.providerId ? 'Monthly provider limit reached' : 'Spending limit per month')
            : titles[source.cause],
        body: { v: 1, type: 'update', resolved: false, source, ...presentation },
    });
}

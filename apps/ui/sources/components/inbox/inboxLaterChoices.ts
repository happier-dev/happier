import { canSetAccountNoticeReminderV1, readAccountNoticeReminderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

import { writeLaterResult, type LaterChoices } from '@/components/reminders/laterMenu/useLaterMenu';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';

export function inboxNoticeLaterChoices(reminder?: Readonly<{
    entry: AccountNoticeArtifact;
    onSetReminder: (remindAt: number | null, signal?: AbortSignal) => Promise<void>;
}>, open = true): LaterChoices {
    const canSchedule = reminder !== undefined && canSetAccountNoticeReminderV1(reminder.entry.header);
    const current = open && canSchedule ? readAccountNoticeReminderV1(reminder.entry.header, Date.now()) : null;
    return {
        wording: 'later', current, canSchedule, canClear: current !== null,
        bind: () => {
            const write = (remindAt: number | null, signal?: AbortSignal) =>
                writeLaterResult(() => reminder!.onSetReminder(remindAt, signal));
            return { schedule: write, clear: signal => write(null, signal) };
        },
    };
}

export function inboxSessionLaterChoices(
    current: SessionReminderPresentation | null,
    readControlSession: () => Session,
    setReminder: InboxModel['setReminder'],
): LaterChoices {
    return {
        wording: 'later', current, canSchedule: true, canClear: current !== null,
        bind: () => {
            const session = readControlSession();
            const write = (remindAt: number | null, signal?: AbortSignal) =>
                writeLaterResult(() => setReminder(session, remindAt, signal));
            return { schedule: write, clear: signal => write(null, signal) };
        },
    };
}

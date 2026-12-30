import { gscServiceRef, seoActionId, SEO_ACTION_IDS } from '@happier-dev/plugins-seo/identity';
import type {
    PreparePrivateGscSchedule, WorkflowTriggerActionsDependencies,
} from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationRunCause';

import { Modal } from '@/modal';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { enrollInstalledBrokerSchedule, withdrawInstalledBrokerSchedule } from '@/sync/ops/actions/installedBrokerSchedule';
import { bindUiBrokerAccount, connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

export async function prepareHostedSearchConsoleSchedule(
    account: LazyActionAccountContext, draft: Parameters<PreparePrivateGscSchedule>[0], signal?: AbortSignal,
): ReturnType<PreparePrivateGscSchedule> {
    account.assertCurrent();
    signal?.throwIfAborted();
    const custody = bindUiBrokerAccount(account, signal);
    const trigger = AutomationTriggerIdSchema.safeParse(draft.triggerId);
    if (custody.kind !== 'bound' || !trigger.success) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const { broker: bound } = custody;
    const { connectedAccountId: accountId, gscProperty: property } = draft.cloudGrowth;
    const entry = await bound.persistence.readBrokerCredential({ service: gscServiceRef, accountId });
    if (!entry) return connectedAccountBrokerFailure('connected_account_not_found');
    const now = Date.now();
    const startsAt = draft.nextRunAt !== undefined && draft.nextRunAt > now
        ? draft.nextRunAt : now + draft.schedule.everyMs;
    const time = formatWithCachedDateTimeFormatter(startsAt, undefined, {
        year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    });
    const confirmed = await Modal.confirm(
        t('workflows.triggers.hosted.resumeSearchConsole'),
        [property, t('workflows.triggers.row.nextRun', { time })].join('\n'),
    );
    account.assertCurrent();
    signal?.throwIfAborted();
    if (!confirmed) return connectedAccountBrokerFailure('approval_canceled');
    if (startsAt <= Date.now()) return connectedAccountBrokerFailure('gsc_rearm_required');
    const broker = await enrollInstalledBrokerSchedule(bound, {
        entries: [entry],
        subject: { kind: 'schedule', automationId: draft.automationId, triggerId: trigger.data,
            triggerRevision: draft.triggerRevision, schedule: draft.schedule },
        actionId: seoActionId(SEO_ACTION_IDS.gscSync),
        input: { property, accountId },
        startsAt,
        endsAt: Number.MAX_SAFE_INTEGER,
    }, draft.predecessor);
    return { startsAt, broker };
}

export async function withdrawHostedSearchConsoleSchedule(
    account: LazyActionAccountContext,
    permission: Parameters<NonNullable<WorkflowTriggerActionsDependencies['withdrawPrivateGscSchedule']>>[0],
    signal?: AbortSignal,
    withdrawalTarget?: Parameters<NonNullable<WorkflowTriggerActionsDependencies['withdrawPrivateGscSchedule']>>[2],
): Promise<void> {
    const custody = bindUiBrokerAccount(account, signal);
    if (custody.kind !== 'bound') return connectedAccountBrokerFailure('broker_signer_unavailable');
    await withdrawInstalledBrokerSchedule(custody.broker, account.accountId, permission, withdrawalTarget);
}

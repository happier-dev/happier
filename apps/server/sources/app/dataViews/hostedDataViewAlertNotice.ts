import type { BrokerDataViewPrivateAlertResultV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import {
    formatWorkflowMetricAlertPeriod, formatWorkflowMetricNotice, workflowCheckNumberFormatOptions,
} from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

type Reading = NonNullable<BrokerDataViewPrivateAlertResultV1['facts']>[number];

function noticeReading({ value, periodStart, periodEnd }: Reading) {
    return { value: String(value), periodStart, periodEnd };
}

function noticeLimit(limit: number) {
    return new Intl.NumberFormat('en', workflowCheckNumberFormatOptions(limit)).format(limit);
}

export function formatHostedDataViewAlertNotice(facts: readonly Reading[], name?: string) {
    const latest = facts.at(-1);
    if (!latest) return undefined;
    const { direction, limit, secondLimit } = latest;
    return formatWorkflowMetricNotice({
        name,
        kind: limit === undefined ? 'recovery' : direction ? 'threshold' : 'alert',
        latest: noticeReading(latest),
        earlier: facts.slice(0, -1).map(noticeReading),
        threshold: direction && limit !== undefined ? { side: direction, limit: noticeLimit(limit) } : undefined,
        secondThreshold: direction && secondLimit !== undefined ? { side: direction, limit: noticeLimit(secondLimit) } : undefined,
        clock: 'utc',
    });
}

export function formatHostedDataViewAlert(kind: 'deliverRecovery' | 'deliver', periodTo: number, value: number, periodFrom?: number) {
    const title = kind === 'deliverRecovery' ? 'Back to normal' : 'Data View alert';
    return `${title} for ${formatWorkflowMetricAlertPeriod(periodTo, value, periodFrom)}`;
}

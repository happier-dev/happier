import { computeCanonicalDomainSeparatedHexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { BrokerDataViewPrivateAlertResultV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import type { PushTapRouteV1 } from '@happier-dev/protocol/push/pushTapRouteDataV1';
import {
    formatWorkflowMetricAlertPeriod, formatWorkflowRecoveryNoticeBody, formatWorkflowRecoveryNoticeTitle,
    formatWorkflowThresholdNoticeBody, formatWorkflowThresholdNoticeTitle, workflowCheckNumberFormatOptions,
} from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { submitHomeAlert } from '@/app/activity/remoteAlerts/submitHomeAlert';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { writeAccountNotice, writeAccountNoticeInTx, writeAccountNoticeOnce } from '@/app/activity/writeAccountNotice';
import { deleteArtifact } from '@/app/artifacts/artifactWriteService';
import type { Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

type HomeMonitorNotice = Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    name: string | undefined;
    body?: string;
}>;

/** What an unnamed check watches, as its list shows it. A query can hold a token, so it stays out. */
export function homeMonitorAddress({ target }: HomeMonitorDefinitionV1): string | undefined {
    if ('endpoint' in target) {
        const { host, pathname } = new URL(target.endpoint);
        return pathname === '/' ? host : host + pathname;
    }
    if ('hostname' in target) return target.hostname;
    return 'host' in target ? `${target.host}:${target.port}` : undefined;
}

export async function publishHomeMonitorNotice(
    { accountId, automationId, triggerId, name, body }: HomeMonitorNotice,
    healthPhase: 'open' | 'recovered',
    tx?: Tx,
    production = false,
): Promise<string | null> {
    const title = `${name ?? 'Check'} ${healthPhase === 'open' ? 'is failing' : 'is passing again'}`;
    const input: Parameters<typeof writeAccountNotice>[0] = { accountId, title, logModule: 'home-monitor', body: {
        v: 1, source: { kind: 'host', topic: 'home_check' }, type: healthPhase === 'open' && production ? 'blocked' : 'update',
        ...(healthPhase === 'open' && body ? { body } : {}),
        resolved: false, healthPhase, homeCheck: { automationId, triggerId, ...(name ? { name } : {}) },
    } };
    return tx ? await writeAccountNoticeInTx(tx, input) : await writeAccountNotice(input);
}

export async function publishHomeDataViewCrossing({
    accountId, automationId, triggerId, runId, artifactId, revision, periodEnd, kind, plainName, facts,
}: Readonly<{
    accountId: string; automationId: string; triggerId: string; runId: string;
    artifactId: string; revision: number; periodEnd: number; kind: 'deliver' | 'deliverRecovery';
    plainName?: string; facts?: BrokerDataViewPrivateAlertResultV1['facts'];
}>): Promise<'delivered' | 'inbox_retry' | 'inbox_refused' | 'phone_failed'> {
    const recovered = kind === 'deliverRecovery';
    const identity = [accountId, automationId, triggerId, String(periodEnd)];
    // A rearmed check can revisit a period. Keep the existing crossing ID and give recovery its own.
    if (recovered) identity.push(kind);
    const hex = computeCanonicalDomainSeparatedHexDigest('happier.home.data-view-check-notice.v1', identity);
    const noticeId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const dataView = { artifactId, revision };
    const title = recovered ? formatWorkflowRecoveryNoticeTitle() : 'Your alert was reached';
    let plainPresentation;
    if (recovered) {
        const body = facts?.map(({ value, periodStart, periodEnd }) => formatWorkflowRecoveryNoticeBody({
            value: String(value),
            ...(facts.length > 1 ? { period: { start: periodStart, end: periodEnd } } : {}),
        })).join('\n');
        plainPresentation = { title: formatWorkflowRecoveryNoticeTitle(plainName), body };
    } else if (facts?.length) {
        const readings = facts.flatMap(({ limit, ...reading }) => limit === undefined ? [] : [{
            ...reading, limit: new Intl.NumberFormat('en', workflowCheckNumberFormatOptions(limit)).format(limit),
        }]);
        const first = readings[0];
        if (first) plainPresentation = {
            title: plainName && first.direction
                ? formatWorkflowThresholdNoticeTitle({ name: plainName, side: first.direction, limit: first.limit })
                : plainName || title,
            body: readings.map(({ direction, value, limit, periodStart, periodEnd }) => direction
                ? formatWorkflowThresholdNoticeBody({ value: String(value), side: direction, limit,
                    ...(readings.length > 1 ? { period: { start: periodStart, end: periodEnd } } : {}),
                })
                : `Limit: ${limit} for ${formatWorkflowMetricAlertPeriod(periodEnd, value, periodStart)}`).join('\n'),
        };
    }
    const notice = await writeAccountNoticeOnce({ accountId, title, logModule: 'home-monitor', plainPresentation,
        body: { v: 1, type: 'update', resolved: false,
            source: { kind: 'host', topic: 'notify_me', actionRequestId: noticeId, open: { kind: 'data_view', ...dataView } },
        },
    }, noticeId).catch(error => {
        warn({ module: 'home-monitor', runId, errorName: error instanceof Error ? error.name : undefined },
            'Failed to save Data View Inbox notice');
        return undefined;
    });
    if (notice === undefined) return 'inbox_retry';
    if (notice === null) return 'inbox_refused';
    if (notice.didWrite && await submitHomeAlert({
        accountId, event: 'service_health', body: `${title}.`, logModule: 'home-check-alerts',
        readData: async () => ({
            topic: 'notify_me', homeServerIdentityId: await getOrCreateServerIdentityId(), accountId, dataView,
        } satisfies Extract<PushTapRouteV1, { topic: 'notify_me' }>['data']),
    }) === 'failed') {
        warn({ module: 'home-monitor', runId, errorCode: 'hosted_data_view_alert_phone_not_delivered' },
            'Data View phone alert was not delivered');
        return 'phone_failed';
    }
    return 'delivered';
}

export async function removeHomeMonitorNotice(accountId: string, noticeId: string): Promise<boolean> {
    try {
        const result = await deleteArtifact({ actorUserId: accountId, artifactId: noticeId });
        if (result.ok || result.error === 'not-found') return true;
        warn({ module: 'home-monitor', noticeId, reason: result.error }, 'Failed to remove Home check Inbox notice');
    } catch (error) {
        warn({ module: 'home-monitor', noticeId, errorName: error instanceof Error ? error.name : undefined },
            'Failed to remove Home check Inbox notice');
    }
    return false;
}

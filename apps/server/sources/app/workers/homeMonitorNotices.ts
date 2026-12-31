import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { computeCanonicalDomainSeparatedHexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { BrokerDataViewPrivateAlertResultV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import type { PushTapRouteV1 } from '@happier-dev/protocol/push/pushTapRouteDataV1';
import { formatWorkflowMetricMissingUpdatesNotice, formatWorkflowRecoveryNoticeTitle } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowCheckReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { formatHostedDataViewAlertNotice } from '@/app/dataViews/hostedDataViewAlertNotice';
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

type HomeDataViewNoticeResult =
    | Readonly<{ kind: 'inbox_retry' | 'inbox_refused' }>
    | Readonly<{ kind: 'delivered' | 'phone_failed'; told: Exclude<WorkflowCheckReadingV1['told'], false | undefined> }>;

export async function publishHomeDataViewNotice({
    accountId, automationId, triggerId, runId, artifactId, revision, time, kind, plainName, facts, metricCurve,
}: Readonly<{
    accountId: string; automationId: string; triggerId: string; runId: string;
    artifactId: string; revision: number; time: number; kind: 'deliver' | 'deliverRecovery' | 'missingUpdates';
    plainName?: string; facts?: BrokerDataViewPrivateAlertResultV1['facts'];
    metricCurve?: BrokerDataViewPrivateAlertResultV1['metricCurve'];
}>): Promise<HomeDataViewNoticeResult> {
    const identity = [accountId, automationId, triggerId, String(time)];
    // Keep the existing crossing ID. Recovery and missing updates can share its time.
    if (kind !== 'deliver') identity.push(kind);
    const hex = computeCanonicalDomainSeparatedHexDigest('happier.home.data-view-check-notice.v1', identity);
    const noticeId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const dataView = { artifactId, revision };
    const missing = kind === 'missingUpdates' ? formatWorkflowMetricMissingUpdatesNotice() : undefined;
    const check = missing ? undefined : AutomationTriggerReferenceV1Schema.parse({ automationId, triggerId });
    const crossing = metricCurve?.points[metricCurve.pointIndex]?.periodEnd ?? time;
    const title = missing?.title ?? (kind === 'deliverRecovery' ? formatWorkflowRecoveryNoticeTitle() : 'Your alert was reached');
    const plainPresentation = missing && plainName !== undefined ? formatWorkflowMetricMissingUpdatesNotice(plainName)
        : facts ? formatHostedDataViewAlertNotice(facts, plainName) : undefined;
    const notice = await writeAccountNoticeOnce({ accountId, title, logModule: 'home-monitor', plainPresentation,
        plainMetricCurve: metricCurve,
        body: { v: 1, type: kind === 'deliver' ? 'blocked' : 'update', resolved: false,
            source: { kind: 'host', topic: 'notify_me', actionRequestId: noticeId, open: { kind: 'data_view', ...dataView },
                ...(check ? { check } : {}),
            },
        },
    }, noticeId).catch(error => {
        warn({ module: 'home-monitor', runId, errorName: error instanceof Error ? error.name : undefined },
            'Failed to save Data View Inbox notice');
        return undefined;
    });
    if (notice === undefined) return { kind: 'inbox_retry' };
    if (notice === null) return { kind: 'inbox_refused' };
    const told = notice.plainPresentation ?? true;
    const phonePresentation = plainPresentation && notice.plainPresentation;
    if (notice.didWrite && await submitHomeAlert({
        accountId, event: 'service_health', title: phonePresentation?.title, retryRateLimited: true,
        body: phonePresentation?.body ?? missing?.body ?? `${title}.`, logModule: 'home-check-alerts',
        readData: async () => ({
            topic: 'notify_me', homeServerIdentityId: await getOrCreateServerIdentityId(), accountId, dataView,
            ...(check ? { numberCheck: check, crossing } : {}),
        } satisfies Extract<PushTapRouteV1, { topic: 'notify_me' }>['data']),
    }) === 'failed') {
        warn({ module: 'home-monitor', runId, errorCode: 'hosted_data_view_alert_phone_not_delivered' },
            'Data View phone alert was not delivered');
        return { kind: 'phone_failed', told };
    }
    return { kind: 'delivered', told };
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

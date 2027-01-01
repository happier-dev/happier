import { derivePrivateArtifactSourceIdV1 } from '@happier-dev/protocol/artifacts/idScope';
import type { SharedChartCheckOccurrenceKindV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { reserveSharedChartCheckOccurrence } from './reserveSharedChartCheckOccurrence';
import { canReadSharedCheckChartInTx, readSharedChartCheckRecipients, sharedChartCheckWhere } from './sharedChartCheckConsent';

/** Invoked by the Run owner after its existing notice and with its admitted Check identity. */
export async function tellSharedChartCheckRecipients(input: Readonly<{
    automationId: string;
    triggerId: string;
    occurrenceId: string;
    occurredAtMs: number;
    kind: SharedChartCheckOccurrenceKindV1;
    expectedChartArtifactId: string;
    metricCurve?: WorkflowMetricNoticeCurveV1;
}>): Promise<void> {
    if (!await reserveSharedChartCheckOccurrence(input)) return;
    const artifactId = input.expectedChartArtifactId;
    const check = await db.automationTrigger.findFirst({
        where: { ...sharedChartCheckWhere(input), chartArtifactId: artifactId },
        select: { sharedChartNoticeRecipientsJson: true },
    });
    if (!check?.sharedChartNoticeRecipientsJson) return;
    let failed = false;
    for (const recipient of readSharedChartCheckRecipients(check.sharedChartNoticeRecipientsJson)) {
        if (recipient.state !== 'accepted') continue;
        try {
            const noticeId = derivePrivateArtifactSourceIdV1(JSON.stringify([
                'shared_chart_check', input.occurrenceId, input.kind, recipient.accountId,
            ]), null);
            const written = await inTx(async tx => {
                const readable = await canReadSharedCheckChartInTx(tx, {
                    artifactId, accountId: recipient.accountId, authentication: backgroundDeliveryAuthentication(),
                });
                if (!readable) return true;
                return await writeAccountNoticeInTx(tx, {
                    artifactId: noticeId,
                    accountId: recipient.accountId,
                    title: 'shared_chart_check',
                    logModule: 'shared-chart-check-notices',
                    plainMetricCurve: input.metricCurve,
                    body: {
                        v: 1, type: 'update', resolved: false,
                        source: { kind: 'host', topic: 'shared_chart_check', event: input.kind,
                            chartRef: { artifactId }, occurredAtMs: input.occurredAtMs },
                    },
                });
            }, { transactionClass: 'artifact-create' });
            if (!written) failed = true;
        } catch {
            failed = true;
        }
    }
    if (failed) throw new Error('Shared Chart Check recipient delivery failed');
}

import { derivePrivateArtifactSourceIdV1 } from '@happier-dev/protocol/artifacts/idScope';
import type { SharedChartCheckOccurrenceKindV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';

import { db } from '@/storage/db';
import { isPrismaErrorCode } from '@/storage/prisma';

export async function reserveSharedChartCheckOccurrence(input: Readonly<{
    occurrenceId: string;
    kind: SharedChartCheckOccurrenceKindV1;
}>): Promise<boolean> {
    const type = 'shared_chart_check_notice_requested';
    const id = derivePrivateArtifactSourceIdV1(JSON.stringify([type, input.occurrenceId, input.kind]), null);
    try {
        await db.automationRunEvent.create({ data: { id, runId: input.occurrenceId, type } });
        return true;
    } catch (error) {
        if (isPrismaErrorCode(error, 'P2002')) return false;
        throw error;
    }
}

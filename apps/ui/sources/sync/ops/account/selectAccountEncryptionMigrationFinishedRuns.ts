import { isAccountEncryptionMigrationTransactionDeadline } from '@/sync/api/account/apiAccountEncryptionMigrate';
import type { AccountEncryptionMigrateAutomationsDirective, AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import {
    readServerHttpRequestBodyUtf8ByteLengthV1,
    SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
} from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

type AutomationMigration = Extract<AccountEncryptionMigrateAutomationsDirective, { action: 'migrate' }>;
export type ConvertedAccountEncryptionMigrationRun = AutomationMigration['runs'][number];

export function withAccountEncryptionMigrationFinishedRuns(
    request: AccountEncryptionMigrateRequest, total: number, selected: readonly ConvertedAccountEncryptionMigrationRun[],
): AccountEncryptionMigrateRequest {
    const mandatory = request.automations.action === 'migrate'
        ? request.automations : { templates: [], runs: [] };
    return {
        ...request,
        automations: {
            action: 'migrate', templates: mandatory.templates, runs: [...mandatory.runs, ...selected],
            retainedFinishedRuns: { afterRunId: selected.at(-1)?.runId ?? null, count: total - selected.length },
        },
    };
}

export function reduceAccountEncryptionMigrationFinishedRunsAfterDeadline(
    error: unknown, request: AccountEncryptionMigrateRequest, selectedCount: number,
) {
    if (!isAccountEncryptionMigrationTransactionDeadline(error) || selectedCount <= 0) return null;
    const { automations } = request;
    if (automations.action !== 'migrate' || !automations.retainedFinishedRuns || selectedCount > automations.runs.length) return null;
    const mandatoryCount = automations.runs.length - selectedCount;
    const smallerCount = Math.floor(selectedCount / 2);
    const total = automations.retainedFinishedRuns.count + selectedCount;
    return {
        request: withAccountEncryptionMigrationFinishedRuns(
            { ...request, automations: { ...automations, runs: automations.runs.slice(0, mandatoryCount) } },
            total, automations.runs.slice(mandatoryCount, mandatoryCount + smallerCount),
        ),
        selectedCount: smallerCount,
        retained: total - smallerCount,
    };
}

export async function selectAccountEncryptionMigrationFinishedRuns(params: Readonly<{
    request: AccountEncryptionMigrateRequest;
    total: number;
    finishedRuns: AsyncIterable<ConvertedAccountEncryptionMigrationRun>;
}>): Promise<ConvertedAccountEncryptionMigrationRun[]> {
    const base = withAccountEncryptionMigrationFinishedRuns(params.request, params.total, []);
    if (base.automations.action !== 'migrate') throw new Error('Expected the finished Run migration directive');
    const baseBytes = readServerHttpRequestBodyUtf8ByteLengthV1(base);
    if (baseBytes > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) return [];
    const baseMetadataBytes = readServerHttpRequestBodyUtf8ByteLengthV1(base.automations.retainedFinishedRuns);
    let usedBytes = baseBytes - baseMetadataBytes;
    const selected: ConvertedAccountEncryptionMigrationRun[] = [];
    for await (const row of params.finishedRuns) {
        const nextBytes = usedBytes + readServerHttpRequestBodyUtf8ByteLengthV1(row)
            + (base.automations.runs.length > 0 || selected.length > 0 ? 1 : 0);
        const metadataBytes = readServerHttpRequestBodyUtf8ByteLengthV1({
            afterRunId: row.runId, count: params.total - selected.length - 1,
        });
        if (nextBytes + metadataBytes > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) break;
        usedBytes = nextBytes;
        selected.push(row);
    }
    return selected;
}

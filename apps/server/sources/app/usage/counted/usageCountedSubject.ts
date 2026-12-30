import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { readLegacyUsageReportKey } from '../legacyUsageReportSchema';
import { isTeamCredentialOnlyUsageSource, PAID_AUTOMATIC_WORK_USAGE_SOURCE } from '../usageSourceClassifier';
import { usageAccountingSubjectIdentity, type ScopedUsageSubjectIdentity } from '../query/resolveScopedUsageContributions';
import { toScopedUsageEvidenceRow } from '../query/scopedUsageEventRow';

export type UsageCountSubject = ScopedUsageSubjectIdentity | readonly ['report', string | null, string | null];

export const usageCountEventIdentitySelect = {
    id: true, sessionId: true, machineId: true, agentId: true, source: true, metadata: true,
    teamCredentialResourceId: true, teamCredentialActorAccountId: true,
    teamCredentialExternalApiKeyId: true, teamCredentialSourceCredentialId: true,
} as const satisfies Prisma.UsageEventSelect;

export type UsageCountEventIdentity = {
    id: string;
    agentId: string | null;
    source: string | null;
    sessionId?: string | null;
    machineId?: string | null;
    metadata?: unknown;
    teamCredentialResourceId?: string | null;
    teamCredentialActorAccountId?: string | null;
    teamCredentialExternalApiKeyId?: string | null;
    teamCredentialSourceCredentialId?: string | null;
};

export function isCountedUsageSource(source: string | null): boolean {
    return source !== PAID_AUTOMATIC_WORK_USAGE_SOURCE && !isTeamCredentialOnlyUsageSource(source);
}

export function countedEventSubject(input: UsageCountEventIdentity,
    normalize = toScopedUsageEvidenceRow): UsageCountSubject | undefined {
    if (!isCountedUsageSource(input.source)) return undefined;
    const row = normalize(input);
    if (row.source === 'legacy_usage_report') {
        return ['report', row.sessionId ?? null, readLegacyUsageReportKey(row.metadata)];
    }
    return usageAccountingSubjectIdentity({ ...row, sessionId: row.sessionId ?? null, machineId: row.machineId ?? null });
}

export function countedReportSubject(report: { sessionId: string | null; key: string }): UsageCountSubject {
    return ['report', report.sessionId, report.key];
}

export function usageCountHead(accountId: string, subject: UsageCountSubject) {
    return { accountId, subject: JSON.stringify(subject),
        id: createHash('sha256').update(JSON.stringify([accountId, ...subject])).digest('hex') };
}

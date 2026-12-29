import { readUsageLimitIssueFailureIdentity } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

/** The provider refusal can be newer than the wait that began its recovery. */
export function readUsageLimitIssueFailureAtMs(fingerprint: string | null | undefined): number | undefined {
    if (!fingerprint) return undefined;
    const failureIdentity = readUsageLimitIssueFailureIdentity(fingerprint);
    if (failureIdentity === fingerprint) return undefined;
    const occurredAtMs = Number(failureIdentity.slice(failureIdentity.lastIndexOf(':') + 1));
    return Number.isSafeInteger(occurredAtMs) ? occurredAtMs : undefined;
}

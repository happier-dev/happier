import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { derivePrivateBrokerOccurrenceIdV1 } from '../deployments/privateBrokerOccurrenceIdV1.js';

export function deriveBrokerScheduledJobOperationIdV1(input: Readonly<{
    brokerId: string;
    homeId: string;
    accountId: string;
    permissionId: string;
    triggerId: string;
    triggerRevision: number;
    actionId: string;
    scheduledFor: number;
}>): string {
    const { brokerId, homeId, accountId, permissionId, triggerId, triggerRevision, actionId, scheduledFor } = input;
    const source = createCanonicalJsonSigningInput([brokerId, permissionId, triggerId, triggerRevision, actionId]);
    return derivePrivateBrokerOccurrenceIdV1('happier:broker:schedule:v1', homeId, accountId, source, scheduledFor);
}

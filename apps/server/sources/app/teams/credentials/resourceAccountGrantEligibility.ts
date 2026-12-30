import type { Tx } from '@/storage/inTx';

import { resolveShareAccountSubjectsInTx } from '../shareEligibility';

/** Existing grant subjects retain access after a relationship ends; every addition needs share admission. */
export async function areTeamCredentialAccountGrantSubjectsEligibleInTx(
    tx: Tx,
    input: Readonly<{
        custodianAccountId: string;
        accountIds: readonly string[];
        existingAccountGrants?: readonly Readonly<{ accountId: string }>[];
    }>,
): Promise<boolean> {
    const existingAccountIds = new Set(input.existingAccountGrants?.map(grant => grant.accountId));
    const newAccountIds = input.accountIds.filter(accountId => !existingAccountIds.has(accountId));
    if (newAccountIds.length === 0) return true;
    const eligible = await resolveShareAccountSubjectsInTx(tx, {
        actorAccountId: input.custodianAccountId,
        resourceOwnerAccountId: input.custodianAccountId,
        subjectAccountIds: newAccountIds,
        hasExistingGrant: false,
    });
    return eligible.every(subject => subject.ok);
}

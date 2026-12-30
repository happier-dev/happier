import { acquireAccountChangePublicationLocksInTx, markAccountsChanged } from '@/app/changes/markAccountChanged';
import type { Tx } from '@/storage/inTx';
import { publishTeamChangedInTx, TEAM_CHANGE_ENTITY_ID } from '../teamChanges';

type AccountResourcePublication = Readonly<{
    custodianAccountId: string;
    accountIds?: readonly string[];
}>;

export async function admitTeamCredentialAccountResourceMutationInTx(tx: Tx, input: AccountResourcePublication): Promise<void> {
    await acquireAccountChangePublicationLocksInTx(tx, [input.custodianAccountId, ...input.accountIds ?? []], {
        includeSingleAccount: true,
    });
}

export async function publishTeamCredentialResourceChangedInTx(tx: Tx, input: AccountResourcePublication & Readonly<{
    teamId: string | null;
}>): Promise<void> {
    const accountIds = [input.custodianAccountId, ...input.accountIds ?? []];
    if (input.teamId === null) {
        await markAccountsChanged(tx, { accountIds, entityId: TEAM_CHANGE_ENTITY_ID });
        return;
    }
    await publishTeamChangedInTx(tx, { teamId: input.teamId, additionalAccountIds: accountIds, discussions: 'unchanged' });
}

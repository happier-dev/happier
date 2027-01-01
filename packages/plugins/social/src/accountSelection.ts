import type { ConnectedAccountsService, QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { SOCIAL_PLUGIN_ID, SOCIAL_PURPOSE } from './actionIds.js';
import { selection, type SavedPostValue } from './postRecords.js';
import { refusal } from './providers/contract.js';

type AccountSelectionContext = {
    signal: AbortSignal;
    services: { connectedAccounts: Pick<ConnectedAccountsService, 'getBinding'> };
};

export type ProviderOperand = { contributedAccount?: QualifiedConnectedAccountRef; account?: unknown };
export function readSocialBinding(context: AccountSelectionContext, expectedAccount?: QualifiedConnectedAccountRef) {
    return context.services.connectedAccounts.getBinding(SOCIAL_PURPOSE, {
        signal: context.signal, ...(expectedAccount ? { expectedAccount } : {}),
    });
}

export async function selectedAccount(context: AccountSelectionContext, input: ProviderOperand = {}): Promise<QualifiedConnectedAccountRef> {
    if (input.contributedAccount) {
        if (input.account !== undefined || input.contributedAccount.service.pluginId === SOCIAL_PLUGIN_ID) throw refusal('invalid_input');
        return input.contributedAccount;
    }
    const binding = await readSocialBinding(context);
    if (!binding || binding.account.service.pluginId !== SOCIAL_PLUGIN_ID) throw refusal('reconnect_required');
    return binding.account;
}

export function selectedTeamId(request: ProviderOperand): string | null {
    if (request.account === undefined) return null;
    const selected = selection.parse(request.account);
    return 'teamId' in selected && typeof selected.teamId === 'string' ? selected.teamId : null;
}

export async function selectedRowAccount(row: SavedPostValue, context: AccountSelectionContext,
    request: ProviderOperand & { teamId?: string },
) {
    const account = await selectedAccount(context, request);
    if (!sameQualifiedConnectedAccountRef(account, row.account)) throw refusal('connected_account_not_authorized');
    const selectedTeam = selectedTeamId(request);
    if ((request.teamId !== undefined && selectedTeam !== null && request.teamId !== selectedTeam)
        || (row.siteId !== undefined && (request.teamId ?? selectedTeam) !== (row.teamId ?? null))) {
        throw refusal('connected_account_not_authorized');
    }
    return account;
}

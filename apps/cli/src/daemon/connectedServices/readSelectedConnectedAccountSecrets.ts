import type { ConnectedAccountCredentialSecretReader } from '@happier-dev/cli-common/connectedAccounts';

export async function readSelectedConnectedAccountSecrets(
    secrets: ConnectedAccountCredentialSecretReader,
    selections: Readonly<Record<string, Readonly<{ ref: string }>>>,
    signal?: AbortSignal,
): Promise<Readonly<Record<string, string>>> {
    const reader = await secrets.admit(Object.values(selections).map(selection => selection.ref), { signal }) ?? secrets;
    return Object.fromEntries(await Promise.all(Object.entries(selections).map(async ([fieldId, selection]) => {
        const value = await reader.read(selection.ref, { signal });
        if (value === null) throw new Error('connected_account_credential_secret_unavailable');
        return [fieldId, value];
    })));
}

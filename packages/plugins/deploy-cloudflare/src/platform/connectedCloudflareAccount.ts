import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';

/** The Cloudflare account a connection was verified against. Browser sign-in records its user as the
 * provider account and the chosen Cloudflare account as the organization; a token records the account itself. */
export async function readConnectedCloudflareAccount(credentialRef: QualifiedConnectedAccountRef,
  context: Pick<PluginAccountActionContext, 'services' | 'signal'>): Promise<{ accountId: string; displayName?: string } | null> {
  const listed = await context.services.actions.execute('connectedServices.accounts.list',
    { service: credentialRef.service }, { signal: context.signal });
  context.signal.throwIfAborted();
  const profile = 'accounts' in listed ? listed.accounts.find(({ account }) =>
    account.ref.accountId === credentialRef.accountId
      && account.ref.service.pluginId === credentialRef.service.pluginId
      && account.ref.service.localId === credentialRef.service.localId)?.account : undefined;
  const accountId = profile?.authenticationModeId === 'oauth'
    ? profile.providerIdentity?.organizationId : profile?.providerIdentity?.accountId;
  return accountId ? { accountId, ...(profile?.displayName ? { displayName: profile.displayName } : {}) } : null;
}

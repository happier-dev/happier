import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { listSelectedProviderCredentialRefsV1, type SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';

import { LentConnectedAccountsRefusedError, SESSION_RESTART_REFUSAL } from '@/daemon/connectedServices/sessionGrants/lentConnectedAccounts';
import { projectSelectedProviderSnapshot, readProviderProjectionSnapshot } from '@/providers/settings/read';
import { resolveAccountSettingsScopeKeyForAccount } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { openSessionModelTransitionProviderV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { withInstallationXWingIdentity } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { ScopedSessionRequester } from '../spawn/scopedSessionLaunch';
import type { TrackedSession } from '../types';

/** The kept start supplies the scope of the exact Session and installation, without using the installed Account. */
export async function openSessionModelTransitionProvider({ sealed, requester, sessionId }: Readonly<{
  sealed: Parameters<typeof openSessionModelTransitionProviderV1>[0]['sealed'];
  requester: ScopedSessionRequester;
  sessionId: string;
}>): Promise<SelectedProviderConnectionV1 | null> {
  const binding = requester.start?.binding;
  if (binding?.accountEncryptionMode !== 'e2ee' || binding.accountId === binding.custodianAccountId) return null;
  const installation = readInstallationIdentityIfExistsSync();
  if (!installation || installation.installationId !== binding.installationId) return null;
  const selected = await withInstallationXWingIdentity(installation, installationXWing =>
    openSessionModelTransitionProviderV1({ sealed, sessionId, installationXWing, homeId: requester.homeServerIdentityId,
      accountId: binding.accountId, machineId: binding.machineId, installationId: binding.installationId }));
  // All-computer consent applies only on the Provider owner's own computers.
  return selected && { ...selected, catalog: { ...selected.catalog, accountGrants: [] } };
}

/**
 * What the Session's later model checks and its Runs read as its person's Providers. An encrypted person's own list can't
 * be read here, so it is the Provider they lent to this Session. Its key is held in memory only: after a restart of this
 * daemon the Provider is still known, and its use is refused until the person's next start brings the key again.
 */
export function withLentProvider(context: SavedSecretOperationContextV1, tracked: TrackedSession | null | undefined): SavedSecretOperationContextV1 {
  const lent = readLentProvider(tracked);
  return lent && context.settingsWithheld ? withSelectedProvider(context, lent) : context;
}

/** The same Account, whose only Provider is the one that was brought for this use. */
export function withSelectedProvider(context: SavedSecretOperationContextV1, selected: SelectedProviderConnectionV1): SavedSecretOperationContextV1 {
  const operation = { ...context, selectedProviderConnection: selected };
  const snapshot = readProviderProjectionSnapshot(operation);
  return { ...operation, readSnapshot: () => context.readSnapshot() && snapshot };
}

/** A check without a new delivery can only use the Provider this encrypted Session already holds. */
function assertLentProvider(context: SavedSecretOperationContextV1, tracked: TrackedSession | null | undefined, connectionId: string | null | undefined): void {
  if (!context.settingsWithheld || !connectionId || readLentProvider(tracked)?.catalog.connections[0]?.id === connectionId) return;
  throw createProviderErrorV1('provider_switch_unsupported', { connectionId });
}

/** An Agent about to start on the lent Provider needs its key too, and so does taking over the Session's running model. Without it the person continues the Session, which brings it. */
export function assertLentProviderKey(context: SavedSecretOperationContextV1, tracked: TrackedSession | null | undefined, connectionId: string | null | undefined): void {
  assertLentProvider(context, tracked, connectionId);
  if (context.settingsWithheld && connectionId) assertLentKeyHeld(tracked);
}

function assertLentKeyHeld(tracked: TrackedSession | null | undefined): void {
  const lent = readLentProvider(tracked);
  if (lent && !tracked?.lentProvider && listSelectedProviderCredentialRefsV1(lent).length > 0) {
    throw new LentConnectedAccountsRefusedError(SESSION_RESTART_REFUSAL.code, SESSION_RESTART_REFUSAL.message);
  }
}

export type LentProviderAuthorization = Readonly<{
  accountSettingsSnapshot: ActiveAccountSettingsSnapshot;
  grantedProviderSecrets: ReadonlyMap<string, string>;
}>;

/** What a Session or its Run is authorized with when its person's sign-in isn't here, as at the Session's start: one Provider they sent, with its keys. */
export function projectLentProviderAuthorization(requester: ScopedSessionRequester, tracked: TrackedSession, connectionId: string | null | undefined,
  brought?: SelectedProviderConnectionV1): LentProviderAuthorization {
  const provider = brought ?? readLentProvider(tracked);
  if (!provider || !connectionId || provider.catalog.connections[0]?.id !== connectionId) {
    throw createProviderErrorV1('provider_switch_unsupported', { connectionId: connectionId ?? undefined });
  }
  if (!brought) assertLentKeyHeld(tracked);
  const { accountId } = requester.attribution;
  const credentials = provider.credentials ?? [];
  return {
    accountSettingsSnapshot: projectSelectedProviderSnapshot(
      { ...provider, credentials: credentials.map(({ ref }) => ({ ref, value: '' })) },
      { scopeKey: resolveAccountSettingsScopeKeyForAccount(accountId), ownerAccountId: accountId, withoutAccountSignIn: true }),
    grantedProviderSecrets: new Map(credentials.map(({ ref, value }) => [ref, value])),
  };
}

function readLentProvider(tracked: TrackedSession | null | undefined) {
  return tracked?.lentProvider ?? tracked?.scopedSessionRequester?.startValues?.provider;
}

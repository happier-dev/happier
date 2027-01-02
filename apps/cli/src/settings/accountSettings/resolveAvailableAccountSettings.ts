import type { AccountSettings } from '@happier-dev/protocol'

import type { HomeReadConnection } from '@/api/client/retryHomeOperation'
import type { StoredCredentials } from '@/persistence'
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot'
import { bootstrapAccountSettingsContext, type AccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext'
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey'

type AccountSettingsReadInput = Readonly<{
  credentials?: StoredCredentials | null;
  publication?: 'invocation';
  /** Before this process has read any settings, wait for the read that has just begun. */
  waitForFirstRead?: true;
  signal?: AbortSignal;
  homeConnection?: HomeReadConnection;
}>

export type AvailableAccountSettingsSnapshot = Pick<AccountSettingsContext, 'settings' | 'rawSettings'>

export async function resolveAvailableAccountSettings(params: AccountSettingsReadInput): Promise<AccountSettings | null> {
  return (await resolveAvailableAccountSettingsSnapshot(params))?.settings ?? null
}

export async function resolveAvailableAccountSettingsSnapshot(
  params: AccountSettingsReadInput,
): Promise<AvailableAccountSettingsSnapshot | null> {
  params.signal?.throwIfAborted()
  const credentials = params.credentials ?? null
  const active = getActiveAccountSettingsSnapshot()
  if (!credentials) return active && active.source !== 'none' ? active : null
  if (active?.scopeKey === resolveAccountSettingsScopeKey(credentials) && active.source !== 'none') return active

  try {
    const ctx = await bootstrapAccountSettingsContext({
      credentials,
      mode: params.publication === 'invocation' ? 'blocking' : 'fast',
      refresh: 'auto',
      publication: params.publication,
      signal: params.signal,
      homeConnection: params.homeConnection,
    })
    params.signal?.throwIfAborted()
    const settled = params.waitForFirstRead && ctx.source === 'none' && ctx.whenRefreshed ? await ctx.whenRefreshed : ctx
    params.signal?.throwIfAborted()
    return settled.source === 'none' ? null : settled
  } catch {
    params.signal?.throwIfAborted()
    return null
  }
}

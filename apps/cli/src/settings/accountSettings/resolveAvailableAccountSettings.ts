import type { AccountSettings } from '@happier-dev/protocol'

import type { StoredCredentials } from '@/persistence'
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot'
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext'
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey'

export async function resolveAvailableAccountSettings(params: Readonly<{
  credentials?: StoredCredentials | null;
  publication?: 'invocation';
  /** Before this process has read any settings, wait for the read that has just begun. */
  waitForFirstRead?: true;
  signal?: AbortSignal;
}>): Promise<AccountSettings | null> {
  params.signal?.throwIfAborted()
  const credentials = params.credentials ?? null
  const active = getActiveAccountSettingsSnapshot()
  if (!credentials) return active && active.source !== 'none' ? active.settings : null
  if (active?.scopeKey === resolveAccountSettingsScopeKey(credentials) && active.source !== 'none') return active.settings

  try {
    const ctx = await bootstrapAccountSettingsContext({
      credentials,
      mode: params.publication === 'invocation' ? 'blocking' : 'fast',
      refresh: 'auto',
      publication: params.publication,
      signal: params.signal,
    })
    params.signal?.throwIfAborted()
    const settled = params.waitForFirstRead && ctx.source === 'none' && ctx.whenRefreshed ? await ctx.whenRefreshed : ctx
    params.signal?.throwIfAborted()
    return settled.source === 'none' ? null : settled.settings
  } catch {
    params.signal?.throwIfAborted()
    return null
  }
}

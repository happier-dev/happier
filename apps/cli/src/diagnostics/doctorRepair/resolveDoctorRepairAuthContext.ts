import { configuration } from '@/configuration';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl, resolveStoredProfileHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { readSettings, readStoredCredentialCustodyForServerId, readStoredCredentials, readStoredCredentialsForServerId } from '@/persistence';
import { validateStoredAuthTokenAgainstServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import type { DaemonHomeRouteObservation } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { readUnregisteredHomeCompatibility } from '@/daemon/homeRouteStatus';
import { readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';

import type { AuthSignalsForProfile } from './classifyAuth';

/**
 * Assemble auth signals for every configured server profile + the active
 * server URL, using the process selection unless an explicit profile is requested. Machine registration comes
 * only from the account-scoped server-confirmation fact written after the
 * server accepts the local identity; local id allocation alone is not enough.
 *
 * Live-check policy: a stored token is checked for the active profile only.
 * Inactive profile credential files are read locally but never probed over the
 * network; their state is rendered as stored-but-unverified until selected.
 */
export async function resolveDoctorRepairAuthContext(params: Readonly<{
  /**
   * When set, the auth signals are built as if this profile were active —
   * driving live-check, expiry, and `isActive` flags off it instead of
   * the process's runtime selection. Surfaces absence: when no profile matches,
   * `targetProfileExists` is `false`.
   */
  targetServerId: string | null;
  /** A published observation for the selected Home only. */
  homeRoute?: DaemonHomeRouteObservation;
} > = { targetServerId: null }): Promise<Readonly<{
  activeServerUrl: string | null;
  authSignals: readonly AuthSignalsForProfile[];
  hasAnyServerProfile: boolean;
  /**
   * `null` when no `targetServerId` was passed (unscoped report).
   * `true` when the requested server profile exists in settings.
   * `false` when the requested server profile is not configured — the
   * caller emits `server_profile_missing` in this case.
   */
  targetProfileExists: boolean | null;
}>> {
  const [settings, credentials] = await Promise.all([
    readSettings().catch(() => null),
    (params.targetServerId === null
      ? readStoredCredentials()
      : readStoredCredentialsForServerId(params.targetServerId)
    ).catch(() => null),
  ]);
  const servers = settings?.servers ?? {};
  const profiles = Object.values(servers).filter((p): p is NonNullable<typeof p> => Boolean(p));
  const hasAnyServerProfile = profiles.length > 0;

  // When `--server <id>` is set, the report treats THAT profile as active
  // for the purpose of finding generation. Settings aren't mutated; only
  // the in-memory snapshot used to build this report.
  const effectiveActiveServerId = params.targetServerId ?? configuration.activeServerId;
  const activeProfile = profiles.find((p) => p.id === effectiveActiveServerId) ?? null;
  const targetProfileExists = params.targetServerId === null
    ? null
    : activeProfile !== null;
  const activeServerUrl = params.targetServerId === null
    ? configuration.serverUrl
    : activeProfile?.serverUrl ?? configuration.serverUrl ?? null;
  const signalProfiles = params.targetServerId === null && !activeProfile
    ? [...profiles, { id: effectiveActiveServerId, name: effectiveActiveServerId, serverUrl: configuration.serverUrl }]
    : profiles;

  // Live expiry check for the active profile only. The credentials file is
  // profile-scoped, so `credentials.token` belongs to the selected profile.
  // Reachability tells the renderer whether we actually
  // confirmed the auth state — critical when the relay is down, so users
  // don't see a misleading "signed in" when we couldn't verify.
  const activeToken = String(credentials?.token ?? '').trim();
  let activeCredentialState: AuthSignalsForProfile['credentialState'] = 'missing';
  let activeApiUrl: string | undefined;
  let activeConnectionFailureMessage: string | undefined;
  if ((params.targetServerId === null || activeProfile) && activeToken) {
    const profileOrigin = params.targetServerId === null ? null : resolveServerProfileApiUrl(activeProfile!);
    activeApiUrl = profileOrigin === null
      ? resolveServerHttpBaseUrl()
      : resolveStoredProfileHttpBaseUrl(effectiveActiveServerId, profileOrigin) ?? normalizeServerHttpBaseUrl(profileOrigin);
    const result = await validateStoredAuthTokenAgainstServer({ baseUrl: activeApiUrl, token: activeToken });
    activeCredentialState = result.state;
    if (result.state === 'unknown') activeConnectionFailureMessage = result.connectionFailureMessage;
  }

  const inactiveCredentialStateByServerId = new Map(
    await Promise.all(profiles.filter((profile) => profile.id !== effectiveActiveServerId).map(async (profile) => [
      profile.id,
      await readStoredCredentialCustodyForServerId(profile.id) ? 'stored-unverified' : 'missing',
    ] as const)),
  );

  const signals: AuthSignalsForProfile[] = await Promise.all(signalProfiles.map(async profile => {
    const registration = await readMachineRegistration(profile.id);
    const isActive = profile.id === effectiveActiveServerId;
    const machineRegistered = resolveRegisteredMachineId(registration) !== null && registration.confirmedByServer === true;
    const registrationBlocker = isActive && activeApiUrl && !machineRegistered
      ? await readUnregisteredHomeCompatibility({
        serverUrl: activeApiUrl, authenticated: activeCredentialState === 'valid',
        homeRoute: params.homeRoute, signInRefusal: registration.signInRefusal,
      })
      : undefined;
    return {
      serverId: profile.id,
      serverName: profile.name || profile.id,
      serverUrl: isActive && params.targetServerId === null ? configuration.serverUrl : profile.serverUrl,
      ...(isActive && !activeProfile ? { isRuntimeOnly: true } : {}),
      credentialState: isActive
        ? activeCredentialState
        : inactiveCredentialStateByServerId.get(profile.id) ?? 'missing',
      machineRegistered,
      ...(registrationBlocker ? { registrationBlocker } : {}),
      ...(isActive && activeConnectionFailureMessage ? { connectionFailureMessage: activeConnectionFailureMessage } : {}),
      isActive,
    };
  }));

  return { activeServerUrl, authSignals: signals, hasAnyServerProfile, targetProfileExists };
}

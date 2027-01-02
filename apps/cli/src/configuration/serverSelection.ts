import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { normalizeAccountServiceEndpoint } from '@happier-dev/protocol/auth/accountServiceEndpoint';
import { createServerAddressComparableKey, createServerUrlComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import { resolveBuildDefaultProfile, resolveDefaultWebappUrl, type BuildDefaultProfile } from '@happier-dev/cli-common/happierCloud';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { HomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import {
  assertOrganizationPolicyEndpointAllowed,
  getOrganizationPolicyLock,
  type OrganizationPolicyLoadResult,
} from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { readDeclaredHomeCertificateOrigin, readHomeHttpsOrigin } from '@/server/homeClientCertificateFiles';
import { deriveServerIdFromUrl, sanitizeServerIdForFilesystem } from '@/server/serverId';
import { isLocalishServerUrl } from '@/server/serverUrlClassification';
import { projectServerProfileObservation, readSavedProfileObservations, resolveObservedServerProfileUrls, resolveRetainedHttpsProfileUrl } from '@/server/serverProfileObservationsFile';
import { resolveCliHomeStoragePaths } from './homeStoragePaths';
import { readSettingsFileSnapshotSync } from './settingsFileSnapshot';

type ServerProfileApplicationRoute = Readonly<{
  serverUrl: string;
  localServerUrl?: string | null;
  keptApplicationUrl?: string;
  homeConnectionDescriptor?: HomeConnectionDescriptorV1;
  homeConnectionDescriptorAuthority?: 'advisory' | 'exact';
}>;

type PersistedServerProfile = ServerProfileApplicationRoute & Readonly<{
  id: string;
  pairingServerUrl?: string;
  webappUrl: string;
  clientCertificate?: unknown;
}>;

type PersistedServerSettings = Readonly<{
  activeServerId: string;
  /** The file records that no Home is active, as after removing the last one. A file without that record gets the default Home. */
  noActiveHome?: true;
  servers: Record<string, PersistedServerProfile>;
}>;

export function readActiveServerFromSettingsFile(path: string): PersistedServerSettings | null {
  try {
    const { raw } = readSettingsFileSnapshotSync(path);
    if (!raw || typeof raw !== 'object') return null;
    const schemaVersion = Number((raw as any).schemaVersion ?? 0);
    if (!Number.isFinite(schemaVersion) || schemaVersion < 5) return null;
    const activeServerId = sanitizeServerIdForFilesystem((raw as any).activeServerId ?? '', '');
    const serversRaw = (raw as any).servers;
    if (!serversRaw || typeof serversRaw !== 'object') return null;

    let observations: ReturnType<typeof readSavedProfileObservations> = null;
    try {
      observations = readSavedProfileObservations(path);
    } catch {
      // Saved addresses remain usable when their optional observations cannot be read.
    }
    const servers: Record<string, PersistedServerProfile> = {};
    const normalizeUrl = (value: unknown): string => String(value ?? '').trim().replace(/\/+$/, '');
    for (const [id, value] of Object.entries(serversRaw as Record<string, any>)) {
      if (!value || typeof value !== 'object') continue;
      const sid = sanitizeServerIdForFilesystem(String(value.id ?? id), '');
      const server = projectServerProfileObservation(observations?.[sid], value);
      const webappUrl = normalizeUrl(server.webappUrl);
      const homeConnectionDescriptor = HomeConnectionDescriptorV1Schema.safeParse(server.homeConnectionDescriptor);
      const urls = resolveObservedServerProfileUrls(server, homeConnectionDescriptor.data, normalizeUrl);
      if (!sid || !urls.serverUrl || !webappUrl) continue;
      // Exact descriptors project the Home's current URL over the address saved for this profile.
      const exactDescriptor = server.homeConnectionDescriptorAuthority !== 'advisory' ? homeConnectionDescriptor.data : undefined;
      const pairingServerUrl = exactDescriptor
        ? normalizeUrl(value.serverUrl)
        : '';

      servers[sid] = {
        id: sid,
        ...urls,
        ...(exactDescriptor ? { homeConnectionDescriptor: exactDescriptor } : {}),
        ...(pairingServerUrl ? { pairingServerUrl } : {}),
        webappUrl,
        clientCertificate: value.clientCertificate,
      };
    }
    // A one-command URL or ID can address a saved profile even when no
    // default CLI profile has been selected on this machine.
    return { activeServerId, ...((raw as any).activeServerId === '' ? { noActiveHome: true as const } : {}), servers };
  } catch {
    return null;
  }
}

export function createServerSelectionCertificateReader(
  persisted: PersistedServerSettings | null,
  activeServerId: string,
  apiServerUrl: string,
  options: Readonly<{ unboundHomeAddress: boolean; organizationPolicy: OrganizationPolicyLoadResult }>,
) {
  const { organizationPolicy, unboundHomeAddress } = options;
  const homeLocked = getOrganizationPolicyLock(organizationPolicy, 'home') !== null;
  const useOtherSavedOrigins = !unboundHomeAddress && !homeLocked;
  // A locked Home can coexist with a separately configured service at another TLS origin.
  const serviceEndpoint = homeLocked && organizationPolicy.status === 'loaded' ? organizationPolicy.policy.accountService?.url : undefined;
  const serviceOrigin = serviceEndpoint ? readHomeHttpsOrigin(serviceEndpoint) : null;
  const separateServiceOrigin = serviceOrigin !== readHomeHttpsOrigin(apiServerUrl) ? serviceOrigin : null;
  const active = persisted?.servers[activeServerId];
  const association = active?.clientCertificate;
  const activeOrigin = association === undefined ? undefined
    : readDeclaredHomeCertificateOrigin(association) ?? readHomeHttpsOrigin(apiServerUrl);
  const savedByOrigin = new Map<string, PersistedServerProfile | undefined>();
  const savedByEndpoint = new Map<string, PersistedServerProfile | undefined>();
  for (const profile of Object.values(persisted?.servers ?? {})) {
    if (profile.clientCertificate === undefined) continue;
    const endpoint = normalizeAccountServiceEndpoint(resolveServerProfileApiUrl(profile));
    if (!endpoint) continue;
    const origin = readHomeHttpsOrigin(endpoint);
    if (!origin || (profile !== active && !useOtherSavedOrigins && origin !== separateServiceOrigin)) continue;
    if (profile === active || !savedByEndpoint.has(endpoint)) {
      savedByEndpoint.set(endpoint, profile);
    } else if (savedByEndpoint.get(endpoint)?.id !== activeServerId) {
      savedByEndpoint.set(endpoint, undefined);
    }
  }
  const exactServiceProfile = (endpoint: string) => {
    const normalized = normalizeAccountServiceEndpoint(endpoint);
    const profile = normalized ? savedByEndpoint.get(normalized) : undefined;
    if (!profile || profile.clientCertificate === undefined) return undefined;
    const origin = profile === active ? activeOrigin : readDeclaredHomeCertificateOrigin(profile.clientCertificate);
    return origin === readHomeHttpsOrigin(endpoint) ? profile : undefined;
  };
  if (persisted && (useOtherSavedOrigins || separateServiceOrigin)) {
    // Resolve the original sign-in address without applying the announced route.
    // Removing that address's certificate must leave it without a personal binding.
    const signInOrigin = active && readHomeHttpsOrigin(resolveServerProfileApiUrl({
      serverUrl: active.pairingServerUrl ?? active.serverUrl,
      localServerUrl: active.localServerUrl,
    }));
    for (const profile of Object.values(persisted.servers)) {
      if (profile === active) continue;
      const origin = readDeclaredHomeCertificateOrigin(profile.clientCertificate);
      if (!origin || origin === activeOrigin || origin === signInOrigin) continue;
      if (!useOtherSavedOrigins && origin !== separateServiceOrigin) continue;
      savedByOrigin.set(origin, savedByOrigin.has(origin) ? undefined : profile);
    }
  }
  const selectHomeProfile = (targetUrl: string, serverId?: string) => {
    const origin = readHomeHttpsOrigin(targetUrl);
    if (!origin) return undefined;
    if (serverId !== undefined) {
      if (homeLocked && serverId !== activeServerId) return undefined;
      const profile = persisted?.servers[serverId];
      if (!profile || profile.clientCertificate === undefined) return undefined;
      const profileOrigin = readDeclaredHomeCertificateOrigin(profile.clientCertificate)
        ?? readHomeHttpsOrigin(resolveServerProfileApiUrl(profile));
      return origin === profileOrigin ? profile : undefined;
    }
    if (origin === activeOrigin) return active;
    if (useOtherSavedOrigins) return savedByOrigin.get(origin);
    return undefined;
  };
  return Object.assign(
    (targetUrl: string, serverId?: string) => selectHomeProfile(targetUrl, serverId)?.clientCertificate,
    {
      accountServiceCertificate(endpoint: string) {
        return exactServiceProfile(endpoint)?.clientCertificate;
      },
      exactAccountServiceProfileId(endpoint: string, homeServerIdentityId: string): string | undefined {
        const profile = exactServiceProfile(endpoint);
        const identity = profile?.homeConnectionDescriptor?.homeServerIdentityId;
        return identity && identity !== homeServerIdentityId ? undefined : profile?.id;
      },
    },
  );
}

function normalizeServerUrl(url: string): string {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

export function resolveServerProfileApiUrl(
  profile: ServerProfileApplicationRoute,
  target?: Pick<ResolvedHomeTarget, 'canonicalAuthUrl' | 'applicationUrl'>,
): string {
  const localServerUrl = normalizeServerUrl(profile.localServerUrl ?? '');
  const serverUrl = normalizeServerUrl(profile.serverUrl);
  const kept = profile.keptApplicationUrl;
  // A same-Home forward changes reachability, never descriptor authority or
  // the credential audience. A route saved for another canonical URL cannot follow it.
  if (target) {
    const retained = resolveRetainedHttpsProfileUrl(serverUrl, target.canonicalAuthUrl);
    const forwardHomeUrl = (retained || kept) && profile.homeConnectionDescriptorAuthority === 'exact'
      ? profile.homeConnectionDescriptor?.canonicalServerUrl ?? profile.serverUrl
      : profile.serverUrl;
    return localServerUrl
      && createServerAddressComparableKey(forwardHomeUrl) === createServerAddressComparableKey(target.canonicalAuthUrl)
      ? localServerUrl
      : kept ?? retained ?? normalizeServerUrl(target.applicationUrl);
  }
  if (localServerUrl) return localServerUrl;
  // An exact observation can supply the HTTPS route while the sign-in address stays fixed.
  const descriptor = profile.homeConnectionDescriptorAuthority !== 'advisory' ? profile.homeConnectionDescriptor : undefined;
  const retained = descriptor && resolveRetainedHttpsProfileUrl(serverUrl, descriptor.canonicalServerUrl);
  const announcedUrl = descriptor && resolveDescriptorApplicationOrigin(descriptor);
  return kept ?? retained ?? (announcedUrl?.startsWith('https://') ? announcedUrl : serverUrl);
}

function safeCreateComparableServerUrlKey(url: string | null | undefined): string {
  const value = String(url ?? '').trim();
  if (!value) return '';
  try {
    return createServerAddressComparableKey(value);
  } catch {
    return '';
  }
}

export function matchesServerProfileAddress(server: Readonly<{ serverUrl: string; localServerUrl?: string | null }>, url: string): boolean {
  const targetComparableKey = safeCreateComparableServerUrlKey(url);
  const serverComparableKey = safeCreateComparableServerUrlKey(server.serverUrl);
  if (targetComparableKey && serverComparableKey && targetComparableKey === serverComparableKey) return true;
  if (normalizeServerUrl(server.serverUrl) === url) return true;
  const local = normalizeServerUrl(server.localServerUrl ?? '');
  if (local && local === url) return true;
  const localComparableKey = safeCreateComparableServerUrlKey(server.localServerUrl ?? '');
  return Boolean(targetComparableKey && localComparableKey && targetComparableKey === localComparableKey);
}

function matchesSelectedProfileAddress(profile: PersistedServerProfile, url: string): boolean {
  const pairingAddress = safeCreateComparableServerUrlKey(profile.pairingServerUrl);
  return matchesServerProfileAddress(profile, url)
    || (pairingAddress !== '' && pairingAddress === safeCreateComparableServerUrlKey(url));
}

function hasAccessKeyForServerId(serversDir: string, id: string): boolean {
  try {
    return existsSync(join(serversDir, id, 'access.key'));
  } catch {
    return false;
  }
}

function findSavedPairingProfile(
  persisted: PersistedServerSettings | null,
  url: string,
  addressId: string,
  serversDir: string,
): PersistedServerProfile | undefined {
  const key = safeCreateComparableServerUrlKey(url);
  if (!key || !persisted || persisted.servers[addressId] || hasAccessKeyForServerId(serversDir, addressId)) return undefined;
  const matches = Object.values(persisted.servers).filter(profile =>
    safeCreateComparableServerUrlKey(profile.pairingServerUrl) === key);
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolveInvocationUrlServerId(
  settingsFile: string, serverUrl: string, localServerUrl?: string | null,
): string {
  const addressId = deriveServerIdFromUrl(serverUrl);
  const legacyId = deriveServerIdFromUrl(createServerUrlComparableKey(serverUrl));
  const persisted = readActiveServerFromSettingsFile(settingsFile);

  // Released URL-only sign-ins used the origin ID. A saved endpoint can establish
  // which Home owns that ID. A bare credential file cannot.
  const legacyProfile = persisted?.servers[legacyId];
  const addressKey = createServerAddressComparableKey(serverUrl);
  if (addressId !== legacyId && safeCreateComparableServerUrlKey(legacyProfile?.serverUrl) === addressKey) return legacyId;
  const { serversDir } = resolveCliHomeStoragePaths(dirname(settingsFile));
  const addressMatches = Object.values(persisted?.servers ?? {}).filter(profile => matchesServerProfileAddress(profile, serverUrl));
  if (addressMatches.length > 0) {
    const [profile] = addressMatches;
    const requestUrl = localServerUrl ?? serverUrl;
    // A named profile can already have a certificate for this address before its first sign-in.
    if (addressMatches.length === 1 && profile && !persisted?.servers[addressId]
      && !hasAccessKeyForServerId(serversDir, addressId) && matchesSelectedProfileAddress(profile, requestUrl)
      && (hasAccessKeyForServerId(serversDir, profile.id)
        || readDeclaredHomeCertificateOrigin(profile.clientCertificate) === readHomeHttpsOrigin(requestUrl))) {
      return profile.id;
    }
    return addressId;
  }
  return findSavedPairingProfile(persisted, serverUrl, addressId, serversDir)?.id ?? addressId;
}

export type RecoveryHomeAddress = Readonly<{ serverUrl: string; apiServerUrl: string }>;

export function resolveServerSelection(params: Readonly<{
  envServerUrl: string | null;
  envLocalServerUrl: string | null;
  envPublicServerUrl: string | null;
  envWebappUrl: string | null;
  envActiveServerId: string | null;
  persisted: PersistedServerSettings | null;
  serversDir: string;
  organizationPolicy?: OrganizationPolicyLoadResult;
  buildDefaultProfile?: BuildDefaultProfile;
}>): RecoveryHomeAddress & Readonly<{
  activeServerId: string;
  webappUrl: string;
  recoveryHomeAddressOverride?: RecoveryHomeAddress;
  unboundHomeAddress?: true;
}> {
  const policyHome = params.organizationPolicy?.status === 'loaded' ? params.organizationPolicy.policy.home : undefined;
  const buildDefaultProfile = params.buildDefaultProfile ?? resolveBuildDefaultProfile();
  if (policyHome?.locked) {
    const comparableKey = createServerAddressComparableKey(policyHome.url);
    const matchingProfile = Object.values(params.persisted?.servers ?? {}).find((profile) => safeCreateComparableServerUrlKey(profile.serverUrl) === comparableKey);
    const activeServerId = matchingProfile?.id ?? deriveServerIdFromUrl(policyHome.url);
    const selectedProfile = params.persisted?.servers[activeServerId];
    return {
      activeServerId,
      ...(selectedProfile && !matchesServerProfileAddress(selectedProfile, policyHome.url) ? { unboundHomeAddress: true } : {}),
      serverUrl: policyHome.url,
      apiServerUrl: policyHome.url,
      webappUrl: resolveDefaultWebappUrl(policyHome.url, buildDefaultProfile),
    };
  }
  const resolveActiveServerId = (fallbackId: string): string =>
    sanitizeServerIdForFilesystem(params.envActiveServerId ?? fallbackId, 'cloud');

  const normalizeUrl = (value: string | null): string | null => {
    const out = normalizeServerUrl(value ?? '');
    return out ? out : null;
  };

  const envCanonicalServerUrl = normalizeUrl(params.envPublicServerUrl) ?? normalizeUrl(params.envServerUrl);
  if (envCanonicalServerUrl) {
    const explicitActiveServerId = params.envActiveServerId
      ? sanitizeServerIdForFilesystem(params.envActiveServerId, '')
      : '';
    const explicitActivePersisted = explicitActiveServerId && params.persisted
      ? params.persisted.servers[explicitActiveServerId] ?? null
      : null;
    const envPublicServerUrl = normalizeUrl(params.envPublicServerUrl);
    const envLocalServerUrl = normalizeUrl(params.envLocalServerUrl);
    const ignoreStaleLocalOverride =
      !envPublicServerUrl
      && isLocalishServerUrl(envCanonicalServerUrl)
      && !!envLocalServerUrl
      && normalizeServerUrl(envLocalServerUrl) !== normalizeServerUrl(envCanonicalServerUrl);
    const envApiServerUrl =
      (ignoreStaleLocalOverride ? null : envLocalServerUrl)
      ?? (envPublicServerUrl ? normalizeUrl(params.envServerUrl) : null)
      ?? envCanonicalServerUrl;

    if (explicitActivePersisted && !matchesSelectedProfileAddress(explicitActivePersisted, envCanonicalServerUrl)) {
      const canonical = normalizeServerUrl(explicitActivePersisted.serverUrl);
      const apiServerUrl = resolveServerProfileApiUrl(explicitActivePersisted);
      return {
        activeServerId: resolveActiveServerId(explicitActivePersisted.id),
        serverUrl: canonical,
        apiServerUrl,
        webappUrl: explicitActivePersisted.webappUrl,
        recoveryHomeAddressOverride: { serverUrl: envCanonicalServerUrl, apiServerUrl: envApiServerUrl },
      };
    }

    const addressId = deriveServerIdFromUrl(envCanonicalServerUrl);
    const persistedMatch = params.persisted
      ? (() => {
          const explicitActive = explicitActiveServerId ? params.persisted.servers[explicitActiveServerId] ?? null : null;
          if (
            explicitActive
            && (
              matchesServerProfileAddress(explicitActive, envCanonicalServerUrl)
              || (!!envApiServerUrl && matchesServerProfileAddress(explicitActive, envApiServerUrl))
            )
          ) {
            return explicitActive;
          }

          const persistedActive = params.persisted.servers[params.persisted.activeServerId] ?? null;
          const findMatch = (url: string): Readonly<{
            id: string;
            serverUrl: string;
            localServerUrl?: string | null;
            webappUrl: string;
          }> | null =>
            Object.values(params.persisted!.servers).find((server) => matchesServerProfileAddress(server, url)) ?? null;

          const canonicalMatch =
            (persistedActive && matchesServerProfileAddress(persistedActive, envCanonicalServerUrl) ? persistedActive : null)
            ?? findMatch(envCanonicalServerUrl);

          if (envApiServerUrl && envApiServerUrl !== envCanonicalServerUrl) {
            const apiMatch =
              (persistedActive && matchesServerProfileAddress(persistedActive, envApiServerUrl) ? persistedActive : null)
              ?? findMatch(envApiServerUrl);

            if (canonicalMatch && apiMatch && canonicalMatch.id !== apiMatch.id) {
              const canonicalHasAccessKey = hasAccessKeyForServerId(params.serversDir, canonicalMatch.id);
              const apiHasAccessKey = hasAccessKeyForServerId(params.serversDir, apiMatch.id);
              if (apiHasAccessKey && !canonicalHasAccessKey) return apiMatch;
              if (canonicalHasAccessKey && !apiHasAccessKey) return canonicalMatch;
              return canonicalMatch;
            }

            return canonicalMatch ?? apiMatch;
          }

          return canonicalMatch ?? findSavedPairingProfile(params.persisted, envCanonicalServerUrl, addressId, params.serversDir);
        })()
      : null;

    let webappUrl = params.envWebappUrl;
    if (!webappUrl) {
      if (persistedMatch?.webappUrl) {
        webappUrl = persistedMatch.webappUrl;
      } else {
        webappUrl = resolveDefaultWebappUrl(envCanonicalServerUrl, buildDefaultProfile);
      }
    }
    const activeServerId = sanitizeServerIdForFilesystem(
      params.envActiveServerId ?? persistedMatch?.id ?? addressId,
      'cloud',
    );
    const selectedProfile = explicitActivePersisted ? null : params.persisted?.servers[activeServerId];
    return {
      activeServerId,
      serverUrl: envCanonicalServerUrl,
      apiServerUrl: envApiServerUrl,
      webappUrl,
      // Either address can identify the saved Home in a split public/API configuration.
      ...(selectedProfile
        && !matchesSelectedProfileAddress(selectedProfile, envCanonicalServerUrl)
        && !matchesSelectedProfileAddress(selectedProfile, envApiServerUrl)
        ? { unboundHomeAddress: true } : {}),
    };
  }

  if (params.persisted && !params.persisted.noActiveHome) {
    const activeServerId = resolveActiveServerId(params.persisted.activeServerId);
    const active = Object.hasOwn(params.persisted.servers, activeServerId)
      ? params.persisted.servers[activeServerId]
      : undefined;
    if (active) {
      const canonical = normalizeServerUrl(active.serverUrl);
      const apiServerUrl = resolveServerProfileApiUrl(active);
      return {
        activeServerId,
        serverUrl: canonical,
        apiServerUrl: normalizeUrl(params.envLocalServerUrl) ?? apiServerUrl,
        webappUrl: normalizeUrl(params.envWebappUrl) ?? active.webappUrl,
      };
    }
  }

  // A saved configuration with an unmatched explicit ID has no selected address.
  const noSelectedHome = params.persisted !== null && (params.persisted.noActiveHome || params.envActiveServerId !== null);
  const defaultHome = noSelectedHome ? undefined : policyHome ?? buildDefaultProfile.home;
  return {
    activeServerId: resolveActiveServerId(defaultHome ? deriveServerIdFromUrl(defaultHome.url) : ''),
    serverUrl: defaultHome?.url ?? '',
    apiServerUrl: defaultHome?.url ?? '',
    webappUrl: normalizeUrl(params.envWebappUrl) ?? resolveDefaultWebappUrl(defaultHome?.url ?? '', buildDefaultProfile),
  };
}

type RecoveryHomeSelection =
  | (RecoveryHomeAddress & Readonly<{ ok: true; serverIdentityId: string; addressChanged: boolean; redirect?: 'error' }>)
  | Readonly<{ ok: false; code: 'home-identity-mismatch' | 'home-address-mismatch' | 'home_not_selected' | 'home_unreachable' | 'unsupported' | 'home_too_old' }>;

/** Select one destination for a recovery proof while its persisted profile stays selected. */
export async function resolveRecoveryHomeSelection(params: Readonly<{
  serverId: string;
  address: RecoveryHomeAddress;
  suppliedAddress?: RecoveryHomeAddress;
  keptEnrollment?: Pick<import('@/server/homeTarget').CliKeptHomeEnrollment, 'applicationUrl' | 'redirect'> | null;
  organizationPolicy: OrganizationPolicyLoadResult;
  signal?: AbortSignal;
}>): Promise<RecoveryHomeSelection> {
  const [
    { resolveServerProfileHomeIdentityId },
    { isOlderHome, OLDER_HOME_CODE, observeServerFeaturesSnapshot, readMissingHomeIdentityCause, readServerIdentityIdFromFeaturesSnapshot },
    { normalizeServerHttpBaseUrl },
    { canonicalizeKeyChallengeV2AudienceOrigin },
  ] = await Promise.all([
    import('@/server/serverProfiles'),
    import('@/features/serverFeaturesClient'),
    import('@/api/client/serverHttpBaseUrl'),
    import('@happier-dev/protocol/auth/keyChallenge'),
  ]);
  const savedIdentity = await resolveServerProfileHomeIdentityId(params.serverId);
  const supplied = params.suppliedAddress;
  if (supplied && !savedIdentity) return { ok: false, code: 'home-address-mismatch' };

  const readRedirect = (apiServerUrl: string) =>
    apiServerUrl === params.keptEnrollment?.applicationUrl ? params.keptEnrollment.redirect : undefined;
  const readHome = (apiServerUrl: string) => observeServerFeaturesSnapshot({
    serverUrl: apiServerUrl, redirect: readRedirect(apiServerUrl), ...(params.signal ? { signal: params.signal } : {}),
  });
  const assertAddressAllowed = (serverUrl: string) =>
    assertOrganizationPolicyEndpointAllowed(params.organizationPolicy, 'home', serverUrl);
  const candidate = supplied ?? params.address;
  const selected = { ...candidate, apiServerUrl: normalizeServerHttpBaseUrl(candidate.apiServerUrl) };
  if (supplied) assertAddressAllowed(supplied.serverUrl);

  const snapshot = await readHome(selected.apiServerUrl);
  params.signal?.throwIfAborted();
  const reachedIdentity = readServerIdentityIdFromFeaturesSnapshot(snapshot);
  if (!reachedIdentity) return { ok: false, code: supplied ? 'home-address-mismatch' : readMissingHomeIdentityCause(selected.serverUrl, snapshot) };
  if (savedIdentity && reachedIdentity !== savedIdentity) return { ok: false, code: 'home-identity-mismatch' };
  if (isOlderHome(snapshot)) return { ok: false, code: OLDER_HOME_CODE };

  const policyLocked = params.organizationPolicy.status === 'loaded' && params.organizationPolicy.policy.home?.locked;
  const descriptor = snapshot.status === 'ready' ? snapshot.features.homeConnectionDescriptor : undefined;
  if (!supplied && !policyLocked && savedIdentity && descriptor
    && canonicalizeKeyChallengeV2AudienceOrigin(descriptor.canonicalServerUrl)
      !== canonicalizeKeyChallengeV2AudienceOrigin(selected.serverUrl)) {
    if (descriptor.homeServerIdentityId !== savedIdentity) return { ok: false, code: 'home-identity-mismatch' };
    const serverUrl = normalizeServerUrl(descriptor.canonicalServerUrl);
    assertAddressAllowed(serverUrl);
    // The old carrier can announce an address. Only the new address can receive the proof.
    const apiServerUrl = normalizeServerHttpBaseUrl(serverUrl);
    const current = await readHome(apiServerUrl);
    params.signal?.throwIfAborted();
    if (current.status !== 'ready') return { ok: false, code: 'home-address-mismatch' };
    if (readServerIdentityIdFromFeaturesSnapshot(current) !== savedIdentity) {
      return { ok: false, code: 'home-identity-mismatch' };
    }
    return { ok: true, serverUrl, apiServerUrl, serverIdentityId: savedIdentity, addressChanged: true };
  }

  return {
    ok: true, ...selected, serverIdentityId: savedIdentity ?? reachedIdentity, addressChanged: !!supplied,
    redirect: readRedirect(selected.apiServerUrl),
  };
}

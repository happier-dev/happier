import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { parseApplicationUrl } from '@happier-dev/cli-common/homeTarget';
import { isHomeApplicationTransportDowngrade, isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { bindStoredCredentialToHomeAddress, canBindStoredCredentialToHomeAddress, clearCredentials, clearDeliberateHomeSignOut, clearServerProfileObservations, copyServerAccountChangesCursors, hasDeliberateHomeSignOut, readAccountChangesCursors, readServerProfileObservations, readSettingsWithServerProfileObservations as readSettings, readSettingsSync, readSavedHttpHomeIdentityId, readSignedInHomeIdentityId, readStoredCredentialCustodyForServerId, readStoredCredentialsForServerId, saveHttpHomeIdentityId, updateSettings, writeServerProfileLastUsedAt, type Settings } from '@/persistence';
import { adoptMachineRegistrationIfMissing } from '@/daemon/machineIdentity/machineRegistrationStore';
import { describeServerSelectionRetry, deriveServerIdFromName, deriveServerIdFromUrl, isServerIdFilesystemSafe, sanitizeServerIdForFilesystem } from '@/server/serverId';
import { resolveObservedServerProfileUrls } from '@/server/serverProfileObservationsFile';
import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import { createHomeCredentialDestinationV1, HomeApplicationOriginV1Schema, HomeConnectionDescriptorV1Schema, isHomeCredentialDestinationAllowedV1 } from '@happier-dev/protocol/auth/accountDirectory';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { assertOrganizationPolicyEndpointAllowed } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { readServerIdentityRecord } from '@happier-dev/cli-common/firstPartyRuntime/personalHome/layout';
import { configuration } from '@/configuration';
import { matchesServerProfileAddress, resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { resolveActiveHomeHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { HomeClientCertificateUnavailableError, parseHomeClientCertificateFiles, prepareHomeClientCertificateFiles, readHomeHttpsOrigin, type HomeClientCertificateFiles } from './homeClientCertificateFiles';
import { isSameHomeEndpoint, isSameHomeRoute } from './homeConnectionRoute';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

function normalizeServerUrlForEnvId(url: string): string {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

function deriveLegacyEnvServerIdFromUrl(url: string): string {
  // Preview baseline (<4913c1e53) used the raw URL string (after trailing slash normalization) as the hash input.
  const raw = normalizeServerUrlForEnvId(url);
  if (!raw) return 'env_0';
  let h = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `env_${(h >>> 0).toString(16)}`;
}

async function maybeAdoptDerivedServerProfileState(params: Readonly<{
  targetServerId: string;
  serverUrl: string;
  localServerUrl?: string;
  hasObservedHomeIdentity?: boolean;
}>): Promise<void> {
  // This is only the released env/profile-id compatibility migration. Once a
  // Home identity is observed, URL equality has no credential-transfer power.
  if (params.hasObservedHomeIdentity) return;
  const { resolveHappyHomeDirFromEnvironment } = await import('@happier-dev/cli-common/agents');
  const serversDir = join(resolveHappyHomeDirFromEnvironment(process.env), 'servers');
  const targetDir = join(serversDir, params.targetServerId);
  const targetKeyPath = join(targetDir, 'access.key');
  if (existsSync(targetKeyPath) || await hasDeliberateHomeSignOut(params.targetServerId)) return;

  const candidates = [
    params.serverUrl,
    params.localServerUrl ?? '',
  ]
    .map((value) => normalizeServerUrlForEnvId(value))
    .filter(Boolean)
    .flatMap((serverUrl) => [deriveServerIdFromUrl(serverUrl), deriveLegacyEnvServerIdFromUrl(serverUrl)]
      .map((id) => ({ id, serverUrl })))
    .filter(({ id }) => id !== params.targetServerId);

  for (const { id: candidateId, serverUrl } of candidates) {
    const sourceKeyPath = join(serversDir, candidateId, 'access.key');
    if (!existsSync(sourceKeyPath)) continue;
    if (!await bindStoredCredentialToHomeAddress(candidateId, serverUrl)) continue;
    try {
      await updateSettings(async (current) => {
        const cursors = await readAccountChangesCursors();
        if (Object.prototype.hasOwnProperty.call(cursors, params.targetServerId)
          || existsSync(targetKeyPath)
          || await hasDeliberateHomeSignOut(params.targetServerId)) return current;
        await adoptMachineRegistrationIfMissing(candidateId, params.targetServerId, async () => {
          await mkdir(targetDir, { recursive: true, mode: 0o700 });
          // The sign-in brings the Home it belongs to, so another machine at this address is noticed here too.
          for (const serverUrl of [params.serverUrl, params.localServerUrl ?? '']) {
            const homeServerIdentityId = readSavedHttpHomeIdentityId(candidateId, serverUrl);
            if (homeServerIdentityId) await saveHttpHomeIdentityId({ serverId: params.targetServerId, serverUrl, homeServerIdentityId, replace: true });
          }
          await copyFile(sourceKeyPath, targetKeyPath);
          await chmod(targetKeyPath, 0o600).catch(() => {});
          await copyServerAccountChangesCursors(candidateId, params.targetServerId);
        });
        return current;
      });
      return;
    } catch {
      // Best-effort migration; the normal auth/login flow can recreate this.
      return;
    }
  }
}

export type ServerProfile = Readonly<{
  id: string;
  name: string;
  serverUrl: string;
  localServerUrl?: string;
  keptApplicationUrl?: string;
  webappUrl: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number;
  homeConnectionDescriptor?: HomeConnectionDescriptorV1;
  homeConnectionDescriptorAuthority?: 'advisory' | 'exact';
  clientCertificate?: HomeClientCertificateFiles;
}>;

export type RemoveServerProfileResult = Readonly<{
  removed: ServerProfile;
  /** No Home is active after the active one is removed and no Cloud entry is saved. */
  active: ServerProfile | null;
  /** This computer held a sign-in for the entry; it was deleted here and not ended at the Home. */
  signInRemoved: boolean;
  /** The background service ran for the entry and was stopped first. */
  daemonStopped: boolean;
}>;

export type ServerProfileIdentityConflict = Readonly<{
  homeServerIdentityId: string;
  profileIds: readonly string[];
}>;

export class ServerProfileIdentityConflictError extends Error {
  readonly name = 'ServerProfileIdentityConflictError';
  readonly code = 'duplicate_identity' as const;

  constructor(
    readonly homeServerIdentityId: string,
    readonly profileIds: readonly string[],
  ) {
    super(`Multiple Home profiles claim identity ${homeServerIdentityId}: ${profileIds.join(', ')}`);
  }
}

export class ServerProfileIdentityMismatchError extends Error {
  readonly name = 'ServerProfileIdentityMismatchError';
  readonly code = 'identity_mismatch' as const;

  constructor(message: string) {
    super(message);
  }
}

/** What a person is told when the Home that answered isn't the one saved in this entry, and how to replace it. */
export function formatDifferentHomeRefusal(profile: Pick<ServerProfile, 'id' | 'name' | 'serverUrl' | 'localServerUrl' | 'homeConnectionDescriptor'>): string {
  const refusal = `A different Home answered for the saved entry "${profile.name}". Check that you're reaching the right Home.`;
  // Without a connection record nothing but the sign-in names the old Home. --server refuses such an entry on the local network.
  if (!profile.homeConnectionDescriptor) {
    return `${refusal} If you replaced it, run "${readCliToolName()} server use ${profile.id}", then "${readCliToolName()} auth logout", and sign in again.`;
  }
  // `server set` also takes a plain http address on the local network, which --server-url refuses.
  const address = `--server-url ${profile.serverUrl}${profile.localServerUrl ? ` --local-server-url ${profile.localServerUrl}` : ''}`;
  // Removing the entry also deletes its sign-in, so nothing of it reaches the new Home.
  return `${refusal} If you replaced it, run "${readCliToolName()} server remove ${profile.id}", `
    + `then "${readCliToolName()} server set ${address}", and sign in again.`;
}

export class ServerProfileDescriptorInvalidError extends Error {
  readonly name = 'ServerProfileDescriptorInvalidError';
  readonly code = 'invalid_home_descriptor' as const;

  constructor(readonly profileId: string) {
    super(`Server profile ${profileId || '<unknown>'} has an invalid Home connection descriptor`);
  }
}

export class ServerProfileDescriptorRevisionError extends Error {
  readonly name = 'ServerProfileDescriptorRevisionError';

  constructor(
    readonly code: 'stale_home_descriptor' | 'home_descriptor_conflict',
    readonly storedRevision: number,
    readonly observedRevision: number,
  ) {
    super(code === 'stale_home_descriptor'
      ? `Home descriptor revision ${observedRevision} is older than the saved revision ${storedRevision}; restore this Home's descriptor continuity before retrying`
      : `Home descriptor conflicts with the saved revision ${storedRevision}`);
  }
}

function asStringId(raw: string): string {
  const id = String(raw ?? '').trim();
  if (!id) {
    throw new Error('Server profile id is required');
  }
  return id;
}

function coerceProfile(value: any): ServerProfile | null {
  if (!value || typeof value !== 'object') return null;
  const idRaw = typeof value.id === 'string' ? value.id.trim() : '';
  const id = sanitizeServerIdForFilesystem(idRaw, '');
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const webappUrl = typeof value.webappUrl === 'string' ? value.webappUrl.trim() : '';
  const createdAt = Number.isFinite(value.createdAt) ? Number(value.createdAt) : 0;
  const updatedAt = Number.isFinite(value.updatedAt) ? Number(value.updatedAt) : 0;
  const homeConnectionDescriptorResult = HomeConnectionDescriptorV1Schema.safeParse(value.homeConnectionDescriptor);
  const homeConnectionDescriptorAuthority = value.homeConnectionDescriptorAuthority === 'advisory'
    ? 'advisory'
    : homeConnectionDescriptorResult.success ? 'exact' : undefined;
  if (
    Object.prototype.hasOwnProperty.call(value, 'homeConnectionDescriptor')
    && !homeConnectionDescriptorResult.success
  ) {
    throw new ServerProfileDescriptorInvalidError(idRaw);
  }

  const urls = resolveObservedServerProfileUrls(value, homeConnectionDescriptorResult.data);

  if (!id || !urls.serverUrl || !webappUrl) return null;
  const displayName = id === 'cloud'
    ? 'Happier Cloud'
    : name;
  if (!displayName) return null;
  const clientCertificate = parseHomeClientCertificateFiles(value.clientCertificate);
  return {
    id,
    name: displayName,
    ...urls,
    webappUrl,
    createdAt,
    updatedAt,
    lastUsedAt: 0,
    ...(clientCertificate ? { clientCertificate } : {}),
    ...(homeConnectionDescriptorResult.success
      ? {
          homeConnectionDescriptor: homeConnectionDescriptorResult.data,
          homeConnectionDescriptorAuthority,
        }
      : {}),
  };
}

function requireProfileProjection(value: unknown, id: string): ServerProfile {
  const profile = coerceProfile(value);
  if (!profile) throw new Error(`Server profile is invalid: ${id}`);
  return profile;
}

function assertValidStoredHomeDescriptors(servers: Record<string, any>): void {
  for (const value of Object.values(servers)) {
    coerceProfile(value);
  }
}

function retainUnchangedProfileTimestamp<T extends { updatedAt: number }>(next: T, existing: ServerProfile | null): T {
  if (existing && isDeepStrictEqual(coerceProfile({ ...next, updatedAt: existing.updatedAt }), existing)) {
    return { ...next, updatedAt: existing.updatedAt };
  }
  return next;
}

function findProfileIdByIdentifier(servers: Record<string, any>, identifierRaw: string): string | null {
  assertValidStoredHomeDescriptors(servers);
  const identifier = String(identifierRaw ?? '').trim();
  if (!identifier) return null;
  if (identifier in servers) return identifier;

  const lowered = identifier.toLowerCase();
  for (const [id, value] of Object.entries(servers)) {
    const profile = coerceProfile(value);
    if (!profile) continue;
    if (profile.id.toLowerCase() === lowered) return id;
    if (profile.name.toLowerCase() === lowered) return id;
  }
  const identityMatches = findProfilesByHomeServerIdentityId(servers, identifier);
  if (identityMatches.length > 1) {
    throw new ServerProfileIdentityConflictError(identifier, identityMatches.map(([id]) => id).sort());
  }
  if (identityMatches[0]) return identityMatches[0][0];
  return findProfileIdByComparableUrl(servers, identifier);
}

function findProfilesByHomeServerIdentityId(
  servers: Record<string, any>,
  homeServerIdentityId: string,
): Array<readonly [string, ServerProfile]> {
  return Object.entries(servers).flatMap(([id, value]) => {
    const profile = coerceProfile(value);
    return profile?.homeConnectionDescriptor?.homeServerIdentityId === homeServerIdentityId
      ? [[id, profile] as const]
      : [];
  });
}

function findUniqueProfileByHomeServerIdentityId(
  servers: NonNullable<Settings['servers']>,
  homeServerIdentityId: string,
): (readonly [string, ServerProfile]) | undefined {
  const matches = findProfilesByHomeServerIdentityId(servers, homeServerIdentityId);
  if (matches.length > 1) {
    throw new ServerProfileIdentityConflictError(homeServerIdentityId, matches.map(([id]) => id).sort());
  }
  return matches[0];
}

/** Selects the saved credential scope for a verified Home identity without inferring routes. */
export async function readExactServerProfileForHomeIdentity(homeServerIdentityId: string): Promise<ServerProfile | null> {
  const servers = (await readSettings()).servers ?? {};
  const profile = findUniqueProfileByHomeServerIdentityId(servers, homeServerIdentityId)?.[1];
  return profile?.homeConnectionDescriptorAuthority === 'exact' ? profile : null;
}

/** Exact Home target admission, without treating profile names or URLs as authority. */
export async function isServerProfileHomeIdentity(profileId: string, homeServerIdentityId: string): Promise<boolean> {
  return (await selectServerProfileHomeIdentityMatches([profileId], homeServerIdentityId)).has(profileId);
}

function matchesServerProfileHome(profileId: string, targetId: string, profileHomeId: string | null, targetHomeId: string | null): boolean {
  return areServerProfileIdentifiersEquivalent(profileId, targetId,
    identifier => identifier === profileId ? profileHomeId : identifier === targetId ? targetHomeId : null);
}

/** Projects the admitted Home for portable requests, retaining local-only targets for unverified profiles. */
export async function resolveAdmittedServerProfileHomeIdentityId(profileId: string, targetId: string): Promise<string | null> {
  const servers = (await readSettings().catch(() => undefined))?.servers ?? {};
  const profileHomeId = resolveSavedServerProfileHomeIdentityId(servers, profileId);
  const targetHomeId = targetId === profileId ? profileHomeId : resolveSavedServerProfileHomeIdentityId(servers, targetId);
  return matchesServerProfileHome(profileId, targetId, profileHomeId, targetHomeId) ? profileHomeId ?? profileId : null;
}

/** Admit all aliases against the same saved profile snapshot for this read. */
export async function selectServerProfileHomeIdentityMatches(
  profileIds: readonly string[],
  homeServerIdentityId: string,
): Promise<ReadonlySet<string>> {
  const aliases = new Set(profileIds);
  const matched = new Set<string>();
  // Preserve the existing local-profile target contract for in-process callers.
  if (aliases.delete(homeServerIdentityId) && homeServerIdentityId.length > 0) matched.add(homeServerIdentityId);
  if (aliases.size === 0) return matched;
  const servers = (await readSettings().catch(() => undefined))?.servers ?? {};
  const targetHomeId = resolveSavedServerProfileHomeIdentityId(servers, homeServerIdentityId);
  for (const profileId of aliases) {
    const profileHomeId = resolveSavedServerProfileHomeIdentityId(servers, profileId);
    if (matchesServerProfileHome(profileId, homeServerIdentityId, profileHomeId, targetHomeId)) {
      matched.add(profileId);
    }
  }
  return matched;
}

/** True when more than one saved profile claims this Home, so no profile can stand for it. Fails closed. */
export async function isServerProfileHomeIdentityAmbiguous(homeServerIdentityId: string): Promise<boolean> {
  try {
    return findProfilesByHomeServerIdentityId((await readSettings()).servers ?? {}, homeServerIdentityId).length > 1;
  } catch {
    return true;
  }
}

/** Canonical portable identity of one exactly admitted saved profile or Home id. */
export async function resolveServerProfileHomeIdentityId(profileId: string): Promise<string | null> {
  const servers = (await readSettings().catch(() => undefined))?.servers ?? {};
  return resolveSavedServerProfileHomeIdentityId(servers, profileId);
}

/** The portable Home identity and saved profile id for the current request, in preference order. */
export async function resolveRequestHomeServerIds(): Promise<readonly string[]> {
  const requestAddress = resolveServerHttpBaseUrl();
  let profileId: string;
  let servers: NonNullable<Settings['servers']>;
  if (requestAddress === resolveActiveHomeHttpBaseUrl()) {
    profileId = configuration.activeServerId;
    servers = (await readSettings().catch(() => undefined))?.servers ?? {};
  } else {
    servers = (await readSettings()).servers ?? {};
    const profiles = Object.values(servers).map(coerceProfile)
      .filter(profile => profile && matchesServerProfileAddress(profile, requestAddress));
    if (profiles.length !== 1 || !profiles[0]) return [];
    profileId = profiles[0].id;
  }
  const homeId = resolveSavedServerProfileHomeIdentityId(servers, profileId);
  return homeId ? [homeId, profileId] : [profileId];
}

/** Synchronous read of a saved profile's exact Home identity from the settings snapshot. */
export function readKnownServerProfileHomeIdentityIdSync(profileId: string): string | null {
  const trimmed = profileId.trim();
  if (!trimmed) return null;
  try {
    return resolveSavedServerProfileHomeIdentityId(readSettingsSync().servers ?? {}, trimmed);
  } catch {
    return null;
  }
}

function resolveSavedServerProfileHomeIdentityId(servers: NonNullable<Settings['servers']>, profileId: string): string | null {
  try {
    const savedProfileId = Object.prototype.hasOwnProperty.call(servers, profileId) ? profileId
      : findProfilesByHomeServerIdentityId(servers, profileId)[0]?.[0];
    const profile = savedProfileId ? coerceProfile(servers[savedProfileId]) : null;
    if (!profile?.homeConnectionDescriptor) return resolveSignedInHomeIdentityId(servers, savedProfileId ?? null, profileId);
    const homeServerIdentityId = profile.homeConnectionDescriptor.homeServerIdentityId;
    return homeServerIdentityId && profile?.id === savedProfileId
      && profile.homeConnectionDescriptorAuthority === 'exact'
      && findProfilesByHomeServerIdentityId(servers, homeServerIdentityId).length === 1
      && findProfileIdByIdentifier(servers, homeServerIdentityId) === savedProfileId
      ? homeServerIdentityId : null;
  } catch {
    return null;
  }
}

/** A Home that tells no address of its own has no descriptor; it is known by the identity saved when it accepted the sign-in. */
function resolveSignedInHomeIdentityId(
  servers: NonNullable<Settings['servers']>, savedProfileId: string | null, homeServerIdentityId: string,
): string | null {
  const signedInHomes = Object.entries(servers).flatMap(([id, value]) => {
    const profile = coerceProfile(value);
    const identity = profile && !profile.homeConnectionDescriptor
      ? readSignedInHomeIdentityId(id, profile.localServerUrl ?? profile.serverUrl) : null;
    return identity ? [{ id, identity }] : [];
  });
  const identity = savedProfileId ? signedInHomes.find(home => home.id === savedProfileId)?.identity : homeServerIdentityId;
  // As with descriptors, an identity that several entries claim names none of them.
  return identity && signedInHomes.filter(home => home.identity === identity).length === 1
    && findProfilesByHomeServerIdentityId(servers, identity).length === 0 ? identity : null;
}

export async function refreshServerProfileHomeConnectionDescriptor(
  params: Parameters<typeof import('./profileObservation').refreshServerProfileHomeConnectionDescriptor>[0],
): Promise<Awaited<ReturnType<typeof import('./profileObservation').refreshServerProfileHomeConnectionDescriptor>>> {
  const { refreshServerProfileHomeConnectionDescriptor: refresh } = await import('./profileObservation');
  return refresh(params);
}

function findProfileIdByComparableUrl(
  servers: Record<string, any>,
  serverUrlRaw: string,
  options: Readonly<{ identityFreeOnly?: boolean }> = {},
): string | null {
  const serverUrl = String(serverUrlRaw ?? '').trim();
  if (!serverUrl) return null;

  let comparableKey: string;
  try {
    comparableKey = createServerAddressComparableKey(serverUrl);
  } catch {
    return null;
  }

  for (const [id, value] of Object.entries(servers)) {
    const profile = coerceProfile(value);
    if (!profile) continue;
    if (options.identityFreeOnly && profile.homeConnectionDescriptor) continue;
    try {
      if (createServerAddressComparableKey(profile.serverUrl) === comparableKey) {
        return id;
      }
      if (profile.localServerUrl && createServerAddressComparableKey(profile.localServerUrl) === comparableKey) {
        return id;
      }
    } catch {
      continue;
    }
  }

  return null;
}

function urlsReferToSameServer(leftRaw: string, rightRaw: string): boolean {
  const left = String(leftRaw ?? '').trim();
  const right = String(rightRaw ?? '').trim();
  if (!left || !right) return false;
  try {
    if (createServerAddressComparableKey(left) === createServerAddressComparableKey(right)) return true;
  } catch {
    // Fall through to normalized string comparison.
  }
  return normalizeServerUrlForEnvId(left) === normalizeServerUrlForEnvId(right);
}

function findProfileIdByLocalUrlAndWebapp(
  servers: Record<string, any>,
  localServerUrlRaw: string,
  webappUrlRaw: string,
  options: Readonly<{ identityFreeOnly?: boolean }> = {},
): string | null {
  const localMatches: string[] = [];
  for (const [id, value] of Object.entries(servers)) {
    const profile = coerceProfile(value);
    if (!profile) continue;
    if (options.identityFreeOnly && profile.homeConnectionDescriptor) continue;
    if (
      urlsReferToSameServer(profile.serverUrl, localServerUrlRaw) ||
      (profile.localServerUrl ? urlsReferToSameServer(profile.localServerUrl, localServerUrlRaw) : false)
    ) {
      localMatches.push(id);
    }
  }

  if (localMatches.length === 0) return null;
  const webappMatch = localMatches.find((id) => {
    const profile = coerceProfile((servers as any)[id]);
    return profile ? urlsReferToSameServer(profile.webappUrl, webappUrlRaw) : false;
  });
  return webappMatch ?? localMatches[0] ?? null;
}

export async function listServerProfiles(): Promise<ServerProfile[]> {
  const settings: any = await readSettings();
  const servers = settings?.servers && typeof settings.servers === 'object' ? settings.servers : {};
  const list = Object.values(servers)
    .map((s) => coerceProfile(s))
    .filter(Boolean) as ServerProfile[];
  const observations = await readServerProfileObservations();
  return list.map(profile => ({ ...profile, lastUsedAt: observations[profile.id] ?? 0 }));
}

async function withProfileUsage(profile: ServerProfile, usedAt?: number): Promise<ServerProfile> {
  if (usedAt !== undefined) {
    await writeServerProfileLastUsedAt(profile.id, usedAt);
    return { ...profile, lastUsedAt: usedAt };
  }
  const observations = await readServerProfileObservations();
  return { ...profile, lastUsedAt: observations[profile.id] ?? 0 };
}

type ServerProfileWithIdentity = ServerProfile & Readonly<{ verifiedHomeIdentityId?: string | null }>;

async function readServerProfileEntry(identifierRaw: string) {
  const identifier = asStringId(identifierRaw);
  const servers = (await readSettings()).servers ?? {};
  const resolvedId = findProfileIdByIdentifier(servers, identifier);
  if (!resolvedId) {
    throw Object.assign(new Error(`Server profile not found: ${identifier}`), { code: 'invalid_arguments' });
  }
  const entry = servers[resolvedId];
  return { servers, entry, profile: requireProfileProjection(entry, resolvedId) };
}

export async function getServerProfile(
  identifierRaw: string,
  options?: Readonly<{ includeVerifiedHomeIdentity: true }>,
): Promise<ServerProfileWithIdentity> {
  const { servers, profile } = await readServerProfileEntry(identifierRaw);
  const profileWithUsage = await withProfileUsage(profile);
  return options?.includeVerifiedHomeIdentity
    ? { ...profileWithUsage, verifiedHomeIdentityId: resolveSavedServerProfileHomeIdentityId(servers, profile.id) }
    : profileWithUsage;
}

/** What a person is told when no Home is active: choose a saved one, or set one up when none is saved. */
export async function describeNoActiveHome(): Promise<string> {
  const hasEnvironmentSelection = !configuration.serverUrl
    && isServerIdFilesystemSafe(process.env.HAPPIER_ACTIVE_SERVER_ID?.trim() ?? '');
  const instruction = describeServerSelectionRetry(hasEnvironmentSelection);
  return (await listServerProfiles()).length > 0
    ? `No Home is active now. ${instruction} "${readCliToolName()} server use <name>" to choose a saved one.`
    : `No Home is set up on this computer. ${instruction} "${readCliToolName()} setup" to choose one.`;
}

export function getActiveServerProfile(options: Readonly<{ required: false }>): Promise<ServerProfile | null>;
export function getActiveServerProfile(): Promise<ServerProfile>;
export async function getActiveServerProfile(
  options?: Readonly<{ required: false }>,
): Promise<ServerProfile | null> {
  const settings: any = await readSettings();
  const activeId = sanitizeServerIdForFilesystem(settings?.activeServerId ?? 'cloud', 'cloud');
  const servers = settings?.servers && typeof settings.servers === 'object' ? settings.servers : {};
  assertValidStoredHomeDescriptors(servers);
  // An empty id records that no Home is active, also while entries are saved.
  const active = settings?.activeServerId === '' ? null
    : coerceProfile((servers as any)[activeId]) ?? coerceProfile((servers as any).cloud);
  if (!active) {
    if (options?.required === false) return null;
    throw new Error(await describeNoActiveHome());
  }
  return withProfileUsage(active);
}

export async function useServerProfile(idRaw: string): Promise<ServerProfile> {
  const identifier = asStringId(idRaw);
  const now = Date.now();
  let selectedProfile!: ServerProfile;
  await updateSettings((current: any) => {
    const servers = current?.servers && typeof current.servers === 'object' ? current.servers : {};
    assertValidStoredHomeDescriptors(servers);
    const resolvedId = findProfileIdByIdentifier(servers as any, identifier);
    if (!resolvedId) {
      throw new Error(`Server profile not found: ${identifier}`);
    }
    const existing = (servers as any)[resolvedId];
    if (!existing) {
      throw new Error(`Server profile not found: ${resolvedId}`);
    }
    selectedProfile = requireProfileProjection(existing, resolvedId);
    parseApplicationUrl(selectedProfile.serverUrl);
    if (selectedProfile.localServerUrl) parseApplicationUrl(selectedProfile.localServerUrl);
    assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', selectedProfile.serverUrl);
    return {
      ...current,
      activeServerId: resolvedId,
    };
  });

  await maybeAdoptDerivedServerProfileState({
    targetServerId: selectedProfile.id,
    serverUrl: selectedProfile.serverUrl,
    ...(selectedProfile.localServerUrl ? { localServerUrl: selectedProfile.localServerUrl } : {}),
    hasObservedHomeIdentity: Boolean(selectedProfile.homeConnectionDescriptor?.homeServerIdentityId),
  }).catch(() => undefined);
  return withProfileUsage(selectedProfile, now);
}

async function resolveNewServerProfileId(
  servers: NonNullable<Settings['servers']>,
  id: string,
  serverUrl: string,
  allowsSignIn: typeof bindStoredCredentialToHomeAddress,
): Promise<string> {
  const hasForeignSignIn = async (targetId: string): Promise<boolean> =>
    existsSync(join(configuration.serversDir, targetId, 'access.key'))
    && !await allowsSignIn(targetId, serverUrl);
  const collision = coerceProfile(servers[id]);
  if (collision
    ? collision.homeConnectionDescriptor === undefined && String(servers[id]?.serverUrl ?? '').trim() === serverUrl
    : !await hasForeignSignIn(id)) return id;

  let attempt = 2;
  let nextId = `${id}-${attempt}`;
  while (servers[nextId] || await hasForeignSignIn(nextId)) {
    attempt += 1;
    nextId = `${id}-${attempt}`;
  }
  return nextId;
}

function resolveNewServerProfileBaseId(name: string, serverUrl: string): string {
  const id = deriveServerIdFromName(name);
  if (!id) throw new Error('Failed to derive a safe server profile id');
  if (id.toLowerCase() !== 'cloud') return id;
  // Only Happier Cloud itself can come back under its own name after it was removed.
  if (!isHappierCloudServerUrl(serverUrl)) throw new Error('Cannot create a profile with reserved name "cloud"');
  return 'cloud';
}

function keptServerUrlPreference(
  serverUrl: string,
  previousPublicServerUrl: string | undefined,
  keepServerUrl?: boolean,
): { publicServerUrl?: string } {
  return keepServerUrl || previousPublicServerUrl === serverUrl ? { publicServerUrl: serverUrl } : {};
}

export async function addServerProfile(opts: Readonly<{
  name: string;
  serverUrl: string;
  keepServerUrl?: boolean;
  localServerUrl?: string;
  webappUrl: string;
  use?: boolean;
  clientCertificate?: HomeClientCertificateFiles;
}>): Promise<ServerProfile> {
  const name = String(opts.name ?? '').trim();
  const serverUrl = String(opts.serverUrl ?? '').trim();
  const localServerUrl = String(opts.localServerUrl ?? '').trim();
  let id = resolveNewServerProfileBaseId(name, serverUrl);
  if (opts.clientCertificate && readHomeHttpsOrigin(localServerUrl || serverUrl) !== opts.clientCertificate.origin) {
    throw new HomeClientCertificateUnavailableError('invalid_configuration');
  }
  const webappUrl = String(opts.webappUrl ?? '').trim();
  const shouldUse = opts.use === true;
  if (shouldUse) assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', serverUrl);
  const now = Date.now();
  let createdProfile!: ServerProfile;

  await updateSettings(async (current: any) => {
    const servers = current?.servers && typeof current.servers === 'object' ? current.servers : {};
    assertValidStoredHomeDescriptors(servers);
    id = await resolveNewServerProfileId(servers, id, serverUrl, bindStoredCredentialToHomeAddress);
    const existing = (servers as any)[id];
    const clientCertificate = opts.clientCertificate ?? coerceProfile(existing)?.clientCertificate;
    const createdAt = existing && Number.isFinite(existing.createdAt) ? Number(existing.createdAt) : now;
    const next = retainUnchangedProfileTimestamp({
      id,
      name,
      serverUrl,
      ...keptServerUrlPreference(serverUrl, existing?.publicServerUrl, opts.keepServerUrl),
      ...(localServerUrl && localServerUrl !== serverUrl ? { localServerUrl } : {}),
      webappUrl,
      createdAt,
      updatedAt: now,
      ...(clientCertificate ? { clientCertificate } : {}),
      ...(existing?.homeConnectionDescriptor
        ? { homeConnectionDescriptor: existing.homeConnectionDescriptor }
        : {}),
    }, coerceProfile(existing));
    createdProfile = requireProfileProjection(next, id);
    return {
      ...current,
      activeServerId: shouldUse ? id : current?.activeServerId,
      servers: { ...servers, [id]: next },
    };
  });

  if (shouldUse) {
    await maybeAdoptDerivedServerProfileState({
      targetServerId: id,
      serverUrl,
      ...(localServerUrl ? { localServerUrl } : {}),
    }).catch(() => undefined);
  }

  return withProfileUsage(createdProfile, shouldUse ? now : undefined);
}

/**
 * Persists the exact authenticated Home-published descriptor on the active CLI
 * profile. The profile remains the daemon's only descriptor owner; callers do
 * not reconstruct endpoint facts or replace canonical profile metadata.
 */
export async function reconcileActiveServerProfileHomeConnectionDescriptor(
  descriptorInput: HomeConnectionDescriptorV1,
): Promise<Readonly<{
  profile: ServerProfile;
  outcome: 'updated' | 'unchanged' | 'stale';
  keepsRoute: boolean;
}>> {
  const active = await getActiveServerProfile();
  return await adoptServerProfileHomeConnectionDescriptor({
    descriptor: descriptorInput,
    expectedProfileId: active.id,
    observation: 'exact',
  });
}

function findSavedDirectoryHomeProfile(
  servers: NonNullable<Settings['servers']>,
  descriptor: HomeConnectionDescriptorV1,
): ServerProfile | undefined {
  const address = resolveDescriptorApplicationOrigin(descriptor);
  if (!address) return undefined;
  const profiles = Object.values(servers).map(coerceProfile).filter((profile): profile is ServerProfile => {
    if (!profile) return false;
    try {
      if (parseApplicationUrl(resolveServerProfileApiUrl(profile)) !== address) return false;
    } catch {
      return false;
    }
    const identity = profile.homeConnectionDescriptor?.homeServerIdentityId
      ?? readSignedInHomeIdentityId(profile.id, profile.localServerUrl ?? profile.serverUrl);
    return !identity || identity === descriptor.homeServerIdentityId;
  });
  if (profiles.length <= 1) return profiles[0];
  const certificateProfileId = configuration.readHomeClientCertificateForUrl
    .exactAccountServiceProfileId(address, descriptor.homeServerIdentityId);
  return profiles.find(profile => profile.id === certificateProfileId);
}

/**
 * Identity-first, non-credential-moving Home adoption. The local profile id is
 * immutable; descriptor routes may advance only on the one identity owner.
 */
export async function adoptServerProfileHomeConnectionDescriptor(opts: Readonly<{
  descriptor: HomeConnectionDescriptorV1;
  expectedProfileId?: string;
  /** Authenticated env enrollment/binding retains the existing credential scope. */
  createIfMissing?: boolean;
  suggestedName?: string;
  webappUrl?: string;
  /** The Home's advertised default for a new entry. */
  advertisedWebappUrl?: string;
  observation: 'advisory' | 'exact';
  use?: boolean;
  /** The direct origin already in use by the authenticated observer for this profile. */
  reachedApplicationOrigin?: string;
  /**
   * The established identity an exact observation re-establishes on `expectedProfileId`. Only
   * Stack profile reconciliation passes it, after proving the new identity is its own server's.
   */
  replacesHomeServerIdentityId?: string;
}>): Promise<Readonly<{
  profile: ServerProfile;
  outcome: 'updated' | 'unchanged' | 'stale';
  /** An update that leaves the observer’s route valid. */
  keepsRoute: boolean;
}>> {
  const incoming = HomeConnectionDescriptorV1Schema.parse(opts.descriptor);
  const expectedProfileId = opts.expectedProfileId ? asStringId(opts.expectedProfileId) : null;
  if (opts.replacesHomeServerIdentityId && (!expectedProfileId || opts.observation !== 'exact')) {
    throw new Error('Home identity re-establishment requires an exact observation of one profile');
  }
  let resolvedId = '';
  let outcome: 'updated' | 'unchanged' | 'stale' = 'unchanged';
  let keepsRoute = false;
  let adoptedProfile!: ServerProfile;

  await updateSettings((current: any) => {
    const servers = current?.servers && typeof current.servers === 'object' ? current.servers : {};
    assertValidStoredHomeDescriptors(servers);
    const identityMatch = findUniqueProfileByHomeServerIdentityId(servers, incoming.homeServerIdentityId);
    const identityMatchId = identityMatch?.[0] ?? null;
    if (!identityMatch && opts.observation === 'advisory' && !expectedProfileId && opts.use !== true) {
      // The exact route can select a saved entry. Only authenticated reconciliation can bind its Home identity.
      const saved = findSavedDirectoryHomeProfile(servers, incoming);
      if (saved) {
        adoptedProfile = saved;
        return current;
      }
    }
    if (opts.replacesHomeServerIdentityId && identityMatch && identityMatchId !== expectedProfileId) {
      throw new ServerProfileIdentityMismatchError(
        `The new Home identity already belongs to the saved entry "${identityMatch[1].name}", so nothing was changed.`,
      );
    }
    let descriptor = incoming;
    // Cross-profile observations may reuse saved routes, but only the owner's
    // own observation may change its endpoints.
    if (expectedProfileId && identityMatch && expectedProfileId !== identityMatchId) {
      const owner = identityMatch[1];
      const saved = owner.homeConnectionDescriptor!;
      const knownUrls = [owner.serverUrl, owner.localServerUrl, saved.canonicalServerUrl,
        ...saved.endpoints.flatMap(endpoint => endpoint.kind === 'https' ? [endpoint.url] : [])];
      const isKnownUrl = (url: string) => knownUrls.some(known => known && urlsReferToSameServer(known, url));
      const isKnownIrohEndpoint = (endpoint: HomeConnectionDescriptorV1['endpoints'][number]) =>
        saved.endpoints.some(known => isSameHomeEndpoint(known, endpoint));
      if (opts.observation !== 'exact' || !isKnownUrl(incoming.canonicalServerUrl)
        || !incoming.endpoints.every(endpoint => endpoint.kind === 'https'
          ? isKnownUrl(endpoint.url) : isKnownIrohEndpoint(endpoint))) {
        throw new ServerProfileIdentityMismatchError(
          `This Home is already saved on this computer as "${owner.name}", and what it reported here doesn't match that entry. `
          + `Sign in to the saved entry: add --server ${owner.id}`,
        );
      }
      // Moved addresses belong to the incoming revision. Claiming that revision without
      // them would make the owner's next observation of it a conflict.
      const addressesMoved = incoming.endpoints.some(endpoint => endpoint.kind === 'iroh'
        && !saved.endpoints.some(known => isDeepStrictEqual(known, endpoint)));
      descriptor = addressesMoved ? saved : { ...incoming, endpoints: saved.endpoints };
    }
    const expectedRaw = expectedProfileId ? servers[expectedProfileId] : null;
    const expected = expectedRaw ? coerceProfile(expectedRaw) : null;
    if (expectedProfileId && !expected && !(opts.createIfMissing === true
      && opts.observation === 'exact' && sanitizeServerIdForFilesystem(expectedProfileId, '') === expectedProfileId)) {
      throw new Error(`Server profile not found: ${expectedProfileId}`);
    }
    const expectedIdentity = expected?.homeConnectionDescriptor?.homeServerIdentityId;
    const reestablishes = Boolean(opts.replacesHomeServerIdentityId)
      && expectedIdentity === opts.replacesHomeServerIdentityId && expectedIdentity !== incoming.homeServerIdentityId;
    if (expectedIdentity && expectedIdentity !== incoming.homeServerIdentityId && !reestablishes) {
      throw new ServerProfileIdentityMismatchError(formatDifferentHomeRefusal(expected!));
    }

    resolvedId = identityMatchId ?? expectedProfileId ?? '';
    if (!resolvedId) {
      const requestedName = String(opts.suggestedName ?? '').trim() || new URL(incoming.canonicalServerUrl).hostname;
      const baseId = deriveServerIdFromName(requestedName) || deriveServerIdFromUrl(incoming.canonicalServerUrl);
      resolvedId = baseId;
      let suffix = 2;
      while (servers[resolvedId]) {
        resolvedId = `${baseId}-${suffix}`;
        suffix += 1;
      }
    }

    const rawExisting = servers[resolvedId];
    const existing = rawExisting ? coerceProfile(rawExisting) : null;
    const projected = existing && resolveObservedServerProfileUrls(rawExisting, descriptor);
    const selectedUrl = projected?.localServerUrl ?? projected?.serverUrl ?? descriptor.canonicalServerUrl;
    if (existing && (
      isHomeApplicationTransportDowngrade(existing.localServerUrl ?? existing.serverUrl, selectedUrl)
      || (existing.homeConnectionDescriptor
        && isHomeApplicationTransportDowngrade(existing.homeConnectionDescriptor.canonicalServerUrl, descriptor.canonicalServerUrl))
      || (opts.observation === 'advisory'
        && isHomeApplicationTransportDowngrade(existing.serverUrl, descriptor.canonicalServerUrl))
    )) {
      adoptedProfile = requireProfileProjection(rawExisting, resolvedId);
      return current;
    }
    const nextServerUrl = projected?.serverUrl ?? descriptor.canonicalServerUrl;
    if (opts.use === true || (current?.activeServerId === resolvedId && existing
      && !urlsReferToSameServer(existing.serverUrl, nextServerUrl))) {
      assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', nextServerUrl);
    }
    // Another Home's revisions say nothing about this one's.
    const previous = reestablishes ? undefined : existing?.homeConnectionDescriptor;
    const previousAuthority = reestablishes ? undefined
      : existing?.homeConnectionDescriptorAuthority ?? (previous ? 'exact' : undefined);
    if (opts.observation === 'advisory' && previousAuthority === 'exact') {
      outcome = 'stale';
      adoptedProfile = requireProfileProjection(rawExisting, resolvedId);
      return current;
    }
    const promotesAdvisory = opts.observation === 'exact' && previousAuthority === 'advisory';
    if (!promotesAdvisory && previous && previous.revision > descriptor.revision) {
      outcome = 'stale';
      adoptedProfile = requireProfileProjection(rawExisting, resolvedId);
      return current;
    }
    if (!promotesAdvisory && previous && previous.revision === descriptor.revision) {
      // Public observations omit private Iroh addresses without advancing the
      // revision. Fill only omitted addresses; every other field must agree.
      const withKnownAddresses = (value: HomeConnectionDescriptorV1, known: HomeConnectionDescriptorV1): HomeConnectionDescriptorV1 => ({
        ...value,
        endpoints: value.endpoints.map((endpoint, index) => {
          const other = known.endpoints[index];
          return endpoint.kind === 'iroh' && other?.kind === 'iroh'
            && endpoint.directAddresses === undefined && other.directAddresses !== undefined
            ? { ...endpoint, directAddresses: other.directAddresses } : endpoint;
        }),
      });
      const enrichedPrevious = withKnownAddresses(previous, descriptor);
      descriptor = withKnownAddresses(descriptor, previous);
      if (!isDeepStrictEqual(enrichedPrevious, descriptor)) {
        throw new ServerProfileDescriptorRevisionError('home_descriptor_conflict', previous.revision, descriptor.revision);
      }
      if (isDeepStrictEqual(previous, descriptor)) {
        adoptedProfile = requireProfileProjection(rawExisting, resolvedId);
        return current;
      }
    }

    const now = Date.now();
    const origin = new URL(descriptor.canonicalServerUrl);
    const requestedWebappUrl = opts.webappUrl?.trim();
    // Exact enrollment can create the active URL-only profile. Keep the entered
    // address in its settings and let the descriptor project the announced URL.
    const pairingServerUrl = opts.createIfMissing && resolvedId === configuration.activeServerId
      ? configuration.serverUrl
      : '';
    const applicationOrigin = resolveDescriptorApplicationOrigin(descriptor);
    const retainedApplicationOrigin = applicationOrigin
      && isPrivateHttpHomeApplicationUrl(descriptor.canonicalServerUrl)
      && isHomeApplicationTransportDowngrade(applicationOrigin, descriptor.canonicalServerUrl)
      ? applicationOrigin : null;
    outcome = 'updated';
    keepsRoute = previous !== undefined && isSameHomeRoute(previous, descriptor,
      opts.observation === 'exact' && previousAuthority === 'exact' ? opts.reachedApplicationOrigin : undefined);
    const nextProfile = {
      ...(existing ? {
        ...rawExisting,
        ...(requestedWebappUrl && requestedWebappUrl !== existing.webappUrl
          ? { webappUrl: requestedWebappUrl, updatedAt: now } : {}),
      } : {
        id: resolvedId,
        name: opts.suggestedName?.trim() || origin.hostname,
        serverUrl: pairingServerUrl || retainedApplicationOrigin || descriptor.canonicalServerUrl,
        webappUrl: requestedWebappUrl || opts.advertisedWebappUrl || origin.origin,
        createdAt: now,
        updatedAt: now,
      }),
      homeConnectionDescriptor: descriptor,
      homeConnectionDescriptorAuthority: opts.observation,
    };
    adoptedProfile = requireProfileProjection(nextProfile, resolvedId);
    return {
      ...current,
      activeServerId: opts.use === true ? resolvedId : current?.activeServerId,
      servers: {
        ...servers,
        [resolvedId]: nextProfile,
      },
    };
  });

  return { profile: await withProfileUsage(adoptedProfile, opts.use === true ? Date.now() : undefined), outcome, keepsRoute };
}

export async function findServerProfileIdentityConflicts(): Promise<ServerProfileIdentityConflict[]> {
  const profiles = await listServerProfiles();
  const byIdentity = new Map<string, string[]>();
  for (const profile of profiles) {
    const identity = profile.homeConnectionDescriptor?.homeServerIdentityId;
    if (!identity) continue;
    const ids = byIdentity.get(identity) ?? [];
    ids.push(profile.id);
    byIdentity.set(identity, ids);
  }
  return [...byIdentity.entries()]
    .filter(([, profileIds]) => profileIds.length > 1)
    .map(([homeServerIdentityId, profileIds]) => ({ homeServerIdentityId, profileIds: profileIds.sort() }))
    .sort((left, right) => left.homeServerIdentityId.localeCompare(right.homeServerIdentityId));
}

export async function setActiveServerProfileHomeConnectionDescriptor(
  descriptorInput: HomeConnectionDescriptorV1,
): Promise<ServerProfile> {
  return (await reconcileActiveServerProfileHomeConnectionDescriptor(descriptorInput)).profile;
}

/** A URL selection keeps the saved entry, and so its sign-in, of the Home that answers there. */
export async function selectServerProfileByUrl(
  opts: Parameters<typeof upsertServerProfileByUrl>[0],
): Promise<ServerProfile> {
  const activeId = configuration.activeServerId;
  const servers = (await readSettings()).servers ?? {};
  // An explicit local override has its own route, so the canonical URL alone cannot authorize
  // reuse of a saved credential there. The local address already saved for this Home can.
  const localUrl = opts.localServerUrl && opts.localServerUrl !== opts.serverUrl ? opts.localServerUrl : null;
  const candidates = [activeId, ...Object.keys(servers).filter(id => id !== activeId)].flatMap(id => {
    const profile = coerceProfile(servers[id]);
    if (!profile?.homeConnectionDescriptor
      || (localUrl && !(profile.localServerUrl && urlsReferToSameServer(profile.localServerUrl, localUrl)))) return [];
    const descriptor = profile.homeConnectionDescriptor;
    const homeId = resolveSavedServerProfileHomeIdentityId(servers, id);
    // The saved sign-in already goes to the entry's own addresses. A Home does not list an http one as an endpoint.
    const isSavedAddress = opts.serverUrl === profile.serverUrl || opts.serverUrl === profile.localServerUrl;
    const isActiveDestination = () => {
      if (id !== activeId) return false;
      const destination = createHomeCredentialDestinationV1(descriptor);
      return destination.canonicalServerUrl === opts.serverUrl && isHomeCredentialDestinationAllowedV1(destination, { kind: 'https', applicationUrl: opts.serverUrl });
    };
    return homeId && (isSavedAddress || isActiveDestination()) ? [{ profile, homeId, isSavedAddress }] : [];
  });
  if (candidates.length > 0) {
    assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', opts.serverUrl);
    const { observeServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } = await import('@/features/serverFeaturesClient');
    const probe = () => observeServerFeaturesSnapshot({ serverUrl: localUrl ?? opts.serverUrl });
    const targetProfile = candidates.find(({ isSavedAddress }) => isSavedAddress)?.profile ?? candidates[0].profile;
    const { runWithServerProfileSelection } = await import('./serverSelection');
    const snapshot = await (targetProfile.id === activeId ? probe() : runWithServerProfileSelection(targetProfile.id, probe))
      .catch((error: unknown) => {
        if (error instanceof HomeClientCertificateUnavailableError) return undefined;
        throw error;
      });
    // No answer at a saved address says nothing about another Home, so the entry stays; the sign-in reports it.
    const saved = candidates.find(({ homeId, isSavedAddress }) => (isSavedAddress && (!snapshot || snapshot.status === 'error'))
      || areServerProfileIdentifiersEquivalent(homeId, readServerIdentityIdFromFeaturesSnapshot(snapshot)))?.profile;
    if (saved) return opts.use ? await useServerProfile(saved.id) : saved;
  }
  return await upsertServerProfileByUrl(opts);
}

type ServerProfileUpsert = Readonly<{
  name: string;
  serverUrl: string;
  keepServerUrl?: boolean;
  localServerUrl?: string;
  webappUrl: string;
  preserveExistingWebappUrl?: true;
  use?: boolean;
}>;

function findProfileForUrlUpsert(
  servers: NonNullable<Settings['servers']>,
  serverUrl: string,
  localServerUrl: string,
  webappUrl: string,
): Readonly<{ id: string; profile: ServerProfile }> | null {
  const id = findProfileIdByComparableUrl(servers, serverUrl, { identityFreeOnly: true })
    ?? (localServerUrl
      ? findProfileIdByLocalUrlAndWebapp(servers, localServerUrl, webappUrl, { identityFreeOnly: true })
      : null);
  if (!id) return null;
  const profile = coerceProfile(servers[id]);
  return profile ? { id, profile } : null;
}

export async function previewServerProfileUpsertByUrl(opts: ServerProfileUpsert): Promise<Readonly<{
  id: string;
  localServerUrl: string | null;
}>> {
  const { servers = {} } = await readSettings();
  const serverUrl = opts.serverUrl.trim();
  const localServerUrl = opts.localServerUrl?.trim();
  const existing = findProfileForUrlUpsert(servers, serverUrl, localServerUrl ?? '', opts.webappUrl.trim());
  return {
    id: existing?.id ?? await resolveNewServerProfileId(servers, resolveNewServerProfileBaseId(opts.name.trim(), serverUrl), serverUrl,
      canBindStoredCredentialToHomeAddress),
    localServerUrl: (localServerUrl === undefined ? existing?.profile.localServerUrl : localServerUrl) || null,
  };
}

export async function upsertServerProfileByUrl(opts: ServerProfileUpsert): Promise<ServerProfile> {
  const name = String(opts.name ?? '').trim();
  const serverUrl = String(opts.serverUrl ?? '').trim();
  const localServerUrl = String(opts.localServerUrl ?? '').trim();
  const webappUrl = String(opts.webappUrl ?? '').trim();
  const shouldUse = opts.use === true;
  if (shouldUse) assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', serverUrl);
  const now = Date.now();

  let resolvedId: string | null = null;
  let upsertedProfile: ServerProfile | null = null;
  await updateSettings((current: any) => {
    const servers = current?.servers && typeof current.servers === 'object' ? current.servers : {};
    assertValidStoredHomeDescriptors(servers);
    const match = findProfileForUrlUpsert(servers, serverUrl, localServerUrl, webappUrl);
    if (!match) return current;

    const { id: matchedId, profile: existing } = match;
    resolvedId = matchedId;
    const { lastUsedAt: _lastUsedAt, ...profilePreferences } = existing;
    const nextProfile = retainUnchangedProfileTimestamp({
      ...profilePreferences,
      name: name || existing.name,
      serverUrl,
      ...keptServerUrlPreference(serverUrl, servers[matchedId]?.publicServerUrl, opts.keepServerUrl),
      // Omission preserves an existing split URL. Supplying a local URL
      // equal to the canonical URL explicitly collapses that split.
      ...(opts.localServerUrl !== undefined
        ? {
            localServerUrl: localServerUrl && localServerUrl !== serverUrl
              ? localServerUrl
              : undefined,
          }
        : {}),
      webappUrl: opts.preserveExistingWebappUrl ? existing.webappUrl : webappUrl,
      updatedAt: now,
    }, existing);
    upsertedProfile = requireProfileProjection(nextProfile, matchedId);
    return {
      ...current,
      activeServerId: shouldUse ? matchedId : current?.activeServerId,
      servers: {
        ...servers,
        [matchedId]: nextProfile,
      },
    };
  });

  if (!resolvedId) {
    return await addServerProfile(opts);
  }

  if (shouldUse) {
    await maybeAdoptDerivedServerProfileState({
      targetServerId: resolvedId,
      serverUrl,
      ...(localServerUrl ? { localServerUrl } : {}),
      hasObservedHomeIdentity: false,
    }).catch(() => undefined);
  }

  return withProfileUsage(upsertedProfile!, shouldUse ? now : undefined);
}

/**
 * Updates the endpoints of one known profile without selecting, copying, or migrating any
 * other profile-scoped state. Stack orchestration uses this when a stack-owned runtime port
 * changes between starts.
 */
export async function setServerProfileEndpointsById(opts: Readonly<{
  id: string;
  name?: string;
  serverUrl: string;
  localServerUrl?: string;
  webappUrl: string;
  use?: boolean;
  /** A Stack shared-database server's own Home identity record (see re-establishment below). */
  homeIdentityRecordPath?: string;
}>): Promise<ServerProfile> {
  const id = asStringId(opts.id);
  if (sanitizeServerIdForFilesystem(id, '') !== id) {
    throw new Error(`Invalid server profile id: ${id}`);
  }

  const serverUrl = String(opts.serverUrl ?? '').trim();
  const localServerUrl = String(opts.localServerUrl ?? '').trim();
  const webappUrl = String(opts.webappUrl ?? '').trim();
  const requestedName = String(opts.name ?? '').trim();
  const shouldUse = opts.use === true;
  const before = await readSettings();
  if (shouldUse || (before.activeServerId === id && before.servers?.[id]?.serverUrl !== serverUrl)) {
    assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', serverUrl);
  }
  const previous = before.servers?.[id] ? requireProfileProjection(before.servers[id], id) : null;
  const previousDescriptor = previous?.homeConnectionDescriptor;
  // Observes the authenticated descriptor through the requested carrier; it must name `expectedIdentity`.
  const observeExactDescriptor = async (expectedIdentity: string) => {
    const probeUrl = HomeApplicationOriginV1Schema.parse(
      (opts.localServerUrl !== undefined ? localServerUrl : previous?.localServerUrl) || serverUrl,
    );
    if (expectedIdentity !== previousDescriptor?.homeServerIdentityId) {
      // The profile moves to the Home its own server recorded, so that Home may receive the sign-in, its renewal included.
      const [{ createLoopbackHomeIdentityProbe }, { acceptSignInHome }] = await Promise.all([
        import('@/api/connection/createLoopbackReadinessProbe'),
        import('@/api/client/savedHttpHomeAnswer'),
      ]);
      const answering = await createLoopbackHomeIdentityProbe({ serverUrl: probeUrl, savedServerIdentityIds: [expectedIdentity] })();
      if (answering.status === 'ready') acceptSignInHome(probeUrl);
    }
    let credentials = await readStoredCredentialsForServerId(id);
    if (credentials?.refreshCredential && previous) {
      // The endpoint proposed by `server set` has yet to prove its Home identity.
      // Keep the refresh credential on the saved Home route.
      const [{ resolveServerProfileApiUrl }, { renewStoredProfileCredential }] = await Promise.all([
        import('@/configuration/serverSelection'),
        import('@/auth/refreshStoredCredentials'),
      ]);
      const savedOrigin = HomeApplicationOriginV1Schema.parse(resolveServerProfileApiUrl(previous));
      credentials = await renewStoredProfileCredential(id, credentials, { serverHttpBaseUrl: savedOrigin });
    }
    if (!credentials?.token) throw Object.assign(new Error('Home endpoint refresh requires the profile credential'), { code: 'not_authenticated' });
    const [{ observeServerFeaturesSnapshot }, { resolveAuthenticatedExactHomeConnectionDescriptorObservation }] = await Promise.all([
      import('@/features/serverFeaturesClient'),
      import('@/auth/terminalAuthEnrollmentClient'),
    ]);
    const snapshot = await observeServerFeaturesSnapshot({ serverUrl: probeUrl, token: credentials.token });
    const observation = resolveAuthenticatedExactHomeConnectionDescriptorObservation({
      snapshot, expectedHomeServerIdentityId: expectedIdentity,
    });
    if (observation.kind !== 'available') {
      const signedOut = snapshot.status === 'error' && snapshot.reason === 'response_status'
        && (snapshot.httpStatus === 401 || snapshot.httpStatus === 403);
      throw Object.assign(new Error(signedOut
        ? 'Home endpoint refresh requires sign-in to the established Home'
        : 'Home endpoint refresh requires a matching authenticated descriptor'), {
        code: signedOut ? 'not_authenticated' : 'server_identity_unavailable',
      });
    }
    return observation.descriptor;
  };
  // A Stack shared-database server mints its own Home identity, so a Stack profile established
  // on the shared identity is re-established only onto the identity that server recorded, and
  // only when the live authenticated Home at the profile's carrier publishes exactly that one.
  // A named record must hold an identity the server could have written (one cli-common parser).
  const recordedIdentity = previousDescriptor && opts.homeIdentityRecordPath
    ? await readServerIdentityRecord(opts.homeIdentityRecordPath).then(identity => {
      if (identity) return identity;
      throw new Error('Home identity record holds no identity');
    }).catch((error: unknown) => {
      throw Object.assign(new Error('Home endpoint refresh requires a valid Home identity record', { cause: error }), {
        code: 'server_identity_unavailable',
      });
    })
    : '';
  const reestablishesHome = Boolean(recordedIdentity) && recordedIdentity !== previousDescriptor?.homeServerIdentityId;
  if (reestablishesHome) {
    await adoptServerProfileHomeConnectionDescriptor({
      descriptor: await observeExactDescriptor(recordedIdentity), expectedProfileId: id, observation: 'exact',
      replacesHomeServerIdentityId: previousDescriptor!.homeServerIdentityId,
    });
  }
  // A URL change cannot rewrite Home authority. Refresh the published routes
  // through the requested carrier, retaining the profile's established identity.
  // Compare against the descriptor itself: a prior launcher may already have
  // updated the ordinary URLs while leaving the descriptor on the old port.
  if (!reestablishesHome && previousDescriptor && previousDescriptor.canonicalServerUrl !== serverUrl) {
    const descriptor = await observeExactDescriptor(previousDescriptor.homeServerIdentityId);
    const adopted = await adoptServerProfileHomeConnectionDescriptor({
      descriptor, expectedProfileId: id, observation: 'exact',
    });
    if (adopted.outcome === 'stale') {
      throw new ServerProfileDescriptorRevisionError(
        'stale_home_descriptor', adopted.profile.homeConnectionDescriptor!.revision, descriptor.revision,
      );
    }
  }
  const now = Date.now();
  let updatedProfile!: ServerProfile;

  await updateSettings((current: any) => {
    const servers = current?.servers && typeof current.servers === 'object' ? current.servers : {};
    assertValidStoredHomeDescriptors(servers);
    const rawExisting = servers[id] && typeof servers[id] === 'object' ? servers[id] : {};
    const existing = coerceProfile(rawExisting);
    const name = existing?.name || requestedName || id;
    const createdAt = existing?.createdAt || now;
    const canonicalUrl = existing?.homeConnectionDescriptor?.canonicalServerUrl;
    const { publicServerUrl: previousPublicServerUrl, ...savedProfile } = rawExisting;
    const next = retainUnchangedProfileTimestamp({
      ...savedProfile,
      id,
      name,
      serverUrl,
      // A named edit can select a carrier alias even when its descriptor publishes a different origin.
      ...keptServerUrlPreference(serverUrl, previousPublicServerUrl, canonicalUrl !== undefined && canonicalUrl !== serverUrl),
      ...(opts.localServerUrl !== undefined
        ? { localServerUrl: localServerUrl && localServerUrl !== serverUrl ? localServerUrl : undefined }
        : {}),
      webappUrl,
      createdAt,
      updatedAt: now,
    }, existing);
    updatedProfile = requireProfileProjection(next, id);
    return {
      ...current,
      activeServerId: shouldUse ? id : current?.activeServerId,
      servers: { ...servers, [id]: next },
    };
  });

  return withProfileUsage(updatedProfile, shouldUse ? now : undefined);
}

function resolveSavedServerProfileCertificateUrl(
  entry: NonNullable<Settings['servers']>[string],
  profile: ServerProfile,
): string {
  const saved = resolveObservedServerProfileUrls(entry, undefined);
  const origin = profile.clientCertificate?.origin;
  if (origin) {
    // Files belong to the literal TLS origin they were configured for.
    const current = [saved.localServerUrl, entry.serverUrl, profile.serverUrl]
      .find(url => url && readHomeHttpsOrigin(url) === origin);
    if (current) return resolveServerProfileApiUrl({ serverUrl: current });
  }
  return resolveServerProfileApiUrl(saved);
}

export async function readSavedServerProfileCertificateTarget(identifier: string): Promise<Readonly<{
  serverUrl: string;
  clientCertificate: HomeClientCertificateFiles | undefined;
}>> {
  const { entry, profile } = await readServerProfileEntry(identifier);
  const savedUrl = resolveSavedServerProfileCertificateUrl(entry, profile);
  return {
    serverUrl: readHomeHttpsOrigin(savedUrl) ? savedUrl : resolveServerProfileApiUrl(profile),
    clientCertificate: profile.clientCertificate,
  };
}

export async function setServerProfileClientCertificate(opts: Readonly<{
  serverId: string;
  credential: Readonly<{ certificatePath: string; keyPath: string }> | null;
  assertCurrent?: () => Promise<void>;
}>): Promise<Readonly<{ profile: ServerProfile; homeUnavailable: boolean }>> {
  await opts.assertCurrent?.();
  const { entry, profile } = await readServerProfileEntry(opts.serverId);
  let homeUnavailable = false;
  const targetUrl = resolveSavedServerProfileCertificateUrl(entry, profile);
  const files = opts.credential ? prepareHomeClientCertificateFiles(
    targetUrl, opts.credential.certificatePath, opts.credential.keyPath,
  ) : undefined;

  if (files) {
    assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', targetUrl);
    const [{ prepareHomeCertificateTrial }, { probeServerVersion }] = await Promise.all([
      import('@/utils/proxy/resolveHomeTransportForUrl'), import('@/server/serverTest'),
    ]);
    const trial = await prepareHomeCertificateTrial(targetUrl, files);
    if (!trial) throw new HomeClientCertificateUnavailableError('invalid_configuration');
    try {
      const probe = await probeServerVersion(targetUrl, trial.fetch);
      // A Home that is off only postpones the check; an answer that refuses these files keeps the current ones.
      homeUnavailable = !probe.ok && probe.unavailable === true;
      if (!probe.ok && !homeUnavailable) {
        throw Object.assign(new Error('The saved Home did not accept the replacement certificate.'), { code: 'server_unreachable' });
      }
    } finally {
      await trial.close().catch(() => process.emitWarning('Failed to release the Home connection trial.'));
    }
  }

  const settings = await updateSettings(async current => {
    await opts.assertCurrent?.();
    const raw = current.servers?.[profile.id];
    if (!raw) throw Object.assign(new Error('The saved profile is no longer available.'), { code: 'invalid_arguments' });
    const saved = requireProfileProjection(raw, profile.id);
    if (files && (
      resolveSavedServerProfileCertificateUrl(raw, saved) !== targetUrl
      || saved.homeConnectionDescriptor?.homeServerIdentityId !== profile.homeConnectionDescriptor?.homeServerIdentityId
    )) throw new HomeClientCertificateUnavailableError('invalid_configuration');
    if (isDeepStrictEqual(saved.clientCertificate, files)) return current;
    return {
      ...current,
      servers: {
        ...current.servers,
        [profile.id]: { ...raw, clientCertificate: files, updatedAt: Date.now() },
      },
    };
  });
  return { profile: await withProfileUsage(requireProfileProjection(settings.servers?.[profile.id], profile.id)), homeUnavailable };
}

export async function removeServerProfile(
  identifierRaw: string,
): Promise<RemoveServerProfileResult> {
  const identifier = asStringId(identifierRaw);

  const before = await readSettings();
  const servers = (before as any)?.servers && typeof (before as any).servers === 'object' ? (before as any).servers : {};
  const resolvedId = findProfileIdByIdentifier(servers, identifier);
  if (!resolvedId) {
    throw new Error(`Server profile not found: ${identifier}`);
  }

  const planRemoval = (current: any) => {
    const servers = current?.servers && typeof current.servers === 'object' ? current.servers : {};
    assertValidStoredHomeDescriptors(servers);
    const existing = (servers as any)[resolvedId];
    if (!existing) {
      throw new Error(`Server profile not found: ${resolvedId}`);
    }
    const removed = requireProfileProjection(existing, resolvedId);

    const { [resolvedId]: _removed, ...rest } = servers as any;
    // Without a saved Cloud entry no Home stays active, as on a fresh install.
    const nextActive = [current?.activeServerId, 'cloud'].find(id => id && id in rest) ?? '';
    if (resolvedId === current?.activeServerId) {
      // A locked policy chooses the next active Home. With none left, only its own Home's entry may go, to be saved again.
      assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home',
        nextActive ? requireProfileProjection((rest as any)[nextActive], nextActive).serverUrl : removed.serverUrl);
    }
    const active = nextActive ? requireProfileProjection((rest as any)[nextActive], nextActive) : null;
    return { removed, active, settings: { ...current, activeServerId: nextActive, servers: rest } };
  };

  // Everything that refuses the removal comes before the background service is stopped.
  planRemoval(before);
  const { stopDaemonForServerId } = await import('@/daemon/multiDaemon');
  const daemonStopped = await stopDaemonForServerId(resolvedId).catch((error: unknown) => {
    throw new Error(`The background service for ${resolvedId} could not be stopped, so nothing was removed. `
      + `${error instanceof Error ? error.message : String(error)}`, { cause: error });
  });
  const signInRemoved = await readStoredCredentialCustodyForServerId(resolvedId) !== null;

  let removal!: ReturnType<typeof planRemoval>;
  await updateSettings(async (current: any) => {
    removal = planRemoval(current);
    // A later entry can get the same id, so the sign-in goes with its entry, once nothing can refuse the removal anymore.
    await clearCredentials({ serverId: resolvedId, deliberateSignOut: true });
    return removal.settings;
  });

  const removed = await withProfileUsage(removal.removed);
  await clearServerProfileObservations(removed.id);
  if (await hasDeliberateHomeSignOut(removed.id)) await clearDeliberateHomeSignOut(removed.id);
  return { removed, active: removal.active && await withProfileUsage(removal.active), signInRemoved, daemonStopped };
}

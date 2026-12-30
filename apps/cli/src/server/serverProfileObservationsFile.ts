import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { isHomeApplicationTransportDowngrade } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { readHomeHttpsOrigin } from './homeClientCertificateFiles';
import { isLocalishServerUrl } from './serverUrlClassification';

export type SavedProfileObservation = Readonly<{
  lastUsedAt?: number;
  homeConnectionDescriptor?: unknown;
  homeConnectionDescriptorAuthority?: unknown;
  tailscaleServe?: Readonly<{ localUrl: string; publicUrl: string }>;
  /** Home that accepted this sign-in over plain http without publishing a descriptor. A descriptor supersedes it. */
  homeServerIdentityId?: string;
  /** Canonical address of a sign-in whose Home has no saved profile. */
  credentialHomeAddress?: string;
}>;

export type SavedProfileObservations = Readonly<Record<string, SavedProfileObservation>>;

export function resolveServerProfileObservationsPath(settingsFile: string): string {
  return join(dirname(settingsFile), 'server-profile-observations.json');
}

function readLastUsedAt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function readLegacyProfileObservation(profile: object): SavedProfileObservation {
  const lastUsedAt = 'lastUsedAt' in profile ? readLastUsedAt(profile.lastUsedAt) : undefined;
  return {
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    ...('homeConnectionDescriptor' in profile ? { homeConnectionDescriptor: profile.homeConnectionDescriptor } : {}),
    ...('homeConnectionDescriptorAuthority' in profile ? { homeConnectionDescriptorAuthority: profile.homeConnectionDescriptorAuthority } : {}),
  };
}

export function readSavedProfileObservations(settingsFile: string): SavedProfileObservations | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(resolveServerProfileObservationsPath(settingsFile), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid server profile observations');
    return Object.fromEntries(Object.entries(raw).flatMap(([id, value]: [string, unknown]) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const route = 'tailscaleServe' in value ? value.tailscaleServe : null;
        const tailscaleServe = route && typeof route === 'object'
          && 'localUrl' in route && typeof route.localUrl === 'string'
          && 'publicUrl' in route && typeof route.publicUrl === 'string'
          ? { localUrl: route.localUrl, publicUrl: route.publicUrl } : undefined;
        const homeServerIdentityId = 'homeServerIdentityId' in value && typeof value.homeServerIdentityId === 'string'
          ? value.homeServerIdentityId.trim() : '';
        return [[id, { ...readLegacyProfileObservation(value), ...(tailscaleServe ? { tailscaleServe } : {}),
          ...(homeServerIdentityId ? { homeServerIdentityId } : {}),
          ...('credentialHomeAddress' in value && typeof value.credentialHomeAddress === 'string'
            ? { credentialHomeAddress: value.credentialHomeAddress }
            : {}) }]];
      }
      const lastUsedAt = readLastUsedAt(value);
      return lastUsedAt === undefined ? [] : [[id, { lastUsedAt }]];
    }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The entered HTTPS route survives an exact observation of a private HTTP address. */
export function resolveRetainedHttpsProfileUrl(serverUrl: string, canonicalServerUrl: string): string | undefined {
  return isHomeApplicationTransportDowngrade(serverUrl, canonicalServerUrl) ? serverUrl : undefined;
}

/** Resolve the saved address and the chosen carrier. */
export function resolveObservedServerProfileUrls(
  profile: Readonly<Record<string, unknown>>,
  descriptor: HomeConnectionDescriptorV1 | undefined,
  normalize = (value: string) => value.trim(),
): Readonly<{ serverUrl: string; localServerUrl?: string; keptApplicationUrl?: string }> {
  const asUrl = (value: unknown) => typeof value === 'string' ? normalize(value) : '';
  const savedServerUrl = asUrl(profile.serverUrl);
  const publicServerUrl = asUrl(profile.publicServerUrl);
  const legacyCarrier = publicServerUrl && publicServerUrl !== savedServerUrl && isLocalishServerUrl(savedServerUrl)
    ? savedServerUrl : '';
  const localServerUrl = asUrl(profile.localServerUrl) || legacyCarrier;
  const canonicalServerUrl = asUrl(descriptor?.canonicalServerUrl);
  const keptApplicationUrl = descriptor && profile.homeConnectionDescriptorAuthority !== 'advisory'
    && publicServerUrl === savedServerUrl && readHomeHttpsOrigin(savedServerUrl) ? savedServerUrl : undefined;
  return {
    serverUrl: publicServerUrl || keptApplicationUrl || resolveRetainedHttpsProfileUrl(savedServerUrl, canonicalServerUrl)
      || canonicalServerUrl || savedServerUrl,
    ...(localServerUrl ? { localServerUrl } : {}),
    ...(keptApplicationUrl ? { keptApplicationUrl } : {}),
  };
}

/** Bootstrap and profile reads use the same local observation projection. */
export function projectServerProfileObservation(
  observation: SavedProfileObservation | undefined,
  profile: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!observation) return profile;
  const { lastUsedAt, tailscaleServe, homeServerIdentityId: _homeServerIdentityId, credentialHomeAddress: _credentialHomeAddress, ...descriptor } = observation;
  const inferred = tailscaleServe && !profile.publicServerUrl && !descriptor.homeConnectionDescriptor
    && !profile.homeConnectionDescriptor && tailscaleServe.localUrl === profile.serverUrl
    ? tailscaleServe.publicUrl : undefined;
  return {
    ...profile,
    ...descriptor,
    ...(inferred === undefined ? {} : { publicServerUrl: inferred }),
  };
}

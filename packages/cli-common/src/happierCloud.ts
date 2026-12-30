import { BuildDefaultProfileSchema, type BuildDefaultProfile } from '@happier-dev/protocol/organizationPolicy/buildDefaultProfile';
export { BuildDefaultProfileFields, BuildDefaultProfileSchema, type BuildDefaultProfile } from '@happier-dev/protocol/organizationPolicy/buildDefaultProfile';
import { BAKED_BUILD_DEFAULT_PROFILE_JSON } from './bakedBuildDefaultProfile.js';

export class BuildDefaultProfileError extends Error {
  readonly name = 'BuildDefaultProfileError';
  constructor(readonly path: string, readonly code: string) {
    super(`Invalid build default profile at ${path}: ${code}`);
  }
}

/**
 * The distributor's profile from the environment. A browser realm without Node's `process` (the hosted
 * HTML guest bootstrap bundles this module) has none and reads only the baked profile; the literal
 * `process.env.EXPO_PUBLIC_*` read stays for Expo's inlining.
 */
function readBuildDefaultProfileEnv(): string | undefined {
  if (typeof process === 'undefined') return undefined;
  return process.env.EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON ?? process.env.HAPPIER_BUILD_DEFAULT_PROFILE_JSON;
}

// Baked into distributed Personal Home server binaries by the release build.
export const PERSONAL_HOME_RELEASE_RELAY_ORIGIN = '';

const ALPHA_API_URL = 'https://api-alpha.happier.dev';
const ALPHA_WEBAPP_URL = 'https://alpha.happier.dev';

function readBuildReleaseChannel(): string | undefined {
  return typeof process === 'undefined' ? undefined : process.env.EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL;
}

export function resolveBuildDefaultProfile(
  raw?: string,
  releaseChannel = readBuildReleaseChannel(),
): BuildDefaultProfile {
  if (raw === undefined && releaseChannel === 'alpha') {
    // Happier Cloud takes no new Accounts in the alpha yet: the App and the CLI start with a Home of one's own. When
    // sign-up opens there, name it again: accountService { url: ALPHA_API_URL }, home { url: ALPHA_API_URL, webappUrl }.
    return { personalHome: { value: 'offer' } };
  }
  const profileJson = raw ?? readBuildDefaultProfileEnv() ?? BAKED_BUILD_DEFAULT_PROFILE_JSON;
  if (!profileJson?.trim()) return {};
  let value: unknown;
  try { value = JSON.parse(profileJson); }
  catch { throw new BuildDefaultProfileError('$', 'invalid_json'); }
  const parsed = BuildDefaultProfileSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BuildDefaultProfileError(issue.path.join('.') || '$', issue.code);
  }
  return parsed.data;
}

export const HAPPIER_CLOUD_ORIGIN = 'https://api.happier.dev';

/**
 * Where this distribution's public catalog is read, independent of the selected Account or Home. A channel's catalog
 * is there even while its build offers no sign-in there.
 */
export function resolveBuildCatalogServiceUrl(profile?: BuildDefaultProfile, releaseChannel = readBuildReleaseChannel()): string {
  return (profile ?? resolveBuildDefaultProfile(undefined, releaseChannel)).accountService?.url
    ?? (releaseChannel === 'alpha' ? ALPHA_API_URL : HAPPIER_CLOUD_ORIGIN);
}

/** Hosted identity classification is independent of a distributor's selected defaults. */
export function isHappierCloudServerUrl(serverUrl: string): boolean {
  return serverUrl.trim().replace(/\/+$/u, '') === HAPPIER_CLOUD_ORIGIN;
}

/** Origins whose deployed provider credentials are always held by the private Broker. */
export function isHappierCloudHomeOrigin(serverUrl: string): boolean {
  try {
    const { origin } = new URL(serverUrl);
    return isHappierCloudServerUrl(origin) || origin === ALPHA_API_URL;
  } catch {
    return false;
  }
}

/** The alpha's hosted App. It serves pages only and is no Home itself. */
export function isHappierCloudAlphaWebapp(origin: string): boolean {
  return origin === ALPHA_WEBAPP_URL;
}

/** Retained export for Cloud-specific consumers; custom and unconfigured builds have none. */
export const DEFAULT_HAPPIER_CLOUD_SERVER_URL = isHappierCloudServerUrl(resolveBuildDefaultProfile().home?.url ?? '')
  ? HAPPIER_CLOUD_ORIGIN : '';

/** One owner for the configured Home's separate web client, otherwise the Home's own origin. */
export function resolveDefaultWebappUrl(serverUrl: string, profile?: BuildDefaultProfile): string {
  const normalized = serverUrl.trim().replace(/\/+$/u, '');
  if (!normalized) return '';
  const home = (profile ?? resolveBuildDefaultProfile()).home;
  if (home?.url === normalized && home.webappUrl) return home.webappUrl;
  if (normalized === ALPHA_API_URL) return ALPHA_WEBAPP_URL;
  try { return new URL(normalized).origin; }
  catch { return normalized; }
}

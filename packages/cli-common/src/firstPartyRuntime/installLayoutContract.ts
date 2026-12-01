import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { FirstPartyComponentId } from './componentCatalog.js';

const FIRST_PARTY_VERSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;
const FIRST_PARTY_VERSION_ID_MAX_LENGTH = 200;

export const CURRENT_VERSION_MARKER_FILE = 'current.version';
export const PREVIOUS_VERSION_MARKER_FILE = 'previous.version';
export const EMBEDDED_PUBLIC_RELEASE_RING_MARKER_FILE = 'public-release-ring.id';
export const DEFAULT_MANAGED_RELEASE_CHANNEL_FILE = 'default-cli-release-channel.json';
export const DESKTOP_RESOURCE_OWNERSHIP_SUFFIX = '.desktop-ownership.json';
export const FIRST_PARTY_MUTATION_LOCK_SUFFIX = '.mutation.lock';
export const FIRST_PARTY_ACTIVATION_LOCK_TARGET = 'first-party-activation';
// POSIX ERE as well as JavaScript so staged payload promotion uses the same grammar.
export const MANAGED_GUEST_CLI_EXACT_VERSION_PATTERN = '([0-9]+\\.[0-9]+)\\.[0-9]+(-[0-9A-Za-z.-]+)?';

export function shouldPersistDefaultManagedReleaseChannel(componentId: FirstPartyComponentId, channel: PublicReleaseRingId): boolean {
  return channel !== 'alpha' && (componentId === 'happier-cli' || componentId === 'happier-daemon');
}

export function serializeDefaultManagedReleaseChannel(releaseChannel: PublicReleaseRingId): string {
  return `${JSON.stringify({ releaseChannel })}\n`;
}

export const FIRST_PARTY_INSTALL_HOME_ENV_KEY = 'HAPPIER_FIRST_PARTY_INSTALL_HOME';
/** Code-only tools location, independent of private state and CLI payloads. */
export const MANAGED_TOOLS_ROOT_ENV_KEY = 'HAPPIER_MANAGED_TOOLS_ROOT';
export const FIRST_PARTY_MANAGED_TOOLS_DIR_NAME = 'tools';

export class InvalidFirstPartyVersionIdError extends Error {
  readonly code = 'FIRST_PARTY_VERSION_ID_INVALID';
  readonly versionId: string;

  constructor(versionId: string) {
    super(`Invalid first-party payload version id '${versionId}'. Expected one portable path segment.`);
    this.name = 'InvalidFirstPartyVersionIdError';
    this.versionId = versionId;
  }
}

export function isValidFirstPartyVersionId(versionId: string): boolean {
  return versionId.length <= FIRST_PARTY_VERSION_ID_MAX_LENGTH && FIRST_PARTY_VERSION_ID_PATTERN.test(versionId);
}

export function assertValidFirstPartyVersionId(versionId: string): void {
  if (!isValidFirstPartyVersionId(versionId)) {
    throw new InvalidFirstPartyVersionIdError(versionId);
  }
}

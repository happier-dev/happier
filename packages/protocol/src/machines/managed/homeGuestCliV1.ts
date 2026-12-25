import type { GuestCliIdentityV1, GuestCliPayloadV1 } from '../../features/payload/capabilities/guestCliIdentityV1.js';
import { isNewerVersion } from '../../updates/versionComparison.js';

/** The folder name under which a Home's own Happier package is installed on a computer. */
export function homeGuestCliVersionIdV1(payload: Pick<GuestCliPayloadV1, 'sha256'>): string {
  return `local-${payload.sha256}`;
}

/** The Happier that a Home puts on its computers of this kind: the folder it goes into, and its version. */
export type HomeGuestCliOfferV1 = Readonly<{ versionId: string; version: string }>;

/** Known without asking anybody only when the Home offers its own packages. */
export function readHomeGuestCliOfferV1(home: Readonly<{ guestCli: GuestCliIdentityV1 | undefined; version: string | null | undefined }>,
  target: Readonly<{ os: string | null | undefined; arch: string | null | undefined }>): HomeGuestCliOfferV1 | undefined {
  const payload = home.guestCli?.source === 'home-payload' ? home.guestCli.payloads?.find(candidate =>
    candidate.target.os === target.os && candidate.target.arch === target.arch) : undefined;
  return payload && home.version ? { versionId: homeGuestCliVersionIdV1(payload), version: home.version } : undefined;
}

/**
 * How the Happier that a computer's daemon says it runs compares with the one its Home offers. Two builds of the same version
 * have no order, so the Home's own one counts. Undefined for a Happier that a person put there: it runs outside a version's folder.
 */
export function compareHomeGuestCliV1(running: Readonly<{ happyLibDir?: string | null; happyCliVersion?: string | null }>,
  offer: HomeGuestCliOfferV1): 'same' | 'older' | 'newer' | undefined {
  const installed = /[\\/]versions[\\/]([^\\/]+)/.exec(running.happyLibDir ?? '')?.[1];
  if (!installed || !running.happyCliVersion) return undefined;
  if (installed === offer.versionId) return 'same';
  return isNewerVersion(offer.version, running.happyCliVersion) ? 'newer' : 'older';
}

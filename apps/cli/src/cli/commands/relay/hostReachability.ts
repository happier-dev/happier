/**
 * Which address a freshly installed relay should be reached at.
 *
 * `relay host install` binds a port and hands back the URL it bound — usually
 * `http://127.0.0.1:<port>`. That URL is the one thing a phone cannot use, so
 * the install has to settle the reachable address before the relay profile is
 * written and `happier auth login` binds an account to it.
 *
 * Only an address sign-in accepts is offered or saved: HTTPS, or HTTP on this
 * computer itself or on a private network.
 *
 * Decision only: printing and profile writes stay with the command.
 */

import { HomeApplicationOriginV1Schema } from '@happier-dev/protocol/auth/accountDirectory';

import {
  collectCurrentMachineReachableServerUrlCandidates,
  type CurrentMachineReachableServerUrlCandidate,
} from '@/server/reachability/currentMachineReachableServerUrlCandidates';
import { promptForCurrentMachineReachableServerUrl } from '@/server/reachability/promptCurrentMachineReachableServerUrl';

/** Who the relay URL has to be reachable by. Shown inside the prompt. */
const RELAY_REMOTE_DESCRIPTION = 'your phone and your other computers';

export type RelayHostReachableServerUrlOutcome =
  | Readonly<{
    /** Nothing outside this computer can reach the relay. */
    kind: 'localOnly';
    /** An answer this Home cannot be signed in to at. */
    rejectedAnswer?: string;
  }>
  | Readonly<{
    kind: 'selected';
    url: string;
    /** `default` covers both "nobody could be asked" and "nobody answered". */
    chosenBy: 'user' | 'default';
    candidates: readonly CurrentMachineReachableServerUrlCandidate[];
    /** An answer this Home cannot be signed in to at, so the default was used. */
    rejectedAnswer?: string;
  }>;

/** The one rule sign-in applies to a Home's address. */
export function isEligibleHomeUrl(url: string): boolean {
  return HomeApplicationOriginV1Schema.safeParse(url).success;
}

export async function resolveRelayHostReachableServerUrl(
  params: Readonly<{
    relayUrl: string;
    interactive: boolean;
  }>,
): Promise<RelayHostReachableServerUrlOutcome> {
  const candidates = (await collectCurrentMachineReachableServerUrlCandidates({
    localServerUrl: params.relayUrl,
  }).catch((): readonly CurrentMachineReachableServerUrlCandidate[] => []))
    .filter((candidate) => isEligibleHomeUrl(candidate.url));
  const https = candidates.find(({ url }) => new URL(url).protocol === 'https:');
  const defaultUrl = https?.url ?? (isEligibleHomeUrl(params.relayUrl) ? undefined : candidates[0]?.url);
  const fallback: RelayHostReachableServerUrlOutcome = defaultUrl
    ? { kind: 'selected', url: defaultUrl, chosenBy: 'default', candidates }
    : { kind: 'localOnly' };
  if (!params.interactive) return fallback;

  const answer = await promptForCurrentMachineReachableServerUrl({
    localServerUrl: params.relayUrl,
    remoteDescription: RELAY_REMOTE_DESCRIPTION,
    localServerUrlIntro: 'Other devices can use a private network address or HTTPS, for example from Tailscale Serve or a reverse proxy.\nThe Home on this computer is installed at:',
    candidates,
  });

  const trimmed = String(answer ?? '').trim();
  if (!trimmed) return fallback;

  if (!isEligibleHomeUrl(trimmed)) return { ...fallback, rejectedAnswer: trimmed };

  return { kind: 'selected', url: new URL(trimmed).toString().replace(/\/+$/, ''), chosenBy: 'user', candidates };
}

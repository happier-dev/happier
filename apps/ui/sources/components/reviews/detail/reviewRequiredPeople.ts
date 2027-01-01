import type { ReviewHumanActionStateV1, ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { t } from '@/text';

type ReviewHuman = Pick<ReviewHumanStateV1 | ReviewHumanActionStateV1, 'roundOrdinal' | 'requests' | 'needsYou'>;

/** Whose required answer the current round still waits for; none while it asks the reader, who is told so instead. */
export function awaitedPrincipals(human: ReviewHuman | null | undefined): readonly PrincipalRefV1[] {
  return human?.needsYou.waitingForRequiredPerson
    ? human.requests.filter(request => request.roundOrdinal === human.roundOrdinal && request.awaitingRequiredResponse).map(request => request.principal)
    : [];
}

/** `names` holds every awaited name when `label` only counts them, for a place without the People row. */
export type RequiredPeopleWaiting = Readonly<{ label: string; names: readonly string[] }>;

/**
 * "Waiting for Sam Okafor" (lab story 10), for several "Waiting for 2 people" (lab `detail-round2`). Without the name or
 * from a Home that doesn't say who it is, the general words; an Account id is never shown as a name.
 */
export function presentRequiredPeopleWaiting(human: ReviewHuman | null | undefined, names: ReadonlyMap<string, string> | null): RequiredPeopleWaiting | null {
  if (!human?.needsYou.waitingForRequiredPerson) return null;
  const principals = awaitedPrincipals(human);
  const known = principals.flatMap(principal => names?.get(sharePrincipalKey(principal)) ?? []);
  if (principals.length > 1) return {
    label: principals.every(principal => principal.kind === 'account')
      ? t('reviewWalkthrough.detail.waitingForPeople', { count: principals.length })
      : t('reviewWalkthrough.detail.waitingForAnswers', { count: principals.length }),
    names: known.length === principals.length ? known : [],
  };
  return { label: known[0] ? t('reviewWalkthrough.detail.waitingForPerson', { name: known[0] }) : t('reviewWalkthrough.detail.glanceWaitingForRequired'), names: [] };
}

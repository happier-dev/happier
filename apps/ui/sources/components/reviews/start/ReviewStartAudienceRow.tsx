import * as React from 'react';

import { presentTeamEntryUnavailableReason } from '@/components/teams/entry/teamAuthenticationFailure';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

import { ReviewLabel } from '../ReviewLabel';
import type { ReviewStartAudience } from './useReviewCreationAudience';

/** The audience or Review writer's refusal in words; a refusal with nothing to tell the person reads as an unreadable preview. */
function reviewAudienceRefusalWords(code: Extract<ReviewStartAudience, { kind: 'refused' }>['code']): string {
  switch (code) {
    case 'subject_ineligible': return t('reviewWalkthrough.start.sharedWithRefusedIneligible');
    case 'subject_not_found': return t('reviewWalkthrough.start.sharedWithRefusedTeamMissing');
    case 'source_unavailable': return t('reviewWalkthrough.start.sharedWithRefusedSourceUnavailable');
    case 'team_authentication_required':
      return presentTeamEntryUnavailableReason('sso_required')?.title ?? t('reviewWalkthrough.start.sharedWithUnavailable');
    case 'project_association_unavailable': return t('reviewWalkthrough.start.sharedWithAssociationUnavailable');
    case 'source_invalid':
    case 'owner_grant_invalid': return t('reviewWalkthrough.start.sharedWithUnavailable');
  }
}

/**
 * Shared with (lab `teams-start`): the Teams a new Review joins by their policy, read before Start. Edits wait for
 * the Review's share sheet, which keeps a Team-required grant locked. A personal start adds no
 * row. One still resolving says it is loading and one that could not be read says so, because a missing row reads as
 * private while Start is available.
 */
export function ReviewStartAudienceRow(
  props: Readonly<{ audience: ReviewStartAudience }>,
) {
  const { audience } = props;
  if (audience.kind === 'none') return null;
  if (audience.kind === 'teams' && audience.teams.length === 0) return null;
  const detail =
    audience.kind === 'resolving'
      ? t('common.loading')
      : audience.kind === 'unavailable'
      ? t('reviewWalkthrough.start.sharedWithUnavailable')
      : audience.kind === 'refused'
        ? reviewAudienceRefusalWords(audience.code)
      : audience.teams
          .map(
            (team) =>
              `${team.name} · ${t(
                team.requiredByTeamPolicy
                  ? 'reviewWalkthrough.start.sharedWithRequired'
                  : 'reviewWalkthrough.start.sharedWithDefault',
              )}`,
          )
          .join(', ');
  return (
    <Item
      testID="review-start-audience"
      title={
        <ReviewLabel>{t('reviewWalkthrough.start.sharedWith')}</ReviewLabel>
      }
      accessibilityLabel={t('reviewWalkthrough.start.sharedWith')}
      subtitle={detail}
      // A refusal names its remedy at the end, so it wraps instead of clamping to one line on a phone.
      subtitleLines={0}
      mode="info"
      showChevron={false}
    />
  );
}

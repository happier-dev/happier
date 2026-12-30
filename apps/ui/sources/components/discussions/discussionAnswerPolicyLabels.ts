import type { DiscussionAnswerPolicyV1 } from '@happier-dev/protocol/discussions/participants';
import { t } from '@/text';

export function answerPolicyLabel(policy: DiscussionAnswerPolicyV1): string {
  switch (policy) {
    case 'when_addressed':
      return t(
        'session.collaboration.discussion.participants.policyWhenAddressed',
      );
    case 'reads_only':
      return t('session.collaboration.discussion.participants.policyReadsOnly');
    case 'drafts_for_approval':
      return t('session.collaboration.discussion.participants.policyDrafts');
    case 'watches_and_speaks_up':
      return t('session.collaboration.discussion.participants.policyWatches');
    case 'when_mentioned':
      return t('botTemplates.roomWhenMentioned');
    case 'every_message':
      return t('botTemplates.roomEveryMessage');
  }
}

/** How a Crew member takes part, in the words of the invite step's switch. */
export function crewAnswerPolicyLabel(policy: DiscussionAnswerPolicyV1): string {
  if (policy === 'reads_only') return t('session.collaboration.discussion.controls.crewReadsOnly');
  if (policy === 'when_addressed') return t('session.collaboration.discussion.controls.crewAnswers');
  return answerPolicyLabel(policy);
}

/** What each answer policy does, said where it is chosen (lab T2-S); watching names its turn cost. */
export function answerPolicyDescription(policy: DiscussionAnswerPolicyV1): string {
  switch (policy) {
    case 'when_addressed':
      return t('session.collaboration.discussion.manage.policyWhenAddressedBody');
    case 'reads_only':
      return t('session.collaboration.discussion.manage.policyReadsOnlyBody');
    case 'drafts_for_approval':
      return t('session.collaboration.discussion.manage.policyDraftsBody');
    case 'watches_and_speaks_up':
      return t('session.collaboration.discussion.manage.policyWatchesBody');
    case 'when_mentioned':
      return t('botTemplates.roomWhenMentionedBody');
    case 'every_message':
      return t('botTemplates.roomEveryMessageBody');
  }
}

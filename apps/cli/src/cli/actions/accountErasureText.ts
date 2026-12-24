import { deploymentTargetKindLabelV1, type AccountErasureReviewV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ActionCliPresentation } from './commandPresentation';

/** Before and after an administrator deletes someone else's Account; that person's computers aren't theirs to clean up. */
export const OTHER_PERSON_DEPLOYMENTS_NOTICE = 'Apps this person deployed may keep running on their computers or at hosting platforms. Happier can’t remove them once the account is gone. Ask this person to remove them.';
const OWN_DEPLOYMENTS_NOTICE = 'Deployed apps may still be running. On a computer, remove the app’s containers with Docker. At a hosting platform, delete the service there.';

export function describeRemainingDeployments(remaining: NonNullable<AccountErasureReviewV1['remainingDeployments']>): string[] {
  if (!remaining.length) return [];
  return [...remaining.map(({ name, place, targetKind, machineIds }) => place === 'computer'
    ? `${name} may keep running on ${machineIds?.length ? `computer ${machineIds.join(', ')}` : 'the computer you deployed it to'}.`
    : `${name} may stay at ${deploymentTargetKindLabelV1(targetKind)} and keep costing money.`),
  'Happier can’t remove these once the account is gone. To let Happier remove them, stop here and remove them in Deployments first. If the computer is offline, remove the app’s containers there with Docker. At a platform, delete the service there.'];
}

const warnWith = (notice: string): ActionCliPresentation => ({
  describeSuccessWarning: payload => readRecord(payload).deploymentsMayRemain === true ? notice : null,
});
export const ACCOUNT_DELETE_PRESENTATION = warnWith(OWN_DEPLOYMENTS_NOTICE);
export const HOME_ACCOUNT_DELETE_PRESENTATION = warnWith(OTHER_PERSON_DEPLOYMENTS_NOTICE);

import { describe, expect, it } from 'vitest';

import { getActionSpec } from './actionSpecs.js';
import {
  PRESENT_USER_FOR_SOME_INPUTS_ACTION_IDS_V1,
  mayRequirePresentUserForSomeInputsV1,
  requiresPresentUserExecutionAuthorityForActionInputV1,
} from './presentUserApprovalAuthority.js';

/**
 * One input per listed Action that only the person may send. A prepared hosted deploy or rollback needs a whole valid
 * intent, whose shapes deploymentDeployIntentV1 owns; those two are listed for its `hostedCredential` clause.
 */
const NEEDS_PERSON: Readonly<Record<string, unknown>> = {
  'projects.prepare': { consentScope: 'untilChanged' },
  'workflow.trigger.add': { armingCustody: {} },
  'workflow.trigger.update': { confirmLegacyConversion: true },
  'deployments.backups.configure': { termsAcceptance: {} },
  'session.message.send': { reply: 'return', returnToSessionId: 'session-1' },
  'doc.comment.reply': { participants: ['account-1'] },
  'session.open': { approvedNewDirectoryCreation: true },
};

describe('Actions a person must run only for some inputs', () => {
  it('lists only Actions that some input makes person-only and no input does by itself', () => {
    expect(PRESENT_USER_FOR_SOME_INPUTS_ACTION_IDS_V1).toEqual(expect.arrayContaining(Object.keys(NEEDS_PERSON)));
    for (const id of PRESENT_USER_FOR_SOME_INPUTS_ACTION_IDS_V1) {
      const spec = getActionSpec(id as never);
      // A listed Action this test gives no input for is one of the two hosted-intent clauses named above.
      expect(id in NEEDS_PERSON || id === 'deployments.deploy' || id === 'deployments.rollback', id).toBe(true);
      expect(requiresPresentUserExecutionAuthorityForActionInputV1(spec, undefined), id).toBe(false);
      expect(mayRequirePresentUserForSomeInputsV1(spec), id).toBe(true);
    }
    expect(mayRequirePresentUserForSomeInputsV1(getActionSpec('session.list'))).toBe(false);
  });

  it.each(Object.entries(NEEDS_PERSON))('needs the person for %s with such an input', (id, input) => {
    expect(requiresPresentUserExecutionAuthorityForActionInputV1(getActionSpec(id as never), input)).toBe(true);
  });
});

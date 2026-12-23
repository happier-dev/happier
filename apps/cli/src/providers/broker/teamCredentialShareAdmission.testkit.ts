import { projectTeamCredentialShareSourceV1, type TeamCredentialShareEntryV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams';
import { createTeamCredentialShareAdmission, type AdmittedTeamCredentialSource } from './teamCredentialShareAdmission';

/** A sharer with a Plain Account: no record exists and nothing is checked. */
export const plainShareAdmission = () => createTeamCredentialShareAdmission({ read: async () => ({ mode: 'plain' }) });

/** A Plain sharer's already admitted source, for tests that start after admission. */
export const plainShare = <T extends TeamCredentialSourceBindingV1>(binding: T) =>
  ({ binding, unencryptedRecipients: true, names: () => true, requireAccount() {}, requireMember() {} }) as unknown as AdmittedTeamCredentialSource<T>;

/** An encrypted sharer whose own record the test controls. */
export function recordedShareAdmission(initial: readonly TeamCredentialShareEntryV1[] = []) {
  let shares = initial;
  const admission = createTeamCredentialShareAdmission({
    read: async () => ({ mode: 'e2ee', shares: { v: 1, kind: 'team_credential_shares', shares: [...shares] } }) });
  return Object.freeze({ ...admission, replace(next: readonly TeamCredentialShareEntryV1[]) { shares = next; admission.invalidate(); } });
}

export function shareEntry(input: Readonly<{ teamId: string; resourceId: string; source: TeamCredentialSourceBindingV1;
  poolAccountIds?: readonly string[] }> & Partial<Pick<TeamCredentialShareEntryV1, 'routes' | 'unencryptedRecipients'>>): TeamCredentialShareEntryV1 {
  return { statement: { v: 1, teamIds: [input.teamId] }, resourceId: input.resourceId,
    source: projectTeamCredentialShareSourceV1(input.source, input.poolAccountIds),
    routes: input.routes ?? ['brokered'], unencryptedRecipients: input.unencryptedRecipients ?? false };
}

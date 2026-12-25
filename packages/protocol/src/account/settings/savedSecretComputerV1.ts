import { isTeamPrincipalRoleV1 } from '../../teams/team.js';
import type { TeamMembersListInputV1, TeamMembersPageV1 } from '../../teams/membership.js';
import type { SavedSecretCatalogEntryV1 } from './savedSecretCatalogV1.js';

/** The computer one start or request is for. Each Team is asked about its owner at most once. */
export type SavedSecretComputerV1 = Readonly<{
  accountId: string;
  custodianAccountId: string;
  ownerIsTeamMember(teamId: string): Promise<boolean>;
}>;

export function createSavedSecretComputerV1(input: Readonly<{
  accountId: string;
  custodianAccountId: string;
  /** The person's own ordinary read. It says who is in their Team, never who else has a secret. */
  listTeamMembers(input: TeamMembersListInputV1): Promise<TeamMembersPageV1 | null>;
}>): SavedSecretComputerV1 {
  const { accountId, custodianAccountId, listTeamMembers } = input;
  const answers = new Map<string, Promise<boolean>>();
  const ask = async (teamId: string) => {
    // What can't be read keeps the secret at home.
    const page = await listTeamMembers({ v: 1, teamId, filter: 'all', query: custodianAccountId }).catch(() => null);
    // As at the Home: what a whole Team may use doesn't reach its guests or suspended members.
    return page?.items.some(member => member.teamId === teamId && member.accountId === custodianAccountId
      && member.status === 'active' && isTeamPrincipalRoleV1(member.role)) === true;
  };
  return { accountId, custodianAccountId, ownerIsTeamMember: teamId => {
    const answer = answers.get(teamId) ?? ask(teamId);
    answers.set(teamId, answer);
    return answer;
  } };
}

/**
 * Whether a saved secret this person can use may go to a computer: it is their own, the computer is, or the computer's
 * owner can use it too, because they shared it or are in the Team it is shared with. Without a computer only their own.
 */
export async function maySendSavedSecretToComputerV1(
  secret: Pick<SavedSecretCatalogEntryV1, 'relationship' | 'ownerAccountId' | 'accessSources'>,
  computer: SavedSecretComputerV1 | undefined,
): Promise<boolean> {
  if (secret.relationship === 'owner') return true;
  if (!computer) return false;
  if (computer.custodianAccountId === computer.accountId || computer.custodianAccountId === secret.ownerAccountId) return true;
  for (const source of secret.accessSources) {
    if (source.kind === 'team' && await computer.ownerIsTeamMember(source.teamId)) return true;
  }
  return false;
}

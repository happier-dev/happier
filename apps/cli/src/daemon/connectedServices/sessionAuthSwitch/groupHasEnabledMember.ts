import type { QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';
import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

export function groupHasEnabledMember(input: Readonly<{
  group: QualifiedConnectedAccountGroupV4;
  profileId: string;
}>): boolean {
  return input.group.members.some(member => isOwnedQualifiedConnectedAccountGroupMemberV4(member)
    && member.connectedAccountId === input.profileId && member.enabled !== false);
}

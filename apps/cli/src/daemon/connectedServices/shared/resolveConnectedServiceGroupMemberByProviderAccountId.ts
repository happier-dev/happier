export type ConnectedServiceGroupMemberProviderAccountIdentity = Readonly<{
  providerAccountId: string | null;
  providerOrganizationId?: string | null;
}>;

type ConnectedServiceGroupMemberIdentityCandidate = Readonly<{ profileId: string }>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export async function resolveConnectedServiceGroupMemberByProviderAccountId(input: Readonly<{
  providerAccountId?: string | null;
  providerOrganizationId?: string | null;
  members: readonly ConnectedServiceGroupMemberIdentityCandidate[];
  resolveProviderAccountIdentity: (profileId: string) => Promise<ConnectedServiceGroupMemberProviderAccountIdentity | null>;
}>): Promise<string | null> {
  const providerAccountId = readNonEmptyString(input.providerAccountId);
  const providerOrganizationId = readNonEmptyString(input.providerOrganizationId);
  if (!providerAccountId && !providerOrganizationId) return null;
  const profileIds: string[] = [];
  for (const member of input.members) {
    const profileId = readNonEmptyString(member.profileId);
    if (profileId) profileIds.push(profileId);
  }
  const resolved = await Promise.all(profileIds.map(async (profileId) => {
    try {
      return { profileId, ok: true as const, identity: await input.resolveProviderAccountIdentity(profileId) };
    } catch {
      return { profileId, ok: false as const, identity: null };
    }
  }));
  const matches: string[] = [];
  for (const entry of resolved) {
    if (!entry.ok) {
      if (!providerAccountId) return null;
      // An unreadable member is not a match; uniqueness still has to be proven.
      continue;
    }
    if (!entry.identity && !providerAccountId) return null;
    if (entry.identity && (!providerAccountId || readNonEmptyString(entry.identity.providerAccountId) === providerAccountId)
      && (providerOrganizationId === null || readNonEmptyString(entry.identity.providerOrganizationId) === providerOrganizationId)) {
      matches.push(entry.profileId);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

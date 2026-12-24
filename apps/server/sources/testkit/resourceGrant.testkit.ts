import type { ResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

/** Persisted Team arm for resource fixtures; the real database enforces its selected principal. */
export function teamResourceGrantFixture<TAccessLevel extends ResourceAccessLevelV1>(input: Readonly<{
    teamId: string; accessLevel: TAccessLevel; createdByAccountId: string;
}>) {
    return { principalKind: 'team' as const, ...input };
}

import type { ArtifactSharingResourceV1 } from './artifactSharingV1.js';

type TeamArtifactReferenceHeaderV1 = Pick<ArtifactSharingResourceV1, 'artifactId' | 'header' | 'owner'>
  & Readonly<{ sharedTeamIds?: readonly string[] }>;

export type ReadTeamArtifactReferenceV1 = (
  artifactId: string, signal?: AbortSignal,
) => Promise<TeamArtifactReferenceHeaderV1 | null>;

/** Use the direct Team audience, independent of the copier's personal or Group grant. */
export function isArtifactReadableToTeamV1(
  target: Pick<TeamArtifactReferenceHeaderV1, 'owner' | 'sharedTeamIds'>, teamId: string,
): boolean {
  return (target.owner?.kind === 'team' && target.owner.teamId === teamId) || target.sharedTeamIds?.includes(teamId) === true;
}

export async function readTeamArtifactReferenceHeaderV1(
  read: ReadTeamArtifactReferenceV1, teamId: string, artifactId: string, kind: string, signal?: AbortSignal,
): Promise<TeamArtifactReferenceHeaderV1['header'] | null> {
  const target = await read(artifactId, signal);
  signal?.throwIfAborted();
  if (target?.artifactId !== artifactId || target.header.kind !== kind) return null;
  return isArtifactReadableToTeamV1(target, teamId) ? target.header : null;
}

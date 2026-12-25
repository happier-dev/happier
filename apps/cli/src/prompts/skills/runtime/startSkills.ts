import type { StartSkillV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { readStartSkillArtifactV1, type RestrictedSessionStartValuesV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { SkillContentSource } from '../library/readSkillLibraryContent';

/**
 * The Skills a person's choice and rules bring to one Session on another person's Machine: every name, and the files of those their device
 * could read. Kept in memory while the Session runs, like its lent accounts.
 */
export type StartSkills = Readonly<{
  chosen: NonNullable<RestrictedSessionStartValuesV1['skills']>;
  contents: ReadonlyMap<string, StartSkillV1>;
  /** Their rules may add more than `chosen` names. */
  incomplete?: true;
}>;

export function createStartSkillSource(startSkills: StartSkills) {
  return { read: async (artifactId: string) => {
    const skill = startSkills.contents.get(artifactId);
    if (!skill) throw new Error('This Skill did not come with the start');
    return { artifactId, updatedAt: 0, ...readStartSkillArtifactV1(skill) };
  } } satisfies SkillContentSource;
}

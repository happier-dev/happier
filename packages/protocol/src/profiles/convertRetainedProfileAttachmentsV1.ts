import { buildRetainedRoleArtifactIdV1, type LegacyRoleArtifactV1 } from '../account/settings/rolesV1Migration.js';
import { convertStackSkillEntriesV1, readStackSkillIdsV1 } from '../prompts/library/skills/convertStackSkillEntriesV1.js';
import type { RoleArtifactStoreV1 } from '../prompts/roles/accountRoleActions.js';
import { convertProfilePromptStackToRoleInstructionsV1 } from '../prompts/roles/roleInstructionsV1.js';
import { mergeSessionCapabilitySelectionsV1, SessionSkillSelectionAuthoringV1Schema } from '../reach/sessionCapabilitySelectionV1.js';
import type { ProfileRecordV1 } from './profileRecordSchemaV1.js';

export type RetainedProfileAttachmentConversionV1 = Readonly<{
  accountId: string;
  artifactStore: Pick<RoleArtifactStoreV1, 'read' | 'create'>;
  signal?: AbortSignal;
  readArtifactHeaders: Parameters<typeof readStackSkillIdsV1>[1]['readArtifactHeaders'];
}>;

export function hasRetainedProfileAttachmentsV1(record: ProfileRecordV1): boolean {
  return record.promptStack.length > 0 || record.skillSeeds.length > 0;
}

/** Classify the retained attachments before writing any destination rows or Roles. */
export async function prepareRetainedProfileAttachmentsV1(
  record: ProfileRecordV1,
  context: RetainedProfileAttachmentConversionV1 | undefined,
): Promise<Readonly<{ record: ProfileRecordV1; roleArtifact?: LegacyRoleArtifactV1 }> | null> {
  const { promptStack, skillSeeds, definition } = record;
  if (!hasRetainedProfileAttachmentsV1(record)) return { record };
  if (!context) return null;
  const classified = await readStackSkillIdsV1(promptStack.filter(entry => entry.enabled && entry.skillMigrationV1 !== true), context);
  if (classified.status !== 'ready') return null;
  const skills = convertStackSkillEntriesV1(promptStack, { kind: 'profile' }, classified);
  const skillIds = [...new Set([...skillSeeds, ...skills.skillIds])];
  const capabilitySelection = skillIds.length
    ? mergeSessionCapabilitySelectionsV1(
        definition.kind === 'inline' ? definition.profile.capabilitySelection : record.convertedSetup?.capabilitySelection,
        { skills: SessionSkillSelectionAuthoringV1Schema.parse({ forceIncludeSkillIds: skillIds }) },
      ) : undefined;
  // Preserve the entry ids used by retained Session exclusions.
  const roleArtifact: LegacyRoleArtifactV1 | undefined = skills.remainingEntries.length ? {
    artifactId: buildRetainedRoleArtifactIdV1('happier.role.v1.preset-instructions', context.accountId, record.id),
    role: {
      name: definition.kind === 'artifact' ? record.id : definition.profile.name,
      enabled: true, runsAs: { kind: 'session' }, secondOpinion: 'off', workspaceWrites: 'allow',
      instructions: convertProfilePromptStackToRoleInstructionsV1(skills.remainingEntries),
    },
  } : undefined;
  const startsAs = roleArtifact ? { kind: 'role' as const, roleId: roleArtifact.artifactId } : undefined;
  const setup = { ...(startsAs ? { startsAs } : {}), ...(capabilitySelection ? { capabilitySelection } : {}) };
  const stripped = { ...record, promptStack: [], skillSeeds: [] };
  return {
    ...(roleArtifact ? { roleArtifact } : {}),
    // Provider migration owns conversion of the released routing and authentication fields.
    record: definition.kind === 'inline'
      ? { ...stripped, definition: { kind: 'inline', profile: { ...definition.profile, ...setup } } }
      : { ...stripped, convertedSetup: { ...record.convertedSetup, ...setup } },
  };
}

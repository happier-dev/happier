import { PromptBundleBodyV1Schema, readAdmittedSkillBundleContentV1, type SkillBundleContentV1 } from './promptBundleShapeV1.js';
import { FIRST_PARTY_SKILLS_V1, type ReadOnlySkillV1 } from './skills/firstPartySkillsV1.js';
import { readSkillFrontmatterV1, type ReadOnlySkillProvenanceV1 } from './skills/skillLibraryItemV1.js';

export * from './promptBundleShapeV1.js';

type ReadOnlySkillContentV1 = SkillBundleContentV1 & Readonly<{ provenance: ReadOnlySkillProvenanceV1 }>;

const firstPartySkillsById = new Map<string, ReadOnlySkillV1>(
  FIRST_PARTY_SKILLS_V1.map(item => [item.skillId, item]),
);
const pluginSkillIndexByArray = new WeakMap<readonly ReadOnlySkillV1[], { length: number; byId: Map<string, ReadOnlySkillV1> }>();
const readOnlySkillContentCache = new WeakMap<ReadOnlySkillV1, ReadOnlySkillContentV1>();

function findPluginSkill(pluginSkills: readonly ReadOnlySkillV1[], skillId: string): ReadOnlySkillV1 | undefined {
  if (pluginSkills.length === 0) return undefined;
  if (pluginSkills.length <= 4) return pluginSkills.find(item => item.skillId === skillId);
  let index = pluginSkillIndexByArray.get(pluginSkills);
  if (!index || index.length !== pluginSkills.length) {
    const byId = new Map<string, ReadOnlySkillV1>();
    for (const item of pluginSkills) {
      if (!byId.has(item.skillId)) byId.set(item.skillId, item);
    }
    index = { length: pluginSkills.length, byId };
    pluginSkillIndexByArray.set(pluginSkills, index);
  }
  return index.byId.get(skillId);
}

/** Bundled content passes the same validation/digest owner as stored skill content. */
export function readReadOnlySkillContentV1(skillId: string, pluginSkills: readonly ReadOnlySkillV1[] = []):
  ReadOnlySkillContentV1 | null {
  const skill = firstPartySkillsById.get(skillId) ?? findPluginSkill(pluginSkills, skillId);
  if (!skill) return null;
  const cached = readOnlySkillContentCache.get(skill);
  if (cached) return cached;
  const parsedBody = PromptBundleBodyV1Schema.safeParse({
    v: 1,
    entries: skill.files,
    createdAtMs: 0,
    updatedAtMs: 0,
  });
  if (!parsedBody.success) throw new Error('invalid_read_only_skill');
  // Packaged declarations are current inputs, not retained 0.2 Artifact Markdown.
  const content = readAdmittedSkillBundleContentV1(parsedBody.data, readSkillFrontmatterV1);
  if (!content) throw new Error('invalid_read_only_skill');
  const result: ReadOnlySkillContentV1 = { ...content, provenance: skill.provenance };
  readOnlySkillContentCache.set(skill, result);
  return result;
}

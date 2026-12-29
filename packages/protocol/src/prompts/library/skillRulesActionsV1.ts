import type { z } from '../../zodRuntimePolicy.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { SkillsRulesSetInputV1Schema, type SkillsRulesSetOutputV1Schema } from '../../actions/specs/capabilityRules.js';
import { applyReachRulesChangeV1, type ReachRulesWriteContextV1 } from '../../reach/reachRulesChangeV1.js';
import { projectSkillRuleV1, type ReachRuleV1, type SkillRuleV1 } from '../../reach/reachRuleV1.js';
import { readPromptLibraryCatalogRecordV1, type PromptLibraryStackActionPortV1 } from './promptLibraryCatalogV1.js';
import { readLibraryItemOwnMarkV1 } from './promptStacksV1.js';
import type { PromptLibraryArtifactStore } from './promptLibraryActionOperations.js';
import { FIRST_PARTY_SKILLS_V1 } from './skills/firstPartySkillsV1.js';
import { isPluginSkillIdV1 } from './skills/skillLibraryItemV1.js';

export type SkillRulesActionPortV1 = PromptLibraryStackActionPortV1 & Pick<PromptLibraryArtifactStore, 'readHeadersByIds'> & Readonly<{
  listSkills(signal?: AbortSignal, skillIds?: readonly string[]): Promise<readonly Readonly<{ id: string; name: string }>[]>;
  ruleWriteContext(): ReachRulesWriteContextV1;
}>;

export async function readSkillRulesForItemV1(port: SkillRulesActionPortV1, skillId: string, signal?: AbortSignal): Promise<readonly SkillRuleV1[]> {
  signal?.throwIfAborted(); port.assertCurrent();
  const projection = await port.readCatalog(signal, 'skill-rules');
  const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'skill-rules' });
  if (read.status !== 'ready' || read.record.key !== 'skill-rules') throw Object.assign(new Error('catalog_unavailable'), { code: 'catalog_unavailable' });
  return read.record.value.rules.filter(rule => rule.skillId === skillId).map(projectSkillRuleV1);
}

/** Content deletion may already be acknowledged; an absent item still needs its inert rules removed. */
export async function removeSkillRulesV1(port: SkillRulesActionPortV1, skillId: string, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted(); port.assertCurrent();
  const projection = await port.readCatalog(signal, 'skill-rules');
  const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'skill-rules' });
  if (read.status !== 'ready' || read.record.key !== 'skill-rules'
    || read.authority === 'inactive' && projection.sourceSettingsVersion === undefined) return false;
  if (!read.record.value.rules.some(rule => rule.skillId === skillId)) return true;
  const rules = read.record.value.rules.filter(rule => rule.skillId !== skillId);
  signal?.throwIfAborted(); port.assertCurrent();
  const result = await port.writeRecord({ record: { key: 'skill-rules', value: { ...read.record.value, rules } }, expectedRevision: read.revision,
    ...(read.authority === 'inactive' ? { sourceSettingsVersion: projection.sourceSettingsVersion } : {}) }, signal);
  return result.status === 'updated';
}

/** Reach intent is applied once to the reviewed row and committed by its existing CAS. */
export async function mutateSkillRulesV1(port: SkillRulesActionPortV1,
  request: z.infer<typeof SkillsRulesSetInputV1Schema>, signal?: AbortSignal,
  /** The creation owner already holds this identity from the acknowledged Artifact write. */
  createdSkill?: Readonly<{ id: string; name: string; own?: true }>,
): Promise<z.infer<typeof SkillsRulesSetOutputV1Schema>> {
  const input = SkillsRulesSetInputV1Schema.parse(request);
  if (input.change.kind === 'replace' && input.items.length !== 1) return { ok: false, code: 'replace_needs_one_item' };
  const assertCurrent = () => { signal?.throwIfAborted(); port.assertCurrent(); };
  assertCurrent();
  // Public mutations resolve current library identities. Creation supplies its
  // own acknowledged identity instead of adding an HTTP read after the write.
  const [projection, library] = await Promise.all([
    port.readCatalog(signal, 'skill-rules'),
    createdSkill ? [createdSkill] : port.listSkills(signal, input.items.every(item => 'skillId' in item)
      ? input.items.flatMap(item => 'skillId' in item ? [item.skillId] : []) : undefined),
  ]);
  assertCurrent();
  const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'skill-rules' });
  if (read.status === 'unavailable') throw createActionExecuteFailureError({ ok: false, errorCode: read.reason, error: read.reason });
  if (read.record.key !== 'skill-rules'
    || read.authority === 'inactive' && projection.sourceSettingsVersion === undefined) return { ok: false, code: 'catalog_unavailable' };
  const retainedRules = read.record.value.rules;
  const ids = new Set<string>();
  for (const item of input.items) {
    const matches = library.filter(skill => 'skillId' in item ? skill.id === item.skillId : skill.name === item.name);
    if (matches.length !== 1) return { ok: false, code: 'not_found' };
    ids.add(matches[0]!.id);
  }
  const ctx = port.ruleWriteContext();
  const items = [...ids].map(skillId => {
    const saved = retainedRules.filter(rule => rule.skillId === skillId);
    const previous: ReachRuleV1[] = saved.map(({ skillId: _skillId, own: _own, ...rule }) => rule);
    const rules = applyReachRulesChangeV1(previous, input.change, ctx);
    return { skillId, previous, rules, markedRuleIds: new Set(saved.filter(rule => rule.own).map(rule => rule.id)) };
  });
  const markedSkills = new Set<string>();
  if (createdSkill?.own) markedSkills.add(createdSkill.id);
  if (!createdSkill && port.readHeadersByIds) {
    const toRead = items.filter(({ skillId, rules }) => rules.some(rule => rule.enabled)
      && !isPluginSkillIdV1(skillId) && !FIRST_PARTY_SKILLS_V1.some(item => item.skillId === skillId));
    if (toRead.length > 0) {
      const headers = await port.readHeadersByIds(toRead.map(item => item.skillId), { signal });
      assertCurrent();
      for (const [index, item] of toRead.entries()) {
        const header = headers[index];
        if (header?.status === 'fulfilled' && readLibraryItemOwnMarkV1(header.value)) markedSkills.add(item.skillId);
      }
    }
  }
  const rules = [...retainedRules.filter(rule => !ids.has(rule.skillId)),
    ...items.flatMap(item => item.rules.map(rule => ({ ...rule, skillId: item.skillId,
      ...(markedSkills.has(item.skillId) && rule.enabled || item.markedRuleIds.has(rule.id) ? { own: true as const } : {}),
    })))];
  assertCurrent();
  const result = await port.writeRecord({ record: { key: 'skill-rules', value: { ...read.record.value, rules } }, expectedRevision: read.revision,
      ...(read.authority === 'inactive' ? { sourceSettingsVersion: projection.sourceSettingsVersion } : {}) }, signal);
  // A consumed durable receipt survives subsequent caller cancellation or Home retirement.
  if (result.status === 'updated') return { ok: true, items: items.map(({ skillId, previous, rules }) => ({ skillId, previous, rules })), revision: result.revision };
  return { ok: false, code: result.status === 'conflict' || result.status === 'settings-conflict' ? 'conflict' : 'catalog_unavailable' };
}

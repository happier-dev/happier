import type { SkillLibraryItemV1 } from './skillLibraryItemV1.js';

export function renderSkillReadGuidanceV1(sessionId?: string): string {
  const identity = sessionId
    ? `and sessionId ${JSON.stringify(sessionId)} and exactly one identity field: name for its delivered name, or skillId for its complete listed id (including namespace), never both`
    : 'with skillId set to its complete listed id (including namespace)';
  return `When a request matches a skill supplied by Happier, use skills_read ${identity}. Load its instructions and supporting files on demand. This also applies when a SKILL.md path is advertised: use the returned instructions directly instead of reading that path through the shell.`;
}

/** Metadata only; bodies remain behind the runner-scoped skill read Action. */
export function renderSkillIndexV1(items: readonly SkillLibraryItemV1[], sessionId?: string): string {
  const lines = items.filter(item => !item.disableModelInvocation)
    .map(item => `${sessionId ? item.name : `${item.name} (${item.skillId})`}: ${item.description}`);
  if (lines.length === 0) return '';
  return `${lines.join('\n')}\n${renderSkillReadGuidanceV1(sessionId)}`;
}

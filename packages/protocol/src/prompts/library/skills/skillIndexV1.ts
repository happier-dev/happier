import { SKILL_READ_ACTION_ID_V1 } from './skillActionIdsV1.js';
import type { SkillLibraryItemV1 } from './skillLibraryItemV1.js';

/** Only a Session's own tool server has the skills_read tool; other tool channels run its Action. */
export type SkillReadCallV1 = 'skills_read' | 'action_execute';

export function renderSkillReadGuidanceV1(sessionId?: string, call: SkillReadCallV1 = 'skills_read'): string {
  const fields = sessionId
    ? `sessionId ${JSON.stringify(sessionId)} and exactly one identity field: name for its delivered name, or skillId for its complete listed id (including namespace), never both`
    : 'skillId set to its complete listed id (including namespace)';
  const reader = call === 'skills_read' ? `skills_read ${sessionId ? 'and' : 'with'}`
    : `action_execute with actionId ${JSON.stringify(SKILL_READ_ACTION_ID_V1)} and, in its input,`;
  return `When a request matches a skill supplied by Happier, use ${reader} ${fields}. Load its instructions and supporting files on demand. This also applies when a SKILL.md path is advertised: use the returned instructions directly instead of reading that path through the shell.`;
}

/** Metadata only; bodies remain behind the runner-scoped skill read Action. */
export function renderSkillIndexV1(items: readonly SkillLibraryItemV1[], sessionId?: string, call?: SkillReadCallV1): string {
  const lines = items.filter(item => !item.disableModelInvocation)
    .map(item => `${sessionId ? item.name : `${item.name} (${item.skillId})`}: ${item.description}`);
  if (lines.length === 0) return '';
  return `${lines.join('\n')}\n${renderSkillReadGuidanceV1(sessionId, call)}`;
}

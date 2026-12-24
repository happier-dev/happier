import type { AgentSessionRuntimeEvent, AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';

import { configuration } from '@/configuration';
import { resolveHappierSkillIdentity } from './resolveHappierSkillIdentity';

type SkillUseEvidence = Extract<AgentSessionRuntimeEvent, { kind: 'skill-usage' }>['skills'];

export async function recordDeliveredSkillUse(
  skills: SkillUseEvidence,
  delivery: AgentSessionSkillDelivery | undefined,
  record: (skillIds: readonly string[]) => Promise<void>,
): Promise<boolean> {
  const skillIds = [...new Set(skills.flatMap(skill => {
    const id = resolveHappierSkillIdentity(skill, delivery, configuration.happyHomeDir);
    return id === null ? [] : [id];
  }))];
  if (!skillIds.length) return false;
  try {
    await record(skillIds);
    return true;
  } catch {
    return false;
  }
}

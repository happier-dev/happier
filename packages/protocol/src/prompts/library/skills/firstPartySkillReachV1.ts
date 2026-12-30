import type { FeatureId } from '../../../features/catalog.js';
import { resolveReachV1, type ReachContextV1, type ReachDecisionV1 } from '../../../reach/resolveReachV1.js';
import type { ReachRulesV1, SkillRuleV1 } from '../../../reach/reachRuleV1.js';

export type FirstPartySkillDescriptorV1 = Readonly<{
  skillId: `happier:${string}`; name: string; description: string;
  provenance: Readonly<{ kind: 'first_party' }>;
  requiresFeature?: FeatureId;
}>;

export const FIRST_PARTY_SKILL_DESCRIPTORS_V1 = {
  'happier': {
    skillId: 'happier:happier', name: 'happier', description: 'Use Happier from this session',
    provenance: { kind: 'first_party' },
  },
  'deploy': {
    skillId: 'happier:deploy', name: 'deploy', requiresFeature: 'deployments',
    description: 'Prepare and publish deployments, verify receipts and health, or diagnose a failed deployment in Happier',
    provenance: { kind: 'first_party' },
  },
  'workflows': {
    skillId: 'happier:workflows', name: 'workflows', requiresFeature: 'workflows',
    description: 'Create or edit user Workflows, run a one-off Workflow, configure triggers and placement, or diagnose and repair a failed Run in Happier',
    provenance: { kind: 'first_party' },
  },
  'hatch-pet': {
    skillId: 'happier:hatch-pet', name: 'hatch-pet',
    description: 'Create, repair, validate and add an animated pet from a concept or reference image',
    provenance: { kind: 'first_party' },
  },
} as const satisfies Readonly<Record<string, FirstPartySkillDescriptorV1>>;

export const FIRST_PARTY_SKILL_METADATA_V1: readonly FirstPartySkillDescriptorV1[] = Object.values(FIRST_PARTY_SKILL_DESCRIPTORS_V1);

/** Existing seed rules remain valid; new built-ins use read-only reach defaults. */
export function buildFirstPartySkillSeedRuleV1(skillId: string, nowMs: number): SkillRuleV1 {
  return { id: `first-party:${skillId}`, skillId, target: { t: 'allMachines' }, enabled: true,
    createdAt: nowMs, updatedAt: nowMs };
}

/** Feature availability is admission; explicit reach rules choose defaults within it. */
export function resolveSkillReachV1(skillId: string, rules: ReachRulesV1, context: ReachContextV1,
  isFeatureEnabled?: (featureId: FeatureId) => boolean): ReachDecisionV1 & Readonly<{ available: boolean }> {
  const skill = FIRST_PARTY_SKILL_METADATA_V1.find(skill => skill.skillId === skillId);
  const reach = resolveReachV1(rules, context);
  const available = !skill?.requiresFeature || isFeatureEnabled?.(skill.requiresFeature) === true;
  return { enabled: available && (reach.decidedBy ? reach.enabled : skill !== undefined), decidedBy: reach.decidedBy, available };
}

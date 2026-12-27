import type { FeatureId } from './featureIds.js';
import { isFeatureId } from './featureIds.js';
import { getCanonicalFeatureId } from './catalog.js';

export type FeatureBuildPolicy = Readonly<{
  allow: readonly FeatureId[];
  deny: readonly FeatureId[];
  /** An allowlist was supplied, even if this version knows none of its features. */
  allowlistSupplied?: boolean;
}>;

export type FeatureBuildPolicyEvaluation = 'allow' | 'deny' | 'neutral';

function splitIds(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function normalizeIds(candidates: readonly string[]): FeatureId[] {
  const out: FeatureId[] = [];
  const seen = new Set<FeatureId>();
  for (const candidate of candidates) {
    if (!isFeatureId(candidate)) continue;
    const featureId = getCanonicalFeatureId(candidate);
    if (seen.has(featureId)) continue;
    seen.add(featureId);
    out.push(featureId);
  }
  return out;
}

export function parseFeatureBuildPolicy(input: {
  allowRaw?: string | null;
  denyRaw?: string | null;
}): FeatureBuildPolicy {
  const allowCandidates = splitIds(input.allowRaw);
  return {
    allow: normalizeIds(allowCandidates),
    deny: normalizeIds(splitIds(input.denyRaw)),
    allowlistSupplied: allowCandidates.length > 0,
  };
}

export function evaluateFeatureBuildPolicy(policy: FeatureBuildPolicy, featureId: FeatureId): FeatureBuildPolicyEvaluation {
  featureId = getCanonicalFeatureId(featureId);
  if (policy.deny.includes(featureId)) return 'deny';
  if (policy.allow.includes(featureId)) return 'allow';
  if (policy.allowlistSupplied || policy.allow.length > 0) return 'deny';
  return 'neutral';
}

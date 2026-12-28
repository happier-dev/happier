import { isRecord } from '@happier-dev/plugin-sdk';
import { normalizeScmBranchSourceRef } from '@happier-dev/plugin-sdk/scm';

// Kilo 7.8.40 Cloud start accepts GitHub shorthand and an explicit branch.
export function readKiloCloudRepository(value: unknown): { repo: string; branch: string } | null {
  if (!isRecord(value) || Object.keys(value).length !== 2) return null;
  const { repo, branch } = value;
  if (typeof repo !== 'string' || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)
    || repo.split('/').some(part => part === '.' || part === '..')) return null;
  if (typeof branch !== 'string' || branch.length > 255) return null;
  const normalized = normalizeScmBranchSourceRef(branch);
  if (!normalized.ok || normalized.sourceRef !== branch
    || branch.split('/').some(part => part.startsWith('.') || part.endsWith('.lock'))) return null;
  return { repo, branch };
}

import { createHash } from 'node:crypto';

// Keep the full case identity in the comparison without carrying repeated
// project, path and suite names through the worker's result and recovery wire.
export function exactTestFailureKey(file, project, name) {
  return createHash('sha256').update(JSON.stringify([file, project, name])).digest('base64url');
}

export function executedCount(value) {
  if (value === 'opaque') return null;
  const count = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(count)) throw new Error('Invalid exact phase test count');
  return count;
}

export function readExactPhaseResult(value) {
  const [count, evidence, ...extra] = value.split(':');
  if (extra.length) throw new Error('Invalid exact phase result');
  const failures = evidence === undefined ? undefined : JSON.parse(Buffer.from(evidence, 'base64url').toString('utf8'));
  if (failures !== undefined && (!Array.isArray(failures) || !failures.every(failure =>
    typeof failure?.key === 'string' && typeof failure.assertion === 'boolean'))) {
    throw new Error('Invalid exact phase failure evidence');
  }
  return { count: executedCount(count), failures };
}

export function writeExactPhaseResult(count, failures) {
  const evidence = failures === undefined ? '' : `:${Buffer.from(JSON.stringify(failures)).toString('base64url')}`;
  return `${count ?? 'opaque'}${evidence}`;
}

export function judgeExactRedBaseline(redFailures, baselineFailures) {
  if (baselineFailures === undefined) return 'exact-tree-red-baseline-unverified';
  const baseline = new Set(baselineFailures.map(failure => failure.key));
  const fresh = redFailures.filter(failure => !baseline.has(failure.key));
  if (fresh.some(failure => !failure.assertion)) return 'exact-tree-red-baseline-mismatch';
  if (!fresh.length) return 'exact-tree-red-baseline-only';
  console.log(`[exact-tree] RED verdict=valid-red baselineFailures=${redFailures.length - fresh.length} newAssertions=${fresh.length}`);
}

export function reportPairVerdict(valid, { RED, GREEN }) {
  console.log(`[exact-tree] pair verdict=${valid ? 'valid' : 'invalid'} RED=${RED ?? 'unknown'} GREEN=${GREEN ?? 'unknown'}`);
}

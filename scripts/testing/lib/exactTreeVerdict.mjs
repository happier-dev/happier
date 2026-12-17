export function executedCount(value) {
  if (value === 'opaque') return null;
  const count = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(count)) throw new Error('Invalid exact phase test count');
  return count;
}

export function reportPairVerdict(valid, { RED, GREEN }) {
  console.log(`[exact-tree] pair verdict=${valid ? 'valid' : 'invalid'} RED=${RED ?? 'unknown'} GREEN=${GREEN ?? 'unknown'}`);
}

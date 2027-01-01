import { readRecord } from '../inputs/inputRecords.js';

/** Every Session named in these Workflows, steps or values, with this start's input values. One an earlier step finds isn't known yet. */
export function readNamedSessionIdsV1(values: unknown, named: readonly unknown[]): string[] {
  const sessionIds = new Set<string>();
  const inputs = readRecord(values);
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const { kind, name } = readRecord(value);
    if (kind === 'input' && typeof name === 'string') visit(inputs[name]);
    for (const [key, child] of Object.entries(value)) {
      if (key === 'sessionId') {
        // A step names it directly, as a fixed value, or through an input of this start.
        const { kind, value: fixed, name } = readRecord(child);
        const named = kind === 'literal' ? fixed : kind === 'input' && typeof name === 'string' ? inputs[name] : child;
        if (typeof named === 'string' && named) sessionIds.add(named);
      }
      visit(child);
    }
  };
  visit(named);
  return [...sessionIds];
}

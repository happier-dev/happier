import { isActionSessionReadSetV1, type ActionResolvedSessionTargetsV1, type ActionSessionTargetDeclarationV1, type SessionTargetV1 } from './sessionTargetV1.js';
import type { ActionSessionAddressV1 } from './sessionAddressV1.js';

/** Catalog-owned operand paths; values such as source and CAS identities never supply paths. */
export function readActionSessionTargetField(input: Readonly<Record<string, unknown>>, field: string): unknown {
  let value: unknown = input;
  for (const key of field.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = (value as Readonly<Record<string, unknown>>)[key];
  }
  return value;
}

/** Wildcards select only existing declared leaves; Account slots have no Session operand. */
export function readActionSessionTargetOperands(input: Readonly<Record<string, unknown>>, field: string): readonly Readonly<{ field: string; value: unknown }>[] {
  const visit = (value: unknown, keys: readonly string[], path: readonly string[]): Array<{ field: string; value: unknown }> => {
    if (!keys.length) return value === undefined ? [] : [{ field: path.join('.'), value }];
    const [key, ...rest] = keys;
    if (key === '*') return Array.isArray(value) ? value.flatMap((child, index) => visit(child, rest, [...path, String(index)])) : [];
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return [];
    return visit((value as Readonly<Record<string, unknown>>)[key], rest, [...path, key]);
  };
  return visit(input, field.split('.'), []);
}

/** Replace only the declared target leaf, preserving its surrounding intent. */
export function replaceActionSessionTargetField(
  input: Readonly<Record<string, unknown>>, field: string, target: SessionTargetV1 | readonly string[],
): Readonly<Record<string, unknown>> {
  const separator = field.indexOf('.');
  if (separator < 0) return { ...input, [field]: target };
  const key = field.slice(0, separator);
  const child = input[key];
  if (Array.isArray(child)) {
    const tail = field.slice(separator + 1);
    const split = tail.indexOf('.');
    const index = Number(split < 0 ? tail : tail.slice(0, split));
    if (!Number.isInteger(index) || index < 0 || index >= child.length || split < 0) throw new Error('Session target slot is unavailable');
    return { ...input, [key]: child.map((item, slot) => slot === index
      ? replaceActionSessionTargetField(item, tail.slice(split + 1), target) : item) };
  }
  if (!child || typeof child !== 'object') throw new Error('Session target path is unavailable');
  return { ...input, [key]: replaceActionSessionTargetField(
    child as Readonly<Record<string, unknown>>, field.slice(separator + 1), target,
  ) };
}

/** Bind only reviewed, declared slots. This same proof fences approval replay. */
export function bindActionSessionTargetOperands(input: Readonly<Record<string, unknown>>, snapshot: ActionResolvedSessionTargetsV1,
  declaration: ActionSessionTargetDeclarationV1, requireConcrete = false): Readonly<Record<string, unknown>> | null {
  if (snapshot.field !== declaration.field) return null;
  if (isActionSessionReadSetV1(declaration)) {
    const field = snapshot.field.slice(0, -2);
    const ids = snapshot.targets.map(target => target.sessionId);
    const raw = readActionSessionTargetField(input, field);
    return Array.isArray(raw) && raw.length === ids.length && raw.every((value, index) => value === ids[index]) ? input : null;
  }
  if (!declaration.field.includes('*')) {
    if (snapshot.operands || declaration.cardinality === 'one' && snapshot.targets.length !== 1) return null;
    if (declaration.cardinality !== 'one') return input;
    const target = snapshot.targets[0];
    if (requireConcrete && readActionSessionTargetField(input, snapshot.field) !== target.sessionId) return null;
    return replaceActionSessionTargetField(input, snapshot.field, target.sessionId);
  }
  const fields = readActionSessionTargetOperands(input, snapshot.field);
  if (!snapshot.operands || fields.length !== snapshot.operands.length) return null;
  const addresses = new Map<string, ActionSessionAddressV1>();
  let bound = input;
  for (const [index, operand] of snapshot.operands.entries()) {
    const field = fields[index];
    if (field?.field !== operand.field || (requireConcrete && field.value !== operand.target.sessionId)) return null;
    addresses.set(JSON.stringify([operand.target.serverId, operand.target.sessionId]), operand.target);
    bound = replaceActionSessionTargetField(bound, operand.field, operand.target.sessionId);
  }
  const targets = [...addresses.values()];
  if (targets.length !== snapshot.targets.length || targets.some((target, index) => target.serverId !== snapshot.targets[index].serverId
    || target.sessionId !== snapshot.targets[index].sessionId)) return null;
  return bound;
}
